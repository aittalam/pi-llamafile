/**
 * §11.7 — Launching pi with a llamafile preselected AND the server already
 * running externally: pi adopts it instead of spawning a second process.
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
	const cmd = fakeServerCmd("preselect-adopt-model");
	home = createTempHome({
		models: [
			{
				id: "preselect-adopt-model",
				name: "Preselect Adopt",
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

describe("§11.7 preselect with already-running server", () => {
	it("adopts the existing server without spawning a second process", async () => {
		external = await startExternalFake("preselect-adopt-model", port);
		const externalPid = external.pid!;
		harness = await createPiHarness({
			tempHome: home,
			preselectModel: { provider: "llamafiles", id: "preselect-adopt-model" },
		});

		const adopted = await waitFor(
			() => harness.notifications.some((n) => /adopted/i.test(n.message)),
			10_000,
		);
		expect(adopted).toBe(true);
		expect(harness.processAlive(externalPid)).toBe(true);
	});
});
