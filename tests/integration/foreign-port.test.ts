/**
 * §11.9 — A different server on the model's port produces a confirm
 * prompt; in v1 the user is always told to free the port; no kill happens.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeServerCmd, FAKE_SERVER_PATH, TSX_BIN } from "../helpers/fake-server-cmd.ts";
import { allocatePort } from "../helpers/free-port.ts";
import { createPiHarness, type PiHarness } from "../helpers/pi-session.ts";
import { createTempHome, type TempHome } from "../helpers/temp-home.ts";
import { waitFor } from "../helpers/wait-for.ts";

let home: TempHome;
let harness: PiHarness;
let port: number;
let foreign: ChildProcess | null = null;

beforeEach(async () => {
	port = await allocatePort();
	const cmd = fakeServerCmd("expected-model");
	home = createTempHome({
		models: [
			{ id: "expected-model", name: "Expected", command: cmd.command, args: cmd.args, port },
		],
	});
});

afterEach(async () => {
	await harness?.dispose();
	home?.cleanup();
	if (foreign) {
		try {
			foreign.kill("SIGTERM");
		} catch {
			/* ignore */
		}
		foreign = null;
	}
});

async function startForeign(otherId: string, p: number): Promise<ChildProcess> {
	return new Promise((resolve, reject) => {
		const proc = spawn(TSX_BIN, [FAKE_SERVER_PATH, "--port", String(p), "--id", otherId], {
			stdio: ["ignore", "pipe", "pipe"],
		});
		const onData = (c: Buffer) => {
			if (c.toString().includes("LISTENING")) {
				proc.stdout?.off("data", onData);
				resolve(proc);
			}
		};
		proc.stdout?.on("data", onData);
		setTimeout(() => reject(new Error("foreign never listened")), 10_000);
	});
}

describe("§11.9 foreign server on port", () => {
	it("prompts the user and refuses to kill the foreign process", async () => {
		foreign = await startForeign("other-thing", port);
		const foreignPid = foreign.pid!;
		harness = await createPiHarness({ tempHome: home });

		await harness.setModel("llamafiles", "expected-model");
		const prompted = await waitFor(() => harness.confirms.length > 0, 5_000);
		expect(prompted).toBe(true);
		expect(harness.confirms[0].title).toBe("Port already in use");

		// Foreign process is still alive — we never kill.
		expect(harness.processAlive(foreignPid)).toBe(true);

		// An error notification with port instructions is surfaced.
		const errNotes = harness.notifications.filter((n) => n.level === "error");
		expect(errNotes.length).toBeGreaterThan(0);
		expect(errNotes.some((n) => n.message.includes(`port ${port}`) || n.message.includes(`:${port}`))).toBe(true);
	});
});
