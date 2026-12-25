import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const SELF = '@ai-ecoverse/slicc-runtime';
const ROOT = resolve(import.meta.dirname, '..');
const IMPORT =
  /^import\s+(?:\*\s+as\s+([A-Za-z_$][\w$]*)|\{([^}]*)\}|([A-Za-z_$][\w$]*))\s+from\s+['"]([^'"]+)['"];?[ \t]*$/gm;
const BARE_IMPORT = /^import\s+['"]([^'"]+)['"];?[ \t]*$/gm;
const REEXPORT = /^export\s+(?:\*|\{([^}]*)\})\s+from\s+['"]([^'"]+)['"];?[ \t]*$/gm;
const LIST_EXPORT = /^export\s+\{([^}]*)\};?[ \t]*$/gm;
const DECLARATION =
  /^export\s+((?:async\s+)?function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm;

function ownExports() {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  return pkg.exports;
}

export function resolveSpecifier(specifier, from) {
  if (specifier.startsWith('./') || specifier.startsWith('../'))
    return resolve(dirname(from), specifier);
  if (specifier === SELF || specifier.startsWith(`${SELF}/`)) {
    const key = `.${specifier.slice(SELF.length)}`;
    const target = ownExports()[key];
    const file = typeof target === 'string' ? target : target?.default;
    if (file?.endsWith('.mjs') || file?.endsWith('.js')) return join(ROOT, file);
  }
  throw new Error(`slicc-runtime-bundle: ${from}: can't bundle "${specifier}"`);
}

function bindings(list) {
  return list
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const [name, alias] = item.split(/\s+as\s+/).map((part) => part.trim());
      return { name, alias: alias ?? name };
    });
}

function destructure(list) {
  return bindings(list)
    .map(({ name, alias }) => (name === alias ? name : `${name}: ${alias}`))
    .join(', ');
}

function parse(file) {
  const source = readFileSync(file, 'utf8');
  const deps = [];
  const add = (specifier) => {
    const path = resolveSpecifier(specifier, file);
    deps.push(path);
    return path;
  };
  for (const match of source.matchAll(IMPORT)) add(match[4]);
  for (const match of source.matchAll(BARE_IMPORT)) add(match[1]);
  for (const match of source.matchAll(REEXPORT)) add(match[2]);
  return { file, source, deps };
}

function order(entry) {
  const seen = new Map();
  const sorted = [];
  const visit = (file, trail) => {
    if (trail.includes(file))
      throw new Error(`slicc-runtime-bundle: import cycle: ${[...trail, file].join(' → ')}`);
    if (seen.has(file)) return;
    const mod = parse(file);
    seen.set(file, mod);
    for (const dep of mod.deps) visit(dep, [...trail, file]);
    sorted.push(mod);
  };
  visit(entry, []);
  return sorted;
}

function topLevel(mod, body, id) {
  return body.replace(REEXPORT, (_, list, specifier) => {
    if (!list) throw new Error(`slicc-runtime-bundle: ${mod.file}: export * in the entry`);
    const aliases = bindings(list).map(({ alias }) => alias);
    return `const { ${destructure(list)} } = ${id(specifier)};\nexport { ${aliases.join(', ')} };`;
  });
}

const OPEN = { '(': ')', '[': ']', '{': '}' };
const ID = '[\\p{ID_Start}$_][\\p{ID_Continue}$\\u200C\\u200D]*';
const WORD_CHAR = /[\p{ID_Continue}$\u200C\u200D]/u;
const WORD = /^[\p{ID_Continue}$\u200C\u200D]+/u;
const IDENTIFIER = new RegExp(`^${ID}$`, 'u');
const GAP = '(?:\\s|\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*)*';
const FUNCTION_HEAD = new RegExp(`^(?:async${GAP})?function${GAP}\\*?${GAP}`, 'u');
const HEAD = new RegExp(`^(const|class|(?:async\\s+)?function\\s*\\*?)\\s*(${ID})?`, 'u');
const REGEX_AFTER =
  /^(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;
const CONTINUES =
  /(?:[,=+\-*/%&|^!<>?:.([{~]|\b(?:let|var|const|in|of|instanceof|new|typeof|void|await|yield|delete))\s*$/;

function skipLine(text, at) {
  const end = text.indexOf('\n', at);
  return end < 0 ? text.length : end;
}

function skipBlockComment(text, at) {
  const end = text.indexOf('*/', at + 2);
  return end < 0 ? text.length : end + 2;
}

function skipString(text, at) {
  const quote = text[at];
  let i = at + 1;
  while (i < text.length && text[i] !== quote) {
    if (text[i] === '\\') i++;
    else if (quote === '`' && text[i] === '$' && text[i + 1] === '{')
      i = skipGroup(text, i + 1) - 1;
    i++;
  }
  return i + 1;
}

function skipRegex(text, at) {
  let i = at + 1;
  let inClass = false;
  while (i < text.length && text[i] !== '\n') {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) break;
    i++;
  }
  i++;
  while (/[a-z]/i.test(text[i] ?? '')) i++;
  return i;
}

function regexHere(prev) {
  return !prev.char || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev.char) || REGEX_AFTER.test(prev.word);
}

function mark(text, i) {
  return text.slice(i - 2, i + 1) === '...' ? ',' : text[i];
}

function lexer(text) {
  const prev = { char: '', word: '' };
  const step = (i) => {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') return skipLine(text, i);
    if (c === '/' && text[i + 1] === '*') return skipBlockComment(text, i);
    let end;
    if (c === '"' || c === "'" || c === '`') end = skipString(text, i);
    else if (c === '/' && regexHere(prev)) end = skipRegex(text, i);
    else if (OPEN[c]) end = skipGroup(text, i);
    else if (WORD_CHAR.test(c)) {
      const word = WORD.exec(text.slice(i))[0];
      prev.word = prev.char === '.' ? '' : word;
      prev.char = word.at(-1);
      return i + word.length;
    } else {
      if (!/\s/.test(c)) {
        prev.char = mark(text, i);
        prev.word = '';
      }
      return i + 1;
    }
    prev.char = text[end - 1] ?? '';
    prev.word = '';
    return end;
  };
  return { step, prev };
}

function skipGroup(text, at) {
  const close = [OPEN[text[at]]];
  const { step, prev } = lexer(text);
  let i = at + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === close.at(-1) || OPEN[c]) {
      if (OPEN[c]) close.push(OPEN[c]);
      else close.pop();
      if (!close.length) return i + 1;
      Object.assign(prev, { char: c, word: '' });
      i++;
    } else i = step(i);
  }
  return i;
}

function continuesAfter(text, at) {
  const rest = text.slice(at).replace(/^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/, '');
  if (/^(?:\+\+|--)/.test(rest)) return false;
  return /^(?:[,.?:=*/%&|^<>([`+-]|(?:in|instanceof)\b)/.test(rest);
}

function statementEnd(text, at) {
  const { step } = lexer(text);
  let i = at;
  while (i < text.length) {
    const c = text[i];
    if (c === ';') return i;
    if (c === '\n' && !continues(text.slice(at, i)) && !continuesAfter(text, i + 1)) return i;
    i = c === '\n' ? i + 1 : step(i);
  }
  return i;
}

function continues(text) {
  const tail = code(text).replace(/([\p{ID_Continue}$)\]])\s*(?:\+\+|--)\s*$/u, '$1');
  return CONTINUES.test(tail);
}

function trivia(text, i, prev) {
  const c = text[i];
  if (c === '/' && text[i + 1] === '/') return { end: skipLine(text, i), out: ' ' };
  if (c === '/' && text[i + 1] === '*') return { end: skipBlockComment(text, i), out: ' ' };
  if (c === '"' || c === "'" || c === '`') return { end: skipString(text, i), out: '0' };
  if (c === '/' && regexHere(prev)) return { end: skipRegex(text, i), out: '0' };
  return null;
}

function code(text) {
  const prev = { char: '', word: '' };
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const skipped = trivia(text, i, prev);
    if (skipped) {
      out += skipped.out;
      if (skipped.out === '0') Object.assign(prev, { char: '0', word: '' });
      i = skipped.end;
    } else if (WORD_CHAR.test(c)) {
      const word = WORD.exec(text.slice(i))[0];
      out += word;
      Object.assign(prev, { char: word.at(-1), word: prev.char === '.' ? '' : word });
      i += word.length;
    } else {
      out += c;
      if (!/\s/.test(c)) Object.assign(prev, { char: mark(text, i), word: '' });
      i++;
    }
  }
  return out;
}

function splitTop(text, separator) {
  const parts = [];
  const { step } = lexer(text);
  let start = 0;
  let i = 0;
  while (i < text.length) {
    if (text[i] === separator) {
      parts.push(text.slice(start, i));
      start = ++i;
    } else i = step(i);
  }
  parts.push(text.slice(start));
  return parts;
}

function targetOf(part) {
  const at = splitTop(part, '=');
  return at.length > 1 && !/^[=>]/.test(part.slice(at[0].length + 1)) ? at[0] : part;
}

function patternNames(pattern) {
  const text = code(pattern).trim();
  if (IDENTIFIER.test(text)) return [text];
  const open = text[0];
  if ((open !== '{' && open !== '[') || !text.endsWith(OPEN[open])) return [];
  return splitTop(text.slice(1, -1), ',').flatMap((element) => {
    let target = code(targetOf(element))
      .trim()
      .replace(/^\.\.\./, '');
    if (open === '{') {
      const [key, ...rest] = splitTop(target, ':');
      target = rest.length ? rest.join(':') : key;
    }
    return patternNames(target);
  });
}

export function topLevelNames(body) {
  const constants = new Map();
  const functions = new Map();
  let i = 0;
  while (i < body.length) {
    const lead = /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/.exec(body.slice(i))[0];
    i += lead.length;
    if (i >= body.length) break;
    const end = statementEnd(body, i);
    const statement = body.slice(i, end);
    const head = HEAD.exec(code(statement));
    if (head?.[1] === 'const')
      for (const declarator of splitTop(statement.slice(5), ','))
        for (const name of patternNames(targetOf(declarator)))
          constants.set(name, { kind: 'const', statement });
    else if (head?.[1] === 'class' && head[2]) constants.set(head[2], { kind: 'class', statement });
    else if (head?.[2]) {
      const raw = FUNCTION_HEAD.exec(statement);
      if (raw) functions.set(head[2], i + raw[0].length);
    }
    i = end + 1;
  }
  return { constants, functions };
}

function prepare(text) {
  return `"use strict";\n${text.replace(/\bimport\.meta\b/g, 'sliccRuntimeImportMeta')}`;
}

function compiles(text) {
  try {
    new Function(text);
    return true;
  } catch {
    return false;
  }
}

function joined(text) {
  let depth = 0;
  let out = '';
  for (const c of code(text)) {
    if (OPEN[c]) depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    out += c === '\n' && depth === 0 ? ' ' : c;
  }
  return out;
}

export function provenConst(name, { kind, statement }) {
  const own = prepare(statement).slice(14);
  const single =
    kind === 'const'
      ? compiles(`"use strict";\n${joined(own)}`)
      : compiles(`"use strict";\n(${own}\n);`);
  return (
    single &&
    compiles(`"use strict";\n{${own}\n;}`) &&
    !compiles(`"use strict";\n{${own}\n; let ${name}; }`)
  );
}

function renameTemplate(text, name, replacement, skip, spanName, base) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '\\') {
      out += text.slice(i, i + 2);
      i += 2;
    } else if (text[i] === '$' && text[i + 1] === '{') {
      const end = skipGroup(text, i + 1);
      out += `\${${renameRefs(text.slice(i + 2, end - 1), name, replacement, skip - i - 2, spanName, base + i + 2)}}`;
      i = end;
    } else out += text[i++];
  }
  return out;
}

function renameInRegex(span, name, replacement) {
  const edge = new RegExp(
    `(?<![\\\\\\p{ID_Continue}$.])${name.replaceAll('$', '\\$')}(?![\\p{ID_Continue}$])`,
    'gu'
  );
  const decoded = span.replace(
    /\\u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/g,
    (escape, long, short) => {
      const point = Number.parseInt(long ?? short, 16);
      const char = point <= 0x10ffff ? String.fromCodePoint(point) : '';
      return WORD_CHAR.test(char) ? char : escape;
    }
  );
  return decoded.replace(edge, replacement);
}

function renameSkipped(text, i, skipped, ctx) {
  const { name, replacement, skip, spanName, base } = ctx;
  const span = text.slice(i, skipped.end);
  if (text[i] === '`') return renameTemplate(span, name, replacement, skip - i, spanName, base + i);
  const renamed = text[i] === '/' && skipped.out === '0' ? spanName(base + i) : null;
  return renamed ? renameInRegex(span, name, renamed) : span;
}

export function renameRefs(text, name, replacement, skip, spanName = () => null, base = 0) {
  const ctx = { name, replacement, skip, spanName, base };
  const prev = { char: '', word: '' };
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const skipped = trivia(text, i, prev);
    if (skipped) {
      out += renameSkipped(text, i, skipped, ctx);
      if (skipped.out === '0') Object.assign(prev, { char: '0', word: '' });
      i = skipped.end;
    } else if (WORD_CHAR.test(c)) {
      const word = WORD.exec(text.slice(i))[0];
      const swap = word === name && prev.char !== '.' && i !== skip;
      out += swap ? replacement : word;
      Object.assign(prev, { char: word.at(-1), word: prev.char === '.' ? '' : word });
      i += word.length;
    } else {
      out += c;
      if (!/\s/.test(c)) Object.assign(prev, { char: mark(text, i), word: '' });
      i++;
    }
  }
  return out;
}

function freshName(inner) {
  let fresh = 'evalSliccRuntimeFresh';
  while (inner.includes(fresh)) fresh += '_';
  return fresh;
}

export function unassigned(inner, name, at) {
  const fresh = freshName(inner);
  const spans = [];
  const plain = renameRefs(inner, name, 'eval', at, (pos) => {
    spans.push(pos);
    return null;
  });
  if (!compiles(prepare(plain))) return false;
  const only = (pos, as) =>
    renameRefs(inner, name, 'eval', at, (here) => (here === pos ? as : null));
  return spans.every(
    (pos) => compiles(prepare(only(pos, 'eval'))) || !compiles(prepare(only(pos, fresh)))
  );
}

export function stableFunction(inner, name, at) {
  const fresh = `sliccRuntimeProbe${inner.length}`;
  const declared = `${inner.slice(0, at)}${fresh}${inner.slice(at + name.length)}`;
  const noVar = compiles(prepare(`function sliccRuntimeWrap() {\nlet ${name};\n${declared}\n}`));
  return noVar && unassigned(inner, name, at);
}

export function bindingProbe(inner) {
  const prepared = prepare(inner);
  if (!compiles(prepared)) return null;
  return (name) => {
    try {
      new Function(`${prepared}\n;var ${name};`);
      return false;
    } catch {
      return true;
    }
  };
}

function legacyMutable(body, name) {
  return new RegExp(
    `^(?:let|var)\\s[^;]*(?<![\\w$])${name.replaceAll('$', '\\$')}(?![\\w$])`,
    'm'
  ).test(body);
}

function templateParts(span) {
  const parts = [];
  for (let j = 0; j < span.length; j++) {
    if (span[j] === '\\') j++;
    else if (span[j] === '$' && span[j + 1] === '{') {
      const end = skipGroup(span, j + 1);
      const inside = span.slice(j + 2, end - 1);
      parts.push(inside, ...interpolations(inside));
      j = end - 1;
    }
  }
  return parts;
}

export function interpolations(text) {
  const parts = [];
  const prev = { char: '', word: '' };
  let i = 0;
  while (i < text.length) {
    const skipped = trivia(text, i, prev);
    if (skipped) {
      if (text[i] === '`') parts.push(...templateParts(text.slice(i, skipped.end)));
      if (skipped.out === '0') Object.assign(prev, { char: '0', word: '' });
      i = skipped.end;
    } else if (WORD_CHAR.test(text[i])) {
      const word = WORD.exec(text.slice(i))[0];
      Object.assign(prev, { char: word.at(-1), word: prev.char === '.' ? '' : word });
      i += word.length;
    } else {
      if (!/\s/.test(text[i])) Object.assign(prev, { char: mark(text, i), word: '' });
      i++;
    }
  }
  return parts.map(code);
}

export function escapedIdentifier(inner) {
  return /\\u/.test(code(inner)) || interpolations(inner).some((part) => /\\u/.test(part));
}

export function firstMutable(inner, names) {
  const probe = bindingProbe(inner);
  const { constants, functions } = topLevelNames(inner);
  return names.find((name) => {
    if (!probe || !IDENTIFIER.test(name)) return legacyMutable(inner, name);
    if (probe(name)) return !constants.has(name) || !provenConst(name, constants.get(name));
    if (escapedIdentifier(inner)) return true;
    return !functions.has(name) || !stableFunction(inner, name, functions.get(name));
  });
}

function unstable(mod, name) {
  return new Error(
    `slicc-runtime-bundle: ${mod.file}: the function "${name}" can't be proven stable: it is reassigned, also declared with var, its name is bound again inside another function, or the module spells an identifier with a \\u escape; a bundle could only copy it, so rename that inner binding or stop reassigning it`
  );
}

function mutable(mod, name) {
  return new Error(
    `slicc-runtime-bundle: ${mod.file}: "${name}" is exported as let or var; a bundle can't keep it live, so export a const or a function`
  );
}

function wrapped(mod, body, id, name) {
  const names = [];
  const spreads = [];
  const locals = [];
  const inner = body
    .replace(REEXPORT, (_, list, specifier) => {
      if (!list) spreads.push(id(specifier));
      else
        for (const { name: from, alias } of bindings(list))
          names.push(`${alias}: ${id(specifier)}.${from}`);
      return '';
    })
    .replace(LIST_EXPORT, (_, list) => {
      for (const { name: from, alias } of bindings(list)) {
        locals.push(from);
        names.push(from === alias ? from : `${alias}: ${from}`);
      }
      return '';
    })
    .replace(DECLARATION, (_, kind, declared) => {
      if (kind === 'let' || kind === 'var') throw mutable(mod, declared);
      names.push(declared);
      if (kind.includes('function')) locals.push(declared);
      return `${kind} ${declared}`;
    });
  const unsafe = firstMutable(inner, locals);
  if (unsafe && topLevelNames(inner).functions.has(unsafe)) throw unstable(mod, unsafe);
  if (unsafe) throw mutable(mod, unsafe);
  if (/^export\s+default\b/m.test(inner))
    throw new Error(
      `slicc-runtime-bundle: ${mod.file}: a bundled module can't have a default export`
    );
  const members = [...spreads.map((spread) => `...${spread}`), ...names].join(', ');
  return `const ${name} = (() => {\n${inner}\nreturn { ${members} };\n})();\n`;
}

function rewrite(mod, ids, top) {
  const id = (specifier) => ids.get(resolveSpecifier(specifier, mod.file));
  const body = mod.source
    .replace(IMPORT, (_, star, list, single, specifier) => {
      if (star) return `const ${star} = ${id(specifier)};`;
      if (single) return `const ${single} = ${id(specifier)}.default;`;
      return `const { ${destructure(list)} } = ${id(specifier)};`;
    })
    .replace(BARE_IMPORT, '');
  return top ? topLevel(mod, body, id) : wrapped(mod, body, id, ids.get(mod.file));
}

export function bundle(entry) {
  const mods = order(resolve(entry));
  const ids = new Map(mods.map((mod, i) => [mod.file, `__slicc_bundle_${i}`]));
  const parts = mods.map((mod, i) => rewrite(mod, ids, i === mods.length - 1));
  return parts.join('\n');
}

export const USAGE =
  'usage: slicc-runtime-bundle <entry.mjs> <out.mjs> [<entry.mjs> <out.mjs>...]\n';

export function main(args, { stderr = process.stderr } = {}) {
  if (!args.length || args.length % 2) {
    stderr.write(USAGE);
    return 2;
  }
  try {
    for (let i = 0; i < args.length; i += 2) {
      const out = resolve(args[i + 1]);
      const code = bundle(args[i]);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, code);
    }
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 1;
  }
  return 0;
}
