/**
 * Notification and dialog text helpers (SPECS §6).
 *
 * Wording lives in one place so tests can grep on consistent strings
 * without hardcoding the same literal in multiple files.
 */

export const messages = {
	alreadyRunning: (name: string) => `Already running: ${name}`,
	adopted: (name: string, port: number) => `Adopted existing ${name} on port ${port}`,
	ready: (name: string) => `${name} is ready`,
	startingStatus: (name: string) => `Starting ${name}...`,
	runningStatus: (name: string) => `${name} running`,
	startFailed: (name: string, reason: string, logPath: string | null) =>
		logPath ? `Failed to start ${name}: ${reason} (log: ${logPath})` : `Failed to start ${name}: ${reason}`,
	crash: (name: string, code: number | null, signal: NodeJS.Signals | null, logPath: string | null) =>
		`${name} crashed (code=${code}, signal=${signal})${logPath ? ` — log: ${logPath}` : ""}`,
	modelNotConfigured: (id: string) => `No llamafile config for model id "${id}"`,
	foreignServerTitle: "Port already in use",
	foreignServerBody: (port: number, otherId: string, name: string) =>
		`Port ${port} is in use by a different server (advertises "${otherId}"). Stop it and start ${name}?`,
	foreignServerInstructions: (port: number, name: string) =>
		`Free port ${port} (e.g., \`kill $(lsof -t -i:${port})\`) and re-select ${name}.`,
	stoppingOnQuit: (name: string, pid: number | null) =>
		`Stopping llamafile "${name}" (pid ${pid ?? "?"})...`,
	stoppedOnQuit: (name: string, forced: boolean) =>
		forced
			? `Stopped llamafile "${name}" (forced after 5s).`
			: `Stopped llamafile "${name}".`,
	statusNothing: "No llamafile server is running",
	statusRunning: (name: string, modelId: string, port: number, pid: number | null, status: "starting" | "ready", adopted: boolean) =>
		`Running: ${name} (id=${modelId}, port=${port}, pid=${pid ?? (adopted ? "adopted" : "?")}, status=${status})`,
};
