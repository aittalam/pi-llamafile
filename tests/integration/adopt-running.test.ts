/**
 * §11.8 — A llamafile server already running externally with the same id
 * is adopted by pi; no second process is spawned.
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
		const onData = (chunk: Buffer) => {
			if (chunk.toString().includes("LISTENING")) {
				proc.stdout?.off("data", onData);
				resolve(proc);
			}
		};
		proc.stdout?.on("data", onData);
		proc.once("error", reject);
		proc.once("exit", (code) => {
			if (code !== 0 && code !== null) reject(new Error(`fake-server exited ${code}`));
		});
		setTimeout(() => reject(new Error("external fake never listened")), 10_000);
	});
}

describe("§11.8 adopt running server", () => {
	it("does not spawn a second process when the target server is already up", async () => {
		external = await startExternalFake("adopt-model", port);
		const externalPid = external.pid!;
		harness = await createPiHarness({ tempHome: home });

		await harness.setModel("llamafiles", "adopt-model");

		const adopted = await waitFor(
			() => harness.notifications.some((n) => /adopted/i.test(n.message)),
			10_000,
		);
		expect(adopted).toBe(true);

		// External process must still be alive after adoption.
		expect(harness.processAlive(externalPid)).toBe(true);
	});
});
