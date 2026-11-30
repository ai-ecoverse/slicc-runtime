import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

test('every entry resolves, and the root entry has all but the bundler', async () => {
  const root = await import('@ai-ecoverse/slicc-runtime');
  for (const key of Object.keys(pkg.exports)) {
    if (key === '.' || key === './package.json') continue;
    const mod = await import(`@ai-ecoverse/slicc-runtime/${key.slice(2)}`);
    assert.ok(Object.keys(mod).length > 0, key);
    if (key === './bundle') continue;
    for (const name of Object.keys(mod)) assert.equal(root[name], mod[name], `${key} ${name}`);
  }
  assert.equal(typeof root.runLauncher, 'function');
  assert.equal(root.bundle, undefined);
});
