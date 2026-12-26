[cmd-btw](https://github.com/k03mad/pi-cmd-btw/blob/master/README.md) · [cmd-context](https://github.com/k03mad/pi-cmd-context/blob/master/README.md)\
[prompt-code-audit](https://github.com/k03mad/pi-prompt-code-audit/blob/master/README.md) · [prompt-codex-image](https://github.com/k03mad/pi-prompt-codex-image/blob/master/README.md) · [prompt-deps-rollout](https://github.com/k03mad/pi-prompt-deps-rollout/blob/master/README.md)\
[tool-background](https://github.com/k03mad/pi-tool-background/blob/master/README.md) · [tool-reload](https://github.com/k03mad/pi-tool-reload/blob/master/README.md) · **`tool-subagent`** · [tool-todo](https://github.com/k03mad/pi-tool-todo/blob/master/README.md) · [tool-web](https://github.com/k03mad/pi-tool-web/blob/master/README.md)\
[ui-bell](https://github.com/k03mad/pi-ui-bell/blob/master/README.md) · [ui-clean-copy](https://github.com/k03mad/pi-ui-clean-copy/blob/master/README.md) · [ui-edit](https://github.com/k03mad/pi-ui-edit/blob/master/README.md) · [ui-editor](https://github.com/k03mad/pi-ui-editor/blob/master/README.md) · [ui-footer](https://github.com/k03mad/pi-ui-footer/blob/master/README.md) · [ui-rounded](https://github.com/k03mad/pi-ui-rounded/blob/master/README.md) · [ui-shell](https://github.com/k03mad/pi-ui-shell/blob/master/README.md) · [ui-sidebar](https://github.com/k03mad/pi-ui-sidebar/blob/master/README.md)\
[session-memory](https://github.com/k03mad/pi-session-memory/blob/master/README.md) · [session-name](https://github.com/k03mad/pi-session-name/blob/master/README.md) · [session-temp](https://github.com/k03mad/pi-session-temp/blob/master/README.md)\
[agents-md](https://github.com/k03mad/pi-agents-md/blob/master/README.md) · [config-backup](https://github.com/k03mad/pi-config-backup/blob/master/README.md) · [openai-fast](https://github.com/k03mad/pi-openai-fast/blob/master/README.md)

# [Pi Tool Subagent](https://pi.dev/packages/@k03mad/pi-tool-subagent)

[Pi](https://pi.dev) delegates independent tasks to fresh Pi sessions and receives their answers while it keeps working.

![Pi reviewing session expiry and test coverage in parallel with a live subagent log](https://raw.githubusercontent.com/k03mad/pi-tool-subagent/master/screenshot.svg)

## Install

```bash
pi install npm:@k03mad/pi-tool-subagent
```

## Usage

- Ask Pi to split up a task or let it decide when to use `sa_run`. Each subagent starts in the same workspace with your skills and project instructions, but without your conversation or nested subagents. They can edit the same files, so give each a separate scope.
- Each subagent keeps the model and thinking level active when you call `sa_run`, even if it starts from the queue or you resume it later.
- Click a row in fullscreen mode to scroll through recent activity. Click `[stop]` to cancel a task and tell Pi not to resume it unless you ask.
- Pi can inspect progress with `sa_status`, stop work with `sa_kill` and use `sa_send` to steer a running agent or continue a finished one. Expand the completion message to see its answer.
- Subagents survive `/reload`. Switching branches with `/tree`, switching sessions or quitting stops active tasks. Past answers remain in the conversation, but you can no longer resume those subagents.
- Usage counts toward the parent session. Transcripts stay in a private directory under the system temp folder until the OS or you remove them.

## Configuration

Up to three subagents run at once by default. Additional tasks wait in launch order. Configure the limit and which extensions subagents load in `~/.pi/agent/ext-config.json`:

```json
{
  "tool-subagent": {
    "maxConcurrent": 3,
    "extensions": ["@k03mad/pi-agents-md", "@k03mad/pi-openai-fast", "@k03mad/pi-tool-web"]
  }
}
```

Omit `extensions` or use `[]` to load no extensions. Otherwise, list npm packages installed in your Pi profile or absolute paths to local files or packages. Include any extensions that provide your model or enforce permissions.

At launch and resume, subagents can use only tools active in the parent and available in the child. This is not a sandbox: tools such as `bash` can still modify files.

## Acknowledgments

Based in part on [@jlsalvador](https://github.com/jlsalvador)’s [pi-simple-subagent](https://github.com/jlsalvador/pi-simple-subagent).
