# Implementation Notes

Findings from PLAN.md §P.0 (verify pi API assumptions). Each row records what was checked, where, and whether SPECS.md needs adjusting.

| # | Assumption | Result | Evidence | Spec impact |
|---|---|---|---|---|
| 1 | `pi.registerProvider` accepts per-model `baseUrl` | **Holds** | `ProviderConfigInput.models[].baseUrl?: string` at `model-registry.ts:943` (input type) and `agent-session-runtime`-applied at `model-registry.ts:894` (`baseUrl: modelDef.baseUrl ?? config.baseUrl!`). | None. §4.2 plan can proceed as written. |
| 2 | `ctx.model` exposes the active model at `session_start` | **Holds** | `ExtensionContext.model: Model<any> \| undefined` at `extensions/types.ts:310`. | None. §5.3 can use `ctx.model` directly. |
| 3 | `ctx.ui.confirm({ timeout })` returns `true` on timeout | **Fails (returns `false`)** | Docs `extensions.md` "Return values on timeout: `confirm()` returns `false`". Confirmed by the extensions doc's manual-AbortSignal example. | §5.6.2 / §6.2 implementation must use the `AbortSignal` pattern: create an `AbortController`, set a 10s `setTimeout` calling `controller.abort()`, pass `signal` to `confirm`. If `confirmed === true`: Yes. If `signal.aborted`: timeout → treat as Yes (our default). Otherwise: user said No. Spec wording is unchanged — only implementation. |
| 4 | `await ctx.ui.confirm(...)` inside `session_shutdown` blocks pi's exit | **Holds** | `runner.ts:184` — `emitSessionShutdownEvent` calls `await extensionRunner.emit(event)`. Handlers' returned promises are awaited before the runtime is torn down. | None. §5.6.2 is feasible as written. |
| 5 | `ctx.signal` exposes an AbortSignal usable from event handlers | **Holds** | `ExtensionContext.signal: AbortSignal \| undefined` at `extensions/types.ts:314`. | None. §5.9 readiness poll can honor it. |
| 6 | SDK can load an extension from an arbitrary path | **Holds** | `examples/sdk/06-extensions.ts` shows `new DefaultResourceLoader({ additionalExtensionPaths: ["./my-extension.ts"], ... })`. Pass to `createAgentSession({ resourceLoader })`. | None. SDK harness P.5.4 uses `DefaultResourceLoader.additionalExtensionPaths`. |
| 7 | RPC mode surfaces extension-UI confirm round-trips | **Holds** | `modes/rpc/rpc-types.ts:215` defines `{ type: "extension_ui_request"; method: "confirm"; title; message; timeout? }` and `:257` defines `{ type: "extension_ui_response"; id; confirmed: boolean }`. | None. RPC harness P.5.5 maps directly onto these types. |

## Net effect on SPECS.md

Only one functional behavior changes: the **default-on-timeout** of the shutdown confirm. The spec previously said "the dialog times out → Yes". The implementation will achieve this via `AbortSignal`, not via the dialog's own return value. The user-visible behavior is unchanged.

No section of SPECS.md needs editing as a result of P.0.

## P.0 correction (2026-05-21): assumption #4 was incomplete

Assumption #4 said `await ctx.ui.confirm(...)` inside `session_shutdown` blocks pi's exit. That is **technically true** — `runtimeHost.dispose()` does await extension handlers — but it is **not the whole story**.

In **interactive mode**, pi's exit path is:

```
shutdown()                                            // interactive-mode.ts:3244
  ├─ this.unregisterSignalHandlers()
  ├─ await this.ui.terminal.drainInput(1000)
  ├─ this.stop()                                      // ← TUI is torn down here
  ├─ await this.runtimeHost.dispose()                 // ← session_shutdown(quit) fires AFTER
  └─ process.exit(0)
```

The comment in `interactive-mode.ts:3239-3240` is explicit:

> Stops the TUI before emitting shutdown events so extension UI cleanup cannot repaint the final frame while the process is exiting.

Consequence: by the time our `session_shutdown` handler runs in interactive mode, the TUI is already stopped. `ctx.ui.confirm()` is dispatched into a sink that has no rendering surface. The dialog promise never resolves; only our own `AbortSignal` timeout fires (after 10s), after which we treat the timeout as "Yes" and stop silently.

What the user perceives: a ~10s+ silent pause after `/quit` or Ctrl+D, then the terminal returns. The confirm — the entire reason for the prompt — never reaches them.

### Spec impact

§5.6.2 was revised:

- The confirm-on-quit is **removed**. It cannot work in interactive mode and is the mode that matters most.
- The handler now prints visible progress to `process.stderr` instead. `stderr` is chosen so RPC mode's JSONL `stdout` channel stays clean. After `ui.stop()`, `stderr` is in cooked mode and shows up normally in the user's terminal.
- For adopted records, no output (we are not stopping anything).
- For non-`quit` reasons (`reload`, `new`, `resume`, `fork`), no output (silent detach).

§6.1 dropped the "Left `<name>` running" notification (no longer reachable). §6.2 marks shutdown as no-dialog. §6.2.1 (new) documents the exact stderr lines.

### Why not work around it

Three options were considered and rejected:

1. **Hook a pre-shutdown event.** Pi exposes `session_before_switch`, `session_before_fork`, `session_before_compact`, `session_before_tree` — but no `session_before_quit`. Quit goes straight to `shutdown()`.
2. **Override the built-in `/quit` slash command.** Extension commands cannot intercept built-ins; even if they could, Ctrl+D and SIGTERM also call `shutdown()`, so the override would only cover one of three entry points.
3. **Prompt at start time** ("Stop this on exit? [Y/n]"). Adds a startup question every session, with no way to change the answer mid-session. UX regression.

The "always stop with visible progress" design is the honest one.

## Pi source references locked

The following file paths are referenced by the implementation. If the upstream pi package reshapes them, our extension may need an update.

- `@earendil-works/pi-coding-agent` exports: `ExtensionAPI`, `ExtensionContext`, `ExtensionUIContext`, `Model`, `ProviderConfigInput` (via `ProviderConfig`), `createAgentSession`, `DefaultResourceLoader`, `getAgentDir`, `SessionManager`.
- Event names used: `session_start`, `session_shutdown`, `model_select`.
