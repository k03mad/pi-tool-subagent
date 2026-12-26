import assert from 'node:assert/strict';
import {readFile, stat, unlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';

import {Agents, elapsed, output, report, USER_STOP} from '../../app/lib/agents.ts';
import {selection, setup} from '../helpers.ts';

test('resumes stopped work behind earlier queued agents', async t => {
  const {host, ctx} = await setup(t);
  const started: string[] = [];
  const ready = Promise.withResolvers<boolean>();

  const agents = new Agents(async request => {
    started.push(request.prompt);

    if (request.prompt === 'first') {
      request.send = (text): Promise<void> => {
        started.push(text);
        return Promise.resolve();
      };

      ready.resolve(true);
      await new Promise(resolve => request.controller.signal.addEventListener('abort', resolve));
    }

    request.progress.result = 'done';
  });

  t.after(() => agents.close());
  const notify = t.mock.fn();
  agents.attach({...host, notify});
  const first = agents.create(ctx, 'First', 'first', selection);
  const second = agents.create(ctx, 'Second', 'second', selection);

  const third = agents.create(ctx, 'Third', 'third', selection);

  assert.equal(agents.get('#2'), second);
  assert.equal(agents.get('sa1'), first);
  assert.throws(() => agents.get('BG:1'), /Unknown/u);
  assert.equal(second.status, 'queued');

  agents.stop(third, true);

  assert.equal(third.status, USER_STOP);
  assert.match(output(third), /explicitly/u);
  assert.match(await agents.send(third, 'resume'), /queued/u);

  await agents.send(second, 'extra');

  await ready.promise;

  assert.match(await agents.send(first, 'steer'), /Sent/u);

  agents.stop(first, true);
  agents.stop(first);
  await first.done;
  await second.done;

  await agents.get('3').done;

  assert.equal(first.status, USER_STOP);
  assert.equal(second.status, 'done');
  assert.deepEqual(started, ['first', 'steer', 'second\n\nextra', 'third\n\nresume']);
  assert.equal(notify.mock.callCount(), 4);
});

for (const [ms, expected] of [
  [60_000, '1m'],
  [63_000, '1m3s'],
] as const) {
  test(`formats ${ms} ms as ${expected}`, async t => {
    const {ctx} = await setup(t);
    const agents = new Agents();
    t.after(() => agents.close());
    const agent = agents.create(ctx, 'First', 'first', selection);
    agent.started = 0;
    agent.ended = ms;

    assert.equal(elapsed(agent), expected);
  });
}

test('clips the final result in a report', async t => {
  const {ctx} = await setup(t);
  const agents = new Agents();
  t.after(() => agents.close());
  const first = agents.create(ctx, 'First', 'first', selection);
  first.status = 'done';
  first.progress.result = 'a'.repeat(65_000);

  assert.match(report(first), /Truncated; full session/u);
});

test('live status shows the last 20 actions and the current partial answer', async t => {
  const {ctx} = await setup(t);
  const agents = new Agents();
  t.after(() => agents.close());
  const agent = agents.create(ctx, 'Review', 'check', selection);

  for (let i = 0; i <= 20; i++) {
    agent.progress.record({text: `read file-${i}`, mark: '✓'});
  }

  agent.progress.partial = 'writing\n  summary';

  const lines = output(agent).split('\n');

  assert.equal(lines.length, 21);
  assert.equal(lines[0], '✓ read file-1');
  assert.deepEqual(lines.slice(-2), ['✓ read file-20', 'writing summary']);
});

test('a message during shutdown resumes the saved session only after the previous run finishes', async t => {
  const {ctx, host} = await setup(t);
  const closing = Promise.withResolvers<boolean>();
  const release = Promise.withResolvers<boolean>();
  const prompts: string[] = [];

  const agents = new Agents(async request => {
    prompts.push(request.prompt);
    request.progress.result = 'done';

    if (request.prompt === 'first') {
      request.closing = true;
      closing.resolve(true);
      await release.promise;
      await writeFile(request.file, 'saved');
    }
  });

  t.after(() => {
    release.resolve(true);
    return agents.close();
  });

  agents.attach({...host, maxConcurrent: 2});
  const first = agents.create(ctx, 'Review', 'first', selection);
  await closing.promise;

  const sent = agents.send(first, 'follow-up');

  assert.equal(agents.get('1'), first);

  release.resolve(true);
  await sent;
  const next = agents.get('1');

  await next.done;

  assert.equal(next.file, first.file);
  assert.equal(next.status, 'done');
  assert.deepEqual(prompts, ['first', 'follow-up']);
});

test('leaves transcripts in a private system temp directory on shutdown', async t => {
  const {root, ctx, host} = await setup(t);

  const agents = new Agents(async request => {
    await writeFile(request.file, 'saved');
    request.progress.result = 'done';
  });

  t.after(() => agents.close());
  agents.attach(host);
  const agent = agents.create(ctx, 'Review', 'check', selection);
  await agent.done;
  const directory = path.dirname(agent.file);

  await agents.close();

  const {mode} = await stat(directory);
  assert.equal(path.dirname(directory), root);
  assert.equal(mode.toString(8).slice(-3), '700');
  assert.equal(await readFile(agent.file, 'utf8'), 'saved');
});

test('failed and empty runs release their slots', async t => {
  const {ctx, host} = await setup(t);

  const agents = new Agents(async request => {
    if (request.name === 'fail') {
      throw new Error('test failure');
    }

    await writeFile(request.file, 'saved');
  });

  t.after(() => agents.close());
  agents.attach(host);
  const first = agents.create(ctx, 'fail', 'a', selection);
  const second = agents.create(ctx, 'empty', 'b', selection);

  await first.done;
  await second.done;

  assert.match(report(first), /test failure/u);
  assert.match(output(second), /No assistant response/u);
});

test('fails rather than starting fresh when a saved session disappears', async t => {
  const {ctx, host} = await setup(t);
  const agents = new Agents(request => writeFile(request.file, 'saved'));
  t.after(() => agents.close());
  agents.attach(host);
  const agent = agents.create(ctx, 'Review', 'check', selection);
  await agent.done;
  await unlink(agent.file);

  await agents.send(agent, 'resume');
  const resumed = agents.get(agent.id);
  await resumed.done;

  assert.match(report(resumed), /ENOENT/u);
});

test('shutdown suppresses notifications and never starts queued work', async t => {
  const {ctx, host} = await setup(t);
  const execute = t.mock.fn((): Promise<void> => Promise.resolve());
  const agents = new Agents(execute);
  const notify = t.mock.fn();
  agents.attach({...host, notify});
  agents.create(ctx, 'first', 'a', selection);
  agents.create(ctx, 'second', 'b', selection);

  await agents.close();

  assert.equal(execute.mock.callCount(), 0);
  assert.equal(notify.mock.callCount(), 0);
  assert.equal(agents.get('2').status, 'stopped');
});
