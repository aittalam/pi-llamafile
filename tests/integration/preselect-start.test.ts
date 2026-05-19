/**
 * §11.6 — Launching pi with a llamafile model preselected (e.g., previous
 * session) auto-starts that model on session boot, without an explicit
 * /model. Implementation: extension's session_start handler runs the same
 * start/adopt flow.
 *
 * We simulate "preselected" by setting the model via setModel BEFORE we
 * bind extensions (which is what triggers session_start). Then the
 * extension's session_start fires, sees the active model, and starts.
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
	const cmd = fakeServerCmd("preselect-model");
	home = createTempHome({
		models: [
			{
				id: "preselect-model",
				name: "Preselect",
				command: cmd.command,
				args: cmd.args,
				port,
			},
		],
	});
});

afterEach(async () => {
	await harness?.dispose();
	home?.cleanup();
});

describe("§11.6 preselect start", () => {
	it("auto-starts the llamafile when it is the active model at session_start", async () => {
		harness = await createPiHarness({
			tempHome: home,
			preselectModel: { provider: "llamafiles", id: "preselect-model" },
		});
		const ready = await waitFor(
			() => harness.notifications.some((n) => /is ready/i.test(n.message)),
			10_000,
		);
		expect(ready).toBe(true);
		expect((await harness.probe(port)) !== "unreachable").toBe(true);
	});
});
