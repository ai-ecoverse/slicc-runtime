import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { bundle, main, resolveSpecifier, SELF } from '../../src/bundle.mjs';

const dir = mkdtempSync(join(tmpdir(), 'slicc-runtime-bundle-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const write = (name, text) => {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
};

const sink = () => {
  const lines = [];
  return { lines, write: (text) => lines.push(text) };
};

test('a bundle has no imports and keeps the entry exports', async () => {
  write(
    'helper.mjs',
    "const secret = 2;\nexport const twice = (n) => n * secret;\nconst hidden = 1;\nexport { hidden as one };\nexport { frame } from '@ai-ecoverse/slicc-runtime/protocol';\n"
  );
  write('side.mjs', 'globalThis.sliccBundleSide = true;\n');
  write('star.mjs', "export * from './helper.mjs';\nexport class Thing {}\n");
  write(
    'names.mjs',
    'export function a() { return "a"; }\nexport async function b() { return "b"; }\nexport const c = 3;\n'
  );
  const entry = write(
    'entry.mjs',
    [
      "import './side.mjs';",
      "import * as star from './star.mjs';",
      "import { twice, one as uno } from './helper.mjs';",
      "import { a, b, c } from './names.mjs';",
      'import {',
      '  runLauncher,',
      '  parseArgv,',
      "} from '@ai-ecoverse/slicc-runtime/launcher';",
      "export { sniff } from '@ai-ecoverse/slicc-runtime';",
      'export const value = twice(21) + uno + c;',
      'export const kinds = [typeof runLauncher, typeof star.Thing, typeof star.frame, a()];',
      'export const parsed = parseArgv(["x", "--binfmt", "/f", "f"]);',
      'export default async function main() { return b(); }',
      '',
    ].join('\n')
  );
  const code = bundle(entry);
  assert.doesNotMatch(code, /^\s*import\s/m);
  assert.doesNotMatch(code, /from\s+['"]/);
  const out = write('out.mjs', code);
  const mod = await import(pathToFileURL(out).href);
  assert.equal(mod.value, 46);
  assert.deepEqual(mod.kinds, ['function', 'function', 'function', 'a']);
  assert.deepEqual(mod.parsed, { file: '/f', argv0: 'f', args: [], binfmt: true });
  assert.equal(typeof mod.sniff, 'function');
  assert.equal(await mod.default(), 'b');
  assert.equal(globalThis.sliccBundleSide, true);
});

test('a const that a let initializer reads, or that a semicolon-free module exports after a let, still bundles', async () => {
  write(
    'reads.mjs',
    'export const MAX = 5; let count = MAX;\nexport { MAX as LIMIT };\nexport const read = () => count;\n'
  );
  write(
    'bare.mjs',
    'const MAX = 5\nlet count = 0\nexport function bump() { count++; return count }\nexport { MAX }\n'
  );
  write(
    'local.mjs',
    'export function f() {\n  let n = 0;\n  return n;\n}\nconst n = 7;\nexport { n };\n'
  );
  const entry = write(
    'uses-consts.mjs',
    [
      "import { LIMIT, read } from './reads.mjs';",
      "import { MAX, bump } from './bare.mjs';",
      "import { n } from './local.mjs';",
      'export const values = [LIMIT, read(), MAX, bump(), bump(), n];',
      '',
    ].join('\n')
  );
  const mod = await import(pathToFileURL(write('consts-out.mjs', bundle(entry))).href);
  assert.deepEqual(mod.values, [5, 5, 5, 1, 2, 7]);
  write('bare-let.mjs', 'const MAX = 5\nlet count = 0\nexport { MAX, count }\n');
  assert.throws(
    () =>
      bundle(
        write('uses-bare-let.mjs', "import { count } from './bare-let.mjs';\nexport { count };\n")
      ),
    /"count" is exported as let or var/
  );
  write(
    'nested-let.mjs',
    'let { a: { b }, ...rest } = { a: { b: 1 } }, [, e = 2] = [];\nexport { rest, e };\n'
  );
  assert.throws(
    () =>
      bundle(write('uses-nested.mjs', "import { e } from './nested-let.mjs';\nexport { e };\n")),
    /"rest" is exported as let or var/
  );
});

test('a let or var the scanner could misread is still refused, so no import becomes a stale copy', () => {
  const refused = {
    'let-newline.mjs': 'let\ncount = 0;\nexport function bump() { count++; }\nexport { count };\n',
    'ternary.mjs': 'let a = true\n  ? 1 : 2, count = 0;\nexport { count };\n',
    'trivia.mjs': 'let /* reason */ count = 0;\nexport { count };\n',
    'block-var.mjs': 'if (true) { var count = 0; }\nexport { count };\n',
    'apostrophe.mjs':
      "// it's the counter\nlet count = 0;\nexport function bump() { count++; }\nexport { count };\n",
    'regex-class.mjs': 'const re = /[(]/;\nlet count = 0;\nexport { count };\n',
    'regex-quote.mjs': 'const re = /"/;\nlet count = 0;\nexport { count };\n',
  };
  for (const [file, text] of Object.entries(refused)) {
    write(file, text);
    assert.throws(
      () =>
        bundle(write(`uses-${file}`, `import { count } from './${file}';\nexport { count };\n`)),
      /"count" is exported as let or var/,
      file
    );
  }
  write(
    'consts.mjs',
    'const /* c */ M = 1;\nclass K {}\nfunction g() { return M; }\nconst u = import.meta.url;\nexport { M, K, g, u };\n'
  );
  assert.match(
    bundle(
      write(
        'uses-consts2.mjs',
        "import { M, K, g, u } from './consts.mjs';\nexport { M, K, g, u };\n"
      )
    ),
    /return \{ M, K, g, u \}/
  );
});

test('a const statement never absorbs the next line, and names with comments or Unicode are kept', async () => {
  const refused = {
    'absorb-url.mjs': [
      "const base = 'https://example.com'\nlet hits = 0, misses = 0\nexport function miss() { misses++ }\nexport { base, misses }\n",
      'misses',
    ],
    'absorb-regex.mjs': ['const re = /a/\nlet n = 0\nexport { re, n }\n', 'n'],
    'absorb-postfix.mjs': ['let i = 0\ni--\nconst k = 1\nlet n = 0\nexport { k, n }\n', 'n'],
    'unicode-let.mjs': ['let π = 1;\nexport { π };\n', 'π'],
    'function-var.mjs': ['function f() {}\nvar f = 1\nexport { f };\n', 'f'],
  };
  for (const [file, [text, name]] of Object.entries(refused)) {
    write(file, text);
    assert.throws(
      () =>
        bundle(
          write(`uses-${file}`, `import { ${name} } from './${file}';\nexport { ${name} };\n`)
        ),
      new RegExp(`"${name}" (?:is exported as let or var|can.t be proven stable)`),
      file
    );
  }
  write('urls.mjs', 'const url = "https://example.com"\nconst value = 7\nexport { url, value };\n');
  write('unicode.mjs', 'const π = 3;\nconst x = 1;\nexport { π, /* reason */ x };\n');
  const entry = write(
    'uses-urls.mjs',
    "import { value } from './urls.mjs';\nimport { π, x } from './unicode.mjs';\nexport const all = [value, π, x];\n"
  );
  const mod = await import(pathToFileURL(write('urls-out.mjs', bundle(entry))).href);
  assert.deepEqual(mod.all, [7, 3, 1]);
});

test('a var that only mentions a function, or a const using in, still bundles', async () => {
  write(
    'fn-refs.mjs',
    'function f() { var g = 1; return g; }\nvar other = f;\nfunction run() { var x = f(); return x; }\nexport { f, run };\n'
  );
  write('fn-semi.mjs', 'var count = 0\nfunction inc() { count++; return count }\nexport { inc }\n');
  write(
    'in-op.mjs',
    "const has = 'a' in globalThis;\nconst isObj = (o) => 'a' in o;\nconst g = () => {\n  isObj({})\n  return has\n}\nexport { has, isObj, g };\n"
  );
  const entry = write(
    'uses-fn.mjs',
    "import { f, run } from './fn-refs.mjs';\nimport { inc } from './fn-semi.mjs';\nimport { has, isObj, g } from './in-op.mjs';\nexport const all = [f(), run(), inc(), inc(), has, isObj({ a: 1 }), g()];\n"
  );
  const mod = await import(pathToFileURL(write('fn-out.mjs', bundle(entry))).href);
  assert.deepEqual(mod.all, [1, 1, 1, 2, false, true, false]);
  write('block-var.mjs', 'function f() {}\nif (true) { var f = 2; }\nexport { f };\n');
  assert.throws(
    () =>
      bundle(write('uses-block-var.mjs', "import { f } from './block-var.mjs';\nexport { f };\n")),
    /the function "f" can.t be proven stable/
  );
});

test('a function export is refused when its binding is a var, reassigned, or also bound in a nested scope', async () => {
  write(
    'shadowed.mjs',
    'function good() { return 1; }\nfunction shadowed() {}\nvar shadowed;\nfunction f(x) { var g = x; return g; }\nfunction /* c */ h() { var k = 2; return `${k}`; }\nh.cache = {};\nconst note = "h = 5";\nexport { good, f, h };\n'
  );
  const entry = write(
    'uses-shadowed.mjs',
    "import { good, f, h } from './shadowed.mjs';\nexport const all = [good(), f(3), h()];\n"
  );
  const mod = await import(pathToFileURL(write('shadowed-out.mjs', bundle(entry))).href);
  assert.deepEqual(mod.all, [1, 3, '2']);
  const refused = {
    'reassigned.mjs': 'function n() {}\nexport { n }\nn = 5\n',
    'reassigned-later.mjs': 'function n() {}\nfunction set() { n = 5 }\nexport { n, set }\n',
    'compound.mjs': 'function n() {}\nn += 1\nexport { n }\n',
    'destructured.mjs': 'function n() {}\n;[n] = [1]\nexport { n }\n',
    'nested-and-assigned.mjs': 'function n() { var n = 1; return n; }\nn = 3\nexport { n }\n',
    'nested-binding.mjs':
      'function n() {}\nfunction f(o) { const { n } = o; return n; }\nexport { n }\n',
    'for-of.mjs': 'function n() {}\nfor (n of [1]) {}\nexport { n }\n',
    'nested-array.mjs': 'function n() {}\n;[[n]] = [[1]]\nexport { n }\n',
    'nested-object.mjs': 'function n() {}\n;({ a: { b: n } } = { a: { b: 1 } })\nexport { n }\n',
    'template.mjs': 'function n() {}\nfunction set() { return `${n = 5}`; }\nexport { n, set }\n',
    'declared.mjs': 'export function n() {}\nn = 5\n',
  };
  for (const [file, text] of Object.entries(refused)) {
    write(file, text);
    assert.throws(
      () => bundle(write(`uses-${file}`, `import { n } from './${file}';\nexport { n };\n`)),
      /the function "n" can.t be proven stable: it is reassigned, also declared with var, its name is bound again inside another function, or the module spells an identifier with a \\u escape/,
      file
    );
  }
});

test('an assignment hidden behind a division the lexer reads as a regex is still refused', async () => {
  const refused = {
    'after-object.mjs':
      'export function n() { return 1 }\nexport function set() { const x = {} / (n = 5, 1) / 1; return x }\n',
    'call-after.mjs':
      'export function n() { return 1 }\nexport function set() { const x = {} / (n = 5, 1) / (1); return x }\n',
    'flags-ident.mjs':
      'export function n() { return 1 }\nconst divisor = 1;\nexport function set() { const x = {} / (n = 5, 1) /divisor; return x }\n',
    'mixed.mjs':
      "export function n(s) { return s.replace(/n/g, 'b') }\nexport function set() { const x = {} / (n = 5, 1) / 1; return x }\n",
    'in-template.mjs':
      'export function n() { return 1 }\nexport function set() { return `${ {} / (n = 5, 1) / 1 }` }\n',
    'escaped.mjs': 'export function n() { return 1 }\nexport function set() { \\u006e = 5 }\n',
    'escaped-division.mjs':
      'export function n() { return 1 }\nexport function set() { const x = {} / (\\u006e = 5, 1) / 1; return x }\n',
    'fresh-collision.mjs':
      'export function n() { return 1 }\nexport function set() { const x = {} / (n = 5, ((n, evalSliccRuntimeFresh) => n)(1), 1) / 1; return x }\n',
    'escaped-in-template.mjs':
      'export function n() { return 1 }\nexport function set() { return `${({}) && (\\u006e = 5)}` }\n',
    'escaped-after-member.mjs':
      'export function n() { return 1 }\nexport function set() { return `${ {}.x || (\\u006e = 5) }` }\n',
    'regex-after-return.mjs':
      'export function n() { return 1 }\nexport function set() { return /"/.source + `${\\u006e = 5}` + "x" }\n',
    'after-postfix.mjs':
      'export function n() { return 1 }\nlet a = 1\nexport function set() { const x = a++ / (n = 5, 1) / 1; return x }\n',
  };
  for (const [file, text] of Object.entries(refused)) {
    write(file, text);
    assert.throws(
      () => bundle(write(`uses-${file}`, `import { n } from './${file}';\nexport { n };\n`)),
      /the function "n" can't be proven stable/,
      file
    );
  }
  write(
    'regex-name.mjs',
    "export function test(s) { return /test\\n|[test]/.test(s) }\nexport function g(s) { return s.replace(/a/g, 'b') }\nexport function L(s) { return /\\p{L}/u.test(s) && /[a-g]/.test('g') }\nexport function half() { const x = {} / L.length / 2; return `${x}` }\nexport function n(s) { return /[f-n]/.test(s) }\n"
  );
  const mod = await import(
    pathToFileURL(
      write(
        'regex-name-out.mjs',
        bundle(
          write(
            'uses-regex-name.mjs',
            "import { test, g, L, n } from './regex-name.mjs';\nexport const hit = [test('a test'), g('aa'), L('x'), n('g')];\n"
          )
        )
      )
    ).href
  );
  assert.deepEqual(mod.hit, [true, 'bb', true, true]);
});

test('escapes in strings, regexes, templates and comments keep a function export', async () => {
  write(
    'escapes-ok.mjs',
    'export function n() { return "\\u0041" + /\\u0042/.source + `\\u0043${"\\u0045"}` + /\\u{110000}/.source.length }\n// \\u0044\n'
  );
  const mod = await import(
    pathToFileURL(
      write(
        'escapes-out.mjs',
        bundle(
          write(
            'uses-escapes.mjs',
            "import { n } from './escapes-ok.mjs';\nexport const v = n();\n"
          )
        )
      )
    ).href
  );
  assert.equal(mod.v, 'A\\u0042CE10');
});

test('a keyword used as a member name is a division, so escapes in the string after it are kept', async () => {
  write(
    'member-keyword.mjs',
    'const o = { return: 8 }\nexport function n() { return `${ o.return / "/`${\\u0041}`".length }` }\n'
  );
  const mod = await import(
    pathToFileURL(
      write(
        'member-keyword-out.mjs',
        bundle(
          write(
            'uses-member-keyword.mjs',
            "import { n } from './member-keyword.mjs';\nexport const v = n();\n"
          )
        )
      )
    ).href
  );
  assert.equal(mod.v, String(8 / 7));
});

test('a spread is not a member access, so await and a regex after it keep a function export', async () => {
  write(
    'spread.mjs',
    'export async function n() { return [...await /\\u0041/.exec("A")] }\nexport async function m() { return `${[...await /\\u0042/.exec("B")]}` }\nexport function r() { return [.../\\u0043/.exec("C")] }\n'
  );
  const mod = await import(
    pathToFileURL(
      write(
        'spread-out.mjs',
        bundle(
          write(
            'uses-spread.mjs',
            "import { m, n, r } from './spread.mjs';\nexport const v = [await n(), await m(), r()];\n"
          )
        )
      )
    ).href
  );
  assert.deepEqual(mod.v, [['A'], 'B', ['C']]);
});

test('a function that a rest element assigns to is refused', () => {
  write('rest-assigned.mjs', 'export function n() {}\n[...n] = [1];\n');
  assert.throws(
    () =>
      bundle(write('uses-rest.mjs', "import { n } from './rest-assigned.mjs';\nexport { n };\n")),
    /the function "n" can't be proven stable/
  );
});

test('the bin writes each pair and reports usage and errors', () => {
  const entry = write(
    'tiny.mjs',
    "import { VERSION } from '@ai-ecoverse/slicc-runtime/protocol';\nexport default VERSION;\n"
  );
  const out = join(dir, 'nested', 'tiny.out.mjs');
  assert.equal(main([entry, out], { stderr: sink() }), 0);
  assert.match(readFileSync(out, 'utf8'), /export default VERSION/);
  const usage = sink();
  assert.equal(main([entry], { stderr: usage }), 2);
  assert.match(usage.lines[0], /^usage: slicc-runtime-bundle/);
  const failed = sink();
  assert.equal(main([write('bad.mjs', "import x from 'left-pad';\n"), out], { stderr: failed }), 1);
  assert.match(failed.lines[0], /can't bundle "left-pad"/);
});

test('cycles, defaults in imported modules, export * in the entry and node: imports are refused', () => {
  write('cycle-a.mjs', "import { b } from './cycle-b.mjs';\nexport const a = 1;\n");
  write('cycle-b.mjs', "import { a } from './cycle-a.mjs';\nexport const b = 2;\n");
  assert.throws(() => bundle(join(dir, 'cycle-a.mjs')), /import cycle/);
  write('dflt.mjs', 'export default 1;\n');
  assert.throws(
    () => bundle(write('uses-dflt.mjs', "import d from './dflt.mjs';\nexport { d };\n")),
    /default export/
  );
  assert.throws(
    () => bundle(write('star-entry.mjs', "export * from './names.mjs';\n")),
    /export \* in the entry/
  );
  assert.throws(
    () => bundle(write('node.mjs', "import { readFileSync } from 'node:fs';\n")),
    /can't bundle "node:fs"/
  );
  write('let.mjs', 'export let n = 0;\n');
  assert.throws(
    () => bundle(write('live.mjs', "import { n } from './let.mjs';\nexport const m = n;\n")),
    /"n" is exported as let or var/
  );
  write('var-list.mjs', 'var count = 0;\nexport { count };\n');
  assert.throws(
    () =>
      bundle(write('uses-var.mjs', "import { count } from './var-list.mjs';\nexport { count };\n")),
    /"count" is exported as let or var/
  );
  write(
    'multi.mjs',
    'let a = 0,\n  n = 0;\nconst [k] = [1];\nexport function inc() { n++; }\nexport { n, k };\n'
  );
  assert.throws(
    () =>
      bundle(
        write('uses-multi.mjs', "import { n, inc } from './multi.mjs';\nexport { n, inc };\n")
      ),
    /"n" is exported as let or var/
  );
  write('destructured.mjs', 'let { d } = { d: 1 };\nexport { d };\n');
  assert.throws(
    () => bundle(write('uses-d.mjs', "import { d } from './destructured.mjs';\nexport { d };\n")),
    /"d" is exported as let or var/
  );
  assert.throws(() => resolveSpecifier(`${SELF}/missing`, '/x.mjs'), /can't bundle/);
  assert.match(resolveSpecifier(SELF, '/x.mjs'), /src[/\\]index\.mjs$/);
});
