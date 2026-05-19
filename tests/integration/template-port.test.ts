/**
 * §11.12 — {{port}} substitution: the spawned process receives the port
 * declared in the model config; changing `port` in config changes the
 * actual bind port end-to-end.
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
	const cmd = fakeServerCmd("template-port-model");
	home = createTempHome({
		models: [
			{
				id: "template-port-model",
				name: "Template Port",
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

describe("§11.12 template port", () => {
	it("spawns the binary on the declared port and serves the configured id", async () => {
		await harness.setModel("llamafiles", "template-port-model");
		const ready = await waitFor(
			() => harness.notifications.some((n) => /is ready/i.test(n.message)),
			10_000,
		);
		expect(ready).toBe(true);
		const probe = await harness.probe(port);
		expect(probe !== "unreachable" && probe.status === 200).toBe(true);
		if (probe !== "unreachable") {
			// {{port}} substitution worked end-to-end: the fake-server reports
			// the same model id we configured, and is on the declared port.
			expect(probe.body?.data?.[0]?.id).toBe("template-port-model");
		}
	});
});
