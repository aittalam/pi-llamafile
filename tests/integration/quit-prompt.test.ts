/**
 * §11.5 — Quitting pi while a llamafile we started is running prompts the
 * user. Yes-path stops the process; No-path leaves it running.
 *
 * Driver: RPC (we want to exercise the real CLI shutdown sequence and the
 * extension_ui_request/response round-trip).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeServerCmd } from "../helpers/fake-server-cmd.ts";
import { allocatePort } from "../helpers/free-port.ts";
import { createRpcHarness, type RpcHarness } from "../helpers/pi-rpc.ts";
import { createTempHome, type TempHome } from "../helpers/temp-home.ts";

let home: TempHome;
let harness: RpcHarness;
let port: number;

beforeEach(async () => {
	port = await allocatePort();
	const cmd = fakeServerCmd("quit-model");
	home = createTempHome({
		models: [
			{ id: "quit-model", name: "Quit Model", command: cmd.command, args: cmd.args, port },
		],
	});
});

afterEach(async () => {
	await harness?.dispose();
	home?.cleanup();
	// The No-branch deliberately leaves the fake-server alive; clean it up
	// here so it does not pollute other test files' port space.
	await killByPort(port);
});

async function killByPort(p: number): Promise<void> {
	const { spawn } = await import("node:child_process");
	try {
		await new Promise<void>((resolve) => {
			const proc = spawn("sh", ["-c", `lsof -ti tcp:${p} 2>/dev/null | xargs -r kill -9 2>/dev/null; true`]);
			proc.once("exit", () => resolve());
			proc.once("error", () => resolve());
		});
	} catch {
		/* best-effort */
	}
}

async function probePort(p: number): Promise<boolean> {
	try {
		const res = await fetch(`http://127.0.0.1:${p}/v1/models`, { signal: AbortSignal.timeout(500) });
		return res.ok;
	} catch {
		return false;
	}
}

async function waitForProbe(p: number, desired: boolean, timeoutMs = 5_000): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if ((await probePort(p)) === desired) return true;
		await new Promise((r) => setTimeout(r, 100));
	}
	return (await probePort(p)) === desired;
}

describe("§11.5 quit prompt", () => {
	it("Yes branch: stops the process on quit", async () => {
		harness = await createRpcHarness({
			tempHome: home,
			confirmAnswers: { "Stop llamafile?": true },
		});
		await harness.send({ id: "1", type: "set_model", provider: "llamafiles", modelId: "quit-model" });
		const ready = await waitForProbe(port, true, 15_000);
		expect(ready).toBe(true);

		harness.closeStdin();
		// Wait for the confirm to surface AND the process to die.
		const promptShown = await new Promise<boolean>((resolve) => {
			const deadline = Date.now() + 10_000;
			const timer = setInterval(() => {
				if (harness.confirms.length > 0 || Date.now() > deadline) {
					clearInterval(timer);
					resolve(harness.confirms.length > 0);
				}
			}, 50);
		});
		expect(promptShown).toBe(true);

		const stopped = await waitForProbe(port, false, 10_000);
		expect(stopped).toBe(true);
	});

	it("No branch: leaves the process running on quit", async () => {
		harness = await createRpcHarness({
			tempHome: home,
			confirmAnswers: { "Stop llamafile?": false },
		});
		await harness.send({ id: "1", type: "set_model", provider: "llamafiles", modelId: "quit-model" });
		const ready = await waitForProbe(port, true, 15_000);
		expect(ready).toBe(true);

		harness.closeStdin();

		// Wait for the prompt to appear, then for pi to exit while the
		// fake-server keeps running.
		const promptShown = await new Promise<boolean>((resolve) => {
			const deadline = Date.now() + 10_000;
			const timer = setInterval(() => {
				if (harness.confirms.length > 0 || Date.now() > deadline) {
					clearInterval(timer);
					resolve(harness.confirms.length > 0);
				}
			}, 50);
		});
		expect(promptShown).toBe(true);

		// Give pi a moment to finalize shutdown.
		await new Promise((r) => setTimeout(r, 1500));

		// Fake server must still be listening.
		expect(await probePort(port)).toBe(true);
	});
});
