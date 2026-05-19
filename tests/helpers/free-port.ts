import { createServer } from "node:net";

/** Allocate a TCP port the OS confirms is free. Retries on race. */
export async function allocatePort(retries = 5): Promise<number> {
	let lastErr: Error | undefined;
	for (let i = 0; i < retries; i++) {
		try {
			return await once();
		} catch (err) {
			lastErr = err as Error;
		}
	}
	throw lastErr ?? new Error("allocatePort failed");
}

function once(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = createServer();
		srv.unref();
		srv.once("error", reject);
		srv.listen(0, "127.0.0.1", () => {
			const addr = srv.address();
			if (typeof addr === "object" && addr !== null) {
				const port = addr.port;
				srv.close(() => resolve(port));
			} else {
				srv.close();
				reject(new Error("could not read assigned port"));
			}
		});
	});
}

/** True if a process with `pid` is still alive (sends signal 0). */
export function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}
