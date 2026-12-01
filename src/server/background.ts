/** Background work started once per server process: migrations, the queue runner and the retention janitor. */
import { getConfig } from "./config";
import { getDb } from "./db";
import { ensureQueue } from "./queue";
import { startJanitor } from "./storage";

const globalStore = globalThis as unknown as { __paperloomBackground?: boolean };

export function startBackground(): void {
  if (globalStore.__paperloomBackground) {
    return;
  }
  globalStore.__paperloomBackground = true;
  const config = getConfig();
  getDb();
  ensureQueue();
  startJanitor();
  const tools = config.tools;
  console.info(
    `[paperloom] ready. queue=${config.queueMode} x${config.workerConcurrency}, retention=${config.retentionMinutes} min, ` +
      `engine=${tools.python ? "ok" : "MISSING"}, libreoffice=${tools.soffice ? "yes" : "no"}, ghostscript=${tools.ghostscript ? "yes" : "no"}, ` +
      `chromium=${tools.chrome ? "yes" : "no"}, ocr=${tools.tessdata ? "yes" : "no"}`,
  );
}
