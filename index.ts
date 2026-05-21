/**
 * Llamafiles provider extension for pi.
 *
 * See SPECS.md for the contract. P.0 verified the pi APIs we rely on:
 *   1. `pi.registerProvider` accepts per-model `baseUrl`            (holds)
 *   2. `ctx.model` exposes the active model at session_start         (holds)
 *   3. `ctx.ui.confirm` timeout returns `false` on timeout            (workaround: AbortSignal)
 *   4. `session_shutdown` handlers are awaited before pi exits        (holds)
 *   5. `ctx.signal` available during agent events                     (holds)
 *   6. SDK loads extensions via DefaultResourceLoader paths           (holds)
 *   7. RPC surfaces extension_ui_request/response                     (holds)
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { spawn } from "node:child_process";
import { loadConfig } from "./src/config.ts";
import { createFileLogStream, DEFAULT_LOG_DIR } from "./src/log.ts";
import { messages } from "./src/notify.ts";
import {
	ensureDir,
	LlamafileSupervisor,
	SpawnFailedError,
	StartTimeoutError,
	type ProcessExitedError,
} from "./src/process.ts";
import type { ResolvedModel, ResolvedProvider } from "./src/types.ts";

/** Minimal structural type covering the fields we read on the current model. */
interface ModelLike {
	id: string;
	provider: string;
}

const STATUS_KEY = "llamafiles";
// Matches LlamafileSupervisor's default `stopGraceMs`; if we wait longer
// than this for stop() to resolve, the supervisor escalated to SIGKILL.
const STOP_GRACE_MS = 5_000;

/**
 * Write a line of progress text to stderr.
 *
 * Used only by the shutdown handler. We bypass `ctx.ui` because pi's
 * interactive mode tears down the TUI before `session_shutdown` fires —
 * the UI cannot render notifications by then. Stderr is in cooked mode
 * post-teardown and is visible to the user in interactive mode; in RPC
 * mode it is separate from the JSONL stdout channel and does not pollute
 * the protocol.
 *
 * Visible for tests via the OPT_OUT env var (so test suites can capture
 * deterministically by overriding writeShutdownProgress in our own code
 * path). The override is set by the SDK harness.
 */
function writeShutdownProgress(line: string): void {
	const override = (globalThis as { __llamafilesWriteShutdownProgress?: (s: string) => void })
		.__llamafilesWriteShutdownProgress;
	if (override) {
		override(line);
		return;
	}
	process.stderr.write(`${line}\n`);
}

export default function llamafilesExtension(pi: ExtensionAPI): void {
	const { provider, warnings } = loadConfig(getAgentDir());
	for (const w of warnings) {
		console.warn(`[llamafiles] ${w}`);
	}
	if (!provider) return;

	pi.registerProvider("llamafiles", {
		baseUrl: provider.baseUrl,
		apiKey: provider.apiKey,
		api: provider.api as any,
		models: provider.models.map((m) => ({
			id: m.id,
			name: m.name,
			baseUrl: `http://localhost:${m.port}/v1`,
			reasoning: m.reasoning,
			input: m.input,
			cost: m.cost,
			contextWindow: m.contextWindow,
			maxTokens: m.maxTokens,
			compat: provider.compat as any,
		})),
	});

	const supervisor = new LlamafileSupervisor({
		spawn,
		fetch,
		logDir: DEFAULT_LOG_DIR,
		createLogStream: createFileLogStream,
		ensureLogDir: ensureDir,
	});

	// Test-only side channel. Lets the integration test suite read the
	// supervisor's tracked pid without us spawning lsof. Enabled only when
	// the env var below is set, which the test harness sets.
	if (process.env.LLAMAFILES_TEST_HOOK) {
		(globalThis as any).__llamafilesTestSupervisor = supervisor;
	}

	const byId = new Map<string, ResolvedModel>(provider.models.map((m) => [m.id, m]));

	/**
	 * Tracks an in-flight start so concurrent triggers (session_start +
	 * model_select on restore) coalesce instead of fighting each other.
	 * SPECS §5.3 mentions this race but is silent on the implementation; the
	 * design choice here is to await the pending start.
	 */
	let pendingStart: { modelId: string; promise: Promise<void> } | null = null;

	async function startOrAdopt(model: ResolvedModel, ctx: ExtensionContext): Promise<void> {
		const current = supervisor.current();
		if (current && current.modelId === model.id) {
			if (current.status === "ready") {
				ctx.ui.notify(messages.alreadyRunning(model.name), "info");
				return;
			}
			// Status "starting" with the same id: defer to the in-flight start.
			if (pendingStart?.modelId === model.id) {
				await pendingStart.promise;
				return;
			}
		}

		if (current) {
			await supervisor.stop();
			ctx.ui.setStatus(STATUS_KEY, undefined);
		}

		// Adoption probe first (SPECS §5.4 step 3).
		const probe = await supervisor.probe(model.port, model.id);
		if (probe === "match") {
			supervisor.adopt(model.id, model.port);
			ctx.ui.setStatus(STATUS_KEY, messages.runningStatus(model.name));
			ctx.ui.notify(messages.adopted(model.name, model.port), "info");
			return;
		}
		if (probe === "mismatch") {
			// Foreign server on the port. Prompt the user; either answer is
			// "abort and tell them" in v1.
			let otherId = "another model";
			try {
				const res = await fetch(`http://localhost:${model.port}/v1/models`);
				const body = (await res.json()) as { data?: Array<{ id?: string }> };
				otherId = body?.data?.[0]?.id ?? otherId;
			} catch {
				/* keep default label */
			}
			await ctx.ui.confirm(
				messages.foreignServerTitle,
				messages.foreignServerBody(model.port, otherId, model.name),
			);
			ctx.ui.notify(messages.foreignServerInstructions(model.port, model.name), "error");
			return;
		}

		ctx.ui.setStatus(STATUS_KEY, messages.startingStatus(model.name));
		try {
			const onCrash = (err: ProcessExitedError) => {
				ctx.ui.setStatus(STATUS_KEY, undefined);
				ctx.ui.notify(
					messages.crash(model.name, err.code, err.signal, err.logPath),
					"error",
				);
			};
			const startP = supervisor
				.start(model, { signal: ctx.signal, onCrash })
				.then(() => {});
			pendingStart = { modelId: model.id, promise: startP };
			await startP;
			ctx.ui.setStatus(STATUS_KEY, messages.runningStatus(model.name));
			ctx.ui.notify(messages.ready(model.name), "info");
		} catch (err) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
			const reason = err instanceof Error ? err.message : String(err);
			const logPath =
				err instanceof StartTimeoutError
					? supervisor.current()?.logPath ?? null
					: err instanceof SpawnFailedError
						? err.logPath
						: null;
			ctx.ui.notify(messages.startFailed(model.name, reason, logPath), "error");
		} finally {
			if (pendingStart?.modelId === model.id) pendingStart = null;
		}
	}

	function isLlamafilesModel(model: ModelLike | undefined): boolean {
		return !!model && model.provider === "llamafiles";
	}

	pi.on("session_start", async (_event, ctx) => {
		const m = ctx.model;
		if (!isLlamafilesModel(m)) return;
		const model = byId.get(m!.id);
		if (!model) {
			ctx.ui.notify(messages.modelNotConfigured(m!.id), "error");
			return;
		}
		await startOrAdopt(model, ctx);
	});

	pi.on("model_select", async (event, ctx) => {
		if (!isLlamafilesModel(event.model)) {
			// Switching away from llamafiles — stop the running process (no prompt).
			if (supervisor.current()) {
				await supervisor.stop();
				ctx.ui.setStatus(STATUS_KEY, undefined);
			}
			return;
		}
		const model = byId.get(event.model.id);
		if (!model) {
			ctx.ui.notify(messages.modelNotConfigured(event.model.id), "error");
			return;
		}
		await startOrAdopt(model, ctx);
	});

	pi.on("session_shutdown", async (event, ctx) => {
		const rec = supervisor.current();
		if (!rec) return;

		// Non-quit teardown reasons: detach silently so the next extension
		// instance can re-adopt via session_start.
		if (event.reason !== "quit") {
			ctx.ui.setStatus(STATUS_KEY, undefined);
			supervisor.detach();
			return;
		}

		// Adopted processes: never stop, no progress lines (we are not the
		// owner of that process).
		if (rec.adopted) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
			supervisor.detach();
			return;
		}

		// Owned process on quit: always stop. We cannot prompt here — pi's
		// interactive mode tears down the TUI before session_shutdown fires
		// (see NOTES.md). Write visible progress to stderr instead so the
		// user knows what is happening during the wait.
		const model = byId.get(rec.modelId);
		const name = model?.name ?? rec.modelId;
		const startedAt = Date.now();
		writeShutdownProgress(messages.stoppingOnQuit(name, rec.pid));
		await supervisor.stop();
		const elapsedMs = Date.now() - startedAt;
		const forced = elapsedMs >= STOP_GRACE_MS;
		writeShutdownProgress(messages.stoppedOnQuit(name, forced));
		ctx.ui.setStatus(STATUS_KEY, undefined);
	});

	pi.registerCommand("llamafiles", {
		description: "Show llamafile server status",
		handler: async (_args, ctx) => {
			const rec = supervisor.current();
			if (!rec) {
				ctx.ui.notify(messages.statusNothing, "info");
				return;
			}
			const name = byId.get(rec.modelId)?.name ?? rec.modelId;
			ctx.ui.notify(
				messages.statusRunning(name, rec.modelId, rec.port, rec.pid, rec.status, rec.adopted),
				"info",
			);
		},
	});
}

