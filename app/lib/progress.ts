import {stripVTControlCharacters} from 'node:util';

import type {JsonAgentSessionEvent, UsageRecord} from '@earendil-works/pi-coding-agent';

type Source = Pick<UsageRecord, 'provider' | 'model'>;
type Charge = (usage: UsageRecord['usage'], source?: Source) => void;

export const clean = (text: string): string =>
  stripVTControlCharacters(text).replaceAll(/\p{Cc}/gu, ' ');

export const brief = (text: string): string =>
  clean(text).replaceAll(/\s+/gu, ' ').trim().slice(0, 500);

interface Line {
  text: string;
  call?: string;
  mark?: string;
}

export const lineText = (line: Line): string =>
  line.mark ? `${line.mark} ${line.text}` : line.text;

export class Progress {
  public lines: Line[] = [];
  public partial = '';
  public tokens: number;
  public result = '';
  public error: string | undefined;

  public constructor(tokens = 0) {
    this.tokens = tokens;
  }

  public record(line: Line): void {
    this.lines.push(line);

    if (this.lines.length > 500) {
      this.lines.shift();
    }
  }

  private charge(account: Charge, usage: UsageRecord['usage'], source?: Source): void {
    this.tokens += usage.totalTokens;
    account(usage, source);
  }

  public event(event: JsonAgentSessionEvent, account: Charge): void {
    switch (event.type) {
      case 'message_update': {
        const update = event.assistantMessageEvent;

        if (update.type === 'text_delta') {
          this.partial = (this.partial + update.delta).slice(-2000);
        }

        break;
      }

      case 'message_end': {
        const {message} = event;

        if (message.role === 'assistant') {
          const {stopReason} = message;
          this.charge(account, message.usage, message);
          this.partial = '';

          this.result = message.content
            .filter(part => part.type === 'text')
            .map(part => part.text)
            .join('\n')
            .trim();

          this.error = ['aborted', 'error', 'length'].includes(stopReason)
            ? message.errorMessage || `Response ended: ${stopReason}`
            : undefined;

          for (const text of this.result.split('\n').slice(-500)) {
            if (text.trim()) {
              this.record({text: clean(text).slice(0, 2000)});
            }
          }
        } else if (message.role === 'toolResult' && message.usage) {
          this.charge(account, message.usage);
        }

        break;
      }

      case 'entry_appended': {
        const {entry} = event;

        if (entry.type === 'usage') {
          this.charge(account, entry.usage, entry);
        } else if (
          (entry.type === 'compaction' || entry.type === 'branch_summary') &&
          entry.usage
        ) {
          this.charge(account, entry.usage);
        }

        break;
      }

      case 'tool_execution_start': {
        const args = event.args as Record<string, unknown>;

        const preview =
          args['path'] ?? args['command'] ?? args['pattern'] ?? args['name'] ?? args['url'] ?? '';

        this.record({
          call: event.toolCallId,
          text: brief(`${event.toolName} ${String(preview)}`),
          mark: '●',
        });

        break;
      }

      case 'tool_execution_end': {
        const line = this.lines.findLast(item => item.call === event.toolCallId);

        if (line) {
          line.mark = event.isError ? '✗' : '✓';
        }

        break;
      }

      case 'auto_retry_start': {
        this.record({text: `↻ retry ${event.attempt}/${event.maxAttempts}`});
        break;
      }

      case 'compaction_end': {
        if (event.result?.usage) {
          this.charge(account, event.result.usage);
        }

        break;
      }

      case 'compaction_start': {
        this.record({text: '… compacting context'});
        break;
      }

      default: {
        break;
      }
    }
  }
}
