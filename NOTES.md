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

## Pi source references locked

The following file paths are referenced by the implementation. If the upstream pi package reshapes them, our extension may need an update.

- `@earendil-works/pi-coding-agent` exports: `ExtensionAPI`, `ExtensionContext`, `ExtensionUIContext`, `Model`, `ProviderConfigInput` (via `ProviderConfig`), `createAgentSession`, `DefaultResourceLoader`, `getAgentDir`, `SessionManager`.
- Event names used: `session_start`, `session_shutdown`, `model_select`.
