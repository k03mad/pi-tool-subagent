import type {ExtensionContext} from '@earendil-works/pi-coding-agent';
import {
  type Component,
  truncateToWidth,
  type TuiMouseEventResult,
  visibleWidth,
} from '@earendil-works/pi-tui';

import {active, type Agent, type Agents, elapsed, info} from '../lib/agents.ts';
import {brief, lineText} from '../lib/progress.ts';

import {detail, title} from './render.ts';

const STOP = '[stop]';
const MAX_VISIBLE = 3;
type Target = {agent: Agent; stop: number} | 'header' | 'log';

export const installWidget = (
  ctx: ExtensionContext,
  agents: Agents,
): {redraw: () => void; dispose: () => void} => {
  const key = 'subagent-jobs';
  let refresh: (() => void) | undefined;
  let timer: NodeJS.Timeout | undefined;

  ctx.ui.setWidget(key, (tui, theme): Component => {
    refresh = (): void => tui.requestRender();
    let targets: Target[] = [];
    let expanded = false;
    let view: Agent | undefined;
    let top = Infinity;
    let bottom = 0;

    const followIfAtEnd = (): void => {
      if (top >= bottom) {
        top = Infinity;
      }
    };

    return {
      invalidate(): void {
        targets = [];
      },
      handleMouse(event): TuiMouseEventResult | undefined {
        const target = targets[event.y];

        if (target === 'log' && bottom > 0 && event.type === 'wheel' && event.wheelDelta) {
          top = Math.max(0, Math.min(top, bottom) + event.wheelDelta);
          followIfAtEnd();
        } else if (
          target &&
          target !== 'log' &&
          event.type === 'click' &&
          event.button === 'left'
        ) {
          if (target === 'header') {
            expanded = !expanded;
            view = undefined;
          } else if (active(target.agent)) {
            const {agent, stop} = target;

            if (event.x >= stop && event.x < stop + STOP.length && (event.clickCount ?? 1) === 1) {
              agents.stop(agent, true);
            } else {
              view = view === agent ? undefined : agent;
              top = Infinity;
            }
          }
        } else {
          return;
        }

        tui.requestRender();
        return {handled: true};
      },
      render(width): string[] {
        targets = [];
        const jobs = [...agents.all.values()].filter(agent => active(agent));

        if (view && !active(view)) {
          view = undefined;
        }

        const lines: string[] = [];
        const ellipsis = theme.fg('dim', '…');
        const fit = (text: string): string => truncateToWidth(text, width, ellipsis);

        if (jobs.length > MAX_VISIBLE) {
          expanded ||= Boolean(view);
          const queued = jobs.filter(job => job.status === 'queued').length;
          const counts = queued ? ` · ${jobs.length - queued} running · ${queued} queued` : '';

          const header =
            theme.fg('accent', expanded ? '▼ ' : '▶ ') +
            title(theme, 'SA') +
            detail(theme, `${jobs.length} agents${counts}`);

          targets.push('header');
          lines.push(fit(header));

          if (!expanded) {
            return lines;
          }
        } else {
          expanded = false;
        }

        // keep the expanded widget within a third of the terminal when possible
        const height = Math.max(
          1,
          Math.floor(tui.terminal.rows / 3) - jobs.length - lines.length - 1,
        );

        const indent = expanded ? '  ' : '';

        for (const agent of jobs) {
          const open = view === agent;

          const prefix =
            indent + theme.fg('accent', open ? '▼ ' : '▶ ') + title(theme, `${agent.id} `);

          const status = agent.status === 'queued' ? 'queued' : elapsed(agent);
          const time = detail(theme, status);
          const {partial, lines: log} = agent.progress;
          const last = log.at(-1);
          const preview = brief(partial) || last?.text;

          const stop =
            open && !agent.controller.signal.aborted && width > visibleWidth(prefix) + STOP.length
              ? width - STOP.length
              : Infinity;

          const available = Math.max(0, Math.min(width, stop - 1) - visibleWidth(prefix + time));
          const tail = !open && preview && available >= 8 ? ` · ${preview}` : '';
          const reserved = Math.min(visibleWidth(tail), Math.floor(available / 2));
          const name = truncateToWidth(agent.name, available - reserved, ellipsis);
          let header = prefix + theme.fg('toolTitle', name) + time + theme.fg('dim', tail);

          if (Number.isFinite(stop)) {
            header = truncateToWidth(header, stop, ellipsis, true) + theme.fg('error', STOP);
          }

          lines.push(fit(header));
          targets.push({agent, stop});

          if (open) {
            lines.push(fit(`${indent}  ${theme.fg('muted', info(agent))}`));
            targets.push('log');
            const rows = partial ? [...log, {text: brief(partial)}] : log;
            bottom = Math.max(0, rows.length - height);
            followIfAtEnd();
            const start = Math.min(top, bottom);

            for (const row of rows.slice(start, start + height)) {
              lines.push(fit(`${indent}  ${theme.fg('toolOutput', lineText(row))}`));
              targets.push('log');
            }
          }
        }

        return lines;
      },
    };
  });

  return {
    redraw(): void {
      if ([...agents.all.values()].some(agent => active(agent))) {
        timer ??= setInterval(() => refresh?.(), 500);
      } else {
        clearInterval(timer);
        timer = undefined;
      }

      refresh?.();
    },
    dispose(): void {
      clearInterval(timer);
      refresh = undefined;
      ctx.ui.setWidget(key, undefined);
    },
  };
};
