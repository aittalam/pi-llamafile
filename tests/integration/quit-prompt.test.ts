/**
 * §11.5 — Quitting pi while a llamafile we started is running always stops
 * the process and prints visible progress lines to stderr.
 *
 * Pi's interactive mode tears down the TUI before session_shutdown fires
 * (see NOTES.md), so a confirm dialog cannot render. The extension prints
 * progress to stderr instead.
 *
 * Driver: SDK. We override the stderr-write helper through a global so
 * the test captures lines deterministically.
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

afterEach(async () => {
	await harness?.dispose();
	home?.cleanup();
});

async function probe(p: number): Promise<boolean> {
	try {
		const res = await fetch(`http://127.0.0.1:${p}/v1/models`, { signal: AbortSignal.timeout(500) });
		return res.ok;
	} catch {
		return false;
	}
}

describe("§11.5 quit always stops with visible progress", () => {
	it("prints stopping/stopped to stderr and stops the process", async () => {
		harness = await createPiHarness({ tempHome: home });
		await harness.setModel("llamafiles", "quit-model");
		expect(
			await waitFor(() => harness.notifications.some((n) => /is ready/i.test(n.message)), 10_000),
		).toBe(true);
		expect(await probe(port)).toBe(true);

		await harness.emitShutdown("quit");

		// Visible progress was written to stderr.
		expect(harness.stderr.some((line) => /Stopping llamafile "Quit Model"/.test(line))).toBe(true);
		expect(harness.stderr.some((line) => /Stopped llamafile "Quit Model"/.test(line))).toBe(true);
		// No confirm dialog was shown.
		expect(harness.confirms).toHaveLength(0);
		// The process is gone.
		expect(
			await waitFor(async () => !(await probe(port)), 5_000),
		).toBe(true);
	});
});
