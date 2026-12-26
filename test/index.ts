import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {type Mock, test, type TestContext} from 'node:test';

import type {ExtensionAPI, ExtensionContext} from '@earendil-works/pi-coding-agent';

import subagent from '../app/index.ts';
import {Agents, MESSAGE, USER_STOP} from '../app/lib/agents.ts';
import {endSession} from '../app/lib/session.ts';

import {offline, runPi, selection, setup} from './helpers.ts';

interface Runtime {
  appendUsage: Mock<ExtensionAPI['appendUsage']>;
  sendMessage: Mock<ExtensionAPI['sendMessage']>;
  emit: (name: string, event?: object) => Promise<void>;
  execute: (name: string, args: object, signal?: AbortSignal) => Promise<string>;
}

const load = async (t: TestContext, ctx: ExtensionContext): Promise<Runtime> => {
  const on = t.mock.fn();
  const appendUsage = t.mock.fn<ExtensionAPI['appendUsage']>();
  const registerTool = t.mock.fn();
  const sendMessage = t.mock.fn<ExtensionAPI['sendMessage']>();

  const api = {
    on,
    appendUsage,
    registerTool,
    sendMessage,
    registerMessageRenderer: t.mock.fn(),
    getThinkingLevel: () => 'high',
    getActiveTools: () => ['read', 'sa_run', 'sa_send'],
  } as unknown as ExtensionAPI;

  await subagent(api);

  const emit = async (name: string, event = {}): Promise<void> => {
    await on.mock.calls.find(c => c.arguments[0] === name)?.arguments[1](event, ctx);
  };

  const tool = (name: string): (typeof registerTool.mock.calls)[number]['arguments'][number] =>
    registerTool.mock.calls.find(c => c.arguments[0].name === name)?.arguments[0];

  const execute = async (name: string, args: object, signal?: AbortSignal): Promise<string> => {
    const response = await tool(name).execute('call', args, signal, undefined, ctx);
    return response.content[0].text;
  };

  await emit('session_start');
  return {appendUsage, emit, execute, sendMessage};
};

for (const mode of ['text', 'json']) {
  test(
    `${mode}: a parent limited to read and sa_run receives a read-only child's result`,
    {timeout: 20_000},
    async t => {
      const {root} = await setup(t);
      const provider = await offline(root);

      await writeFile(
        path.join(root, 'ext-config.json'),
        JSON.stringify({'tool-subagent': {extensions: [provider]}}),
      );

      const session = await runPi(root, ['--mode', mode, '--tools', 'read,sa_run', 'delegate']);

      const result = session
        .getEntries()
        .find(entry => entry.type === 'custom_message' && entry.customType === MESSAGE);

      assert.ok(result?.type === 'custom_message');
      assert.match(String(result.content), /"tools":\["read"\]/u);
    },
  );
}

test('queued agents inherit the current model at launch', async t => {
  const {root, ctx} = await setup(t);

  const agents = new Agents(request => {
    request.progress.result = 'done';
    return Promise.resolve();
  });

  await endSession(root, agents, true);

  await writeFile(
    path.join(root, 'ext-config.json'),
    JSON.stringify({'tool-subagent': {maxConcurrent: 1}}),
  );

  const {emit, execute} = await load(t, ctx);

  assert.match(await execute('sa_status', {}), /No subagents/u);

  assert.match(
    await execute('sa_run', {task: 'a', name: 'review'}),
    /^SA:1 review · running · \d+s$/u,
  );

  Object.assign(ctx, {model: {provider: 'other', id: 'new'}});

  assert.match(await execute('sa_run', {task: 'b', name: 'test'}), /SA:2.*queued/u);
  assert.match(await execute('sa_status', {id: '2'}), /other\/new · high/u);
  assert.match(await execute('sa_status', {}), /SA:1.*\nSA:2/u);

  await emit('session_shutdown', {reason: 'quit'});
});

const previous = {
  type: 'custom_message',
  customType: MESSAGE,
  content: 'SA:1 previous · done · 1s\nusage\nanswer',
  details: {id: 'SA:1', summary: 'SA:1 previous · done · 1s', status: 'done'},
};

test('switching branches stops old work without delivering its result to the new branch', async t => {
  const {root, ctx} = await setup(t);
  const agents = new Agents(() => Promise.resolve());
  await endSession(root, agents, true);
  const {emit, execute, sendMessage} = await load(t, ctx);
  t.after(() => emit('session_shutdown', {reason: 'quit'}));
  await execute('sa_run', {task: 'old', name: 'old'});
  const old = agents.get('1');

  const other = {
    ...previous,
    content: previous.content.replace('SA:1', 'SA:2'),
    details: {...previous.details, id: 'SA:2', summary: 'SA:2 previous · done · 1s'},
  };

  Object.assign(ctx.sessionManager, {getBranch: () => [other], getEntries: () => [other]});

  await emit('session_tree', {oldLeafId: 'a', newLeafId: 'b'});
  await old.done;

  assert.equal(sendMessage.mock.callCount(), 0);
  assert.equal(old.status, 'stopped');
  await assert.rejects(execute('sa_status', {id: '1'}), /Unknown subagent/u);
  assert.match(await execute('sa_status', {id: '2'}), /previous.*\n.*\nanswer/u);
  assert.match(await execute('sa_run', {task: 'new', name: 'new'}), /^SA:3 new · running/u);
});

test('selecting the same leaf keeps active subagents', async t => {
  const {root, ctx} = await setup(t);
  await endSession(root, new Agents(() => Promise.resolve()), true);
  const {emit, execute} = await load(t, ctx);
  t.after(() => emit('session_shutdown', {reason: 'quit'}));
  await execute('sa_run', {task: 'review', name: 'review'});

  await emit('session_tree', {oldLeafId: 'a', newLeafId: 'a'});

  assert.match(await execute('sa_status', {id: '1'}), /SA:1 review · running/u);
});

test('a fork can read a result but cannot resume the original session', async t => {
  const {ctx} = await setup(t);
  Object.assign(ctx.sessionManager, {getBranch: () => [previous]});
  const {execute, emit} = await load(t, ctx);
  t.after(() => emit('session_shutdown', {reason: 'quit'}));

  await assert.rejects(execute('sa_send', {id: '1', message: 'more'}), /no longer available/u);

  assert.match(await execute('sa_status', {id: '1'}), /answer/u);
});

test('a fork containing a result without the original tool call reserves its ID', async t => {
  const {root, ctx} = await setup(t);
  Object.assign(ctx.sessionManager, {getBranch: () => [previous], getEntries: () => [previous]});
  await endSession(root, new Agents(() => Promise.resolve()), true);
  const {emit, execute} = await load(t, ctx);
  t.after(() => emit('session_shutdown', {reason: 'quit'}));

  const result = await execute('sa_run', {task: 'next', name: 'review'});

  assert.match(result, /^SA:2 /u);
  assert.match(await execute('sa_status', {id: '1'}), /previous/u);
});

test('a user stop notifies Pi but does not block sa_send', async t => {
  const {root, ctx} = await setup(t);

  const agents = new Agents(request => {
    request.progress.result = 'done';
    return Promise.resolve();
  });

  await endSession(root, agents, true);

  await writeFile(
    path.join(root, 'ext-config.json'),
    JSON.stringify({'tool-subagent': {maxConcurrent: 1}}),
  );

  const {emit, execute, sendMessage} = await load(t, ctx);

  assert.match(await execute('sa_run', {task: 'a', name: 'review'}), /SA:1.*running/u);
  assert.match(await execute('sa_run', {task: 'b', name: 'test'}), /SA:2.*queued/u);
  assert.match(await execute('sa_send', {id: '1', message: 'more'}), /Sent/u);

  agents.stop(agents.get('2'), true);

  const [message, options] = sendMessage.mock.calls[0]?.arguments ?? [];
  assert.equal(options?.triggerTurn, true);

  assert.match(
    String(message?.content),
    /Do not resume or restart this task unless the user explicitly asks/u,
  );

  assert.match(await execute('sa_send', {id: '2', message: 'more'}), /SA:2.*queued/u);

  assert.match(await execute('sa_kill', {id: '2'}), /stopped/u);

  await emit('agent_before_settle');

  assert.match(await execute('sa_status', {id: '1'}), /offline\/local · high/u);
  assert.equal(agents.get('1').status, 'done');

  await emit('agent_before_settle');
  await emit('session_shutdown', {reason: 'quit'});
});

test('sa_send can resume a user-stopped task after reload', async t => {
  const {root, ctx} = await setup(t);
  const agents = new Agents(() => Promise.resolve());
  const job = agents.create(ctx, 'Review', 'check', selection);
  agents.stop(job, true);
  await endSession(root, agents, true);

  const {execute, emit} = await load(t, ctx);
  t.after(() => emit('session_shutdown', {reason: 'quit'}));

  const result = await execute('sa_send', {id: job.id, message: 'resume'});

  assert.match(result, /SA:1 Review · running/u);
});

test('aborting sa_run leaves the queue empty', async t => {
  const {ctx, root} = await setup(t);
  const agents = new Agents(() => Promise.resolve());
  await endSession(root, agents, true);
  const {execute, emit} = await load(t, ctx);
  const cancelled = AbortSignal.abort();
  const task = {task: 'original', name: 'review'};

  await assert.rejects(execute('sa_run', task, cancelled), {name: 'AbortError'});
  assert.equal(agents.all.size, 0);

  await emit('session_shutdown', {reason: 'quit'});
});

test('aborting sa_send leaves the original prompt intact', async t => {
  const {ctx, root} = await setup(t);
  const agents = new Agents(() => Promise.resolve());
  await endSession(root, agents, true);
  const {execute, emit} = await load(t, ctx);
  const cancelled = AbortSignal.abort();
  const task = {task: 'original', name: 'review'};

  await execute('sa_run', task);

  await assert.rejects(execute('sa_send', {id: '1', message: 'more'}, cancelled), {
    name: 'AbortError',
  });

  assert.equal(agents.get('1').prompt, task.task);

  await emit('session_shutdown', {reason: 'quit'});
});

test('restored user stops survive truncation of the status list', async t => {
  const {ctx} = await setup(t);

  const history = Array.from({length: 110}, (_, i) => {
    const id = `SA:${i + 1}`;
    const status = i === 0 ? USER_STOP : 'done';
    const summary = `${id} ${'a'.repeat(500)} · ${status} · ${i === 0 ? '0s' : '5s'}`;

    return {
      type: 'custom_message',
      customType: MESSAGE,
      content: `${summary}\nusage\nanswer`,
      details: {id, summary, status},
    };
  });

  Object.assign(ctx.sessionManager, {getBranch: () => history});
  const {execute, emit} = await load(t, ctx);

  const list = await execute('sa_status', {});

  assert.match(list, /^\[Older agents omitted\]\n/u);
  assert.doesNotMatch(list, /SA:1 /u);
  assert.match(list, /SA:110 /u);
  assert.match(await execute('sa_status', {id: '1'}), /stopped by user · 0s/u);
  assert.match(await execute('sa_status', {id: '2'}), /done · 5s/u);

  await emit('session_shutdown', {reason: 'quit'});
});

test('loads only listed extensions on launch and resume', {timeout: 20_000}, async t => {
  const {root, ctx} = await setup(t);
  const provider = await offline(root);
  const folder = path.join(root, 'npm/node_modules/@example/marker');
  await mkdir(folder, {recursive: true});

  await writeFile(
    path.join(folder, 'package.json'),
    JSON.stringify({pi: {extensions: ['./marker.js']}}),
  );

  await writeFile(
    path.join(folder, 'marker.js'),
    `export default pi => { process.env.TEST_MARKER = 'listed' }`,
  );

  await writeFile(
    path.join(root, 'extensions', 'unlisted.js'),
    `export default pi => { process.env.TEST_UNLISTED = 'unexpected' }`,
  );

  await writeFile(
    path.join(root, 'ext-config.json'),
    JSON.stringify({'tool-subagent': {extensions: [provider, '@example/marker']}}),
  );

  const agents = new Agents();
  await endSession(root, agents, true);
  const {execute, emit} = await load(t, ctx);
  t.after(() => emit('session_shutdown', {reason: 'quit'}));

  await execute('sa_run', {name: 'Check', task: 'first'});
  const first = agents.get('1');
  await first.done;
  assert.equal(first.status, 'done', first.progress.error);
  const original = JSON.parse(first.progress.result);
  assert.equal(original.marker, 'listed');
  assert.equal(original.unlisted, undefined);

  await execute('sa_send', {id: '1', message: 'second'});
  const resumed = agents.get('1');
  await resumed.done;

  assert.equal(resumed.status, 'done', resumed.progress.error);
  const answer = JSON.parse(resumed.progress.result);
  assert.equal(answer.users.length, 2);
  assert.equal(answer.marker, 'listed');
  assert.equal(answer.unlisted, undefined);
});

test(
  'TUI installs and removes the widget and records child usage once',
  {timeout: 20_000},
  async t => {
    const {root, ctx} = await setup(t);
    const provider = await offline(root);

    await writeFile(
      path.join(root, 'ext-config.json'),
      JSON.stringify({'tool-subagent': {extensions: [provider]}}),
    );

    const setWidget = t.mock.fn();
    const agents = new Agents();
    await endSession(root, agents, true);
    Object.assign(ctx, {mode: 'tui', ui: {setWidget}});
    const {appendUsage, emit, execute} = await load(t, ctx);

    t.after(async () => {
      await emit('session_shutdown', {reason: 'quit'});
      assert.deepEqual(setWidget.mock.calls.at(-1)?.arguments, ['subagent-jobs', undefined]);
    });

    assert.equal(setWidget.mock.calls[0]?.arguments[0], 'subagent-jobs');
    assert.equal(typeof setWidget.mock.calls[0]?.arguments[1], 'function');
    await execute('sa_run', {name: 'Review', task: 'check'});
    await emit('agent_before_settle');
    const agent = agents.get('1');
    assert.equal(agent.status, 'running');
    await agent.done;
    assert.equal(agent.status, 'done', agent.progress.error);
    assert.equal(appendUsage.mock.callCount(), 1);
    const usage = appendUsage.mock.calls[0]?.arguments[0];
    assert.equal(usage?.note, 'SA:1 Review');
    assert.equal(usage?.usage.totalTokens, 7);
  },
);

test('limits sa_run arguments to name and task', async t => {
  await setup(t);
  const registerTool = t.mock.fn();

  const pi = {
    registerTool,
    on: t.mock.fn(),
    registerMessageRenderer: t.mock.fn(),
  } as unknown as ExtensionAPI;

  await subagent(pi);

  assert.equal(registerTool.mock.callCount(), 4);

  const schema = registerTool.mock.calls.find(c => c.arguments[0].name === 'sa_run')?.arguments[0]
    .parameters;

  assert.deepEqual(Object.keys(schema.properties).toSorted(), ['name', 'task']);
  assert.equal(schema.additionalProperties, false);
});

test('registers no tools in a child process', async t => {
  await setup(t);
  const registerTool = t.mock.fn();

  const pi = {
    registerTool,
    on: t.mock.fn(),
    registerMessageRenderer: t.mock.fn(),
  } as unknown as ExtensionAPI;

  process.env['PI_SUBAGENT_CHILD'] = '1';

  await subagent(pi);

  assert.equal(registerTool.mock.callCount(), 0);
});
