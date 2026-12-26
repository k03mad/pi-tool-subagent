import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {JsonAgentSessionEvent} from '@earendil-works/pi-coding-agent';

import {brief, lineText, Progress} from '../../app/lib/progress.ts';

test('shows text deltas without private thinking', t => {
  const progress = new Progress();
  const account = t.mock.fn();
  const emit = (event: unknown): void => progress.event(event as JsonAgentSessionEvent, account);
  emit({type: 'message_update', assistantMessageEvent: {type: 'thinking_delta', delta: 'private'}});

  emit({type: 'message_update', assistantMessageEvent: {type: 'text_delta', delta: 'visible'}});

  assert.equal(progress.partial, 'visible');
});

test('replaces a failed partial answer on successful retry', t => {
  const progress = new Progress();
  const account = t.mock.fn();
  const emit = (event: unknown): void => progress.event(event as JsonAgentSessionEvent, account);

  const assistant = (stopReason: string): void =>
    emit({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason,
        content: [
          {type: 'thinking', thinking: 'private'},
          {type: 'text', text: 'line 1\n\nline 2'},
        ],
        usage: {totalTokens: 7},
      },
    });

  emit({type: 'message_update', assistantMessageEvent: {type: 'text_delta', delta: 'visible'}});

  assistant('error');

  assert.match(progress.error ?? '', /error/u);

  assistant('stop');

  assert.equal(progress.error, undefined);
  assert.equal(progress.tokens, 14);
  assert.equal(progress.partial, '');
  assert.equal(progress.result, 'line 1\n\nline 2');
});

test('keeps tool outcomes in call order through retries and compaction', t => {
  const progress = new Progress();
  const account = t.mock.fn();
  const emit = (event: unknown): void => progress.event(event as JsonAgentSessionEvent, account);

  const assistant = (stopReason: string): void =>
    emit({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason,
        content: [
          {type: 'thinking', thinking: 'private'},
          {type: 'text', text: 'line 1\n\nline 2'},
        ],
        usage: {totalTokens: 7},
      },
    });

  assistant('stop');
  emit({type: 'tool_execution_start', toolCallId: 'a', toolName: 'read', args: {path: 'x'}});
  emit({type: 'tool_execution_start', toolCallId: 'b', toolName: 'bash', args: {command: 'ls'}});
  emit({type: 'tool_execution_end', toolCallId: 'b', isError: true});
  emit({type: 'tool_execution_end', toolCallId: 'a'});
  emit({type: 'tool_execution_end', toolCallId: 'unknown'});
  emit({type: 'auto_retry_start', attempt: 1, maxAttempts: 2});

  emit({type: 'compaction_start'});

  assert.deepEqual(
    progress.lines.slice(-5).map(line => lineText(line)),
    ['line 2', '✓ read x', '✗ bash ls', '↻ retry 1/2', '… compacting context'],
  );
});

for (const [label, event] of [
  ['automatic compaction', {type: 'compaction_end', result: {usage: {totalTokens: 11}}}],
  [
    'extension compaction',
    {type: 'entry_appended', entry: {type: 'compaction', usage: {totalTokens: 11}}},
  ],
  [
    'branch summary',
    {type: 'entry_appended', entry: {type: 'branch_summary', usage: {totalTokens: 11}}},
  ],
] as const) {
  test(`charges ${label} to the parent`, t => {
    const progress = new Progress();
    const account = t.mock.fn();

    progress.event(event as JsonAgentSessionEvent, account);

    assert.equal(progress.tokens, 11);
    assert.equal(account.mock.callCount(), 1);
    assert.deepEqual(account.mock.calls[0]?.arguments[0], {totalTokens: 11});
  });
}

for (const [label, event] of [
  ['aborted compaction', {type: 'compaction_end', aborted: true}],
  ['summary without usage', {type: 'entry_appended', entry: {type: 'branch_summary'}}],
  ['unmetered tool', {type: 'message_end', message: {role: 'toolResult'}}],
] as const) {
  test(`skips usage for ${label}`, t => {
    const progress = new Progress();
    const account = t.mock.fn();

    progress.event(event as JsonAgentSessionEvent, account);

    assert.equal(progress.tokens, 0);
    assert.equal(account.mock.callCount(), 0);
  });
}

test('sanitizes terminal controls in a brief', () => {
  assert.equal(brief('\u001B[31mfoo\n  bar\u0007'), 'foo bar');
});

test('caps the transcript at 500 lines', t => {
  const progress = new Progress();
  const account = t.mock.fn();
  const emit = (event: unknown): void => progress.event(event as JsonAgentSessionEvent, account);

  for (let i = 0; i < 510; i++) {
    emit({type: 'tool_execution_start', args: {}, toolName: 'unknown'});
  }

  assert.equal(progress.lines.length, 500);
});
