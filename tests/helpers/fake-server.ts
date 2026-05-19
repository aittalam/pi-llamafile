/**
 * Synthetic llamafile server used by integration tests.
 *
 * CLI:
 *   fake-server --port <n> --id <s>
 *               [--startup-delay-ms <n>]    # delay before listen()
 *               [--never-listen]            # bind never (force readiness timeout)
 *               [--exit-on-startup <code>]  # exit before listening
 *               [--die-after-ms <n>]        # crash after ready
 *
 * Endpoints:
 *   GET  /v1/models             -> { data: [{ id }] }
 *   POST /v1/chat/completions   -> minimal OpenAI Chat Completions response
 *
 * Stdout (machine-parseable):
 *   LISTENING port=<n> id=<id>
 *
 * Exits 0 on SIGTERM after a 50ms drain.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

interface Args {
	port: number;
	id: string;
	startupDelayMs: number;
	neverListen: boolean;
	exitOnStartup: number | null;
	dieAfterMs: number | null;
}

function parseArgs(argv: string[]): Args {
	const out: Args = {
		port: NaN,
		id: "",
		startupDelayMs: 0,
		neverListen: false,
		exitOnStartup: null,
		dieAfterMs: null,
	};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		const next = () => argv[++i];
		switch (a) {
			case "--port":
				out.port = Number(next());
				break;
			case "--id":
				out.id = next();
				break;
			case "--startup-delay-ms":
				out.startupDelayMs = Number(next());
				break;
			case "--never-listen":
				out.neverListen = true;
				break;
			case "--exit-on-startup":
				out.exitOnStartup = Number(next());
				break;
			case "--die-after-ms":
				out.dieAfterMs = Number(next());
				break;
			default:
				throw new Error(`unknown flag: ${a}`);
		}
	}
	if (!Number.isInteger(out.port) || out.port < 1 || out.port > 65535) {
		throw new Error(`invalid --port: ${out.port}`);
	}
	if (!out.id) throw new Error("missing --id");
	return out;
}

function makeHandler(id: string) {
	return (req: IncomingMessage, res: ServerResponse) => {
		const url = req.url ?? "";
		if (url.startsWith("/v1/models") && req.method === "GET") {
			const body = JSON.stringify({ data: [{ id }] });
			res.writeHead(200, { "content-type": "application/json" });
			res.end(body);
			return;
		}
		if (url.startsWith("/v1/chat/completions") && req.method === "POST") {
			const chunks: Buffer[] = [];
			req.on("data", (c) => chunks.push(c));
			req.on("end", () => {
				const body = {
					id: `fake-${Date.now()}`,
					object: "chat.completion",
					created: Math.floor(Date.now() / 1000),
					model: id,
					choices: [
						{
							index: 0,
							message: { role: "assistant", content: `OK (${id})` },
							finish_reason: "stop",
						},
					],
					usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
				};
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify(body));
			});
			return;
		}
		res.writeHead(404);
		res.end();
	};
}

async function main(): Promise<void> {
	const args = parseArgs(process.argv.slice(2));

	if (args.startupDelayMs > 0) {
		await new Promise((r) => setTimeout(r, args.startupDelayMs));
	}

	if (args.exitOnStartup !== null) {
		process.exit(args.exitOnStartup);
	}

	if (args.neverListen) {
		// Sleep forever (until SIGTERM).
		await new Promise(() => {});
		return;
	}

	const server = createServer(makeHandler(args.id));
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(args.port, "127.0.0.1", () => resolve());
	});

	process.stdout.write(`LISTENING port=${args.port} id=${args.id}\n`);

	if (args.dieAfterMs !== null) {
		setTimeout(() => {
			process.exit(1);
		}, args.dieAfterMs);
	}

	const shutdown = () => {
		server.close(() => {
			setTimeout(() => process.exit(0), 10);
		});
		// Hard deadline so we never hang.
		setTimeout(() => process.exit(0), 100);
	};
	process.on("SIGTERM", shutdown);
	process.on("SIGINT", shutdown);
}

main().catch((err) => {
	process.stderr.write(`fake-server error: ${(err as Error).message}\n`);
	process.exit(2);
});
