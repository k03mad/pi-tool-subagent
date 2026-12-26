import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {promisify} from 'node:util';

import {
  type ExtensionContext,
  getPackageDir,
  SessionManager,
  type Theme,
} from '@earendil-works/pi-coding-agent';

import type {Host} from '../app/lib/agents.ts';

export const theme = {
  fg: (_: string, value: string) => value,
  bg: (_: string, value: string) => value,
  bold: (value: string) => value,
} as Theme;

export const selection = {model: 'offline/local', thinking: 'off'};

export const setup = async (
  t: TestContext,
): Promise<{root: string; ctx: ExtensionContext; host: Host}> => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'subagent-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  t.mock.method(os, 'tmpdir', () => root);

  t.mock.property(process, 'env', {
    PATH: process.env['PATH'],
    HOME: root,
    TMPDIR: root,
    PI_CODING_AGENT_DIR: root,
    PI_SESSION_TEMP: path.join(root, 'temp'),
    PI_OFFLINE: '1',
  });

  const ctx = {
    cwd: root,
    isProjectTrusted: () => false,
    model: {provider: 'offline', id: 'local'},
    mode: 'print',
    sessionManager: {getSessionId: () => root, getEntries: () => [], getBranch: () => []},
  } as unknown as ExtensionContext;

  const host = {
    maxConcurrent: 1,
    extensions: [],
    tools: (): string[] => ['read', 'bash', 'edit', 'write'],
    redraw: t.mock.fn(),
    notify: t.mock.fn(),
    account: t.mock.fn(),
  };

  return {root, ctx, host};
};

export const runPi = async (root: string, args: string[]): Promise<SessionManager> => {
  const folder = path.join(root, 'sessions', 'test');
  const file = path.join(folder, 'parent.jsonl');

  const parent = promisify(execFile)(
    process.execPath,
    [
      path.join(getPackageDir(), 'dist/cli.js'),
      '--print',
      '--session',
      file,
      '--session-dir',
      folder,
      '--model',
      selection.model,
      '-e',
      path.resolve(import.meta.dirname, '../app/index.ts'),
      ...args,
    ],
    {cwd: root, env: process.env, timeout: 15_000},
  );

  parent.child.stdin?.end();
  await parent;

  return SessionManager.open(file, folder);
};

// run the real Pi CLI with an offline provider; the answer encodes the child history
export const offline = async (root: string): Promise<string> => {
  const provider = path.join(root, 'extensions', 'offline.js');
  await mkdir(path.join(root, 'extensions'));

  await writeFile(
    provider,
    `
    import {createAssistantMessageEventStream} from '@earendil-works/pi-ai';
    import {Type} from 'typebox';
    const usage = {input: 4, output: 3, totalTokens: 7, cacheRead: 0, cacheWrite: 0,
      cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0}};
    export default function (pi) {
      pi.registerTool({name: 'meter', label: 'Meter', description: 'Report usage', parameters: Type.Object({}),
        async execute() { return {content: [{type: 'text', text: 'measured'}], details: {}, usage}; }});
      pi.on('input', async ({text}, ctx) => {
        if (text === 'Task: meter') pi.appendUsage({kind: 'extra', provider: 'other', model: 'extra', usage});
        if (text.endsWith('exit')) process.exit(5);
        if (text.endsWith('handled')) return {action: 'handled'};
        if (text.endsWith('confirm') && await ctx.ui.confirm('Continue?', 'Test')) throw Error('unexpected approval');
      });
      pi.registerProvider('offline', {
        baseUrl: 'http://localhost.invalid', apiKey: 'test', api: 'offline-api',
        models: [{id: 'local', name: 'Local', reasoning: false, input: ['text'], contextWindow: 8192, maxTokens: 512,
          cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}}],
        streamSimple(model, context) {
          const stream = createAssistantMessageEventStream();
          const users = context.messages.filter(m => m.role === 'user');
          const text = JSON.stringify({users, tools: pi.getActiveTools(), temp: process.env.PI_SESSION_TEMP,
            marker: process.env.TEST_MARKER, unlisted: process.env.TEST_UNLISTED});
          const message = {role: 'assistant', content: [{type: 'text', text}], api: model.api, provider: model.provider, model: model.id,
            usage, timestamp: Date.now(), stopReason: 'stop'};
          const prompt = context.messages.at(-1);
          const task = prompt?.role === 'user' && prompt.content[0]?.text;
          if (task === 'Task: meter' || task === 'delegate') {
            message.content = [{type: 'toolCall', id: 'check', name: task === 'delegate' ? 'sa_run' : 'meter',
              arguments: task === 'delegate' ? {name: 'Child', task: 'check'} : {}}];
            message.stopReason = 'toolUse';
          }
          stream.push({type: 'start', partial: message});
          if (message.stopReason === 'stop') stream.push({type: 'text_delta', contentIndex: 0, delta: text, partial: message});
          if (users.at(-1)?.content.some(part => part.text === 'Task: truncate')) message.stopReason = 'length';
          stream.push({type: 'done', reason: message.stopReason, message});
          stream.end();
          return stream;
        },
      });
    }
  `,
  );

  return provider;
};
