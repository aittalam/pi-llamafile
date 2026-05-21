/**
 * §11.10 — Quitting pi while only an adopted server is tracked must not
 * prompt and must not stop the adopted server.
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
let external: ChildProcess | null = null;

beforeEach(async () => {
	port = await allocatePort();
	const cmd = fakeServerCmd("adopt-model");
	home = createTempHome({
		models: [
			{ id: "adopt-model", name: "Adopt Model", command: cmd.command, args: cmd.args, port },
		],
	});
});

afterEach(async () => {
	await harness?.dispose();
	home?.cleanup();
	if (external) {
		try {
			external.kill("SIGTERM");
		} catch {
			/* ignore */
		}
		external = null;
	}
});

async function startExternalFake(id: string, p: number): Promise<ChildProcess> {
	return new Promise((resolve, reject) => {
		const proc = spawn(TSX_BIN, [FAKE_SERVER_PATH, "--port", String(p), "--id", id], {
			stdio: ["ignore", "pipe", "pipe"],
		});
		const onData = (c: Buffer) => {
			if (c.toString().includes("LISTENING")) {
				proc.stdout?.off("data", onData);
				resolve(proc);
			}
		};
		proc.stdout?.on("data", onData);
		setTimeout(() => reject(new Error("external never listened")), 10_000);
	});
}

describe("§11.10 quit with adopted record", () => {
	it("does not stop the adopted server and writes nothing to stderr", async () => {
		external = await startExternalFake("adopt-model", port);
		const externalPid = external.pid!;
		harness = await createPiHarness({ tempHome: home });

		await harness.setModel("llamafiles", "adopt-model");
		await waitFor(() => harness.notifications.some((n) => /adopted/i.test(n.message)), 5_000);

		const stderrBefore = harness.stderr.length;
		await harness.emitShutdown("quit");

		// No progress lines were emitted; this is an adopted process.
		expect(harness.stderr.length).toBe(stderrBefore);
		// External process is still alive — we never stop adopted processes.
		expect(harness.processAlive(externalPid)).toBe(true);
	});
});
