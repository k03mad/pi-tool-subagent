import assert from 'node:assert/strict';
import {test} from 'node:test';

import {message, render} from '../../app/ui/render.ts';
import {theme} from '../helpers.ts';

test('only the subagent ID is bold in a completion card', t => {
  t.mock.method(theme, 'bold', (value: string) => `[${value}]`);
  const msg = {details: {id: 'SA:12', status: 'done', summary: 'SA:12 Review changes · done'}};

  const card = message(msg as never, {expanded: false, outputPad: 1} as never, theme);

  assert.match(card?.render(80).join('') ?? '', /\[SA:12\] Review changes · done/u);
});

for (const status of ['done', 'failed', 'stopped']) {
  for (const expanded of [true, false]) {
    test(`renders a sanitized ${status} card in ${expanded ? 'expanded' : 'compact'} mode`, () => {
      const msg = {
        details: {id: 'SA:2', status, summary: `SA:2 check · ${status}`},
        content: 'header\nmodel · 7 tokens\nanswer\u0007',
      };

      const card = message(msg as never, {expanded, outputPad: 1} as never, theme);
      const text = card?.render(80).join('\n') ?? '';

      assert.match(text, /SA:2 check/u);
      assert.equal(text.includes('answer'), expanded);
      assert.equal(text.includes('\u0007'), false);
    });
  }
}

for (const {name, args, expanded, expected} of [
  {
    name: 'shows only the tool name in compact mode',
    args: {name: 'Check', task: 'details'},
    expanded: false,
    expected: ['SA · Check'],
  },
  {
    name: 'shows the task in expanded mode',
    args: {name: 'Check', task: 'details'},
    expanded: true,
    expected: ['SA · Check', 'details'],
  },
  {
    name: 'shows steering instructions in expanded mode',
    args: {id: 'SA:1', message: 'more'},
    expanded: true,
    expected: ['SA:1 · run', 'more'],
  },
]) {
  test(name, () => {
    const {renderCall} = render('run');

    const card = renderCall?.(args, theme, {expanded} as never);

    assert.deepEqual(
      card?.render(80).map(line => line.trimEnd()),
      expected,
    );
  });
}

for (const {name, expanded, isError, expected} of [
  {name: 'shows the brief in compact mode', expanded: false, isError: false, expected: 'short'},
  {name: 'shows the expanded result', expanded: true, isError: false, expected: 'long'},
  {name: 'shows the full error in compact mode', expanded: false, isError: true, expected: 'long'},
]) {
  test(name, () => {
    const {renderResult} = render('run');

    const card = renderResult?.(
      {details: {brief: 'short'}, content: [{type: 'text', text: 'long'}]},
      {expanded} as never,
      theme,
      {isError} as never,
    );

    assert.equal(card?.render(80).join('').trimEnd(), expected);
  });
}

test('a result without a brief falls back to compact text and skips image data', () => {
  const card = render('status').renderResult?.(
    {
      details: undefined,
      content: [
        {type: 'text', text: 'line 1\nline 2'},
        {type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png'},
      ],
    },
    {expanded: false} as never,
    theme,
    {isError: false} as never,
  );

  assert.equal(card?.render(80).join('').trimEnd(), 'line 1 line 2');
});
