import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';

import {Agents, MESSAGE} from '../../app/lib/agents.ts';
import {endSession, notify, startSession} from '../../app/lib/session.ts';
import {offline, selection, setup} from '../helpers.ts';

test('reload hands off live state and delivers a result that arrived between runtimes once', async t => {
  const {root, ctx, host} = await setup(t);

  const agents = new Agents(request => {
    request.progress.result = 'Result';
    return Promise.resolve();
  });

  const sendMessage = t.mock.fn();
  const pi = {sendMessage} as unknown as ExtensionAPI;
  agents.attach(host);
  const job = agents.create(ctx, 'Review', 'review', selection);
  await endSession(root, agents, true);

  await job.done;

  assert.equal(sendMessage.mock.callCount(), 0);

  const restored = startSession(root);

  restored.attach({...host, notify: agent => notify(pi, agent)});

  assert.equal(restored.get('SA:1'), job);
  assert.equal(sendMessage.mock.callCount(), 1);

  const [msg, opts] = sendMessage.mock.calls[0]?.arguments ?? [];

  assert.equal(msg.customType, MESSAGE);
  assert.match(msg.content, /Result/u);
  assert.deepEqual(opts, {deliverAs: 'steer', triggerTurn: true});

  await endSession(root, restored, false);

  assert.equal(startSession(root).all.size, 0);
});

test('reload preserves the RPC transcript for resume', {timeout: 20_000}, async t => {
  const {root, ctx, host} = await setup(t);
  host.extensions = [await offline(root)];
  const agents = startSession(root);
  t.after(() => agents.close());
  agents.attach(host);
  const first = agents.create(ctx, 'Review', 'check', selection);
  await first.done;
  await endSession(root, agents, true);

  const restored = startSession(root);
  restored.attach(host);
  await restored.send(restored.get('1'), 'another question');
  const resumed = restored.get('1');
  await resumed.done;

  assert.equal(resumed.status, 'done', resumed.progress.error);
  assert.equal(JSON.parse(resumed.progress.result).users.length, 2);
  assert.equal(resumed.file, first.file);
});

test('reserves IDs of interrupted runs from other branches', async t => {
  const {ctx} = await setup(t);
  const agents = new Agents();
  t.after(() => agents.close());

  const entry = {
    type: 'message',
    message: {role: 'toolResult', toolName: 'sa_run', details: {id: 'SA:4'}},
  };

  Object.assign(ctx.sessionManager, {getEntries: () => [entry, {type: 'other'}]});

  agents.restore(ctx);

  assert.equal(agents.create(ctx, 'New', 'new', selection).id, 'SA:5');
});

test('queued tasks use the extensions configured at reload', {timeout: 20_000}, async t => {
  const {root, host, ctx} = await setup(t);
  const provider = await offline(root);
  const agents = startSession(root);
  t.after(() => agents.close());
  agents.attach(host);
  await endSession(root, agents, true);
  const task = agents.create(ctx, 'Review', 'check', selection);

  const restored = startSession(root);
  restored.attach({...host, extensions: [provider]});
  await task.done;

  assert.equal(task.status, 'done', task.progress.error);
  assert.equal(JSON.parse(task.progress.result).users.length, 1);
});

test('a removed extension does not orphan its processes', async t => {
  const {root, host, ctx} = await setup(t);
  t.mock.timers.enable({apis: ['setTimeout']});
  const agents = startSession(root);
  agents.attach(host);
  const pending = agents.create(ctx, 'Waiting', 'task', selection);
  await endSession(root, agents, true);
  t.mock.timers.tick(60_001);

  assert.ok(pending.controller.signal.aborted);
  assert.notEqual(startSession(root), agents);

  await pending.done;
});
