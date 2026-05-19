/**
 * LlamaFiles Provider Extension
 *
 * Manages llamafile model servers for pi. Each llamafile is a self-contained
 * executable that starts an OpenAI-compatible server on localhost:8080.
 * Since only one can run at a time on a given port, this extension handles
 * starting/stopping processes when you switch models.
 *
 * Configuration:
 * Define your models in ~/.pi/agent/models.json under the "llamafiles" provider.
 * Each model needs a "command" field (path to the executable) and optional "args".
 *
 * {
 *   "providers": {
 *     "llamafiles": {
 *       "baseUrl": "http://localhost:8080/v1",
 *       "api": "openai-completions",
 *       "apiKey": "whatever",
 *       "models": [
 *         {
 *           "id": "Qwen3.5-27B-Q5_K_S",
 *           "name": "Qwen3.5-27B",
 *           "command": "/path/to/Qwen3.5-27B-Q5_K_S.llamafile",
 *           "args": ["--server", "--jinja"],
 *           "reasoning": true,
 *           "input": ["text"],
 *           "contextWindow": 262144,
 *           "maxTokens": 8192
 *         }
 *       ]
 *     }
 *   }
 * }
 *
 * Installation:
 *   cp -r ~/pi-extensions/llamafiles ~/.pi/extensions/llamafiles
 */

import type { ExtensionAPI, ProviderModelConfig } from "@mariozechner/pi-coding-agent";
import { getAgentDir } from "@mariozechner/pi-coding-agent";
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Extended model config with command/args for process management
interface LlamafileModelConfig extends ProviderModelConfig {
  command: string;
  args?: string[];
}

// Directory for llamafile logs
const LOG_DIR = join(homedir(), ".pi", "llamafile_logs");

// Runtime state for a running llamafile process
interface RunningProcess {
  proc: ChildProcess;
  modelId: string;
}

// Read models.json synchronously to get llamafile model definitions
function loadLlamafileModels(): LlamafileModelConfig[] {
  try {
    const agentDir = getAgentDir();
    const modelsPath = join(agentDir, "models.json");
    const content = readFileSync(modelsPath, "utf-8");
    const config = JSON.parse(content) as {
      providers?: Record<string, { models?: LlamafileModelConfig[] }>;
    };
    return config.providers?.llamafiles?.models ?? [];
  } catch (err) {
    console.error(
      `[llamafiles] Failed to read models.json:`,
      err instanceof Error ? err.message : err
    );
    return [];
  }
}

export default function (pi: ExtensionAPI) {
  const llamafileModels = loadLlamafileModels();

  if (llamafileModels.length === 0) {
    console.log(
      "[llamafiles] No models found in ~/.pi/agent/models.json under providers.llamafiles"
    );
    return;
  }

  // Track running process
  let running: RunningProcess | null = null;

  // Build a lookup from model id -> command config
  const modelCommands = new Map<string, LlamafileModelConfig>();
  for (const m of llamafileModels) {
    if (m.command) {
      modelCommands.set(m.id, m);
    }
  }

  // Register the provider with pi
  pi.registerProvider("llamafiles", {
    baseUrl: "http://localhost:8080/v1",
    apiKey: "llamafiles-not-needed",
    api: "openai-completions",
    models: llamafileModels.map((m) => ({
      id: m.id,
      name: m.name || m.id,
      reasoning: m.reasoning ?? false,
      input: m.input ?? (["text"] as ("text" | "image")[]),
      cost: m.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: m.contextWindow ?? 131072,
      maxTokens: m.maxTokens ?? 8192,
      compat: {
        supportsDeveloperRole: false,
        supportsReasoningEffort: false,
        maxTokensField: "max_tokens" as const,
      },
    })),
  });

  console.log(`[llamafiles] Registered ${llamafileModels.length} model(s):`);
  for (const m of llamafileModels) {
    console.log(`  - ${m.name || m.id}: ${m.command} ${(m.args ?? []).join(" ")}`);
  }

  // Stop the currently running llamafile process
  function stopCurrent(): Promise<void> {
    if (!running) return Promise.resolve();

    const { proc, modelId } = running;
    running = null;

    return new Promise<void>((resolve) => {
      if (proc.killed || proc.exitCode !== null) {
        resolve();
        return;
      }

      console.log(`[llamafiles] Stopping ${modelId} (pid ${proc.pid})...`);

      const forceKillTimeout = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {}
        resolve();
      }, 5000);

      proc.once("exit", () => {
        clearTimeout(forceKillTimeout);
        console.log(`[llamafiles] ${modelId} stopped.`);
        resolve();
      });

      try {
        proc.kill("SIGTERM");
      } catch {
        clearTimeout(forceKillTimeout);
        resolve();
      }
    });
  }

  // Start a llamafile model and wait until the server is ready
  async function startModel(modelId: string): Promise<void> {
    const config = modelCommands.get(modelId);
    if (!config) {
      throw new Error(`[llamafiles] No command configured for model ${modelId}`);
    }

    // Stop any currently running process first
    await stopCurrent();

    console.log(
      `[llamafiles] Starting ${config.name || modelId}: ${config.command} ${(config.args ?? []).join(" ")}`
    );

    // Set up log file: ~/.pi/llamafile_logs/<modelId>.log
    mkdirSync(LOG_DIR, { recursive: true });
    const logPath = join(LOG_DIR, `${modelId}.log`);
    const logStream = createWriteStream(logPath, { flags: "a" });
    logStream.write(`\n--- ${new Date().toISOString()} Starting ${config.name || modelId} ---\n`);

    const proc = spawn(config.command, config.args ?? [], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    running = { proc, modelId };

    // Pipe stdout and stderr to log file
    proc.stdout?.pipe(logStream);
    proc.stderr?.pipe(logStream);

    // Close log stream when process exits
    proc.once("exit", () => {
      logStream.write(`--- ${new Date().toISOString()} Process exited ---\n`);
      logStream.end();
    });

    // Wait for server ready or failure
    await new Promise<void>((resolve, reject) => {
      let resolved = false;

      const timeout = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          try {
            proc.kill("SIGTERM");
          } catch {}
          running = null;
          reject(new Error(`${config.name || modelId} failed to start within 120 seconds`));
        }
      }, 120000);

      // Poll /v1/models endpoint to detect readiness
      const pollInterval = setInterval(async () => {
        if (resolved) {
          clearInterval(pollInterval);
          return;
        }
        try {
          const res = await fetch("http://localhost:8080/v1/models");
          if (res.ok) {
            clearInterval(pollInterval);
            clearTimeout(timeout);
            if (!resolved) {
              resolved = true;
              console.log(`[llamafiles] ${config.name || modelId} is ready.`);
              resolve();
            }
          }
        } catch {
          // Server not ready yet, keep polling
        }
      }, 1000);

      proc.on("error", (err) => {
        clearInterval(pollInterval);
        clearTimeout(timeout);
        if (!resolved) {
          resolved = true;
          running = null;
          reject(new Error(`Failed to start ${config.name || modelId}: ${err.message}`));
        }
      });

      proc.on("exit", (code, signal) => {
        clearInterval(pollInterval);
        clearTimeout(timeout);
        if (!resolved) {
          resolved = true;
          running = null;
          reject(
            new Error(
              `${config.name || modelId} exited unexpectedly (code: ${code}, signal: ${signal}). Check log: ${logPath}`
            )
          );
        } else {
          // Process exited after it was ready (crash)
          console.error(
            `[llamafiles] ${config.name || modelId} exited (code: ${code}, signal: ${signal}). Check log: ${logPath}`
          );
          running = null;
        }
      });
    });
  }

  // When the user selects a llamafile model, start its server
  pi.on("model_select", async (event, ctx) => {
    if (event.model.provider !== "llamafiles") {
      // Switching away from llamafiles — stop the running process
      if (running) {
        await stopCurrent();
      }
      return;
    }

    const modelId = event.model.id;

    // Already running the right model?
    if (running?.modelId === modelId) {
      // Quick health check
      try {
        const res = await fetch("http://localhost:8080/v1/models");
        if (res.ok) {
          ctx.ui.notify(`${event.model.name} is already running`, "info");
          return;
        }
      } catch {}
      // Not healthy, will restart below
    }

    try {
      ctx.ui.setStatus("llamafiles", `Starting ${event.model.name}...`);
      await startModel(modelId);
      ctx.ui.setStatus("llamafiles", `${event.model.name} running`);
      ctx.ui.notify(`${event.model.name} is ready`, "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.ui.setStatus("llamafiles", "");
      ctx.ui.notify(`Failed to start ${event.model.name}: ${msg}`, "error");
    }
  });

  // Clean up on session shutdown
  pi.on("session_shutdown", async () => {
    await stopCurrent();
  });

  // Register a command to check status
  pi.registerCommand("llamafiles", {
    description: "Show llamafile server status",
    handler: async (_args, ctx) => {
      if (running) {
        ctx.ui.notify(
          `Running: ${running.modelId} (pid ${running.proc.pid})`,
          "info"
        );
      } else {
        ctx.ui.notify("No llamafile server is running", "info");
      }
    },
  });
}
