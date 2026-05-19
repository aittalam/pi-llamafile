/**
 * §11.3 — Switching from llamafile A to llamafile B: A's process is
 * stopped (no prompt mid-session) and B's process is started.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeServerCmd } from "../helpers/fake-server-cmd.ts";
import { allocatePort } from "../helpers/free-port.ts";
import { createPiHarness, type PiHarness } from "../helpers/pi-session.ts";
import { createTempHome, type TempHome } from "../helpers/temp-home.ts";
import { waitFor } from "../helpers/wait-for.ts";

let home: TempHome;
let harness: PiHarness;
let portA: number;
let portB: number;

beforeEach(async () => {
	[portA, portB] = [await allocatePort(), await allocatePort()];
	const cmdA = fakeServerCmd("model-a");
	const cmdB = fakeServerCmd("model-b");
	home = createTempHome({
		models: [
			{ id: "model-a", name: "Model A", command: cmdA.command, args: cmdA.args, port: portA },
			{ id: "model-b", name: "Model B", command: cmdB.command, args: cmdB.args, port: portB },
		],
	});
	harness = await createPiHarness({ tempHome: home });
});

afterEach(async () => {
	await harness?.dispose();
	home?.cleanup();
});

describe("§11.3 switch llamafile A -> B", () => {
	it("stops A's process and starts B's process; B responds, A does not", async () => {
		await harness.setModel("llamafiles", "model-a");
		expect(
			await waitFor(
				() => harness.notifications.some((n) => /Model A is ready/.test(n.message)),
				10_000,
			),
		).toBe(true);
		expect((await harness.probe(portA)) !== "unreachable").toBe(true);

		await harness.setModel("llamafiles", "model-b");
		expect(
			await waitFor(
				() => harness.notifications.some((n) => /Model B is ready/.test(n.message)),
				10_000,
			),
		).toBe(true);
		expect((await harness.probe(portB)) !== "unreachable").toBe(true);
		expect(
			await waitFor(async () => (await harness.probe(portA)) === "unreachable", 5_000),
		).toBe(true);
		// No confirm dialog was shown for mid-session switch.
		expect(harness.confirms).toHaveLength(0);
	});
});
