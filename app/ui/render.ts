import type {MessageRenderer, Theme, ToolRenderers} from '@earendil-works/pi-coding-agent';
import {Box, Text} from '@earendil-works/pi-tui';

import {brief, clean} from '../lib/progress.ts';

export const title = (theme: Theme, value: string): string =>
  theme.fg('toolTitle', theme.bold(value));

export const detail = (theme: Theme, value: string): string => theme.fg('muted', ` · ${value}`);

const plain = (value: string): string =>
  value
    .split('\n')
    .map(line => clean(line))
    .join('\n');

export const message: MessageRenderer = (msg, {expanded, outputPad}, theme) => {
  const {id, status, summary} = msg.details as {id: string; status: string; summary: string};
  const neutral = status === 'done' ? 'toolSuccessBg' : 'customMessageBg';
  const color = status === 'failed' ? 'toolErrorBg' : neutral;
  const box = new Box(outputPad, 1, line => theme.bg(color, line));
  const [name = '', ...parts] = clean(summary.slice(id.length)).split(' · ');

  const header =
    title(theme, clean(id)) + theme.fg('toolTitle', name) + detail(theme, parts.join(' · '));

  box.addChild(new Text(header, 0, 0));

  if (expanded) {
    const body = String(msg.content).split('\n').slice(1).join('\n');
    box.addChild(new Text(theme.fg('toolOutput', plain(body)), 0, 0));
  }

  return box;
};

export const render = (action: string): ToolRenderers => ({
  renderCall(input, theme, context): Text {
    const args = input as {name?: string; id?: string; task?: string; message?: string};
    let header = title(theme, brief(args.id ?? 'SA')) + detail(theme, brief(args.name ?? action));
    const body = args.task ?? args.message;

    if (context.expanded && body) {
      header += theme.fg('muted', `\n${plain(body)}`);
    }

    return new Text(header, 0, 0);
  },
  renderResult(result, {expanded}, theme, context): Text {
    const text = result.content.map(part => (part.type === 'text' ? part.text : '')).join('\n');
    const body = expanded || context.isError ? plain(text) : brief(result.details?.brief ?? text);
    return new Text(theme.fg('toolOutput', body), 0, 0);
  },
});
