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

function mutable(mod, name) {
  return new Error(
    `slicc-runtime-bundle: ${mod.file}: "${name}" is exported as let or var; a bundle can't keep it live, so export a const or a function`
  );
}

function wrapped(mod, body, id, name) {
  const names = [];
  const spreads = [];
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
        if (
          new RegExp(
            `^(?:let|var)\\s[^;]*(?<![\\w$])${from.replaceAll('$', '\\$')}(?![\\w$])`,
            'm'
          ).test(body)
        )
          throw mutable(mod, from);
        names.push(from === alias ? from : `${alias}: ${from}`);
      }
      return '';
    })
    .replace(DECLARATION, (_, kind, declared) => {
      if (kind === 'let' || kind === 'var') throw mutable(mod, declared);
      names.push(declared);
      return `${kind} ${declared}`;
    });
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
