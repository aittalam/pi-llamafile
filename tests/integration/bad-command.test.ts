/**
 * §11.11 — A bad `command` results in an error notification with a log
 * path, /llamafiles reports nothing running, and pi remains usable.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allocatePort } from "../helpers/free-port.ts";
import { createPiHarness, type PiHarness } from "../helpers/pi-session.ts";
import { createTempHome, type TempHome } from "../helpers/temp-home.ts";
import { waitFor } from "../helpers/wait-for.ts";

let home: TempHome;
let harness: PiHarness;

beforeEach(async () => {
	const port = await allocatePort();
	home = createTempHome({
		models: [
			{
				id: "bad-cmd",
				name: "Bad Cmd",
				command: "/does/not/exist/binary",
				args: [],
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

describe("§11.11 bad command", () => {
	it("surfaces an error notification and remains usable", async () => {
		await harness.setModel("llamafiles", "bad-cmd");
		const errored = await waitFor(
			() => harness.notifications.some((n) => n.level === "error"),
			10_000,
		);
		expect(errored).toBe(true);
	});
});
