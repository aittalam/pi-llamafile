/**
 * Loader for ~/.pi/agent/models.json under `providers.llamafiles`.
 *
 * Never throws. Returns a list of warnings the caller surfaces (the
 * extension prints them on load; tests assert on them).
 *
 * Defaults and validation rules come from SPECS §3.2 and §3.3.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LoadResult, ResolvedModel, ResolvedProvider } from "./types.ts";

const DEFAULT_BASE_URL = "http://localhost:8080/v1";
const DEFAULT_API = "openai-completions";
const DEFAULT_API_KEY = "llamafiles-not-needed";
const DEFAULT_PORT = 8080;
const DEFAULT_CONTEXT_WINDOW = 131072;
const DEFAULT_MAX_TOKENS = 8192;

const DEFAULT_COMPAT: Record<string, unknown> = {
	supportsDeveloperRole: false,
	supportsReasoningEffort: false,
	maxTokensField: "max_tokens",
};

type RawValue = unknown;

function isObject(value: RawValue): value is Record<string, RawValue> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: RawValue): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function asNumber(value: RawValue): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: RawValue): boolean | undefined {
	return typeof value === "boolean" ? value : undefined;
}

function asStringArray(value: RawValue): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	if (!value.every((v) => typeof v === "string")) return undefined;
	return value as string[];
}

function asStringMap(value: RawValue): Record<string, string> | undefined {
	if (!isObject(value)) return undefined;
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(value)) {
		if (typeof v !== "string") return undefined;
		out[k] = v;
	}
	return out;
}

function asInputList(value: RawValue): ("text" | "image")[] | undefined {
	if (!Array.isArray(value)) return undefined;
	for (const v of value) {
		if (v !== "text" && v !== "image") return undefined;
	}
	return value as ("text" | "image")[];
}

function asCost(value: RawValue): ResolvedModel["cost"] | undefined {
	if (!isObject(value)) return undefined;
	const input = asNumber(value.input);
	const output = asNumber(value.output);
	const cacheRead = asNumber(value.cacheRead);
	const cacheWrite = asNumber(value.cacheWrite);
	if (input === undefined || output === undefined || cacheRead === undefined || cacheWrite === undefined) {
		return undefined;
	}
	return { input, output, cacheRead, cacheWrite };
}

function resolveModel(
	raw: RawValue,
	index: number,
	warnings: string[],
): ResolvedModel | null {
	if (!isObject(raw)) {
		warnings.push(`Model #${index}: not an object, skipping.`);
		return null;
	}
	const id = asString(raw.id);
	if (!id) {
		warnings.push(`Model #${index}: missing or non-string \`id\`, skipping.`);
		return null;
	}
	const command = asString(raw.command);
	if (!command) {
		warnings.push(`Model \`${id}\`: missing or non-string \`command\`, skipping.`);
		return null;
	}
	let port = DEFAULT_PORT;
	if (raw.port !== undefined) {
		const p = asNumber(raw.port);
		if (p === undefined || !Number.isInteger(p) || p < 1 || p > 65535) {
			warnings.push(`Model \`${id}\`: invalid \`port\` (must be integer 1-65535), skipping.`);
			return null;
		}
		port = p;
	}
	const args = raw.args === undefined ? [] : asStringArray(raw.args);
	if (args === undefined) {
		warnings.push(`Model \`${id}\`: \`args\` must be an array of strings; using [].`);
	}
	const env = raw.env === undefined ? {} : asStringMap(raw.env);
	if (env === undefined) {
		warnings.push(`Model \`${id}\`: \`env\` must be a string→string map; using {}.`);
	}
	const cwd = raw.cwd === undefined ? undefined : asString(raw.cwd);
	if (raw.cwd !== undefined && cwd === undefined) {
		warnings.push(`Model \`${id}\`: \`cwd\` must be a string; ignoring.`);
	}
	const input = raw.input === undefined ? (["text"] as ("text" | "image")[]) : asInputList(raw.input);
	if (input === undefined) {
		warnings.push(`Model \`${id}\`: \`input\` must be ["text"] or ["text","image"]; using ["text"].`);
	}
	const contextWindow = asNumber(raw.contextWindow) ?? DEFAULT_CONTEXT_WINDOW;
	const maxTokens = asNumber(raw.maxTokens) ?? DEFAULT_MAX_TOKENS;
	const reasoning = asBoolean(raw.reasoning) ?? false;
	const cost = raw.cost === undefined
		? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
		: (asCost(raw.cost) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

	return {
		id,
		name: asString(raw.name) ?? id,
		command,
		args: args ?? [],
		port,
		env: env ?? {},
		cwd,
		reasoning,
		input: input ?? ["text"],
		contextWindow,
		maxTokens,
		cost,
	};
}

export function loadConfig(agentDir: string): LoadResult {
	const warnings: string[] = [];
	const path = join(agentDir, "models.json");

	let content: string;
	try {
		content = readFileSync(path, "utf-8");
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === "ENOENT") {
			warnings.push(`models.json not found at ${path}; llamafiles provider disabled.`);
		} else {
			warnings.push(`Failed to read models.json at ${path}: ${(err as Error).message}`);
		}
		return { provider: null, warnings };
	}

	let parsed: RawValue;
	try {
		parsed = JSON.parse(content);
	} catch (err) {
		warnings.push(`Could not parse models.json at ${path}: ${(err as Error).message}`);
		return { provider: null, warnings };
	}

	if (!isObject(parsed)) {
		warnings.push("models.json: top-level value is not an object.");
		return { provider: null, warnings };
	}

	const providers = isObject(parsed.providers) ? parsed.providers : undefined;
	const llamafiles = providers !== undefined && isObject(providers.llamafiles) ? providers.llamafiles : undefined;
	if (!llamafiles) {
		warnings.push("models.json: no `providers.llamafiles` section; provider disabled.");
		return { provider: null, warnings };
	}

	const rawModels = Array.isArray(llamafiles.models) ? llamafiles.models : [];
	if (rawModels.length === 0) {
		warnings.push("models.json: `providers.llamafiles.models` is empty; provider disabled.");
		return { provider: null, warnings };
	}

	const seen = new Set<string>();
	const models: ResolvedModel[] = [];
	for (let i = 0; i < rawModels.length; i++) {
		const m = resolveModel(rawModels[i], i, warnings);
		if (!m) continue;
		if (seen.has(m.id)) {
			warnings.push(`Duplicate model id \`${m.id}\`, keeping first occurrence.`);
			continue;
		}
		seen.add(m.id);
		models.push(m);
	}

	if (models.length === 0) {
		return { provider: null, warnings };
	}

	const baseUrl = asString(llamafiles.baseUrl) ?? DEFAULT_BASE_URL;
	const api = asString(llamafiles.api) ?? DEFAULT_API;
	const apiKey = asString(llamafiles.apiKey) ?? DEFAULT_API_KEY;
	const compat = isObject(llamafiles.compat)
		? { ...DEFAULT_COMPAT, ...llamafiles.compat }
		: { ...DEFAULT_COMPAT };

	const provider: ResolvedProvider = {
		baseUrl,
		api,
		apiKey,
		compat,
		models,
	};
	return { provider, warnings };
}
