/**
 * §11.5 — Quitting pi while a llamafile we started is running prompts the
 * user. Yes-path stops the process; No-path leaves it running.
 *
 * Driver: SDK. We trigger session_shutdown(quit) directly. The thing
 * under test is the extension's handler (prompt wording, default Yes via
 * AbortSignal timeout, kill-or-keep policy) — not pi's CLI signal flow.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeServerCmd } from "../helpers/fake-server-cmd.ts";
import { allocatePort } from "../helpers/free-port.ts";
import { createPiHarness, type PiHarness } from "../helpers/pi-session.ts";
import { createTempHome, type TempHome } from "../helpers/temp-home.ts";
import { waitFor } from "../helpers/wait-for.ts";

let home: TempHome;
let harness: PiHarness;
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

let leakedPid: number | null = null;

afterEach(async () => {
	// Capture the still-tracked or recently-detached pid BEFORE dispose so
	// we can kill the leaked process via Node's process.kill (no spawn,
	// which avoids confusing tinypool's worker-exit watchdog).
	const pid = leakedPid;
	leakedPid = null;
	await harness?.dispose();
	home?.cleanup();
	if (pid !== null) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			/* already dead */
		}
	}
});

async function probe(p: number): Promise<boolean> {
	try {
		const res = await fetch(`http://127.0.0.1:${p}/v1/models`, { signal: AbortSignal.timeout(500) });
		return res.ok;
	} catch {
		return false;
	}
}

describe("§11.5 quit prompt", () => {
	it("Yes branch: stops the process on quit", async () => {
		harness = await createPiHarness({
			tempHome: home,
			confirmAnswers: { "Stop llamafile?": true },
		});
		await harness.setModel("llamafiles", "quit-model");
		expect(
			await waitFor(() => harness.notifications.some((n) => /is ready/i.test(n.message)), 10_000),
		).toBe(true);
		expect(await probe(port)).toBe(true);

		await harness.emitShutdown("quit");

		expect(harness.confirms.length).toBe(1);
		expect(harness.confirms[0].title).toBe("Stop llamafile?");
		expect(harness.confirms[0].answer).toBe(true);
		expect(
			await waitFor(async () => !(await probe(port)), 5_000),
		).toBe(true);
	});

	it("No branch: leaves the process running on quit", async () => {
		harness = await createPiHarness({
			tempHome: home,
			confirmAnswers: { "Stop llamafile?": false },
		});
		await harness.setModel("llamafiles", "quit-model");
		expect(
			await waitFor(() => harness.notifications.some((n) => /is ready/i.test(n.message)), 10_000),
		).toBe(true);
		expect(await probe(port)).toBe(true);

		// Capture the running pid BEFORE shutdown so afterEach can clean up
		// the deliberately-leaked process via Node's process.kill (no spawn).
		leakedPid = harness.getRunningPid();
		await harness.emitShutdown("quit");

		expect(harness.confirms.length).toBe(1);
		expect(harness.confirms[0].answer).toBe(false);
		// Process is still listening after the prompt was declined.
		expect(await probe(port)).toBe(true);
		expect(
			harness.notifications.some((n) => /Left .* running/i.test(n.message)),
		).toBe(true);

	});
});
