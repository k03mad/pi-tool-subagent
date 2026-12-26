import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {test, type TestContext} from 'node:test';

import {Agents, USER_STOP} from '../../app/lib/agents.ts';
import {offline, selection, setup} from '../helpers.ts';

const setupRpc = async (
  t: TestContext,
): Promise<Awaited<ReturnType<typeof setup>> & {agents: Agents}> => {
  const fixture = await setup(t);
  fixture.host.extensions = [await offline(fixture.root)];
  const agents = new Agents();
  t.after(() => agents.close());
  return {...fixture, agents};
};

const options = {timeout: 20_000};

test(
  'real RPC: isolates the child session and disables nesting even when explicitly loaded',
  options,
  async t => {
    const {agents, ctx, host} = await setupRpc(t);
    host.extensions.push(path.resolve(import.meta.dirname, '../../app/index.ts'));
    agents.attach(host);

    const agent = agents.create(
      {...ctx, isProjectTrusted: () => true},
      'Review',
      'check',
      selection,
    );

    await agent.done;

    assert.equal(agent.status, 'done', agent.progress.error);
    const answer = JSON.parse(agent.progress.result);
    assert.equal(answer.tools.includes('sa_run'), false);
    assert.equal(answer.users.length, 1);
    assert.equal(answer.temp, process.env['PI_SESSION_TEMP']);
    assert.equal(agent.saved, true);
    assert.match(await readFile(agent.file, 'utf8'), /Task: check/u);
  },
);

test('real RPC: resume respects newly restricted tools', options, async t => {
  const {agents, ctx, host} = await setupRpc(t);
  let tools = ['read', 'write'];
  agents.attach({...host, tools: () => tools});
  const first = agents.create(ctx, 'Review', 'check', selection);
  await first.done;
  assert.deepEqual(JSON.parse(first.progress.result).tools, ['read', 'write']);

  tools = ['read'];
  await agents.send(first, 'review only');
  const resumed = agents.get('1');
  await resumed.done;

  assert.equal(resumed.status, 'done', resumed.progress.error);
  assert.deepEqual(JSON.parse(resumed.progress.result).tools, ['read']);
});

test('real RPC: an empty parent tool list does not enable default tools', options, async t => {
  const {agents, ctx, host} = await setupRpc(t);
  agents.attach({...host, tools: () => []});

  const agent = agents.create(ctx, 'Review', 'check', selection);
  await agent.done;

  assert.equal(agent.status, 'done', agent.progress.error);
  assert.deepEqual(JSON.parse(agent.progress.result).tools, []);
});

test(
  'real RPC: charges assistant, tool and extension usage once across resume',
  options,
  async t => {
    const {agents, ctx, host} = await setupRpc(t);
    const account = t.mock.fn<typeof host.account>();
    agents.attach({...host, account, tools: () => ['meter']});
    const first = agents.create(ctx, 'Meter', 'meter', selection);
    await first.done;

    await agents.send(first, 'more');
    const resumed = agents.get('1');
    await resumed.done;

    assert.equal(first.status, 'done', first.progress.error);
    assert.equal(first.progress.tokens, 28);
    assert.equal(resumed.progress.tokens, 7);
    const charges = account.mock.calls.map(call => call.arguments[0]);
    assert.equal(charges[0]?.provider, 'other');
    assert.equal(charges[0]?.model, 'extra');

    assert.deepEqual(
      charges.map(charge => charge.usage.totalTokens),
      [7, 7, 7, 7, 7],
    );
  },
);

test('real RPC: cancels interactive dialogs', options, async t => {
  const {agents, ctx, host} = await setupRpc(t);
  agents.attach(host);

  const agent = agents.create(ctx, 'Review', 'confirm', selection);
  await agent.done;

  assert.equal(agent.status, 'done', agent.progress.error);
  assert.ok(agent.progress.lines.some(line => line.text.includes('Cancelled interactive confirm')));
});

test('real RPC: resumes the same history and accounts for both runs', options, async t => {
  const {agents, ctx, host} = await setupRpc(t);
  const account = t.mock.fn();
  agents.attach({...host, account});
  const first = agents.create(ctx, 'Short task', 'original', selection);
  await first.done;

  await agents.send(first, 'more');
  const second = agents.get('SA:1');
  await second.done;

  assert.equal(first.status, 'done', first.progress.error);
  assert.equal(first.progress.tokens, 7);
  assert.equal(second.status, 'done', second.progress.error);
  assert.equal(second.file, first.file);
  assert.equal(JSON.parse(second.progress.result).users.length, 2);
  assert.equal(account.mock.callCount(), 2);
  assert.equal(account.mock.calls[0]?.arguments[0].note, 'SA:1 Short task');
});

test('real RPC: steering at the end of a response is not lost', options, async t => {
  const {agents, ctx, host} = await setupRpc(t);
  let steer: Promise<string> | undefined;

  agents.attach({
    ...host,
    account: () => {
      steer ??= agents.send(agents.get('1'), 'steered');
    },
  });

  const first = agents.create(ctx, 'First', 'original', selection);
  await first.done;
  await steer;

  assert.equal(first.status, 'done', first.progress.error);
  assert.match(first.progress.result, /steered/u);
  assert.equal(first.progress.tokens, 14);
});

test('real RPC: a user stop retains charged tokens but discards the response', options, async t => {
  const {agents, ctx, host} = await setupRpc(t);
  agents.attach({...host, account: () => agents.stop(agents.get('1'), true)});

  const agent = agents.create(ctx, 'Stop', 'check', selection);
  await agent.done;

  assert.equal(agent.status, USER_STOP);
  assert.equal(agent.progress.tokens, 7);
  assert.equal(agent.progress.result, '');
});

test(
  'real RPC: an extension consuming a steering message fails both the send and the run',
  options,
  async t => {
    const {agents, ctx, host} = await setupRpc(t);
    let rejected: Promise<void> | undefined;

    agents.attach({
      ...host,
      account: () => {
        rejected ??= assert.rejects(agents.send(agents.get('1'), 'handled'), /consumed/u);
      },
    });

    const agent = agents.create(ctx, 'Review', 'original', selection);
    await agent.done;

    assert.ok(rejected);
    await rejected;
    assert.equal(agent.status, 'failed');
    assert.match(agent.progress.error ?? '', /consumed/u);
  },
);

test('real RPC: rejects a fuzzy model match', options, async t => {
  const {agents, ctx, host} = await setupRpc(t);
  agents.attach(host);

  const mismatch = agents.create(ctx, 'Mismatch', 'check', {...selection, model: 'offline/loc'});
  await mismatch.done;

  assert.equal(mismatch.status, 'failed');
  assert.equal(mismatch.progress.tokens, 0);
  assert.match(mismatch.progress.error ?? '', /Could not select offline\/loc/u);
});

test('real RPC: reports a truncated answer as a failure', options, async t => {
  const {agents, ctx, host} = await setupRpc(t);
  agents.attach(host);

  const truncated = agents.create(ctx, 'Incomplete', 'truncate', selection);
  await truncated.done;

  assert.equal(truncated.status, 'failed');
  assert.equal(truncated.progress.error, 'Response ended: length');
});

for (const [prompt, expected] of [
  ['handled', /consumed/u],
  ['exit', /exit/iu],
] as const) {
  test(`real RPC: reports ${prompt} instead of hanging`, options, async t => {
    const {agents, ctx, host} = await setupRpc(t);
    agents.attach(host);

    const agent = agents.create(ctx, 'Review', prompt, selection);
    await agent.done;

    assert.match(agent.progress.error ?? '', expected);
  });
}
