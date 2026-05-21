# Manual smoke checklist

These checks complement the automated suite. They cover:

- Behavior against a real llamafile binary (the automated tests use a
  Node fake server in place of a llamafile).
- Terminal UI rendering (footer status, confirm wording, notifications).
- Real-world quit/reload flows from an interactive pi session.

Run after every release-worthy change.

---

## Setup

1. Make sure the extension is at `~/.pi/agent/extensions/llamafiles/`
   (or its path is listed under `"extensions"` in `~/.pi/agent/settings.json`).
2. Ensure your `~/.pi/agent/models.json` includes a `llamafiles` provider
   with at least one model whose `command` points to a real binary you
   have available. Suggested entry:

   ```jsonc
   {
     "providers": {
       "llamafiles": {
         "models": [
           {
             "id": "qwen3-9b",
             "name": "Qwen3 9B (local)",
             "command": "sh",
             "args": [
               "/path/to/your.llamafile",
               "--server",
               "--port",
               "{{port}}",
               "--jinja"
             ],
             "port": 8080,
             "reasoning": false,
             "input": ["text"],
             "contextWindow": 32768,
             "maxTokens": 4096
           }
         ]
       }
     }
   }
   ```

3. Confirm nothing else is bound to port 8080: `lsof -ti tcp:8080` is empty.

---

## Checklist

For each item, write "pass" or "fail (note)" next to it. If you fail any
item, file a regression note before considering the release green.

### Provider registration

- [ ] `pi --list-models` shows the configured `llamafiles` provider and
      each declared model on its own row. (SPECS §11.1)
- [ ] Each row's context/max-out reflects the `contextWindow`/`maxTokens`
      from `models.json`.

### Fresh start (§11.2)

- [ ] `pi` (interactive), `/model`, pick the llamafile model.
- [ ] Footer reads `Starting <name>...` for as long as the binary takes
      to bind its socket, then switches to `<name> running`.
- [ ] A success-style notification reads `<name> is ready`.
- [ ] Sending a chat message returns a response from the local model.

### Switch llamafile -> llamafile (§11.3)

- [ ] With model A running, `/model` and pick model B.
- [ ] No prompt is shown.
- [ ] Footer transitions A's status away, then to B's `Starting...` then
      `running`.
- [ ] `lsof -ti tcp:<A's port>` is empty (A's process is gone).
- [ ] `lsof -ti tcp:<B's port>` shows exactly one PID.

### Switch llamafile -> non-llamafile (§11.4)

- [ ] With model A running, switch to an OpenAI/Anthropic/etc. model.
- [ ] No prompt; footer clears.
- [ ] `lsof -ti tcp:<A's port>` is empty.

### Quit with visible progress (§11.5)

- [ ] Start a llamafile model. Quit pi via `Ctrl+D` or `/quit`.
- [ ] After the TUI clears, two lines appear on the terminal (stderr):
      ```
      Stopping llamafile "<name>" (pid <N>)...
      Stopped llamafile "<name>".
      ```
- [ ] `lsof -ti tcp:<port>` is empty afterward.
- [ ] If your model is slow to shut down (>5s of SIGTERM), the second
      line reads `Stopped llamafile "<name>" (forced after 5s).` instead.
      (Hard to trigger with the typical llamafile; skip unless you have
      a model that intentionally ignores SIGTERM.)

> No confirm dialog is shown on quit. See SPECS.md §5.6.2 for the
> "Why no confirm?" note — pi's interactive mode tears down the TUI
> before `session_shutdown` fires, so a dialog cannot render.

### Reload no prompt (§11.5a)

- [ ] Start a llamafile model. Run `/reload`.
- [ ] No prompt is shown.
- [ ] Footer still shows `<name> running` after the reload finishes.
- [ ] Sending a chat message after reload returns a response (the
      adopted process is still serving requests).

### Preselect on launch (§11.6 / §11.7)

- [ ] With pi closed, edit settings or the session file so the last-used
      model is a llamafile. Start pi.
- [ ] The model auto-starts (foreground: footer `Starting...` -> `running`).
- [ ] Variant: start a llamafile externally first, then launch pi with
      that model preselected. Confirm an `Adopted existing ...` info
      notification appears and no second process is spawned.

### Adoption mid-session (§11.8)

- [ ] Kill any running llamafile so the port is free.
- [ ] Start the binary manually outside pi (`./model.llamafile --server`).
- [ ] In a fresh pi, `/model` and pick the matching model.
- [ ] Notification reads `Adopted existing ...`.
- [ ] Quitting pi does NOT stop the external process (no prompt; process
      keeps running). Cleanup is the user's responsibility.

### Foreign port (§11.9)

- [ ] Start an unrelated server on port `<P>` (e.g., `python3 -m http.server <P>`).
- [ ] Configure a model with `port: <P>`. `/model` and select it.
- [ ] Confirm dialog appears with title "Port already in use".
- [ ] Whether you answer Yes or No, pi does NOT kill the unrelated
      server; an error notification instructs you to free the port.
- [ ] Stop the unrelated server manually and re-select the model. It
      then starts normally.

### Bad command (§11.11)

- [ ] Configure a model with `command: "/nope/does/not/exist"`.
- [ ] `/model` and select it.
- [ ] An error notification surfaces, with a log path.
- [ ] `/llamafiles` reports `No llamafile server is running`.
- [ ] Switching to a real llamafile after this still works.

### Template (§11.12)

- [ ] Configure a model whose `args` include `["--port", "{{port}}"]` and
      `port: 7777`.
- [ ] Start the model.
- [ ] The fake/real server is reachable at `http://127.0.0.1:7777/v1/models`.
- [ ] Change `port` to a different free port, edit the config, `/reload`,
      and verify the model now binds the new port.

### UI text

- [ ] The notifications match the wording in `src/notify.ts`. Eyeball:
      - "is ready"
      - "Adopted existing <name> on port <port>"
      - "Left <name> running" (after declining the quit prompt)
- [ ] Footer status text is short enough to fit on a typical terminal
      (verified at 80 columns).
- [ ] `/llamafiles` output is one short line and ends in a status field.
