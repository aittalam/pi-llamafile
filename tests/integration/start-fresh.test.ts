/**
 * §11.2 — Selecting a llamafile model spawns the configured command,
 * waits for /v1/models to respond, and reports ready.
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
	const cmd = fakeServerCmd("start-fresh-model");
	home = createTempHome({
		models: [
			{
				id: "start-fresh-model",
				name: "Start Fresh",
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

describe("§11.2 start fresh", () => {
	it("spawns the server, becomes ready, and pi can probe it", async () => {
		await harness.setModel("llamafiles", "start-fresh-model");

		// Wait until our extension has registered ready (notification or status).
		const ready = await waitFor(
			() =>
				harness.notifications.some((n) => /is ready/i.test(n.message)) ||
				harness.statuses.get("llamafiles") === "Start Fresh running",
			10_000,
		);
		expect(ready).toBe(true);

		const probe = await harness.probe(port);
		expect(probe !== "unreachable" && probe.status === 200).toBe(true);
		if (probe !== "unreachable") {
			expect(probe.body?.data?.[0]?.id).toBe("start-fresh-model");
		}
	});
});

