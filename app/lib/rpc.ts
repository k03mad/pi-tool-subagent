import type {ChildProcessWithoutNullStreams} from 'node:child_process';
import path from 'node:path';

import {
  getPackageDir,
  type JsonAgentSessionEvent,
  RpcClient,
  type RpcExtensionUIRequest,
  type UsageRecord,
} from '@earendil-works/pi-coding-agent';

import type {Selection} from './config.ts';
import type {Progress} from './progress.ts';

export interface Request extends Selection {
  file: string;
  cwd: string;
  trusted: boolean;
  name: string;
  prompt: string;
  closing?: boolean;
  progress: Progress;
  controller: AbortController;
  send?: ((text: string) => Promise<void>) | undefined;
}

export interface Resources {
  extensions: string[];
  tools: string[];
}

export const run = async (
  request: Request,
  {extensions, tools}: Resources,
  account: (usage: UsageRecord) => void,
): Promise<void> => {
  const {
    cwd,
    model,
    thinking,
    file,
    progress,
    controller: {signal},
  } = request;

  signal.throwIfAborted();

  // --tools accepts patterns and modifiers, so pass only literal names
  const allowed = tools.filter(name => /^\w[\w.-]*$/u.test(name));

  const client = new RpcClient({
    cliPath: path.join(getPackageDir(), 'dist', 'cli.js'),
    cwd,
    env: {PI_SUBAGENT_CHILD: '1'},
    model,
    args: [
      '--no-extensions',
      ...extensions.flatMap(extension => ['-e', extension]),
      ...(allowed.length > 0 ? ['--tools', allowed.join(',')] : ['--no-tools']),
      '--thinking',
      thinking,
      '--session',
      file,
      '--session-dir',
      path.dirname(file),
      '--name',
      request.name,
      request.trusted ? '--approve' : '--no-approve',
    ],
  });

  const done = Promise.withResolvers<boolean>();
  const abort = (): void => done.resolve(false);
  signal.addEventListener('abort', abort, {once: true});
  let pending = 0;
  let closed = false;

  // RpcClient forwards UI records but exposes neither an exit event nor a dialog reply method
  const child = (): ChildProcessWithoutNullStreams =>
    (client as unknown as {process: ChildProcessWithoutNullStreams}).process;

  const separator = model.indexOf('/');
  const selected = {provider: model.slice(0, separator), model: model.slice(separator + 1)};

  const charge = (usage: UsageRecord['usage'], source = selected): void => {
    account({kind: 'subagent', provider: source.provider, model: source.model, usage});
  };

  const unsubscribe = client.onEvent((event: JsonAgentSessionEvent | RpcExtensionUIRequest) => {
    if (event.type === 'extension_ui_request') {
      if (['select', 'confirm', 'input', 'editor'].includes(event.method)) {
        child().stdin.write(
          `${JSON.stringify({type: 'extension_ui_response', id: event.id, cancelled: true})}\n`,
        );

        progress.record({text: `Cancelled interactive ${event.method}`});
      }

      return;
    }

    if (event.type === 'message_start' && event.message.role === 'user') {
      pending = Math.max(0, pending - 1);
    }

    progress.event(event, charge);

    if (event.type === 'agent_settled') {
      if (event.aborted || progress.error) {
        done.reject(new Error(progress.error ?? 'Subagent aborted'));
      } else if (!pending) {
        done.resolve(true);
      }
    }
  });

  const send = async (text: string): Promise<void> => {
    // prefix text so a delegated task cannot dispatch an extension command
    const disposition = await client.prompt(`Task: ${text}`, undefined, 'steer');

    if (disposition === 'handled') {
      throw new Error('Prompt consumed by an extension');
    }
  };

  const start = async (): Promise<void> => {
    await client.start();
    signal.throwIfAborted();

    child().once('exit', (code, reason) => {
      if (!closed) {
        done.reject(new Error(`Subagent exited unexpectedly (${reason ?? code})`));
      }
    });

    const state = await client.getState();

    if (!state.model || `${state.model.provider}/${state.model.id}` !== model) {
      throw new Error(`Could not select ${model}`);
    }

    signal.throwIfAborted();
    request.thinking = state.thinkingLevel;
    pending++;
    const accepted = send(request.prompt);

    request.send = async (text): Promise<void> => {
      pending++;

      try {
        await accepted;
        await send(text);
      } catch (err) {
        done.reject(err);
        throw err;
      }
    };

    await accepted;
    await done.promise;
  };

  try {
    await Promise.race([start(), done.promise]);
  } finally {
    closed = true;
    request.closing = true;
    request.send = undefined;
    unsubscribe();
    signal.removeEventListener('abort', abort);
    await client.stop();
  }
};
