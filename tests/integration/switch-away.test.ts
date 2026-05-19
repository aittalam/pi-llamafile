/**
 * §11.4 — Switching from a llamafile model to a non-llamafile model
 * stops the running process (no prompt).
 *
 * The harness registers a synthetic non-llamafiles provider so we have
 * something to switch to without depending on a real upstream model.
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
	const cmd = fakeServerCmd("switch-away-model");
	home = createTempHome({
		models: [
			{
				id: "switch-away-model",
				name: "Switch Away",
				command: cmd.command,
				args: cmd.args,
				port,
			},
		],
	});
	harness = await createPiHarness({ tempHome: home });
});

afterEach(async () => {
	await harness?.dispose();
	home?.cleanup();
});

describe("§11.4 switch away from llamafile", () => {
	it("stops the llamafile process when a non-llamafile model is selected", async () => {
		await harness.setModel("llamafiles", "switch-away-model");
		expect(
			await waitFor(
				() => harness.notifications.some((n) => /is ready/i.test(n.message)),
				10_000,
			),
		).toBe(true);
		expect((await harness.probe(port)) !== "unreachable").toBe(true);

		// Register a synthetic foreign provider with one model, then switch.
		harness.registerForeignProvider("synthetic", "syn-1");
		await harness.setModel("synthetic", "syn-1");

		expect(
			await waitFor(async () => (await harness.probe(port)) === "unreachable", 5_000),
		).toBe(true);
		expect(harness.confirms).toHaveLength(0);
	});
});
