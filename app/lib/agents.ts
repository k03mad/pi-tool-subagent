import {mkdtemp, stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  type ExtensionContext,
  truncateHead,
  type UsageRecord,
} from '@earendil-works/pi-coding-agent';

import type {Selection, Settings} from './config.ts';
import {brief, lineText, Progress} from './progress.ts';
import {type Request, type Resources, run} from './rpc.ts';

export const USER_STOP = 'stopped by user';
export const MESSAGE = 'subagent-result';

export interface Agent extends Request {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'stopped' | typeof USER_STOP;
  started: number;
  ended?: number;
  done?: Promise<void>;
  saved: boolean;
}

export const active = (agent: Agent): boolean => ['queued', 'running'].includes(agent.status);

export const elapsed = (agent: Agent): string => {
  const seconds = Math.max(0, Math.floor(((agent.ended ?? Date.now()) - agent.started) / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes}m${seconds % 60 ? `${seconds % 60}s` : ''}` : `${seconds}s`;
};

export const label = (agent: Agent): string => `${agent.id} ${agent.name}`;

export const summary = (agent: Agent): string =>
  `${label(agent)} · ${agent.status} · ${elapsed(agent)}`;

export const info = (agent: Agent): string =>
  `${agent.model} · ${agent.thinking} · ${agent.progress.tokens.toLocaleString('en-US')} tokens`;

export const output = (agent: Agent): string => {
  if (agent.status === USER_STOP) {
    return 'Do not resume or restart this task unless the user explicitly asks.';
  }

  if (active(agent)) {
    const {lines, partial} = agent.progress;
    return [...lines.slice(-20).map(line => lineText(line)), brief(partial)].join('\n').trim();
  }

  return agent.progress.error ?? agent.progress.result;
};

export const report = (agent: Agent): string => {
  const text = `${summary(agent)}\n${info(agent)}\n${output(agent)}`;
  const result = truncateHead(text, {maxBytes: 48_000, maxLines: 1998});
  return result.truncated ? `${result.content}\n[Truncated; full session: ${agent.file}]` : text;
};

export interface Host extends Settings {
  tools: () => string[];
  redraw: () => void;
  account: (usage: UsageRecord) => void;
  notify: (agent: Agent) => void;
}

export const normalizeId = (id: string): string =>
  id.trim().replace(/^(?:sa:?|#)?(\d+)$/iu, 'SA:$1');

export class Agents {
  public readonly all = new Map<string, Agent>();
  public readonly previous = new Map<string, {summary: string; content: string}>();
  private queue: Agent[] = [];
  private running = 0;
  private next = 1;
  private directory?: Promise<string>;
  private host: Host | undefined;
  private backlog: ((host: Host) => void)[] = [];
  private execute: typeof run;

  public constructor(execute = run) {
    this.execute = execute;
  }

  public attach(host: Host): void {
    this.host = host;

    for (const deliver of this.backlog.splice(0)) {
      deliver(host);
    }

    this.advance();
  }

  public detach(): void {
    this.host = undefined;
  }

  private deliver(action: (host: Host) => void): void {
    if (this.host) {
      action(this.host);
    } else {
      this.backlog.push(action);
    }
  }

  public restore(ctx: ExtensionContext): void {
    // reserve IDs across branches, including runs interrupted before a completion message
    for (const entry of ctx.sessionManager.getEntries()) {
      let details: unknown;

      if (entry.type === 'custom_message' && entry.customType === MESSAGE) {
        ({details} = entry);
      } else if (
        entry.type === 'message' &&
        entry.message.role === 'toolResult' &&
        entry.message.toolName === 'sa_run'
      ) {
        ({details} = entry.message);
      } else {
        continue;
      }

      const id = (details as {id?: string} | undefined)?.id;
      const number = Number(/^SA:(\d+)$/u.exec(id ?? '')?.[1]);

      if (Number.isSafeInteger(number)) {
        this.next = Math.max(this.next, number + 1);
      }
    }

    // past answers are part of the parent conversation, not resumable RPC sessions
    this.previous.clear();

    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === 'custom_message' && entry.customType === MESSAGE) {
        const saved = entry.details as {id: string; summary: string};

        if (saved?.id && !this.all.has(saved.id)) {
          this.previous.set(saved.id, {summary: saved.summary, content: String(entry.content)});
        }
      }
    }
  }

  public get(id: string): Agent {
    const key = normalizeId(id);
    const agent = this.all.get(key);

    if (this.previous.has(key)) {
      throw new Error(`Subagent ${key} is no longer available. Its result is in sa_status.`);
    }

    if (!agent) {
      throw new Error(`Unknown subagent: ${id}`);
    }

    return agent;
  }

  public create(ctx: ExtensionContext, name: string, task: string, selection: Selection): Agent {
    const agent: Agent = {
      ...selection,
      id: `SA:${this.next++}`,
      name: brief(name),
      prompt: task,
      file: '',
      cwd: ctx.cwd,
      trusted: ctx.isProjectTrusted(),
      saved: false,
      controller: new AbortController(),
      progress: new Progress(),
      status: 'queued',
      started: Date.now(),
    };

    this.enqueue(agent);
    return agent;
  }

  private enqueue(agent: Agent): void {
    this.all.set(agent.id, agent);
    this.queue.push(agent);
    this.advance();
  }

  private advance(): void {
    while (this.host && this.running < this.host.maxConcurrent) {
      const agent = this.queue.shift();

      if (!agent) {
        break;
      }

      this.running++;
      agent.status = 'running';
      agent.started = Date.now();
      agent.done = this.start(agent, {extensions: this.host.extensions, tools: this.host.tools()});
    }

    this.host?.redraw();
  }

  private async start(agent: Agent, resources: Resources): Promise<void> {
    try {
      if (agent.saved) {
        await stat(agent.file);
      } else {
        this.directory ??= mkdtemp(path.join(os.tmpdir(), 'pi-tool-subagent-'));
        agent.file = path.join(await this.directory, `${agent.id.slice(3)}.jsonl`);
      }

      agent.controller.signal.throwIfAborted();

      await this.execute(agent, resources, usage =>
        this.deliver(host => host.account({...usage, note: label(agent)})),
      );

      if (!agent.progress.result && !agent.controller.signal.aborted) {
        throw new Error('No assistant response');
      }
    } catch (err) {
      agent.progress.error = err instanceof Error ? err.message : String(err);
    }

    agent.closing = true;
    agent.saved ||= Boolean(await stat(agent.file).catch(() => false));
    this.running--;
    this.finish(agent);
    this.advance();
  }

  private finish(agent: Agent): void {
    agent.ended = Date.now();
    const {signal} = agent.controller;

    if (signal.aborted) {
      agent.status = signal.reason === USER_STOP ? USER_STOP : 'stopped';
      agent.progress = new Progress(agent.progress.tokens);
    } else {
      agent.status = agent.progress.error ? 'failed' : 'done';
    }

    this.deliver(host => host.notify(agent));
    this.host?.redraw();
  }

  public async send(agent: Agent, text: string): Promise<string> {
    if (agent.closing && active(agent)) {
      await agent.done;
      agent.controller.signal.throwIfAborted();
    }

    if (active(agent)) {
      agent.controller.signal.throwIfAborted();

      if (agent.send) {
        await agent.send(text);
      } else {
        agent.prompt += `\n\n${text}`;
      }

      return `Sent to ${agent.id}`;
    }

    const next: Agent = {
      id: agent.id,
      file: agent.file,
      name: agent.name,
      cwd: agent.cwd,
      trusted: agent.trusted,
      model: agent.model,
      thinking: agent.thinking,
      saved: agent.saved,
      prompt: agent.saved ? text : `${agent.prompt}\n\n${text}`,
      controller: new AbortController(),
      progress: new Progress(),
      status: 'queued',
      started: Date.now(),
    };

    this.enqueue(next);
    return summary(next);
  }

  public stop(agent: Agent, user = false): void {
    if (!active(agent)) {
      return;
    }

    agent.controller.abort(user ? USER_STOP : 'stopped');

    if (agent.status === 'queued') {
      this.queue.splice(this.queue.indexOf(agent), 1);
      this.finish(agent);
    }
  }

  public async close(): Promise<void> {
    this.detach();

    for (const agent of this.all.values()) {
      this.stop(agent);
    }

    await Promise.all([...this.all.values()].map(agent => agent.done));
    this.backlog = [];
  }
}
