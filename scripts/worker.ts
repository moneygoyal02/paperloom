/**
 * Standalone queue worker: `npm run worker`.
 *
 * Run one or more of these next to the web server with QUEUE_MODE=external set
 * for both, so the web process only accepts uploads and the workers do the
 * processing. All processes must share DATA_DIR.
 */
import "./env";

import { getConfig } from "../src/server/config";
import { getDb } from "../src/server/db";
import { QueueRunner } from "../src/server/queue";
import { startJanitor } from "../src/server/storage";

const config = getConfig();
if (!config.tools.python) {
  console.error("The processing engine is not installed. Run `npm run setup:engine` first.");
  process.exit(1);
}
getDb();
const runner = new QueueRunner(config.workerConcurrency, 500);
runner.start();
startJanitor();
console.info(`[worker] ${runner.workerId} started with ${config.workerConcurrency} parallel job(s). Press Ctrl+C to stop.`);

// Keep the process alive; the runner's timers are unreferenced on purpose.
const keepAlive = setInterval(() => undefined, 60_000);

async function shutdown(signal: string): Promise<void> {
  console.info(`[worker] ${signal} received, finishing ${runner.running} running job(s)...`);
  clearInterval(keepAlive);
  await runner.stop();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
