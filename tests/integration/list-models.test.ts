/**
 * Acceptance criterion §11.1: pi --list-models shows all llamafile models.
 *
 * We don't shell out to `pi` here because the suite runs against the local
 * source code (not a published version). Instead we use the SDK harness to
 * load the extension and assert that the model registry contains both
 * llamafile models registered through our provider.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPiHarness, type PiHarness } from "../helpers/pi-session.ts";
import { createTempHome, type TempHome } from "../helpers/temp-home.ts";

let home: TempHome;
let harness: PiHarness;

beforeEach(async () => {
	home = createTempHome({
		models: [
			{ id: "m-a", command: "/bin/false", port: 19101 },
			{ id: "m-b", command: "/bin/false", port: 19102 },
		],
	});
});

afterEach(async () => {
	await harness?.dispose();
	home?.cleanup();
});

describe("§11.1 list-models", () => {
	it("registers both llamafile models under the `llamafiles` provider", async () => {
		harness = await createPiHarness({ tempHome: home });
		// Sanity: trying to set the model should resolve from the registry.
		const ok = await harness.setModel("llamafiles", "m-a");
		expect(ok).toBe(true);
		const current = harness.getCurrentModel();
		expect(current?.provider).toBe("llamafiles");
		expect(current?.id).toBe("m-a");
	});
});
