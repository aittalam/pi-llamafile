import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.ts";

let agentDir: string;

beforeEach(() => {
	agentDir = mkdtempSync(join(tmpdir(), "pi-llamafiles-cfg-"));
});

afterEach(() => {
	rmSync(agentDir, { recursive: true, force: true });
});

function writeConfig(json: string): void {
	writeFileSync(join(agentDir, "models.json"), json);
}

describe("loadConfig", () => {
	it("returns null provider + warning when models.json is missing", () => {
		const result = loadConfig(agentDir);
		expect(result.provider).toBeNull();
		expect(result.warnings).toHaveLength(1);
		expect(result.warnings[0]).toMatch(/models\.json/i);
	});

	it("returns null provider + warning when JSON is malformed", () => {
		writeConfig("{ not json");
		const result = loadConfig(agentDir);
		expect(result.provider).toBeNull();
		expect(result.warnings).toHaveLength(1);
		expect(result.warnings[0]).toMatch(/parse|malformed|json/i);
	});

	it("returns null provider + warning when providers.llamafiles is missing", () => {
		writeConfig(JSON.stringify({ providers: { ollama: {} } }));
		const result = loadConfig(agentDir);
		expect(result.provider).toBeNull();
		expect(result.warnings[0]).toMatch(/llamafiles/i);
	});

	it("returns null provider + warning when models array is empty", () => {
		writeConfig(JSON.stringify({ providers: { llamafiles: { models: [] } } }));
		const result = loadConfig(agentDir);
		expect(result.provider).toBeNull();
		expect(result.warnings[0]).toMatch(/no models|empty/i);
	});

	it("fills in defaults for a minimal model", () => {
		writeConfig(
			JSON.stringify({
				providers: {
					llamafiles: {
						models: [{ id: "m1", command: "/bin/true" }],
					},
				},
			}),
		);
		const result = loadConfig(agentDir);
		expect(result.warnings).toEqual([]);
		expect(result.provider).not.toBeNull();
		const provider = result.provider!;
		expect(provider.baseUrl).toBe("http://localhost:8080/v1");
		expect(provider.api).toBe("openai-completions");
		expect(provider.apiKey).toBe("llamafiles-not-needed");
		expect(provider.compat).toMatchObject({
			supportsDeveloperRole: false,
			supportsReasoningEffort: false,
			maxTokensField: "max_tokens",
		});
		expect(provider.models).toHaveLength(1);
		expect(provider.models[0]).toMatchObject({
			id: "m1",
			name: "m1",
			command: "/bin/true",
			args: [],
			port: 8080,
			env: {},
			cwd: undefined,
			reasoning: false,
			input: ["text"],
			contextWindow: 131072,
			maxTokens: 8192,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		});
	});

	it("respects provider-level overrides", () => {
		writeConfig(
			JSON.stringify({
				providers: {
					llamafiles: {
						baseUrl: "http://localhost:7777/v1",
						api: "openai-completions",
						apiKey: "custom-key",
						compat: { supportsDeveloperRole: true },
						models: [{ id: "m1", command: "/bin/true" }],
					},
				},
			}),
		);
		const result = loadConfig(agentDir);
		const provider = result.provider!;
		expect(provider.baseUrl).toBe("http://localhost:7777/v1");
		expect(provider.apiKey).toBe("custom-key");
		expect(provider.compat).toMatchObject({ supportsDeveloperRole: true });
	});

	it("respects per-model overrides", () => {
		writeConfig(
			JSON.stringify({
				providers: {
					llamafiles: {
						models: [
							{
								id: "m1",
								name: "My Model",
								command: "/bin/llamafile",
								args: ["--server", "--port", "{{port}}"],
								port: 11434,
								env: { CUDA_VISIBLE_DEVICES: "0" },
								cwd: "/tmp",
								reasoning: true,
								input: ["text", "image"],
								contextWindow: 262144,
								maxTokens: 4096,
							},
						],
					},
				},
			}),
		);
		const result = loadConfig(agentDir);
		expect(result.warnings).toEqual([]);
		expect(result.provider!.models[0]).toMatchObject({
			id: "m1",
			name: "My Model",
			command: "/bin/llamafile",
			args: ["--server", "--port", "{{port}}"],
			port: 11434,
			env: { CUDA_VISIBLE_DEVICES: "0" },
			cwd: "/tmp",
			reasoning: true,
			input: ["text", "image"],
			contextWindow: 262144,
			maxTokens: 4096,
		});
	});

	it("keeps the first model and warns on duplicate ids", () => {
		writeConfig(
			JSON.stringify({
				providers: {
					llamafiles: {
						models: [
							{ id: "dup", command: "/bin/a" },
							{ id: "dup", command: "/bin/b" },
							{ id: "ok", command: "/bin/c" },
						],
					},
				},
			}),
		);
		const result = loadConfig(agentDir);
		expect(result.provider!.models).toHaveLength(2);
		expect(result.provider!.models[0].command).toBe("/bin/a");
		expect(result.provider!.models[1].id).toBe("ok");
		expect(result.warnings.some((w) => /duplicate.*dup/i.test(w))).toBe(true);
	});

	it("drops a model missing required `id`", () => {
		writeConfig(
			JSON.stringify({
				providers: {
					llamafiles: {
						models: [{ command: "/bin/true" }, { id: "ok", command: "/bin/ok" }],
					},
				},
			}),
		);
		const result = loadConfig(agentDir);
		expect(result.provider!.models).toHaveLength(1);
		expect(result.provider!.models[0].id).toBe("ok");
		expect(result.warnings.some((w) => /id/i.test(w))).toBe(true);
	});

	it("drops a model missing required `command`", () => {
		writeConfig(
			JSON.stringify({
				providers: {
					llamafiles: {
						models: [{ id: "no-cmd" }, { id: "ok", command: "/bin/ok" }],
					},
				},
			}),
		);
		const result = loadConfig(agentDir);
		expect(result.provider!.models).toHaveLength(1);
		expect(result.provider!.models[0].id).toBe("ok");
		expect(result.warnings.some((w) => /command/i.test(w))).toBe(true);
	});

	it("drops a model with a non-numeric port and warns", () => {
		writeConfig(
			JSON.stringify({
				providers: {
					llamafiles: {
						models: [
							{ id: "bad", command: "/bin/x", port: "not-a-number" },
							{ id: "ok", command: "/bin/ok" },
						],
					},
				},
			}),
		);
		const result = loadConfig(agentDir);
		expect(result.provider!.models).toHaveLength(1);
		expect(result.provider!.models[0].id).toBe("ok");
		expect(result.warnings.some((w) => /port/i.test(w))).toBe(true);
	});

	it("returns null provider when all models are invalid", () => {
		writeConfig(
			JSON.stringify({
				providers: {
					llamafiles: {
						models: [{ id: "no-cmd" }],
					},
				},
			}),
		);
		const result = loadConfig(agentDir);
		expect(result.provider).toBeNull();
	});
});
