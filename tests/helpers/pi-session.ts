/**
 * SDK harness for integration tests.
 *
 * Builds an AgentSession with our extension loaded, a controllable UI host,
 * and exposes assertion helpers (notifications, probe, processAlive).
 */

import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
	AuthStorage,
	createAgentSession,
	DefaultResourceLoader,
	ModelRegistry,
	SessionManager,
	type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import { processAlive } from "./free-port.ts";
import type { TempHome } from "./temp-home.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const EXTENSION_PATH = resolve(__dirname, "..", "..");

export interface Notification {
	level: "info" | "warning" | "error";
	message: string;
}

export interface ConfirmRecord {
	title: string;
	message: string;
	answer: boolean;
}

export interface HarnessOptions {
	tempHome: TempHome;
	/** Map of confirm dialog title -> answer. Default: false for unmatched. */
	confirmAnswers?: Record<string, boolean>;
	/**
	 * Set this model as active BEFORE binding extensions, so the extension's
	 * session_start handler sees it as the preselected model. Used to test
	 * §11.6 / §11.7.
	 */
	preselectModel?: { provider: string; id: string };
}

export interface PiHarness {
	notifications: Notification[];
	confirms: ConfirmRecord[];
	statuses: Map<string, string | undefined>;
	/**
	 * Lines the extension's session_shutdown handler wrote via its
	 * stderr-progress channel. Captured by an in-process override the
	 * harness installs on globalThis; see index.ts writeShutdownProgress.
	 */
	stderr: string[];
	setModel(providerName: string, modelId: string): Promise<boolean>;
	getCurrentModel(): { provider: string; id: string } | undefined;
	/** Pid of the llamafile process the supervisor is currently tracking, if any. */
	getRunningPid(): number | null;
	/**
	 * Register a synthetic non-llamafiles provider so tests can switch away.
	 * The provider's models are never actually contacted in tests.
	 */
	registerForeignProvider(providerName: string, modelId: string): void;
	probe(port: number, path?: string): Promise<{ status: number; body: any } | "unreachable">;
	processAlive(pid: number): boolean;
	emitShutdown(reason: "quit" | "reload" | "new" | "resume" | "fork"): Promise<void>;
	runCommand(name: string, args?: string): Promise<void>;
	/**
	 * Trigger session.reload() so the extension runtime is torn down and
	 * re-loaded. Used by §11.5a tests.
	 */
	reload(): Promise<void>;
	dispose(): Promise<void>;
}

export async function createPiHarness(options: HarnessOptions): Promise<PiHarness> {
	const { tempHome, confirmAnswers = {} } = options;

	// Ensure pi resolves its dirs against the temp HOME.
	const originalHome = process.env.HOME;
	process.env.HOME = tempHome.home;
	// Enable our extension's test-only side channel so harness.getRunningPid()
	// can read the supervisor's tracked pid without spawning lsof.
	process.env.LLAMAFILES_TEST_HOOK = "1";

	const notifications: Notification[] = [];
	const confirms: ConfirmRecord[] = [];
	const statuses = new Map<string, string | undefined>();
	const stderr: string[] = [];

	// Capture the extension's stderr-progress lines without polluting the
	// real process.stderr (which would confuse vitest's reporter).
	(globalThis as { __llamafilesWriteShutdownProgress?: (s: string) => void })
		.__llamafilesWriteShutdownProgress = (line: string) => {
		stderr.push(line);
	};

	const uiContext: ExtensionUIContext = {
		select: async (_title, options) => options[0],
		confirm: async (title, message) => {
			const answer = confirmAnswers[title] ?? false;
			confirms.push({ title, message, answer });
			return answer;
		},
		input: async () => undefined,
		notify: (message, type = "info") => {
			notifications.push({ level: type, message });
		},
		onTerminalInput: () => () => {},
		setStatus: (key, text) => {
			statuses.set(key, text);
		},
		setWorkingMessage: () => {},
		setWorkingVisible: () => {},
		setWorkingIndicator: () => {},
		setHiddenThinkingLabel: () => {},
		setWidget: () => {},
		setFooter: () => {},
		setHeader: () => {},
		setTitle: () => {},
		custom: async () => undefined as never,
		pasteToEditor: () => {},
		setEditorText: () => {},
		getEditorText: () => "",
		editor: async () => undefined,
		addAutocompleteProvider: () => {},
	} as unknown as ExtensionUIContext;

	const authStorage = AuthStorage.create();
	const modelRegistry = ModelRegistry.create(authStorage);

	const resourceLoader = new DefaultResourceLoader({
		cwd: tempHome.home,
		agentDir: tempHome.agentDir,
		additionalExtensionPaths: [EXTENSION_PATH],
	});
	await resourceLoader.reload();

	const { session } = await createAgentSession({
		resourceLoader,
		sessionManager: SessionManager.inMemory(),
		authStorage,
		modelRegistry,
	} as any);

	// Preselect a model BEFORE binding extensions so the extension's
	// session_start handler observes it as the active model (§11.6/§11.7).
	if (options.preselectModel) {
		const m = modelRegistry.find(options.preselectModel.provider, options.preselectModel.id);
		if (!m) {
			throw new Error(
				`Preselect model ${options.preselectModel.provider}/${options.preselectModel.id} not registered`,
			);
		}
		// Set the model directly on the agent state without firing model_select
		// (we want only session_start to be the trigger). setModel would fire
		// it; we bypass that by writing to internal state, which mirrors the
		// "restore from settings" path pi uses on real startup.
		(session as any).agent.state.model = m;
	}

	// The extension's UI context is bound via bindExtensions, which also
	// emits session_start to the freshly bound extension instance. This is
	// the call that wires our scripted confirms and notification capture.
	await (session as any).bindExtensions({ uiContext });

	return {
		notifications,
		confirms,
		statuses,
		stderr,
		async setModel(providerName, modelId) {
			const model = modelRegistry.find(providerName, modelId);
			if (!model) {
				throw new Error(`Model ${providerName}/${modelId} not registered`);
			}
			await session.setModel(model as any);
			// Allow extension's model_select handler microtasks to flush.
			await new Promise((r) => setTimeout(r, 50));
			return true;
		},
		registerForeignProvider(providerName, modelId) {
			(modelRegistry as any).registerProvider(providerName, {
				baseUrl: "http://localhost:1/v1",
				apiKey: "synthetic",
				api: "openai-completions",
				models: [
					{
						id: modelId,
						name: modelId,
						reasoning: false,
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 8192,
						maxTokens: 1024,
					},
				],
			});
		},
		getCurrentModel() {
			const m = (session as any).model;
			if (!m) return undefined;
			return { provider: m.provider, id: m.id };
		},
		getRunningPid() {
			const sup = (globalThis as any).__llamafilesTestSupervisor;
			const rec = sup?.current?.();
			return rec?.pid ?? null;
		},
		async probe(port, path = "/v1/models") {
			try {
				const res = await fetch(`http://127.0.0.1:${port}${path}`);
				const body = await res.json().catch(() => null);
				return { status: res.status, body };
			} catch {
				return "unreachable";
			}
		},
		processAlive,
		async emitShutdown(reason) {
			// session.dispose() does not fire session_shutdown — it just
			// invalidates the extension runner. We need to emit the event
			// directly through the runner the test scenarios actually care
			// about (the extension's handler).
			const runner = (session as any)._extensionRunner;
			if (runner?.emit) {
				await runner.emit({ type: "session_shutdown", reason });
			}
		},
		async reload() {
			await (session as any).reload();
			// Reload re-binds extensions, which means our injected UI host is
			// dropped. Re-bind it so the post-reload extension instance also
			// pushes notifications/confirms into our captured arrays.
			await (session as any).bindExtensions({ uiContext });
			// Give the new instance's session_start handler a moment to run.
			await new Promise((r) => setTimeout(r, 100));
		},
		async runCommand(name, args = "") {
			await (session as any).runCommand?.(name, args);
		},
		async dispose() {
			try {
				await (session as any).dispose?.();
			} catch {
				/* ignore */
			}
			if (originalHome === undefined) delete process.env.HOME;
			else process.env.HOME = originalHome;
			delete (globalThis as { __llamafilesWriteShutdownProgress?: (s: string) => void })
				.__llamafilesWriteShutdownProgress;
		},
	};
}
