import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';

import {Agents} from '../app/lib/agents.ts';
import {inherit} from '../app/lib/config.ts';
import {installWidget} from '../app/ui/widget.ts';

export default (pi: ExtensionAPI): void => {
  pi.on('session_start', (_, ctx) => {
    const agents = new Agents();
    const selection = inherit(ctx, pi.getThinkingLevel());
    const review = agents.create(ctx, 'Review session expiry', 'Review', selection);
    const tests = agents.create(ctx, 'Check test coverage', 'Tests', selection);
    review.status = 'running';
    tests.status = 'running';
    review.started -= 42_000;
    tests.started -= 39_000;
    review.progress.tokens = 12_480;

    review.progress.lines = [
      {text: 'bash git diff -- src/auth', mark: '✓'},
      {text: 'read src/auth/session.ts', mark: '✓'},
      {text: 'The refresh path also updates the expiry. I’ll check how it handles clock skew.'},
      {text: 'read src/auth/refresh.ts', mark: '●'},
    ];

    tests.progress.lines = [{text: 'read tests/auth/expiry.test.ts', mark: '●'}];

    installWidget(
      {
        ...ctx,
        ui: {
          ...ctx.ui,
          setWidget(key, factory): void {
            if (typeof factory !== 'function') {
              return;
            }

            ctx.ui.setWidget(key, (tui, theme) => {
              const panel = factory(tui, theme);
              panel.render(tui.terminal.columns);

              panel.handleMouse?.({
                type: 'click',
                button: 'left',
                x: 0,
                y: 0,
                screenX: 0,
                screenY: 0,
                shift: false,
                alt: false,
                ctrl: false,
                width: tui.terminal.columns,
                height: 2,
              });

              return panel;
            });
          },
        },
      },
      agents,
    );
  });
};
