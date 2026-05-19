/**
 * RPC harness for integration tests.
 *
 * Spawns `pi --mode rpc` against a temp HOME, communicates via JSONL on
 * stdin/stdout, and surfaces extension UI requests so tests can script
 * confirm answers.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { createInterface, type Interface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import type { TempHome } from "./temp-home.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const EXTENSION_PATH = resolve(__dirname, "..", "..");

export interface RpcEvent {
	type: string;
	[key: string]: unknown;
}

export interface ConfirmRequest {
	title: string;
	message: string;
}

export interface RpcHarnessOptions {
	tempHome: TempHome;
	/** Map of confirm dialog title -> answer. */
	confirmAnswers?: Record<string, boolean>;
}

export interface RpcHarness {
	events: RpcEvent[];
	confirms: ConfirmRequest[];
	send(command: any): Promise<void>;
	waitForEvent(predicate: (e: RpcEvent) => boolean, timeoutMs?: number): Promise<RpcEvent | null>;
	closeStdin(): void;
	pid(): number | undefined;
	dispose(): Promise<void>;
}

const PI_BIN = "pi";

export async function createRpcHarness(options: RpcHarnessOptions): Promise<RpcHarness> {
	const { tempHome, confirmAnswers = {} } = options;
	const events: RpcEvent[] = [];
	const confirms: ConfirmRequest[] = [];

	const proc = spawn(
		PI_BIN,
		["--mode", "rpc", "--no-session", "-e", EXTENSION_PATH],
		{
			env: { ...process.env, HOME: tempHome.home },
			stdio: ["pipe", "pipe", "pipe"],
		},
	);

	let rl: Interface | null = null;
	if (proc.stdout) {
		rl = createInterface({ input: proc.stdout });
		rl.on("line", (line) => {
			let parsed: any;
			try {
				parsed = JSON.parse(line);
			} catch {
				return;
			}
			events.push(parsed);
			// Auto-answer extension_ui_request:confirm.
			if (parsed?.type === "extension_ui_request" && parsed.method === "confirm") {
				confirms.push({ title: parsed.title, message: parsed.message });
				const answer = confirmAnswers[parsed.title] ?? false;
				const resp = {
					type: "extension_ui_response",
					id: parsed.id,
					confirmed: answer,
				};
				proc.stdin?.write(`${JSON.stringify(resp)}\n`);
			}
		});
	}

	proc.stderr?.on("data", (chunk: Buffer) => {
		// Surface for debugging without polluting normal runs.
		if (process.env.LLAMAFILES_RPC_DEBUG) {
			process.stderr.write(`[pi-rpc-stderr] ${chunk.toString()}`);
		}
	});

	// Wait briefly for the process to be ready (we don't have an explicit
	// "ready" event from RPC mode; the first JSON line tells us it's alive).
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("pi --mode rpc never produced output")), 8000);
		const check = setInterval(() => {
			if (events.length > 0 || proc.exitCode !== null) {
				clearInterval(check);
				clearTimeout(timer);
				resolve();
			}
		}, 50);
		proc.once("error", (err) => {
			clearInterval(check);
			clearTimeout(timer);
			reject(err);
		});
	});

	return {
		events,
		confirms,
		async send(command) {
			if (!proc.stdin) throw new Error("stdin not open");
			proc.stdin.write(`${JSON.stringify(command)}\n`);
			// Yield so any synchronous response can arrive before next assert.
			await new Promise((r) => setTimeout(r, 50));
		},
		async waitForEvent(predicate, timeoutMs = 10_000) {
			const deadline = Date.now() + timeoutMs;
			while (Date.now() < deadline) {
				const found = events.find(predicate);
				if (found) return found;
				await new Promise((r) => setTimeout(r, 50));
			}
			return events.find(predicate) ?? null;
		},
		closeStdin() {
			proc.stdin?.end();
		},
		pid() {
			return proc.pid;
		},
		async dispose() {
			rl?.close();
			if (proc.exitCode === null && !proc.killed) {
				try {
					proc.kill("SIGTERM");
				} catch {
					/* ignore */
				}
			}
			await new Promise<void>((resolve) => {
				if (proc.exitCode !== null) {
					resolve();
					return;
				}
				const timer = setTimeout(() => {
					try {
						proc.kill("SIGKILL");
					} catch {
						/* ignore */
					}
					resolve();
				}, 2000);
				proc.once("exit", () => {
					clearTimeout(timer);
					resolve();
				});
			});
		},
	};
}

export type { ChildProcess };
