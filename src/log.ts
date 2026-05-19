/**
 * Logging primitives for the llamafiles extension (SPECS §7).
 *
 * Production wiring: ~/.pi/llamafile_logs/<modelId>.log, append mode.
 */

import { createWriteStream, type WriteStream } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { LogSink } from "./process.ts";

export const DEFAULT_LOG_DIR = join(homedir(), ".pi", "llamafile_logs");

/** Wrap a fs.WriteStream as a LogSink. */
export function createFileLogStream(path: string): LogSink {
	const stream: WriteStream = createWriteStream(path, { flags: "a" });
	return {
		write(chunk) {
			return stream.write(chunk);
		},
		end() {
			stream.end();
		},
	};
}
