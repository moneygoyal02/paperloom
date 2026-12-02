/**
 * Production entry point: `npm start` runs this file.
 *
 * It is the regular Next.js server with one addition that matters for security:
 * the address of the connecting socket is written into X-Forwarded-For before a
 * request reaches the application. Rate limits are keyed by client address,
 * and without this a client could simply send a forged header.
 *
 *   TRUST_PROXY=false (default)  the header is replaced by the socket address.
 *   TRUST_PROXY=true             the socket address (your reverse proxy) is appended
 *                                to the chain the proxy sent; TRUSTED_PROXY_HOPS says
 *                                how many proxies stand between clients and this server.
 */
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import next from "next";

const root = path.dirname(fileURLToPath(import.meta.url));

// Load .env files before anything reads the environment. Variables that are already set win.
for (const name of [".env.production.local", ".env.local", ".env.production", ".env"]) {
  const file = path.join(root, name);
  if (existsSync(file)) {
    process.loadEnvFile(file);
  }
}

process.env.NODE_ENV ||= "production";
const dev = process.env.NODE_ENV !== "production";
// HOST, not HOSTNAME: container runtimes set HOSTNAME to the container's own name.
const hostname = process.env.HOST || "0.0.0.0";
const port = Number(process.env.PORT || 3000);
const trustProxy = ["1", "true", "yes", "on"].includes((process.env.TRUST_PROXY || "").toLowerCase());

// Tells the application that the last X-Forwarded-For entry is the socket address (see src/server/http.ts).
process.env.PAPERLOOM_SOCKET_ADDRESS = "1";

// `npm run build:static` works in .next too: Next.js keeps the working files of an export there.
// After it .next holds a site without server routes. Say so, instead of starting an application
// whose every request for a tool would fail.
if (!dev) {
  const buildInfo = path.join(root, ".next", "required-server-files.json");
  if (existsSync(buildInfo) && JSON.parse(readFileSync(buildInfo, "utf8"))?.config?.output === "export") {
    console.error("[paperloom] .next holds the static build (`npm run build:static` was the last build). Run `npm run build`, then start again.");
    process.exit(1);
  }
}

const app = next({ dev, hostname, port, dir: root });
const handle = app.getRequestHandler();
await app.prepare();

const server = createServer((request, response) => {
  const remote = (request.socket.remoteAddress || "unknown").replace(/^::ffff:/, "");
  const prior = request.headers["x-forwarded-for"];
  request.headers["x-forwarded-for"] = trustProxy && prior ? `${Array.isArray(prior) ? prior.join(", ") : prior}, ${remote}` : remote;
  if (!trustProxy) {
    delete request.headers["x-real-ip"];
    delete request.headers["x-forwarded-host"];
    delete request.headers["x-forwarded-proto"];
  }
  handle(request, response).catch((error) => {
    console.error("[server] request failed:", error);
    if (!response.headersSent) {
      response.statusCode = 500;
    }
    response.end();
  });
});

// Large uploads over slow connections need more than Node's default five minutes.
server.requestTimeout = Number(process.env.UPLOAD_TIMEOUT_MINUTES || 60) * 60 * 1000;
server.headersTimeout = 60 * 1000;
server.keepAliveTimeout = 65 * 1000;

server.listen(port, hostname, () => {
  console.info(`[paperloom] listening on http://${hostname === "0.0.0.0" ? "localhost" : hostname}:${port} (${dev ? "development" : "production"}, trust proxy: ${trustProxy ? "yes" : "no"})`);
});

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (closing) {
      process.exit(1);
    }
    closing = true;
    console.info(`[paperloom] ${signal} received, finishing open requests`);
    server.close(() => process.exit(0));
    server.closeIdleConnections?.();
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
