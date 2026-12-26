import {
  type AgentToolResult,
  type ExtensionAPI,
  truncateTail,
} from '@earendil-works/pi-coding-agent';
import {Type} from 'typebox';

import {
  active,
  type Agents,
  type Host,
  MESSAGE,
  normalizeId,
  report,
  summary,
} from './lib/agents.ts';
import {inherit, settings} from './lib/config.ts';
import {endSession, notify, startSession} from './lib/session.ts';
import {message, render} from './ui/render.ts';
import {installWidget} from './ui/widget.ts';

const id = Type.String({description: 'Subagent ID, e.g. SA:1'});
const text = Type.String({pattern: String.raw`\S`});

const result = (
  value: string,
  brief = value,
  agentId?: string,
): Promise<AgentToolResult<{brief: string; id?: string}>> =>
  Promise.resolve({
    content: [{type: 'text', text: value}],
    details: {brief, ...(agentId && {id: agentId})},
  });

export default async function toolSubagent(pi: ExtensionAPI): Promise<void> {
  if (process.env['PI_SUBAGENT_CHILD']) {
    return;
  }

  const config = await settings();
  let agents: Agents;
  let widget: ReturnType<typeof installWidget> | undefined;
  let offSettle: (() => void) | undefined;

  const host: Host = {
    ...config,
    tools: () => pi.getActiveTools(),
    redraw: () => widget?.redraw(),
    account: usage => pi.appendUsage(usage),
    notify: agent => notify(pi, agent),
  };

  pi.registerMessageRenderer(MESSAGE, message);

  pi.on('session_start', (_, ctx) => {
    agents = startSession(ctx.sessionManager.getSessionId());
    agents.restore(ctx);
    widget = ctx.mode === 'tui' ? installWidget(ctx, agents) : undefined;

    if (ctx.mode === 'print' || ctx.mode === 'json') {
      offSettle = pi.on('agent_before_settle', async () => {
        const runs = [...agents.all.values()].filter(agent => agent.status === 'running');

        if (runs.length > 0) {
          await Promise.race(runs.map(agent => agent.done));
        }
      });
    }

    agents.attach(host);
  });

  pi.on('session_tree', async (event, ctx) => {
    if (event.newLeafId !== event.oldLeafId) {
      await agents.close();
      agents.all.clear();
      agents.restore(ctx);
      agents.attach(host);
    }
  });

  pi.on('session_shutdown', async (event, ctx) => {
    offSettle?.();
    widget?.dispose();

    if (agents) {
      await endSession(ctx.sessionManager.getSessionId(), agents, event.reason === 'reload');
    }
  });

  pi.registerTool({
    name: 'sa_run',
    label: 'Subagent',
    description:
      'Delegate a self-contained task to a fresh Pi session in this workspace. Returns immediately.',
    promptSnippet: 'Start a background subagent',
    promptGuidelines: [
      'Work solo by default. Use sa_run when explicitly requested or for large independent tasks with clear time or context savings.',
      'Subagents share files but not conversation history. Specify scope, context and permissions. Avoid overlapping edits.',
      'Request concise findings. Verify as needed without duplicating work.',
      'sa_run and sa_send notify on completion. Continue working or end your turn. Never poll or wait. Only restart user-stopped tasks on explicit request.',
    ],
    parameters: Type.Object(
      {
        name: Type.String({pattern: String.raw`\S`, description: 'Short task label'}),
        task: text,
      },
      {additionalProperties: false},
    ),
    executionMode: 'sequential',
    ...render('run'),
    execute(_call, args, signal, _update, ctx) {
      signal?.throwIfAborted();

      const agent = agents.create(ctx, args.name, args.task, inherit(ctx, pi.getThinkingLevel()));

      return result(summary(agent), `${agent.id} · ${agent.status}`, agent.id);
    },
  });

  pi.registerTool({
    name: 'sa_status',
    label: 'Subagent status',
    description: 'List subagents or show recent activity or final output by ID.',
    promptSnippet: 'Inspect subagent progress and results',
    parameters: Type.Object({id: Type.Optional(id)}),
    ...render('status'),
    execute(_call, args) {
      if (args.id) {
        const past = agents.previous.get(normalizeId(args.id));

        if (past) {
          return result(past.content, past.summary);
        }

        const agent = agents.get(args.id);
        return result(report(agent), summary(agent));
      }

      const all = [...agents.all.values()];
      const rows = [...agents.previous.values()].map(item => item.summary);
      const list = truncateTail([...rows, ...all.map(agent => summary(agent))].join('\n'));

      return result(
        (list.truncated ? '[Older agents omitted]\n' : '') + (list.content || 'No subagents.'),
        `${all.filter(agent => active(agent)).length} active · ${rows.length + all.length} total`,
      );
    },
  });

  pi.registerTool({
    name: 'sa_send',
    label: 'Subagent message',
    description:
      'Steer a running or queued agent, or resume a finished agent with its own context.',
    promptSnippet: 'Steer or resume a subagent',
    parameters: Type.Object({id, message: text}),
    executionMode: 'sequential',
    ...render('send'),
    async execute(_call, args, signal) {
      signal?.throwIfAborted();
      return result(await agents.send(agents.get(args.id), args.message));
    },
  });

  pi.registerTool({
    name: 'sa_kill',
    label: 'Subagent stop',
    description: 'Stop a running or queued subagent.',
    promptSnippet: 'Stop a subagent',
    parameters: Type.Object({id}),
    executionMode: 'sequential',
    ...render('stop'),
    async execute(_call, args) {
      const agent = agents.get(args.id);
      agents.stop(agent);
      await agent.done;
      return result(summary(agent));
    },
  });
}
