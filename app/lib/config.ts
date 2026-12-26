import {readFile} from 'node:fs/promises';
import path from 'node:path';

import {type ExtensionContext, getAgentDir} from '@earendil-works/pi-coding-agent';
import {type Static, Type} from 'typebox';
import {Value} from 'typebox/value';

const schema = Type.Object(
  {
    maxConcurrent: Type.Optional(Type.Integer({minimum: 1})),
    extensions: Type.Optional(Type.Array(Type.String())),
  },
  {additionalProperties: false},
);

export type Settings = Required<Static<typeof schema>>;

export interface Selection {
  model: string;
  thinking: string;
}

const extensionPath = (source: string): string => {
  if (path.isAbsolute(source)) {
    return source;
  }

  const name = source.replace(/^npm:/u, '');

  if (!/^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/u.test(name)) {
    throw new Error(`Invalid tool-subagent extension: ${source}`);
  }

  // passing npm: sources directly to -e would install a separate copy
  return path.join(getAgentDir(), 'npm', 'node_modules', name);
};

export const settings = async (): Promise<Settings> => {
  const defaults: Settings = {maxConcurrent: 3, extensions: []};
  let value: unknown;

  try {
    const json = await readFile(path.join(getAgentDir(), 'ext-config.json'), 'utf8');
    value = JSON.parse(json)['tool-subagent'] ?? {};
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return defaults;
    }

    throw err;
  }

  if (!Value.Check(schema, value)) {
    throw new Error('Invalid tool-subagent settings in ext-config.json');
  }

  return {
    maxConcurrent: value.maxConcurrent ?? defaults.maxConcurrent,
    extensions: value.extensions?.map(extensionPath) ?? defaults.extensions,
  };
};

export const inherit = (ctx: ExtensionContext, thinking: string): Selection => {
  if (!ctx.model) {
    throw new Error('No active Pi model');
  }

  return {model: `${ctx.model.provider}/${ctx.model.id}`, thinking};
};
