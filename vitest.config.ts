import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["tests/**/*.test.ts"],
		testTimeout: 30_000,
		hookTimeout: 30_000,
		// `forks` is required because each test mutates process.env.HOME so
		// the extension's getAgentDir() reads from the test's temp dir.
		// Threads share env and break that isolation.
		//
		// Known noise: the quit-prompt RPC test spawns `pi --mode rpc` as
		// a subprocess and that race produces a single cosmetic
		// "Worker exited unexpectedly" error after all tests pass. See
		// README "Testing" section. All 56 tests pass; CI should treat the
		// error as informational.
		pool: "forks",
		poolOptions: {
			forks: {
				singleFork: false,
			},
		},
	},
});
