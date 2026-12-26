import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';

import {type Agent, Agents, MESSAGE, report, summary} from './agents.ts';

const HANDOVER = Symbol.for('tool-subagent.reload.v4');

const host = globalThis as typeof globalThis & {
  [HANDOVER]?: Map<string, {agents: Agents; timer: NodeJS.Timeout}>;
};

export const startSession = (id: string): Agents => {
  const saved = host[HANDOVER]?.get(id);

  if (!saved) {
    return new Agents();
  }

  clearTimeout(saved.timer);
  host[HANDOVER]?.delete(id);
  return saved.agents;
};

export const endSession = async (id: string, agents: Agents, reload: boolean): Promise<void> => {
  if (!reload) {
    await agents.close();
    return;
  }

  // keep only session state, never callbacks bound to an invalidated extension
  agents.detach();
  host[HANDOVER] ??= new Map();
  const saved = host[HANDOVER];

  const timer = setTimeout(async (): Promise<void> => {
    saved.delete(id);
    await agents.close();
  }, 60_000);

  timer.unref();
  saved.set(id, {agents, timer});
};

export const notify = (pi: ExtensionAPI, agent: Agent): void => {
  pi.sendMessage(
    {
      customType: MESSAGE,
      display: true,
      content: report(agent),
      details: {id: agent.id, summary: summary(agent), status: agent.status},
    },
    {deliverAs: 'steer', triggerTurn: agent.status !== 'stopped'},
  );
};
