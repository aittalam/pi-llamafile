/**
 * §11.5a — /reload while a llamafile is running must NOT prompt; the
 * process keeps running; the new extension instance re-adopts via
 * session_start.
 *
 * Driver: SDK. Reload is not a direct RPC command, and the assertion
 * (re-adoption after reload) is cleaner via the SDK's in-process API.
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
	const cmd = fakeServerCmd("reload-model");
	home = createTempHome({
		models: [
			{
				id: "reload-model",
				name: "Reload Model",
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

describe("§11.5a reload no prompt", () => {
	it("does not prompt and re-adopts the running process after reload", async () => {
		await harness.setModel("llamafiles", "reload-model");
		expect(
			await waitFor(
				() => harness.notifications.some((n) => /is ready/i.test(n.message)),
				10_000,
			),
		).toBe(true);
		expect((await harness.probe(port)) !== "unreachable").toBe(true);

		const confirmsBefore = harness.confirms.length;
		const notificationCountBefore = harness.notifications.length;
		await harness.reload();

		// No confirm appeared during reload.
		expect(harness.confirms.length).toBe(confirmsBefore);

		// Process is still running after reload.
		expect((await harness.probe(port)) !== "unreachable").toBe(true);

		// The new extension instance saw it as already-running and adopted.
		const adoptedAfter = harness.notifications
			.slice(notificationCountBefore)
			.some((n) => /adopted/i.test(n.message));
		expect(adoptedAfter).toBe(true);
	});
});
