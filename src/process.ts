/**
 * LlamafileSupervisor — owns at most one running llamafile process.
 *
 * All I/O (spawn, fetch, timers, log stream creation) is injected so the
 * supervisor is unit-testable without spawning real processes.
 *
 * Behavior implements SPECS §5.5–§5.9 and §5.4 step 3 (probe semantics).
 */

import type { ChildProcess } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { substitutePort } from "./template.ts";
import type { ResolvedModel, RunningRecord } from "./types.ts";

// ----- Injected primitives -----

/**
 * Minimal `child_process.spawn` shape. We use only the parts listed below.
 * In production, pass `child_process.spawn`. In tests, pass a fake.
 */
export type SpawnFn = (
	command: string,
	args: string[],
	options: {
		cwd?: string;
		env: NodeJS.ProcessEnv;
		stdio: ["ignore", "pipe", "pipe"];
	},
) => ChildProcess;

/** Writable stream sink for spawned-process stdio. */
export interface LogSink {
	write(chunk: string): boolean;
	end(): void;
}

export interface SupervisorDeps {
	spawn: SpawnFn;
	fetch: typeof fetch;
	logDir: string;
	/** Create a write stream at `path` for the spawned process's stdout+stderr. */
	createLogStream: (path: string) => LogSink;
	/** Ensure logDir exists (typically `mkdir -p`). */
	ensureLogDir: (path: string) => Promise<void>;
	/** Optional clock primitives for tests. Defaults to globals. */
	setTimeoutFn?: typeof setTimeout;
	clearTimeoutFn?: typeof clearTimeout;
	now?: () => number;
	/** Internal timings; defaults match SPECS. Override for fast tests. */
	readinessTimeoutMs?: number;
	readinessIntervalMs?: number;
	stopGraceMs?: number;
	probeTimeoutMs?: number;
}

// ----- Probe and start errors -----

export type ProbeResult = "match" | "mismatch" | "unreachable";

export class StartTimeoutError extends Error {
	constructor(modelId: string, ms: number) {
		super(`${modelId} failed to start within ${ms}ms`);
		this.name = "StartTimeoutError";
	}
}

export class ProcessExitedError extends Error {
	constructor(
		modelId: string,
		public code: number | null,
		public signal: NodeJS.Signals | null,
		public logPath: string | null,
	) {
		const where = logPath ? ` (log: ${logPath})` : "";
		super(`${modelId} exited (code=${code}, signal=${signal})${where}`);
		this.name = "ProcessExitedError";
	}
}

export class SpawnFailedError extends Error {
	constructor(modelId: string, cause: Error, public logPath: string | null) {
		const where = logPath ? ` (log: ${logPath})` : "";
		super(`Failed to spawn ${modelId}: ${cause.message}${where}`);
		this.name = "SpawnFailedError";
		this.cause = cause;
	}
}

// ----- Internal running tracking -----

interface InternalRecord {
	modelId: string;
	port: number;
	pid: number | null;
	startedAt: number;
	status: "starting" | "ready";
	adopted: boolean;
	logPath: string | null;
	proc: ChildProcess | null;
	logSink: LogSink | null;
	/** Forwarded callbacks. Set by callers via onCrash. */
	onCrash?: (err: ProcessExitedError) => void;
	crashListenerInstalled: boolean;
}

// ----- The supervisor -----

export class LlamafileSupervisor {
	private record: InternalRecord | null = null;
	private readonly setTimeoutFn: typeof setTimeout;
	private readonly clearTimeoutFn: typeof clearTimeout;
	private readonly now: () => number;
	private readonly readinessTimeoutMs: number;
	private readonly readinessIntervalMs: number;
	private readonly stopGraceMs: number;
	private readonly probeTimeoutMs: number;

	constructor(private readonly deps: SupervisorDeps) {
		this.setTimeoutFn = deps.setTimeoutFn ?? setTimeout;
		this.clearTimeoutFn = deps.clearTimeoutFn ?? clearTimeout;
		this.now = deps.now ?? Date.now;
		this.readinessTimeoutMs = deps.readinessTimeoutMs ?? 120_000;
		this.readinessIntervalMs = deps.readinessIntervalMs ?? 1_000;
		this.stopGraceMs = deps.stopGraceMs ?? 5_000;
		this.probeTimeoutMs = deps.probeTimeoutMs ?? 1_000;
	}

	current(): RunningRecord | null {
		if (!this.record) return null;
		return {
			modelId: this.record.modelId,
			port: this.record.port,
			pid: this.record.pid,
			startedAt: this.record.startedAt,
			status: this.record.status,
			adopted: this.record.adopted,
			logPath: this.record.logPath,
		};
	}

	/**
	 * GET <baseUrl>/v1/models with a short timeout and check whether the
	 * advertised model ids include `modelId`.
	 *
	 * Returns:
	 *   "match"       — HTTP 2xx and `data[].id` includes `modelId`
	 *   "mismatch"    — HTTP 2xx but `modelId` not in `data[]`
	 *   "unreachable" — connection refused, timeout, or non-2xx response
	 */
	async probe(port: number, modelId: string): Promise<ProbeResult> {
		const url = `http://localhost:${port}/v1/models`;
		const controller = new AbortController();
		const timer = this.setTimeoutFn(() => controller.abort(), this.probeTimeoutMs);
		try {
			const res = await this.deps.fetch(url, { signal: controller.signal });
			if (!res.ok) return "unreachable";
			const body = (await res.json()) as { data?: Array<{ id?: string }> };
			const ids = body?.data?.map((m) => m?.id).filter((s): s is string => typeof s === "string") ?? [];
			return ids.includes(modelId) ? "match" : "mismatch";
		} catch {
			return "unreachable";
		} finally {
			this.clearTimeoutFn(timer);
		}
	}

	/**
	 * Adopt an externally-running server we just probed as "match".
	 * No process management is done — we just record the fact.
	 */
	adopt(modelId: string, port: number): RunningRecord {
		if (this.record) {
			throw new Error("Supervisor already tracking a process; stop first");
		}
		this.record = {
			modelId,
			port,
			pid: null,
			startedAt: this.now(),
			status: "ready",
			adopted: true,
			logPath: null,
			proc: null,
			logSink: null,
			crashListenerInstalled: false,
		};
		return this.current()!;
	}

	/**
	 * Spawn the configured command and wait for the readiness probe to succeed.
	 *
	 * Honors `signal` (e.g., pi's `ctx.signal`) — abort kills the process and
	 * rejects.
	 *
	 * On success returns a RunningRecord with status=ready. On failure the
	 * supervisor has no record set.
	 */
	async start(
		model: ResolvedModel,
		options: { signal?: AbortSignal; onCrash?: (err: ProcessExitedError) => void } = {},
	): Promise<RunningRecord> {
		if (this.record) {
			throw new Error("Supervisor already tracking a process; stop first");
		}

		const logPath = join(this.deps.logDir, `${model.id}.log`);
		await this.deps.ensureLogDir(this.deps.logDir);
		const logSink = this.deps.createLogStream(logPath);
		logSink.write(`\n--- ${new Date(this.now()).toISOString()} Starting ${model.name} ---\n`);

		const resolvedArgs = substitutePort(model.args, model.port);
		const env: NodeJS.ProcessEnv = { ...process.env, ...model.env };

		let proc: ChildProcess;
		try {
			proc = this.deps.spawn(model.command, resolvedArgs, {
				cwd: model.cwd,
				env,
				stdio: ["ignore", "pipe", "pipe"],
			});
		} catch (err) {
			logSink.end();
			throw new SpawnFailedError(model.id, err as Error, logPath);
		}

		// Forward stdio to the log sink. We subscribe to data events instead of
		// .pipe() so any LogSink with .write/.end works, keeping the test seam
		// minimal (no need to mock a full Writable stream).
		const forward = (chunk: Buffer | string) => {
			logSink.write(typeof chunk === "string" ? chunk : chunk.toString("utf-8"));
		};
		proc.stdout?.on("data", forward);
		proc.stderr?.on("data", forward);

		this.record = {
			modelId: model.id,
			port: model.port,
			pid: proc.pid ?? null,
			startedAt: this.now(),
			status: "starting",
			adopted: false,
			logPath,
			proc,
			logSink,
			crashListenerInstalled: false,
		};

		try {
			await this.waitForReady(model, proc, logPath, options.signal);
		} catch (err) {
			// Best-effort kill if still alive.
			if (proc.exitCode === null && !proc.killed) {
				try {
					proc.kill("SIGTERM");
				} catch {
					/* ignore */
				}
			}
			logSink.end();
			this.record = null;
			throw err;
		}

		this.record.status = "ready";
		this.installCrashListener(options.onCrash);
		return this.current()!;
	}

	private installCrashListener(onCrash?: (err: ProcessExitedError) => void): void {
		if (!this.record || this.record.adopted) return;
		if (this.record.crashListenerInstalled) return;
		const rec = this.record;
		const proc = rec.proc;
		if (!proc) return;
		rec.crashListenerInstalled = true;
		rec.onCrash = onCrash;
		const handler = (code: number | null, signal: NodeJS.Signals | null) => {
			// Ignore if we already cleaned up (stop() runs).
			if (this.record !== rec) return;
			const logPath = rec.logPath;
			rec.logSink?.end();
			this.record = null;
			onCrash?.(new ProcessExitedError(rec.modelId, code, signal, logPath));
		};
		proc.once("exit", handler);
	}

	private async waitForReady(
		model: ResolvedModel,
		proc: ChildProcess,
		logPath: string,
		signal?: AbortSignal,
	): Promise<void> {
		const deadline = this.now() + this.readinessTimeoutMs;
		while (true) {
			if (signal?.aborted) {
				throw new Error(`Start aborted for ${model.id}`);
			}
			if (proc.exitCode !== null || proc.killed) {
				// Process died before ready.
				throw new ProcessExitedError(model.id, proc.exitCode, null, logPath);
			}
			const result = await this.probe(model.port, model.id);
			if (result === "match" || result === "mismatch") {
				// Server responds. Even "mismatch" is unexpected but means a
				// server is up; we still treat it as ready because pi will
				// surface a clearer error on first request. Spec §5.7 is
				// silent on this corner case; readiness is "HTTP 2xx".
				return;
			}
			if (this.now() >= deadline) {
				throw new StartTimeoutError(model.id, this.readinessTimeoutMs);
			}
			await this.sleep(this.readinessIntervalMs, signal);
		}
	}

	private sleep(ms: number, signal?: AbortSignal): Promise<void> {
		return new Promise((resolve, reject) => {
			if (signal?.aborted) {
				reject(new Error("aborted"));
				return;
			}
			const timer = this.setTimeoutFn(() => {
				signal?.removeEventListener("abort", onAbort);
				resolve();
			}, ms);
			const onAbort = () => {
				this.clearTimeoutFn(timer);
				reject(new Error("aborted"));
			};
			signal?.addEventListener("abort", onAbort, { once: true });
		});
	}

	/**
	 * Drop tracking of the current record without sending any signals.
	 *
	 * Used by the extension for non-quit `session_shutdown` reasons (§5.6.2):
	 * the OS process keeps running, the next extension instance re-adopts it
	 * via `session_start` -> probe match. The log stream is closed.
	 *
	 * Safe to call when no record is tracked (no-op).
	 */
	detach(): void {
		const rec = this.record;
		if (!rec) return;
		this.record = null;
		rec.logSink?.end();
	}

	/**
	 * Stop the tracked process.
	 *
	 * - Adopted records: just clear tracking (no signals sent).
	 * - Owned records: SIGTERM, wait up to `stopGraceMs`, then SIGKILL.
	 * - If proc already exited: clear and return.
	 */
	async stop(): Promise<void> {
		const rec = this.record;
		if (!rec) return;
		this.record = null;

		if (rec.adopted) {
			rec.logSink?.end();
			return;
		}

		const proc = rec.proc;
		if (!proc) {
			rec.logSink?.end();
			return;
		}

		if (proc.exitCode !== null || proc.killed) {
			rec.logSink?.end();
			return;
		}

		await new Promise<void>((resolve) => {
			let killed = false;
			const timer = this.setTimeoutFn(() => {
				if (killed) return;
				killed = true;
				try {
					proc.kill("SIGKILL");
				} catch {
					/* ignore */
				}
				resolve();
			}, this.stopGraceMs);
			proc.once("exit", () => {
				if (killed) return;
				killed = true;
				this.clearTimeoutFn(timer);
				resolve();
			});
			try {
				proc.kill("SIGTERM");
			} catch {
				killed = true;
				this.clearTimeoutFn(timer);
				resolve();
			}
		});

		rec.logSink?.write(
			`--- ${new Date(this.now()).toISOString()} Process exited ---\n`,
		);
		rec.logSink?.end();
	}
}

/** Helper for production wiring: ensure a directory exists. */
export async function ensureDir(path: string): Promise<void> {
	await mkdir(path, { recursive: true });
}
