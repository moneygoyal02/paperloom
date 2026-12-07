// Serves a built site the way a static host does, for a look at it and for the tests.
//
//   npm run serve                     out/ on http://localhost:4173
//   npm run serve:preview             out-preview/ on http://localhost:4174 - the build that was
//                                     kept with the samples of the engine check
//                                     (docs/04-deployment.md, section 2)
//   node scripts/serve-static.mjs --dir out --port 4173 --host 127.0.0.1 --log requests.jsonl [--no-headers]
//
// - --dir names the folder of the build: from the folder of the project, or with its full path.
//   Of an option that is given twice the last one counts.
// - Sends the response headers of the build's _headers file, the file that Cloudflare Pages and
//   Netlify read, so that what is tested locally is what such a host sends.
// - Addresses without ".html" work (/tools gives tools.html), as on those hosts.
// - Answers GET and HEAD only. Anything else is refused - and written to the log, where the tests
//   look for it: the static site must never send one.
// - The log holds, for every request, its address, its headers and the beginning of anything that
//   was sent with it, so that a test can search all of it for what must never leave a device.
// - Compresses text files, so that the sizes seen in a browser are those of a real host.
import { createReadStream, existsSync, readFileSync, statSync, appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, isAbsolute, join, normalize, relative, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants as zlib } from "node:zlib";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Says what is wrong with how the server was started, and ends. */
function refuse(message) {
  console.error(`[serve] ${message}`);
  process.exit(1);
}

function option(name, fallback) {
  // The last one counts: what is added to an npm script comes after what the script itself gives.
  const position = process.argv.lastIndexOf(`--${name}`);
  if (position < 0) {
    return fallback;
  }
  const value = process.argv[position + 1];
  if (value === undefined || value.startsWith("--")) {
    refuse(`--${name} needs a value.`);
  }
  return value;
}

const root = resolvePath(projectRoot, option("dir", "out"));
/** The folder as the messages name it: from the folder of the project where it lies in it. */
const fromProject = relative(projectRoot, root);
const shown = fromProject && !fromProject.startsWith("..") && !isAbsolute(fromProject) ? `${fromProject.split(sep).join("/")}/` : `${root}${sep}`;

const port = Number(option("port", process.env.PORT || "4173"));
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  refuse("--port needs a number from 0 to 65535.");
}
const host = option("host", "127.0.0.1");
const logFile = option("log", "");
const withHeaders = !process.argv.includes("--no-headers");

/** How much of a request body the log keeps. */
const BODY_KEPT = 1024 * 1024;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".tiff": "image/tiff",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".bcmap": "application/octet-stream",
  ".pfb": "application/octet-stream",
  ".ttf": "font/ttf",
  ".icc": "application/vnd.iccprofile",
};
const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".txt", ".svg", ".wasm"]);

/** The rules of a _headers file: a path pattern, then indented "Name: value" lines. */
function readHeaderRules() {
  const file = join(root, "_headers");
  if (!withHeaders || !existsSync(file)) {
    return [];
  }
  const rules = [];
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) {
      continue;
    }
    if (!/^\s/.test(line)) {
      rules.push({ pattern: line.trim(), headers: [] });
    } else if (rules.length > 0) {
      const colon = line.indexOf(":");
      rules[rules.length - 1].headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
    }
  }
  return rules.map((rule) => ({ ...rule, test: new RegExp(`^${rule.pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`) }));
}

const rules = readHeaderRules();
const compressed = new Map();

function resolve(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const target = normalize(join(root, decoded));
  if (target !== root && !target.startsWith(root + sep)) {
    return null;
  }
  const candidates = decoded.endsWith("/") ? [join(target, "index.html")] : [target, `${target}.html`, join(target, "index.html")];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function log(entry) {
  if (logFile) {
    appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
  }
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  const entry = { time: new Date().toISOString(), method: request.method, path: url.pathname, query: url.search, bodyBytes: 0, status: 0, agent: request.headers["user-agent"] ?? "", headers: request.headers };
  const finish = (status) => {
    entry.status = status;
    log(entry);
  };

  for (const rule of rules) {
    if (rule.test.test(url.pathname)) {
      for (const [name, value] of rule.headers) {
        response.setHeader(name, value);
      }
    }
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    // Count what was sent and keep its beginning, so that the log shows it, and refuse.
    const kept = [];
    request.on("data", (chunk) => {
      if (entry.bodyBytes < BODY_KEPT) {
        kept.push(chunk.subarray(0, BODY_KEPT - entry.bodyBytes));
      }
      entry.bodyBytes += chunk.length;
    });
    request.on("end", () => {
      entry.bodySample = Buffer.concat(kept).toString("base64");
      response.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" });
      response.end("This site only serves files.\n");
      finish(405);
    });
    return;
  }

  const file = resolve(url.pathname);
  if (!file || file.endsWith(`${sep}_headers`) || file.endsWith(`${sep}vercel.json`)) {
    const missing = join(root, "404.html");
    response.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
    response.end(request.method === "HEAD" || !existsSync(missing) ? undefined : readFileSync(missing));
    finish(404);
    return;
  }

  const extension = extname(file).toLowerCase();
  response.setHeader("Content-Type", TYPES[extension] ?? "application/octet-stream");
  if (!response.hasHeader("Cache-Control")) {
    response.setHeader("Cache-Control", "no-cache");
  }
  const size = statSync(file).size;
  const acceptsBrotli = /\bbr\b/.test(String(request.headers["accept-encoding"] ?? ""));
  // An engine module is compressed whatever its size, as a host does: the module that draws
  // pages is 5 MB as a file and 1.5 MB on the wire. (Each file is compressed once.)
  if (acceptsBrotli && COMPRESSIBLE.has(extension) && (extension === ".wasm" || size < 4_000_000)) {
    let body = compressed.get(file);
    if (!body) {
      body = brotliCompressSync(readFileSync(file), { params: { [zlib.BROTLI_PARAM_QUALITY]: extension === ".wasm" ? 9 : 5 } });
      compressed.set(file, body);
    }
    response.writeHead(200, { "Content-Encoding": "br", "Content-Length": body.length, Vary: "Accept-Encoding" });
    response.end(request.method === "HEAD" ? undefined : body);
    entry.sentBytes = body.length;
    finish(200);
    return;
  }
  response.writeHead(200, { "Content-Length": size });
  entry.sentBytes = size;
  if (request.method === "HEAD") {
    response.end();
    finish(200);
    return;
  }
  createReadStream(file)
    .on("error", () => response.destroy())
    .pipe(response)
    .on("finish", () => finish(200));
});

if (!existsSync(join(root, "index.html"))) {
  refuse(
    shown === "out/"
      ? "The built site was not found in out/. Run `npm run build` first."
      : `No built site was found in ${shown} - it has no index.html. \`npm run build\` writes out/; how a build with the samples of the engine check comes to be kept as out-preview/ is in docs/04-deployment.md, section 2.`,
  );
}
server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    const folder = shown === "out/" ? "" : ` --dir "${fromProject || root}"`;
    refuse(`Port ${port} is taken - by a server that was started earlier, perhaps. Stop that one, or name another port: node scripts/serve-static.mjs${folder} --port ${port + 1}`);
  }
  throw error;
});
server.listen(port, host, () => {
  // The two builds look alike but for the engine check; say which one this is.
  const samples = existsSync(join(root, "check-samples", "manifest.json")) ? "/engine-check has its samples" : "/engine-check has no samples: a build for visitors";
  const headers = rules.length ? `the headers of ${shown}_headers: ${rules.length} rules` : "no response headers";
  console.log(`[serve] ${shown} on http://${host === "127.0.0.1" ? "localhost" : host}:${server.address().port}  (${headers}; ${samples})`);
});
