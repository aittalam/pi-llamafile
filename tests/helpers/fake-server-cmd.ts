import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/** Absolute path to the fake-server entry point. */
export const FAKE_SERVER_PATH = resolve(__dirname, "fake-server.ts");

/** Absolute path to the tsx bin in this repo's node_modules. */
export const TSX_BIN = resolve(__dirname, "..", "..", "node_modules", ".bin", "tsx");

export interface FakeServerCmd {
	command: string;
	args: string[];
}

/**
 * Build a (command, args) pair that, when spawned, launches a fake server
 * advertising `id` on the model's port (via {{port}} substitution).
 *
 * Extra flags are appended verbatim (e.g., ["--die-after-ms", "100"]).
 */
export function fakeServerCmd(id: string, extra: string[] = []): FakeServerCmd {
	return {
		command: TSX_BIN,
		args: [FAKE_SERVER_PATH, "--port", "{{port}}", "--id", id, ...extra],
	};
}
