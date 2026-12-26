import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';

import type {ExtensionContext} from '@earendil-works/pi-coding-agent';

import {inherit, settings} from '../../app/lib/config.ts';
import {selection, setup} from '../helpers.ts';

test('inherits the active model with the requested thinking level', async t => {
  const {ctx} = await setup(t);

  assert.deepEqual(inherit(ctx, 'off'), selection);
  assert.deepEqual(inherit(ctx, 'high'), {...selection, thinking: 'high'});
});

test('rejects a missing active model', () => {
  assert.throws(() => inherit({} as ExtensionContext, 'low'), /No active Pi model/u);
});

test('defaults to three concurrent agents without extensions', async t => {
  await setup(t);

  const defaults = await settings();

  assert.deepEqual(defaults, {maxConcurrent: 3, extensions: []});
});

test('reads the configured concurrency limit', async t => {
  const {root} = await setup(t);
  const file = path.join(root, 'ext-config.json');

  await writeFile(file, JSON.stringify({'tool-subagent': {maxConcurrent: 1}}));

  assert.deepEqual(await settings(), {maxConcurrent: 1, extensions: []});
});

test('an empty extension list disables all extensions', async t => {
  const {root} = await setup(t);
  const file = path.join(root, 'ext-config.json');
  await writeFile(file, JSON.stringify({'tool-subagent': {extensions: []}}));

  const config = await settings();

  assert.deepEqual(config.extensions, []);
});

test('resolves installed packages alongside absolute extension paths in order', async t => {
  const {root} = await setup(t);
  const file = path.join(root, 'ext-config.json');
  const local = path.join(root, 'local extension.js');
  const extensions = ['@example/first', local, 'npm:second'];
  await writeFile(file, JSON.stringify({'tool-subagent': {extensions}}));

  const config = await settings();

  assert.deepEqual(config.extensions, [
    path.join(root, 'npm/node_modules/@example/first'),
    local,
    path.join(root, 'npm/node_modules/second'),
  ]);
});

for (const extensions of [null, true, 'all', [''], ['  '], [1], ['../outside'], ['npm:a@latest']]) {
  test(`rejects extensions=${JSON.stringify(extensions)}`, async t => {
    const {root} = await setup(t);
    const file = path.join(root, 'ext-config.json');
    await writeFile(file, JSON.stringify({'tool-subagent': {extensions}}));

    await assert.rejects(settings(), /Invalid/u);
  });
}

for (const key of ['maxConcurrency', 'tools']) {
  test(`rejects the unknown tool-subagent setting ${key}`, async t => {
    const {root} = await setup(t);
    const file = path.join(root, 'ext-config.json');
    await writeFile(file, JSON.stringify({'tool-subagent': {[key]: 1}}));

    await assert.rejects(settings(), /Invalid tool-subagent/u);
  });
}

test('uses defaults for an empty config', async t => {
  const {root} = await setup(t);
  const defaults = await settings();
  const file = path.join(root, 'ext-config.json');

  await writeFile(file, '{}');

  assert.deepEqual(await settings(), defaults);
});

test('rejects malformed configuration JSON', async t => {
  const {root} = await setup(t);
  const file = path.join(root, 'ext-config.json');

  await writeFile(file, '{');

  await assert.rejects(settings(), SyntaxError);
});

for (const maxConcurrent of [0, -1, 1.5, '3']) {
  test(`rejects maxConcurrent=${JSON.stringify(maxConcurrent)}`, async t => {
    const {root} = await setup(t);
    const file = path.join(root, 'ext-config.json');

    await writeFile(file, JSON.stringify({'tool-subagent': {maxConcurrent}}));
    await assert.rejects(settings(), /Invalid/u);
  });
}
