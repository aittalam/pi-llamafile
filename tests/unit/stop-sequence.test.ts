import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	LlamafileSupervisor,
	ProcessExitedError,
	StartTimeoutError,
	type LogSink,
	type SupervisorDeps,
} from "../../src/process.ts";
import type { ResolvedModel } from "../../src/types.ts";

// ----- FakeChildProcess -----

class FakeChildProcess extends EventEmitter {
	pid: number | undefined = 9999;
	exitCode: number | null = null;
	killed = false;
	stdout: Readable | null = new Readable({ read() {} });
	stderr: Readable | null = new Readable({ read() {} });
	signalsReceived: (NodeJS.Signals | number)[] = [];
	private nextKillBehavior: "exit-on-term" | "ignore-term" = "exit-on-term";

	kill(signal: NodeJS.Signals | number = "SIGTERM"): boolean {
		if (this.exitCode !== null || this.killed) return false;
		this.signalsReceived.push(signal);
		if (signal === "SIGKILL") {
			this.killed = true;
			this.exitCode = 137;
			queueMicrotask(() => this.emit("exit", 137, "SIGKILL"));
			return true;
		}
		if (signal === "SIGTERM" && this.nextKillBehavior === "exit-on-term") {
			this.exitCode = 0;
			queueMicrotask(() => this.emit("exit", 0, "SIGTERM"));
		}
		return true;
	}

	ignoreSigterm() {
		this.nextKillBehavior = "ignore-term";
	}

	/** Simulate the process dying on its own. */
	die(code: number | null, signal: NodeJS.Signals | null) {
		if (this.exitCode !== null) return;
		this.exitCode = code;
		this.emit("exit", code, signal);
	}
}

// ----- Test fixtures -----

const baseModel: ResolvedModel = {
	id: "m1",
	name: "Model One",
	command: "/bin/fake",
	args: ["--server", "--port", "{{port}}"],
	port: 18080,
	env: {},
	cwd: undefined,
	reasoning: false,
	input: ["text"],
	contextWindow: 131072,
	maxTokens: 8192,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

function makeLogSink(): LogSink & { writes: string[]; ended: boolean } {
	const writes: string[] = [];
	let ended = false;
	return {
		write(chunk) {
			writes.push(chunk);
			return true;
		},
		end() {
			ended = true;
		},
		get writes() {
			return writes;
		},
		get ended() {
			return ended;
		},
	} as LogSink & { writes: string[]; ended: boolean };
}

interface Harness {
	deps: SupervisorDeps;
	spawned: { command: string; args: string[]; options: object }[];
	fakeProc: FakeChildProcess;
	logSink: ReturnType<typeof makeLogSink>;
	probeResponses: Array<{ status: number; body: unknown } | "throw">;
	supervisor: LlamafileSupervisor;
}

function buildHarness(opts: { initialProbe?: Array<{ status: number; body: unknown } | "throw"> } = {}): Harness {
	const fakeProc = new FakeChildProcess();
	const spawned: { command: string; args: string[]; options: object }[] = [];
	const probeResponses = [...(opts.initialProbe ?? [])];
	const logSink = makeLogSink();

	const fetchMock = vi.fn(async (_input: any, _init?: any) => {
		const next = probeResponses.shift();
		if (next === undefined || next === "throw") {
			throw new Error("ECONNREFUSED");
		}
		return new Response(JSON.stringify(next.body), { status: next.status });
	}) as unknown as typeof fetch;

	const deps: SupervisorDeps = {
		spawn: ((command: string, args: string[], options: object) => {
			spawned.push({ command, args, options });
			return fakeProc as unknown as import("node:child_process").ChildProcess;
		}) as SupervisorDeps["spawn"],
		fetch: fetchMock,
		logDir: "/tmp/test-llamafile-logs",
		createLogStream: () => logSink,
		ensureLogDir: async () => {},
		readinessTimeoutMs: 200,
		readinessIntervalMs: 10,
		stopGraceMs: 50,
		probeTimeoutMs: 50,
	};

	const supervisor = new LlamafileSupervisor(deps);
	return { deps, spawned, fakeProc, logSink, probeResponses, supervisor };
}

// ===== start / readiness =====

describe("LlamafileSupervisor.start", () => {
	it("spawns with templated args and resolves once the probe matches", async () => {
		const h = buildHarness({
			initialProbe: [{ status: 200, body: { data: [{ id: "m1" }] } }],
		});

		const record = await h.supervisor.start(baseModel);

		expect(h.spawned).toHaveLength(1);
		expect(h.spawned[0].command).toBe("/bin/fake");
		expect(h.spawned[0].args).toEqual(["--server", "--port", "18080"]);
		expect(record.status).toBe("ready");
		expect(record.modelId).toBe("m1");
		expect(record.port).toBe(18080);
		expect(record.adopted).toBe(false);
		expect(record.pid).toBe(9999);
		expect(h.logSink.writes[0]).toMatch(/Starting Model One/);
	});

	it("treats a 'mismatch' probe response as ready (HTTP 2xx is enough)", async () => {
		const h = buildHarness({
			initialProbe: [{ status: 200, body: { data: [{ id: "other" }] } }],
		});
		const record = await h.supervisor.start(baseModel);
		expect(record.status).toBe("ready");
	});

	it("polls multiple times before readiness", async () => {
		const h = buildHarness({
			initialProbe: [
				"throw",
				"throw",
				{ status: 200, body: { data: [{ id: "m1" }] } },
			],
		});
		const record = await h.supervisor.start(baseModel);
		expect(record.status).toBe("ready");
	});

	it("times out and kills the process when the server never becomes ready", async () => {
		const h = buildHarness({});
		await expect(h.supervisor.start(baseModel)).rejects.toThrow(StartTimeoutError);
		expect(h.fakeProc.signalsReceived).toContain("SIGTERM");
		expect(h.supervisor.current()).toBeNull();
		expect(h.logSink.ended).toBe(true);
	});

	it("rejects when the process exits before becoming ready", async () => {
		const h = buildHarness({ initialProbe: ["throw"] });
		const startP = h.supervisor.start(baseModel);
		// Let the spawn + first probe happen, then kill the process.
		await new Promise((r) => setTimeout(r, 5));
		h.fakeProc.die(1, null);
		await expect(startP).rejects.toThrow(ProcessExitedError);
		expect(h.supervisor.current()).toBeNull();
	});

	it("honors an AbortSignal during the poll", async () => {
		const h = buildHarness({});
		const controller = new AbortController();
		const startP = h.supervisor.start(baseModel, { signal: controller.signal });
		await new Promise((r) => setTimeout(r, 5));
		controller.abort();
		await expect(startP).rejects.toBeDefined();
		expect(h.fakeProc.signalsReceived).toContain("SIGTERM");
		expect(h.supervisor.current()).toBeNull();
	});
});

// ===== probe =====

describe("LlamafileSupervisor.probe", () => {
	it("returns 'match' when the id is in data[]", async () => {
		const h = buildHarness({
			initialProbe: [{ status: 200, body: { data: [{ id: "m1" }, { id: "m2" }] } }],
		});
		expect(await h.supervisor.probe(18080, "m1")).toBe("match");
	});

	it("returns 'mismatch' when the id is missing from data[]", async () => {
		const h = buildHarness({
			initialProbe: [{ status: 200, body: { data: [{ id: "other" }] } }],
		});
		expect(await h.supervisor.probe(18080, "m1")).toBe("mismatch");
	});

	it("returns 'unreachable' when fetch throws", async () => {
		const h = buildHarness({ initialProbe: ["throw"] });
		expect(await h.supervisor.probe(18080, "m1")).toBe("unreachable");
	});

	it("returns 'unreachable' on non-2xx", async () => {
		const h = buildHarness({
			initialProbe: [{ status: 500, body: { error: "x" } }],
		});
		expect(await h.supervisor.probe(18080, "m1")).toBe("unreachable");
	});
});

// ===== stop =====

describe("LlamafileSupervisor.stop", () => {
	let warn: ReturnType<typeof vi.spyOn> | undefined;
	beforeEach(() => {
		warn = vi.spyOn(console, "warn").mockImplementation(() => {}) as ReturnType<typeof vi.spyOn>;
	});
	afterEach(() => warn?.mockRestore());

	it("sends SIGTERM and resolves when the process exits gracefully", async () => {
		const h = buildHarness({
			initialProbe: [{ status: 200, body: { data: [{ id: "m1" }] } }],
		});
		await h.supervisor.start(baseModel);
		await h.supervisor.stop();
		expect(h.fakeProc.signalsReceived).toEqual(["SIGTERM"]);
		expect(h.supervisor.current()).toBeNull();
		expect(h.logSink.ended).toBe(true);
	});

	it("escalates to SIGKILL when the process ignores SIGTERM past the grace period", async () => {
		const h = buildHarness({
			initialProbe: [{ status: 200, body: { data: [{ id: "m1" }] } }],
		});
		await h.supervisor.start(baseModel);
		h.fakeProc.ignoreSigterm();
		await h.supervisor.stop();
		expect(h.fakeProc.signalsReceived).toEqual(["SIGTERM", "SIGKILL"]);
		expect(h.supervisor.current()).toBeNull();
	});

	it("is a no-op for adopted records (no signals sent)", async () => {
		const h = buildHarness({});
		h.supervisor.adopt("m1", 18080);
		await h.supervisor.stop();
		expect(h.fakeProc.signalsReceived).toEqual([]);
		expect(h.supervisor.current()).toBeNull();
	});

	it("is a no-op when the process has already exited", async () => {
		const h = buildHarness({
			initialProbe: [{ status: 200, body: { data: [{ id: "m1" }] } }],
		});
		await h.supervisor.start(baseModel);
		h.fakeProc.die(0, null);
		await new Promise((r) => setTimeout(r, 5));
		await h.supervisor.stop();
		expect(h.fakeProc.signalsReceived).toEqual([]);
		// supervisor.record was cleared by the crash listener.
		expect(h.supervisor.current()).toBeNull();
	});
});

// ===== detach =====

describe("LlamafileSupervisor.detach", () => {
	it("clears tracking without sending signals", async () => {
		const h = buildHarness({
			initialProbe: [{ status: 200, body: { data: [{ id: "m1" }] } }],
		});
		await h.supervisor.start(baseModel);
		h.supervisor.detach();
		expect(h.fakeProc.signalsReceived).toEqual([]);
		expect(h.supervisor.current()).toBeNull();
		expect(h.logSink.ended).toBe(true);
	});

	it("is a no-op when no record is tracked", () => {
		const h = buildHarness({});
		expect(() => h.supervisor.detach()).not.toThrow();
		expect(h.supervisor.current()).toBeNull();
	});
});

// ===== adopt =====

describe("LlamafileSupervisor.adopt", () => {
	it("registers an adopted record without spawning", () => {
		const h = buildHarness({});
		const rec = h.supervisor.adopt("m1", 18080);
		expect(rec.adopted).toBe(true);
		expect(rec.status).toBe("ready");
		expect(rec.pid).toBeNull();
		expect(h.spawned).toEqual([]);
	});

	it("refuses to adopt when something is already tracked", async () => {
		const h = buildHarness({
			initialProbe: [{ status: 200, body: { data: [{ id: "m1" }] } }],
		});
		await h.supervisor.start(baseModel);
		expect(() => h.supervisor.adopt("m2", 9090)).toThrow();
	});
});

// ===== crash-after-ready =====

describe("LlamafileSupervisor crash-after-ready", () => {
	it("invokes onCrash and clears tracking when the process dies after ready", async () => {
		const h = buildHarness({
			initialProbe: [{ status: 200, body: { data: [{ id: "m1" }] } }],
		});
		const crashed: ProcessExitedError[] = [];
		await h.supervisor.start(baseModel, { onCrash: (err) => crashed.push(err) });
		h.fakeProc.die(137, "SIGKILL");
		await new Promise((r) => setTimeout(r, 5));
		expect(crashed).toHaveLength(1);
		expect(crashed[0].code).toBe(137);
		expect(crashed[0].signal).toBe("SIGKILL");
		expect(h.supervisor.current()).toBeNull();
	});
});
