import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { APP_NAME, RETENTION_TEXT } from "@/lib/site";
import { ELEMENT_REFERENCE, toolReference } from "@/lib/tools/api-reference";
import { CATEGORIES, TOOLS, toolsInCategory } from "@/lib/tools/registry";
import { getConfig } from "@/server/config";

export const metadata: Metadata = {
  title: "API reference",
  description: `Use all ${TOOLS.length} PDF tools from your own programs: upload a file, start a task, download the result.`,
};

// The base address shown in the examples follows APP_URL at request time.
export const dynamic = "force-dynamic";

const SECTIONS = [
  { id: "overview", title: "Overview" },
  { id: "authentication", title: "Authentication" },
  { id: "quick-start", title: "Quick start" },
  { id: "uploads", title: "Uploading files" },
  { id: "jobs", title: "Starting and following tasks" },
  { id: "downloads", title: "Downloading results" },
  { id: "inspect", title: "Inspecting a PDF" },
  { id: "errors", title: "Errors" },
  { id: "limits", title: "Limits" },
  { id: "elements", title: "Elements" },
  { id: "tools", title: "Tool reference" },
];

function Code({ children }: { children: string }) {
  return (
    <pre className="mt-3 overflow-x-auto rounded-xl bg-slate-950 p-4 text-[13px] leading-6 text-slate-100">
      <code>{children}</code>
    </pre>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 border-t border-slate-200 pt-8 first:border-0 first:pt-0">
      <h2 className="text-2xl font-bold tracking-tight text-slate-950">{title}</h2>
      <div className="prose-plain">{children}</div>
    </section>
  );
}

function Endpoint({ method, path }: { method: string; path: string }) {
  const color = method === "GET" ? "bg-emerald-100 text-emerald-800" : method === "DELETE" ? "bg-red-100 text-red-800" : "bg-brand-100 text-brand-800";
  return (
    <p className="!mt-5 flex flex-wrap items-center gap-2 font-mono text-sm">
      <span className={`rounded-md px-2 py-0.5 text-xs font-bold ${color}`}>{method}</span>
      <span className="break-all font-semibold text-slate-900">{path}</span>
    </p>
  );
}

/** Renders `code` spans written with backticks in the generated descriptions. */
function Rich({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <>
      {parts.map((part, index) =>
        part.startsWith("`") ? (
          <code key={index} className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em] text-slate-800">
            {part.slice(1, -1)}
          </code>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

const ERRORS: Array<{ code: string; status: string; meaning: string }> = [
  { code: "INVALID_API_KEY", status: "401", meaning: "The key is wrong or was revoked." },
  { code: "API_ACCESS_REQUIRED", status: "403", meaning: "The account's plan does not include API access." },
  { code: "PLAN_REQUIRED", status: "402", meaning: "The tool or feature is reserved for a higher plan." },
  { code: "RATE_LIMITED", status: "429", meaning: "Too many requests. Wait for the number of seconds in the Retry-After header." },
  { code: "DAILY_LIMIT_REACHED", status: "429", meaning: "The plan's tasks for today are used up. The counter resets at midnight UTC." },
  { code: "UNKNOWN_TOOL", status: "404", meaning: "No tool has this slug." },
  { code: "UNSUPPORTED_FILE_TYPE", status: "415", meaning: "The file extension is not accepted by the tool." },
  { code: "CONTENT_MISMATCH", status: "415", meaning: "The file's content is not what its extension claims, or the file is damaged beyond recognition." },
  { code: "FILE_TOO_LARGE", status: "413", meaning: "The file is larger than the plan allows." },
  { code: "EMPTY_FILE", status: "400", meaning: "The upload had no content." },
  { code: "MISSING_FILES / TOO_MANY_FILES", status: "400", meaning: "The task has fewer or more files than the tool accepts on your plan." },
  { code: "WRONG_FILE_TYPE", status: "400", meaning: "An uploaded file is of a kind the tool cannot use." },
  { code: "INVALID_OPTIONS", status: "400", meaning: "An option is missing, out of range or of the wrong type. The message names it." },
  { code: "FILE_NOT_FOUND", status: "404", meaning: "The upload id is unknown or belongs to someone else." },
  { code: "FILE_EXPIRED", status: "410", meaning: "The file was deleted after the retention period." },
  { code: "NOT_READY", status: "409", meaning: "The task has not finished, so there is nothing to download yet." },
  { code: "NOT_FOUND", status: "404", meaning: "The task or file does not exist or belongs to someone else." },
];

const JOB_ERRORS: Array<{ code: string; meaning: string }> = [
  { code: "PASSWORD_REQUIRED", meaning: "The PDF is encrypted. Send its password with the file: { \"id\": \"...\", \"password\": \"...\" }." },
  { code: "WRONG_PASSWORD", meaning: "The password does not open the PDF." },
  { code: "CORRUPT_FILE", meaning: "The file is damaged and could not be read. Repair PDF may recover it." },
  { code: "UNRECOVERABLE", meaning: "Repair PDF could not recover any page." },
  { code: "NOTHING_TO_DO", meaning: "The request would not change anything (for example: no page selected, or the file is not encrypted)." },
  { code: "NO_TEXT", meaning: "The document has no text layer. Use OCR where the tool offers it." },
  { code: "NO_FORM_FIELDS", meaning: "The PDF has no fillable form fields." },
  { code: "INVALID_OPTIONS", meaning: "An option is not valid for this document, such as a page number beyond the last page." },
  { code: "INVALID_CERTIFICATE", meaning: "The signing certificate could not be opened with the given password." },
  { code: "LIMIT_EXCEEDED", meaning: "The document exceeds a processing limit, such as the number of pages a conversion handles." },
  { code: "TOOL_UNAVAILABLE", meaning: "The server lacks the converter this tool needs (see GET /api/health)." },
  { code: "CONVERSION_FAILED", meaning: "The converter could not process this particular document." },
  { code: "URL_BLOCKED / URL_UNREACHABLE", meaning: "HTML to PDF only fetches public web pages, and the page must answer in time." },
  { code: "TIMEOUT", meaning: "Processing took longer than the server allows." },
  { code: "INTERRUPTED", meaning: "The server restarted while the task was running. Start it again." },
];

export default function ApiDocsPage() {
  const APP_URL = getConfig().appUrl;
  return (
    <div className="container-page pt-10 sm:pt-14">
      <div className="max-w-3xl">
        <p className="text-sm font-semibold uppercase tracking-wider text-brand-700">Developers</p>
        <h1 className="mt-2 text-4xl font-extrabold tracking-tight text-slate-950">{APP_NAME} API</h1>
        <p className="mt-3 text-lg leading-8 text-slate-600">
          Everything the website does goes through the same small REST API: upload a file, start a task, download the result. All {TOOLS.length} tools are available.
        </p>
      </div>

      <div className="mt-10 grid gap-10 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <nav aria-label="On this page" className="hidden lg:block">
          <ul className="sticky top-24 space-y-1 border-l border-slate-200 text-sm">
            {SECTIONS.map((section) => (
              <li key={section.id}>
                <a href={`#${section.id}`} className="-ml-px block border-l border-transparent py-1 pl-4 text-slate-600 hover:border-brand-500 hover:text-slate-950">
                  {section.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="min-w-0 space-y-10">
          <Section id="overview" title="Overview">
            <p>
              The base address is <code className="font-mono text-slate-800">{APP_URL}/api</code>. Requests and responses are JSON, except file uploads (raw bytes in) and downloads (raw bytes out). Times are Unix timestamps in milliseconds.
            </p>
            <p>
              Processing is asynchronous. Starting a task returns at once; you then ask for its status until it is <code>done</code> or <code>failed</code>. Uploads and results are deleted automatically after {RETENTION_TEXT}.
            </p>
          </Section>

          <Section id="authentication" title="Authentication">
            <p>
              Create an API key under{" "}
              <Link href="/account?tab=api">Account → API keys</Link> (API access is part of the Business plan) and send it with every request:
            </p>
            <Code>{`Authorization: Bearer pl_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`}</Code>
            <p>A key is shown once when it is created; only a hash is stored. Revoke a key on the same page and it stops working immediately. Files and tasks created with a key belong to the key&apos;s account and count against its plan.</p>
          </Section>

          <Section id="quick-start" title="Quick start">
            <p>Compress a PDF with curl:</p>
            <Code>{`# 1. Upload the file (the body is the file itself)
curl -X POST "${APP_URL}/api/uploads?tool=compress-pdf" \\
  -H "Authorization: Bearer $KEY" \\
  -H "X-File-Name: report.pdf" \\
  --data-binary @report.pdf
# -> { "id": "3f0c...", "name": "report.pdf", "size": 482113, "kind": "pdf", "expiresAt": 1767225600000 }

# 2. Start the task
curl -X POST "${APP_URL}/api/jobs" \\
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \\
  -d '{ "tool": "compress-pdf", "files": [{ "id": "3f0c..." }], "options": { "level": "recommended" } }'
# -> { "id": "9a41...", "status": "queued", ... }

# 3. Ask until status is "done" (or "failed")
curl "${APP_URL}/api/jobs/9a41..." -H "Authorization: Bearer $KEY"

# 4. Download the result
curl -L "${APP_URL}/api/jobs/9a41.../download" -H "Authorization: Bearer $KEY" -o report-compressed.pdf`}</Code>
          </Section>

          <Section id="uploads" title="Uploading files">
            <Endpoint method="POST" path="/api/uploads?tool={slug}[&asset={key}]" />
            <p>
              The request body is the raw file. Put the file name, URL-encoded, in the <code>X-File-Name</code> header. The server checks the extension, then reads the content to make sure it really is that kind of file; a renamed or damaged file is rejected with <code>CONTENT_MISMATCH</code>.
            </p>
            <p>
              Add <code>asset=&lt;key&gt;</code> for a file that accompanies the task rather than being processed itself: a watermark image, a signing certificate or a picture placed by an editing tool. The tool reference lists the keys each tool accepts.
            </p>
            <Code>{`201 Created
{ "id": "3f0c9c0e5d1b4c0f8a6e2b7d91c4a5f0", "name": "report.pdf", "size": 482113, "kind": "pdf", "expiresAt": 1767225600000 }`}</Code>
            <Endpoint method="DELETE" path="/api/uploads/{id}" />
            <p>Deletes an uploaded file immediately.</p>
          </Section>

          <Section id="jobs" title="Starting and following tasks">
            <Endpoint method="POST" path="/api/jobs" />
            <Code>{`{
  "tool": "merge-pdf",
  "files": [{ "id": "<upload id>" }, { "id": "<upload id>", "password": "only for encrypted PDFs" }],
  "assets": { "<key>": "<upload id>" },
  "options": { }
}`}</Code>
            <p>
              <code>files</code> are processed in the order given. <code>assets</code> and <code>options</code> depend on the tool. The answer is the task with status <code>queued</code> (HTTP 202).
            </p>
            <Endpoint method="GET" path="/api/jobs/{id}" />
            <Code>{`{
  "id": "9a41...",
  "tool": "merge-pdf",
  "status": "done",                 // queued | processing | done | failed
  "progress": 1,                    // 0 to 1
  "message": "Done",
  "queuePosition": null,            // tasks ahead of this one while queued
  "inputs": [{ "name": "a.pdf", "size": 120394, "kind": "pdf" }],
  "createdAt": 1767218400000, "startedAt": 1767218400120, "finishedAt": 1767218401310,
  "expiresAt": 1767225600000,
  "filesAvailable": true,
  "result": {
    "outputs": [{ "index": 0, "name": "merged.pdf", "size": 301122, "mime": "application/pdf", "url": "/api/jobs/9a41.../files/0", "pages": 12 }],
    "stats": { "pages": 12 },
    "notes": [],
    "downloadUrl": "/api/jobs/9a41.../download"
  },
  "error": null                     // { "code", "message", "detail" } when status is "failed"
}`}</Code>
            <p>
              Polling once or twice a second is fine. <code>notes</code> carries plain-language remarks about the result, for example that a conversion used the built-in converter or that a page had no text.
            </p>
            <Endpoint method="GET" path="/api/jobs?limit=20&offset=0" />
            <p>The account&apos;s tasks, newest first.</p>
            <Endpoint method="DELETE" path="/api/jobs/{id}" />
            <p>Deletes the results and the uploaded inputs of a finished task right away.</p>
          </Section>

          <Section id="downloads" title="Downloading results">
            <Endpoint method="GET" path="/api/jobs/{id}/download" />
            <p>The result file. When a task produced several files (split, PDF to JPG, batch processing) this is a ZIP archive containing all of them.</p>
            <Endpoint method="GET" path="/api/jobs/{id}/files/{index}" />
            <p>
              One output by its <code>index</code>. Downloads are sent with <code>Content-Disposition: attachment</code>, are never cached and can only be fetched by the account or browser that created the task.
            </p>
          </Section>

          <Section id="inspect" title="Inspecting a PDF">
            <Endpoint method="POST" path="/api/inspect" />
            <Code>{`{ "uploadId": "<upload id>", "action": "info" }                       // pages, sizes, encryption, metadata
{ "uploadId": "<upload id>", "action": "form-fields" }                // fillable fields with types and current values
{ "uploadId": "<upload id>", "action": "search", "terms": ["Acme"], "patterns": ["email"] }   // where text occurs`}</Code>
            <p>
              Add <code>&quot;password&quot;</code> for an encrypted PDF. Inspection reads the file without changing it and does not count as a task.
            </p>
            <Endpoint method="GET" path="/api/me" />
            <p>The plan, its limits and today&apos;s usage for the caller.</p>
            <Endpoint method="GET" path="/api/health" />
            <p>Whether the server is up and which optional converters (LibreOffice, Ghostscript, Chromium, OCR) it has.</p>
          </Section>

          <Section id="errors" title="Errors">
            <p>A request that cannot be carried out answers with an HTTP error status and a body of this shape:</p>
            <Code>{`{ "error": { "code": "FILE_TOO_LARGE", "message": "“scan.pdf” is larger than the 100 MB allowed on your plan.", "detail": { "maxBytes": 104857600 } } }`}</Code>
            <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full min-w-[36rem] text-left text-sm">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Code</th>
                    <th className="px-4 py-2.5 font-semibold">HTTP</th>
                    <th className="px-4 py-2.5 font-semibold">Meaning</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ERRORS.map((error) => (
                    <tr key={error.code}>
                      <td className="px-4 py-2 font-mono text-xs text-slate-900">{error.code}</td>
                      <td className="px-4 py-2 tabular-nums text-slate-700">{error.status}</td>
                      <td className="px-4 py-2 text-slate-600">{error.meaning}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              A task that was accepted but could not be completed ends with status <code>failed</code> and one of these codes in <code>error.code</code>:
            </p>
            <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full min-w-[36rem] text-left text-sm">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Code</th>
                    <th className="px-4 py-2.5 font-semibold">Meaning</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {JOB_ERRORS.map((error) => (
                    <tr key={error.code}>
                      <td className="px-4 py-2 font-mono text-xs text-slate-900">{error.code}</td>
                      <td className="px-4 py-2 text-slate-600">{error.meaning}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>

          <Section id="limits" title="Limits">
            <p>
              File sizes, files per task and tasks per day follow the account&apos;s plan; see <Link href="/pricing">Pricing</Link> for the current values or read them from <code>GET /api/me</code>. In addition every address is limited to a number of requests per minute. A request over the limit answers <code>429 RATE_LIMITED</code> with a <code>Retry-After</code> header.
            </p>
          </Section>

          <Section id="elements" title="Elements">
            <p>
              The editing tools take a list of elements in <code>options.elements</code>. Positions and sizes are fractions of the page as it is displayed: <code>x</code> and <code>y</code> are the top-left corner (0 to 1), <code>w</code> and <code>h</code> the width and height. Every element needs <code>type</code> and <code>page</code> (1-based) and may set <code>opacity</code> (0.05 to 1). Colours are written <code>&quot;#rrggbb&quot;</code>; font sizes and stroke widths are in points.
            </p>
            <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full min-w-[40rem] text-left text-sm">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Type</th>
                    <th className="px-4 py-2.5 font-semibold">Properties</th>
                    <th className="px-4 py-2.5 font-semibold">What it adds</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ELEMENT_REFERENCE.map((element) => (
                    <tr key={element.type} className="align-top">
                      <td className="whitespace-nowrap px-4 py-2 font-mono text-xs text-slate-900">{element.type}</td>
                      <td className="px-4 py-2 font-mono text-xs leading-5 text-slate-700">{element.properties}</td>
                      <td className="px-4 py-2 text-slate-600">
                        <Rich text={element.description} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>

          <Section id="tools" title="Tool reference">
            <p>
              The <code>tool</code> of a task is the slug shown below, which is also the address of the tool&apos;s page. Options that are left out take their default.
            </p>
            {CATEGORIES.map((category) => (
              <div key={category.id} className="mt-8">
                <h3 className="text-lg font-bold text-slate-950">{category.title}</h3>
                <div className="mt-3 space-y-2">
                  {toolsInCategory(category.id).map((tool) => {
                    const reference = toolReference(tool);
                    return (
                      <details key={tool.slug} id={`tool-${tool.slug}`} className="group scroll-mt-24 rounded-xl border border-slate-200 bg-white open:shadow-card">
                        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 [&::-webkit-details-marker]:hidden">
                          <code className="font-mono text-sm font-semibold text-brand-800">{tool.slug}</code>
                          <span className="text-sm text-slate-600">{reference.summary}</span>
                          <span className="ml-auto text-xs text-slate-400 group-open:hidden">Show</span>
                          <span className="ml-auto hidden text-xs text-slate-400 group-open:inline">Hide</span>
                        </summary>
                        <div className="border-t border-slate-100 px-4 pb-4 pt-3 text-sm">
                          <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[8rem_1fr]">
                            <dt className="font-semibold text-slate-700">Accepts</dt>
                            <dd className="text-slate-600">
                              {reference.accepts} <span className="text-slate-400">({reference.extensions})</span>
                            </dd>
                            <dt className="font-semibold text-slate-700">Files per task</dt>
                            <dd className="text-slate-600">{reference.files}</dd>
                          </dl>
                          {reference.assets.length ? (
                            <>
                              <p className="mt-4 font-semibold text-slate-800">Attachments (assets)</p>
                              <ul className="mt-1 space-y-1 text-slate-600">
                                {reference.assets.map((asset) => (
                                  <li key={asset.key}>
                                    <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-xs text-slate-800">{asset.key}</code> ({asset.kinds}
                                    {asset.required ? ", required" : ""}): <Rich text={asset.description} />
                                  </li>
                                ))}
                              </ul>
                            </>
                          ) : null}
                          {reference.options.length ? (
                            <div className="mt-4 overflow-x-auto">
                              <table className="w-full min-w-[34rem] text-left">
                                <thead className="text-xs uppercase tracking-wide text-slate-500">
                                  <tr>
                                    <th className="py-1.5 pr-4 font-semibold">Option</th>
                                    <th className="py-1.5 pr-4 font-semibold">Values</th>
                                    <th className="py-1.5 pr-4 font-semibold">Default</th>
                                    <th className="py-1.5 font-semibold">Description</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {reference.options.map((option) => (
                                    <tr key={option.key} className="align-top">
                                      <td className="py-1.5 pr-4 font-mono text-xs font-semibold text-slate-900">{option.key}</td>
                                      <td className="max-w-56 py-1.5 pr-4 font-mono text-xs leading-5 text-slate-700">{option.type}</td>
                                      <td className="py-1.5 pr-4 font-mono text-xs text-slate-700">{option.defaultValue}</td>
                                      <td className="py-1.5 leading-5 text-slate-600">
                                        <Rich text={option.description} />
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          ) : (
                            <p className="mt-4 text-slate-600">This tool has no options.</p>
                          )}
                          <p className="mt-4 font-semibold text-slate-800">Example</p>
                          <Code>{`POST /api/jobs\n${JSON.stringify(reference.example, null, 2)}`}</Code>
                        </div>
                      </details>
                    );
                  })}
                </div>
              </div>
            ))}
          </Section>
        </div>
      </div>
    </div>
  );
}
