import assert from 'node:assert/strict';
import {type Mock, test, type TestContext} from 'node:test';

import type {ExtensionContext, Theme} from '@earendil-works/pi-coding-agent';
import {type Component, type TUI, visibleWidth} from '@earendil-works/pi-tui';

import {type Agent, Agents, USER_STOP} from '../../app/lib/agents.ts';
import {installWidget} from '../../app/ui/widget.ts';
import {selection, setup, theme} from '../helpers.ts';

interface Widget {
  create: (name?: string) => Agent;
  show: (width?: number) => readonly string[];
  click: (y: number, x?: number) => unknown;
  scroll: (delta: number, y?: number) => unknown;
  invalidate: () => void;
  terminal: {rows: number};
  requestRender: Mock<() => void>;
  widget: ReturnType<typeof installWidget>;
}

const setupWidget = async (t: TestContext): Promise<Widget> => {
  const {ctx} = await setup(t);
  const agents = new Agents();
  t.after(() => agents.close());
  const create = (name = 'Review'): Agent => agents.create(ctx, name, 'task', selection);
  const requestRender = t.mock.fn<() => void>();
  const terminal = {rows: 18};
  const tui = {terminal, requestRender} as unknown as TUI;
  let panel: Component;

  const setWidget = (key: string, factory?: (tui: TUI, theme: Theme) => Component): void => {
    assert.equal(key, 'subagent-jobs');

    if (factory) {
      panel = factory(tui, theme);
    }
  };

  const widget = installWidget({ui: {setWidget}} as unknown as ExtensionContext, agents);
  t.after(widget.dispose);

  return {
    create,
    terminal,
    requestRender,
    widget,
    show: (width = 64) => panel.render(width),
    click: (y, x = 0) => panel.handleMouse?.({type: 'click', button: 'left', x, y} as never),
    scroll: (wheelDelta, y = 2) =>
      panel.handleMouse?.({type: 'wheel', x: 0, y, wheelDelta} as never),
    invalidate: () => panel.invalidate(),
  };
};

const openLog = async (t: TestContext): Promise<Widget & {agent: Agent}> => {
  const ui = await setupWidget(t);
  const agent = ui.create('Review 界🙂'.repeat(12));

  for (let i = 0; i < 10; i++) {
    agent.progress.record({text: `step ${i}`});
  }

  ui.show();
  ui.click(0);
  ui.show();

  return {...ui, agent};
};

test('renders no rows without active agents', async t => {
  const {show} = await setupWidget(t);

  assert.deepEqual(show(), []);
});

test('refreshes active jobs immediately and again after half a second', async t => {
  t.mock.timers.enable({apis: ['setInterval']});
  const {create, widget, requestRender} = await setupWidget(t);
  create();

  widget.redraw();
  assert.equal(requestRender.mock.callCount(), 1);

  t.mock.timers.tick(500);
  assert.equal(requestRender.mock.callCount(), 2);
});

test('previews the latest action in the collapsed row', async t => {
  const {create, show} = await setupWidget(t);
  const agent = create('Review 界🙂'.repeat(12));
  agent.progress.record({text: 'first'});
  agent.progress.record({text: 'latest'});

  assert.match(show().join(''), /latest/u);
});

test('clicking an agent reveals the stop control, model and log', async t => {
  const {create, show, click} = await setupWidget(t);
  create().progress.record({text: 'step 9'});
  show();

  click(0);

  assert.match(show().join(''), /\[stop\].*offline\/local.*step 9/u);
});

for (const count of [0, 1]) {
  test(`lets the chat scroll when the entire log fits (rows: ${count})`, async t => {
    const {create, show, click, scroll} = await setupWidget(t);
    const agent = create();

    for (let i = 0; i < count; i++) {
      agent.progress.record({text: 'first'});
    }

    show();
    click(0);
    show();

    assert.equal(scroll(-1, count + 1), undefined);
  });
}

test('truncates expanded output with a single dim ellipsis', async t => {
  t.mock.method(theme, 'fg', (color: string, value: string) =>
    color === 'dim' ? `\u001B[90m${value}\u001B[39m` : value,
  );

  const {agent, show} = await openLog(t);
  agent.progress.record({text: 'long output '.repeat(8)});

  const line = show(32).at(-1) ?? '';

  assert.equal(visibleWidth(line), 32);
  assert.ok(line.includes('\u001B[90m…\u001B[39m'), line);
});

test('resumes following live output after scrolling back to the bottom', async t => {
  const {agent, show, scroll} = await openLog(t);

  scroll(-2);
  assert.doesNotMatch(show().join(''), /step 9/u);

  scroll(3);
  agent.progress.partial = 'writing';

  assert.match(show().join(''), /writing/u);
});

test('keeps the scroll position until a resize reveals the end, then follows new output', async t => {
  const {agent, terminal, show, scroll} = await openLog(t);
  agent.progress.partial = 'writing';
  show();
  scroll(-2);

  terminal.rows = 21;
  assert.doesNotMatch(show().join(''), /writing/u);

  terminal.rows = 24;
  assert.match(show().join(''), /writing/u);

  agent.progress.partial = '';
  agent.progress.record({text: 'written'});
  agent.progress.record({text: 'next step'});
  terminal.rows = 18;

  assert.match(show().join(''), /next step/u);
});

for (const width of [1, 5, 14, 33, 75]) {
  test(`fits an expanded agent with a wide name at width ${width}`, async t => {
    const {show} = await openLog(t);

    const lines = show(width);
    const overflow = lines.filter(line => visibleWidth(line) > width);

    assert.notEqual(lines.length, 0);
    assert.deepEqual(overflow, []);
  });
}

test('ignores clicks outside the widget', async t => {
  const {click} = await openLog(t);

  assert.equal(click(90), undefined);
});

test('clicking stop cancels the selected agent and hides its log', async t => {
  const {agent, click, show} = await openLog(t);

  click(0, 62);

  assert.equal(agent.status, USER_STOP);
  assert.deepEqual(show(), []);
});

test('summarizes queued agents in a collapsed group', async t => {
  const {create, show} = await setupWidget(t);
  Array.from({length: 4}, () => create());

  assert.match(show().join(''), /4 agents.*4 queued/u);
});

test('omits the queued count when all agents are running', async t => {
  const {create, show, click} = await setupWidget(t);
  const jobs = Array.from({length: 4}, () => create());

  for (const agent of jobs) {
    agent.status = 'running';
  }

  show();
  click(0);

  const group = show().join('');

  assert.match(group, /4 agents/u);
  assert.doesNotMatch(group, /queued/u);
});

test('clicking the group header expands and collapses its agents', async t => {
  const {create, show, click} = await setupWidget(t);
  Array.from({length: 4}, () => create());
  show();

  click(0);
  assert.equal(show().length, 5);

  click(0);
  assert.equal(show().length, 1);
});

test('clicking an agent twice in an expanded group closes its details', async t => {
  const {create, show, click} = await setupWidget(t);
  Array.from({length: 4}, () => create());
  show();
  click(0);
  show();

  click(1);
  assert.match(show().join(''), /\[stop\]/u);

  click(1);
  assert.doesNotMatch(show().join(''), /\[stop\]/u);
});

test('invalidating the widget clears stale click targets', async t => {
  const {create, show, click, invalidate} = await setupWidget(t);
  create();
  show();

  invalidate();

  assert.equal(click(0), undefined);
});

test('disposing the widget removes it from the UI', t => {
  const setWidget = t.mock.fn();
  const widget = installWidget({ui: {setWidget}} as unknown as ExtensionContext, new Agents());

  widget.dispose();

  assert.deepEqual(setWidget.mock.calls.at(-1)?.arguments, ['subagent-jobs', undefined]);
});
