/**
 * Shared types for the llamafiles extension.
 *
 * `Resolved*` types carry config with defaults filled in (see SPECS §3.2).
 */

export interface ResolvedModel {
	id: string;
	name: string;
	command: string;
	args: string[];
	port: number;
	env: Record<string, string>;
	cwd: string | undefined;
	reasoning: boolean;
	input: ("text" | "image")[];
	contextWindow: number;
	maxTokens: number;
	cost: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
	};
}

export interface ResolvedProvider {
	baseUrl: string;
	api: string;
	apiKey: string;
	compat: Record<string, unknown>;
	models: ResolvedModel[];
}

export interface LoadResult {
	provider: ResolvedProvider | null;
	warnings: string[];
}

export interface RunningRecord {
	modelId: string;
	port: number;
	pid: number | null;
	startedAt: number;
	status: "starting" | "ready";
	adopted: boolean;
	logPath: string | null;
}
