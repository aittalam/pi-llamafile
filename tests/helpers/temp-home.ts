import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface ModelEntry {
	id: string;
	name?: string;
	command: string;
	args?: string[];
	port?: number;
	env?: Record<string, string>;
	cwd?: string;
	reasoning?: boolean;
	input?: ("text" | "image")[];
	contextWindow?: number;
	maxTokens?: number;
}

export interface TempHomeOptions {
	models: ModelEntry[];
}

export interface TempHome {
	home: string;
	agentDir: string;
	modelsPath: string;
	cleanup(): void;
}

export function createTempHome(options: TempHomeOptions): TempHome {
	const home = mkdtempSync(join(tmpdir(), "pi-llamafiles-home-"));
	const agentDir = join(home, ".pi", "agent");
	const modelsPath = join(agentDir, "models.json");

	const fs = require("node:fs") as typeof import("node:fs");
	fs.mkdirSync(agentDir, { recursive: true });
	writeFileSync(
		modelsPath,
		JSON.stringify(
			{
				providers: {
					llamafiles: {
						models: options.models,
					},
				},
			},
			null,
			2,
		),
	);

	return {
		home,
		agentDir,
		modelsPath,
		cleanup() {
			rmSync(home, { recursive: true, force: true });
		},
	};
}
