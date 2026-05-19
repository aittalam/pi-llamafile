import { describe, expect, it } from "vitest";
import { substitutePort } from "../../src/template.ts";

describe("substitutePort", () => {
	it("substitutes a single {{port}} token", () => {
		expect(substitutePort(["--port", "{{port}}"], 8080)).toEqual(["--port", "8080"]);
	});

	it("substitutes inside an element with surrounding text", () => {
		expect(substitutePort(["--port={{port}}"], 8080)).toEqual(["--port=8080"]);
	});

	it("substitutes every occurrence within a single element", () => {
		expect(substitutePort(["{{port}}:{{port}}"], 8080)).toEqual(["8080:8080"]);
	});

	it("substitutes across multiple elements", () => {
		expect(
			substitutePort(["--listen", "0.0.0.0:{{port}}", "--metrics", "{{port}}"], 9090),
		).toEqual(["--listen", "0.0.0.0:9090", "--metrics", "9090"]);
	});

	it("does NOT substitute when whitespace is present (whitespace-sensitive match)", () => {
		expect(substitutePort(["{{ port }}"], 8080)).toEqual(["{{ port }}"]);
	});

	it("leaves unknown tokens untouched", () => {
		expect(substitutePort(["{{model}}", "{{cwd}}"], 8080)).toEqual(["{{model}}", "{{cwd}}"]);
	});

	it("returns an empty array unchanged", () => {
		expect(substitutePort([], 8080)).toEqual([]);
	});

	it("leaves elements without the token unchanged", () => {
		expect(substitutePort(["--server", "--jinja"], 8080)).toEqual(["--server", "--jinja"]);
	});

	it("works with non-default ports", () => {
		expect(substitutePort(["--port", "{{port}}"], 11434)).toEqual(["--port", "11434"]);
		expect(substitutePort(["--port", "{{port}}"], 65535)).toEqual(["--port", "65535"]);
	});

	it("does not mutate the input array", () => {
		const input = ["--port", "{{port}}"];
		const snapshot = [...input];
		substitutePort(input, 8080);
		expect(input).toEqual(snapshot);
	});

	it("stringifies the port without quoting or padding", () => {
		expect(substitutePort(["{{port}}"], 80)).toEqual(["80"]);
	});
});
