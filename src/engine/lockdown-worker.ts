/**
 * Runs the lock-down in an engine worker. The worker imports this module first, so it has run
 * before any other module of the worker is evaluated.
 *
 * An engine worker fetches its own WebAssembly modules and nothing else. It never needs another
 * worker or a request with a body, in any build. (`importScripts` stays: the bundler's own loader
 * uses it for the worker's further script files, and the policy limits it to this site.)
 */
import { lockdown } from "./lockdown";

lockdown(globalThis, ["Worker", "SharedWorker"]);

export {};
