# Llamafiles Extension — Implementation Plan

> Companion to [SPECS.md](SPECS.md). Section numbers in this document refer to SPECS.md unless prefixed with `P.`.

This plan defines the order of work, the file structure, and the unknowns to resolve as we go. It is deliberately ordered so each step is testable before the next one starts.

---

## P.0 Verify pi API assumptions

A handful of spec decisions depend on pi APIs that we have not yet exercised. Each one is a small code-spelunking task; doing them up front prevents rework.

| Assumption | Spec ref | What to check |
|---|---|---|
| `pi.registerProvider(...)` accepts per-model `baseUrl` | §4.2 | Inspect the provider/model type in `packages/coding-agent/src/core/extensions/types.ts`. If unsupported, we cannot give two llamafile models different ports unless we register two providers — revisit §4.2. |
| `ctx.model` (or equivalent) exposes the active model at `session_start` | §5.3 | Read `ExtensionContext` definition. Confirm name and shape. If only `ctx.modelRegistry` is available, derive active model another way. |
| `ctx.ui.confirm({ timeout })` returns `false` on timeout (we want `true`) | §5.6.2, §6.2 | Read confirm signature. If `false` on timeout, switch to manual `AbortSignal` (per the extensions docs) and treat timeout as our explicit Yes. |
| `await ctx.ui.confirm(...)` inside `session_shutdown` actually blocks pi's exit | §5.6.2 | Trace `session_shutdown` invocation. If the handler's promise is awaited, fine; if pi races the OS exit, we need to fall back to no-prompt-on-quit and pick a safer default. |
| `pi.exec` or `ctx.signal` honored during the readiness poll | §5.9 | Confirm `ctx.signal` is non-undefined inside `model_select` (docs hint yes). |
| SDK's `createAgentSession({ extensions: [...] })` accepts a path to a directory or `.ts` file | §12.4.1 | Read `packages/coding-agent/examples/sdk/06-extensions.ts`. |
| RPC mode forwards extension-UI confirm requests to the client | §12.4.2 | Read `packages/coding-agent/docs/rpc.md` extension-UI sub-protocol section. |

**Deliverable:** a short comment in `index.ts` at the top noting which assumptions held and which forced a deviation, with the section of SPECS.md that needs revisiting. Do not silently diverge.

---

## P.1 File layout

The extension splits into a small set of files so the pure logic is unit-testable independent of pi.

```
~/.pi/extensions/llamafiles/
  SPECS.md
  PLAN.md
  README.md
  package.json
  tsconfig.json
  vitest.config.ts
  index.ts                       # extension factory + event wiring (thin)
  src/
    config.ts                    # models.json loader, schema, defaults, dup detection
    template.ts                  # {{port}} substitution
    process.ts                   # supervisor: start/stop/readiness/state
    types.ts                     # shared types (LlamafileModelConfig, RunningRecord, ...)
    notify.ts                    # consistent notification text helpers
    log.ts                       # log path + stream creation
  tests/
    MANUAL.md
    unit/
      template.test.ts
      config.test.ts
      stop-sequence.test.ts
    integration/
      list-models.test.ts        # CLI shellout
      start-fresh.test.ts        # SDK
      switch-llamafile.test.ts   # SDK
      switch-away.test.ts        # SDK
      preselect-start.test.ts    # SDK
      preselect-adopt.test.ts    # SDK
      adopt-running.test.ts      # SDK
      foreign-port.test.ts       # SDK
      adopt-no-stop-on-quit.test.ts  # SDK
      bad-command.test.ts        # SDK
      template-port.test.ts      # SDK
      quit-prompt.test.ts        # RPC
      reload-no-prompt.test.ts   # RPC
    helpers/
      fake-server.ts             # synthetic llamafile
      pi-session.ts              # SDK harness
      pi-rpc.ts                  # RPC harness
      free-port.ts               # ephemeral port allocator + retry
      temp-home.ts               # temp HOME directory with models.json
      run.ts                     # spawn helpers, signal helpers
```

`index.ts` stays the public entry point pi loads. Everything testable lives under `src/`. Tests live under `tests/`.

---

## P.2 Dependencies and scaffolding

### P.2.1 `package.json`

```jsonc
{
  "name": "pi-llamafiles-provider",
  "version": "0.3.0",
  "description": "Llamafiles provider extension for pi — manages local llamafile model servers",
  "type": "module",
  "main": "index.ts",
  "scripts": {
    "dev": "pi -e .",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "peerDependencies": {
    "@earendil-works/pi-coding-agent": "*"
  },
  "devDependencies": {
    "@earendil-works/pi-coding-agent": "*",
    "@types/node": "^20.0.0",
    "typescript": "^5.0.0",
    "vitest": "^1.0.0"
  }
}
```

Notes:
- Peer dependency name fixed to `@earendil-works/...` per §9.
- `devDependencies` includes `pi-coding-agent` so tests can import it via the SDK in isolation from a live pi install.

### P.2.2 `tsconfig.json`

Minimal TS config: `module: "node-next"`, `moduleResolution: "node-next"`, `target: "ES2022"`, `strict: true`, `noEmit: true` (jiti transpiles at load time; vitest handles tests). Inherit nothing — extension is self-contained.

### P.2.3 `vitest.config.ts`

```ts
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 30000,
    hookTimeout: 30000,
    pool: "forks",        // child processes per worker to isolate spawned fake servers
    poolOptions: { forks: { singleFork: false } },
  },
});
```

---

## P.3 Pure modules first (TDD-style)

Each of the following gets its unit test written first, then the module implementing it.

### P.3.1 `src/template.ts`

API: `substitutePort(args: string[], port: number): string[]`.

Spec rules: literal `{{port}}` only, per-element, multiple occurrences replaced, unknown `{{…}}` passes through.

Test cases (from §5.5.1):
- `["--port", "{{port}}"]` + `8080` → `["--port", "8080"]`
- `["--port={{port}}"]` + `8080` → `["--port=8080"]`
- `["{{port}}:{{port}}"]` + `8080` → `["8080:8080"]`
- `["{{ port }}"]` + `8080` → `["{{ port }}"]` (whitespace-sensitive)
- `["{{model}}"]` + `8080` → `["{{model}}"]` (unknown passes through)
- `[]` + `8080` → `[]`

### P.3.2 `src/config.ts`

API: `loadConfig(agentDir: string): LoadResult` where `LoadResult` is `{ models: ResolvedModel[]; warnings: string[] }`.

`ResolvedModel` carries the merged config with defaults filled. The function never throws on bad input — it returns `warnings: []` populated for the caller to surface.

Test cases (from §3.2, §3.3):
- Missing file → empty models, one warning.
- Malformed JSON → empty, one warning.
- Missing `providers.llamafiles` → empty, one warning.
- Empty `models: []` → empty, one warning.
- Two models with same `id` → first kept, one warning.
- Defaults filled (port=8080, args=[], env={}, reasoning=false, ...).
- `port` is `string` instead of `number` → coerce or warn (decide: warn and drop).

### P.3.3 `src/process.ts`

API:

```ts
class LlamafileSupervisor {
  constructor(deps: {
    spawn: typeof child_process.spawn;
    fetch: typeof fetch;
    now: () => number;
    setTimeout: typeof setTimeout;
    clearTimeout: typeof clearTimeout;
    setInterval: typeof setInterval;
    clearInterval: typeof clearInterval;
    log: (path: string) => WriteStream;
  });
  start(model: ResolvedModel, signal?: AbortSignal): Promise<RunningRecord>;
  stop(record: RunningRecord, opts?: { adopted?: boolean }): Promise<void>;
  probe(port: number, modelId: string): Promise<"match" | "mismatch" | "unreachable">;
  current(): RunningRecord | null;
}
```

All side-effecting primitives are injected so unit tests can swap them.

Test cases (from §5.5–§5.9):
- `start` happy path: spawn called with substituted args, fetch poll succeeds → `ready`.
- `start` times out at 120s of fake time → kill, reject.
- `start` process exits before ready → reject.
- `stop` (non-adopted): SIGTERM, exit within 5s, no SIGKILL.
- `stop` (non-adopted): no exit within 5s → SIGKILL.
- `stop` (adopted): no signals sent, only tracking cleared.
- `probe` returns `match` when JSON contains the id, `mismatch` when it doesn't, `unreachable` on connection refused.

### P.3.4 `src/log.ts`, `src/notify.ts`, `src/types.ts`

Thin. No dedicated unit tests (covered by integration). `notify.ts` exports text templates so spec wording lives in one place.

---

## P.4 Thin `index.ts`

Once §P.3 is green, rewrite `index.ts` to be the wiring layer only. Responsibilities:

1. Read config via `loadConfig(getAgentDir())`.
2. Register provider via `pi.registerProvider("llamafiles", ...)` per §4.1, with per-model `baseUrl`.
3. Construct `LlamafileSupervisor` with real I/O primitives.
4. Register handlers per §5.2:
   - `session_start` → if active model is llamafiles, run start/adopt flow (§5.3 → §5.4).
   - `model_select` → §5.4.
   - `session_shutdown` → §5.6.2 branched on `event.reason`.
5. Register `/llamafiles` command per §6.4.

`index.ts` must not contain `child_process`, `fetch`, or `setTimeout` calls directly — they all live behind `LlamafileSupervisor`. This is the seam that makes integration tests assert on a single class instead of poking at globals.

---

## P.5 Test harness

Order matters: harness before integration tests.

### P.5.1 `tests/helpers/fake-server.ts`

Node.js script, ~80 lines. CLI flags per §12.3. Built-in `http` server, no dependencies. Important behaviors:
- Print `LISTENING port=<n>` to stdout once bound. The harness reads this to confirm readiness without polling.
- Respond to `GET /v1/models` and `POST /v1/chat/completions`.
- Handle `SIGTERM` with a 100ms graceful drain, then `process.exit(0)`.
- Implement each failure flag (`--never-listen`, `--exit-on-startup`, `--die-after-ms`, `--startup-delay-ms`).

### P.5.2 `tests/helpers/free-port.ts`

`allocatePort(): Promise<number>` — bind to 0, read assigned port, close, return. Three retries on race.

### P.5.3 `tests/helpers/temp-home.ts`

`createTempHome(models: ModelsJsonContent): Promise<{ home: string, cleanup: () => Promise<void> }>`. Writes `models.json`, sets up `.pi/agent/` skeleton.

### P.5.4 `tests/helpers/pi-session.ts` (SDK harness)

```ts
const harness = await createPiSessionHarness({
  home, // from temp-home
  extensionPath: __dirname + "/../..",  // points at extension root
  confirmAnswers: { "Stop llamafile?": "yes" },  // scripted per-test
});

await harness.setModel("llamafiles", "qwen-3b-test");
await harness.waitForReady();
expect(await harness.probe(port)).toBe(true);
expect(harness.notifications).toContainEqual({ level: "success", message: /is ready/ });

await harness.dispose();  // tears down session, kills fake servers
```

Internals:
- Calls `createAgentSession({ extensions: [path], sessionManager: SessionManager.inMemory() })`.
- Overrides the UI host so `confirm` consults `confirmAnswers`, `notify`/`setStatus` push to `notifications`.
- Records every model selection through a `subscribe` callback.

### P.5.5 `tests/helpers/pi-rpc.ts` (RPC harness)

`spawn("pi", ["--mode", "rpc", "--no-session"], { env: { ...env, HOME: home } })`. Wraps stdin/stdout in a typed event stream:
- `send(cmd)` — write JSONL.
- `events: AsyncIterable<RpcEvent>` — typed projection of incoming JSONL.
- `answerNextConfirm(answer)` — when the next extension-UI confirm request lands, write the response.
- `quit()` — send `{ type: "command", command: "quit" }` (or close stdin, whichever the protocol uses).

If verifying P.0 reveals the RPC extension-UI protocol differs from what I'm sketching here, adjust this harness. The integration test files do not change.

---

## P.6 Integration tests

Order, with the minimum-viable thing each one verifies:

1. **`list-models.test.ts`** (CLI shellout): exec `pi --list-models` against a temp HOME with two llamafile models; assert both ids and the provider name appear on stdout. No fake server needed.
2. **`bad-command.test.ts`** (SDK): config points `command` at `/does/not/exist`; select the model; assert error notification with log path; `harness.current()` returns null; no leaked process.
3. **`start-fresh.test.ts`** (SDK): config with fake-server; select; assert process running; `harness.probe(port)` returns true; assert footer status `Running` and ready notification.
4. **`template-port.test.ts`** (SDK): config with `port: <random>` and `args: ["--port", "{{port}}"]`; select; verify the spawned process actually got `--port <random>` (parse fake-server's log line); change `port` in the config object, restart, verify new port wins.
5. **`switch-llamafile.test.ts`** (SDK): select A, wait for ready; select B; assert A's process gone (`process.kill(pidA, 0)` throws) and B's responsive.
6. **`switch-away.test.ts`** (SDK): select A, then set the model to a synthetic non-llamafiles model registered ad hoc in the test; assert A's process gone.
7. **`adopt-running.test.ts`** (SDK): spawn fake-server directly with model A's id; then select A in pi; assert pi did NOT spawn a second process (we count children); assert `info` notification "Adopted existing ...".
8. **`foreign-port.test.ts`** (SDK): spawn fake-server with a *different* id; select model A; assert pi prompted with `confirm` (regardless of script's answer, the v1 outcome is the same); assert no kill happened (fake-server still alive); assert error notification with the "free the port" wording.
9. **`adopt-no-stop-on-quit.test.ts`** (SDK): mirror #7 then trigger `session_shutdown` with `reason: "quit"`; assert no confirm prompt was shown and fake-server is still alive.
10. **`preselect-start.test.ts`** (SDK): construct the session with a llamafiles model already set in the initial state (mimics restore); assert spawn happens on `session_start`.
11. **`preselect-adopt.test.ts`** (SDK): variant of #10 but fake-server is already running; assert adoption fast-path.
12. **`quit-prompt.test.ts`** (RPC) — two cases:
    - Answer "yes": process is killed before pi exits.
    - Answer "no": pi exits, fake-server still alive (test cleans it up).
13. **`reload-no-prompt.test.ts`** (RPC): select model; send `/reload`; assert no confirm appeared in the event stream during the reload; after the reload, `/llamafiles` reports the same model running.

Each test ends with a `try/finally` that kills anything still listening on its allocated port.

---

## P.7 Manual smoke

Once the automated suite is green, perform the checklist in `tests/MANUAL.md`:

1. Real llamafile (one of the user's actual ones) starts; pi can chat with it; quit prompts; "yes" kills it; pi exits clean.
2. Real llamafile already running externally: pi adopts it; quitting pi leaves it running.
3. Visual: footer status text matches §6.3; confirm wording matches §6.2.

---

## P.8 Risks and how we mitigate

| Risk | Likelihood | Mitigation |
|---|---|---|
| Per-model `baseUrl` not supported by `registerProvider` | medium | P.0 verifies first. Fallback: register one provider per model, with synthetic provider names like `llamafiles-<id>`. Updates §4.2. |
| `session_shutdown` doesn't actually block pi's exit | medium | P.0 verifies. Fallback: skip the prompt on `quit`, fall back to a configurable default behavior. Updates §5.6.2. |
| Confirm timeout returns `false` on timeout, not `true` | low | P.0 verifies. Use `AbortSignal` + manual timer per the docs (we have an example in extensions.md). |
| Port allocation race causes flaky tests | medium | `allocatePort()` retries; per-test cleanup; `pool: "forks"` for vitest isolation. |
| Fake server doesn't release the port fast enough between tests | low | `afterEach` kills by PID + waits for `process.kill(pid, 0)` to throw before continuing. |
| RPC extension-UI protocol differs from sketch | medium | P.0 verifies. Harness is the only file that changes if the protocol differs. |
| `jiti` doesn't pick up `src/*.ts` when extension is loaded by path | low | Confirm during P.3 by running `pi -e .` and importing a `src/*` module. If broken, fall back to a single-file `index.ts`. |
| Tests leave orphan processes if a test crashes mid-run | medium | Global `beforeExit` in vitest setup walks the temp port allocations and `kill -9`s anything still listening. Last-resort: a guard script `tests/helpers/kill-orphans.ts` that the user can invoke. |

---

## P.9 Order of work (checklist)

The above broken into a strict order. Each item is mergeable on its own.

1. P.0 — verify pi API assumptions; update SPECS.md if anything diverges.
2. P.2 — scaffolding (`package.json`, `tsconfig.json`, `vitest.config.ts`).
3. P.3.1 + unit tests — template.ts.
4. P.3.2 + unit tests — config.ts.
5. P.3.3 + unit tests — process.ts.
6. P.3.4 — log/notify/types.
7. P.4 — rewrite index.ts on top of the modules above. Smoke test via `pi -e .`.
8. P.5.1 — fake-server.ts.
9. P.5.2–P.5.4 — port allocator, temp HOME, SDK harness.
10. P.6 tests #1–#11 — the SDK suite, in listed order.
11. P.5.5 — RPC harness.
12. P.6 tests #12–#13 — the RPC suite.
13. P.7 — manual smoke. Sign off the §11 criteria checklist.

---

## P.10 Out of scope for this plan

- Wiring CI to run the suite (organizational, not technical).
- Publishing the extension to npm.
- A `keepWarm` toggle (already in §10 of SPECS).
- Any feature not in SPECS.md §2 Goals.
