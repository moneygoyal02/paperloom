// What the Office module reports to while it works, for the scripts that start it by hand: why
// it stopped, should it stop, and that it is alive. In the application the worker installs the
// same three functions (src/engine/failures.ts); the module looks them up by name, so they have
// to be there before its first call.
import { performance } from "node:perf_hooks";

export function installOfficeHost() {
  const seen = {
    outOfMemory: null,
    panic: null,
    /** Signs of life, and the longest time between two of them - or between `watch()` and the first. */
    signs: 0,
    longestSilenceMilliseconds: 0,
    lastSign: performance.now(),
    /** Start counting the silence from now: called before a conversion. */
    watch() {
      seen.lastSign = performance.now();
      seen.longestSilenceMilliseconds = 0;
      seen.signs = 0;
    },
    /** The conversion is over: the time since the last sign counts as well. */
    settle() {
      seen.longestSilenceMilliseconds = Math.max(seen.longestSilenceMilliseconds, performance.now() - seen.lastSign);
    },
  };
  globalThis.__paperloomHost = {
    outOfMemory(requested, used, limit) {
      seen.outOfMemory = { requested, used, limit };
    },
    panicked(message) {
      seen.panic = message;
    },
    alive() {
      const now = performance.now();
      seen.longestSilenceMilliseconds = Math.max(seen.longestSilenceMilliseconds, now - seen.lastSign);
      seen.lastSign = now;
      seen.signs += 1;
    },
  };
  return seen;
}
