"use client";

/**
 * The files of a task: checked in the browser, and then either kept where they are - for a tool
 * that works on this device - or uploaded with progress, for a tool that uses the server.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { DeviceProfile } from "@/engine/limits";
import { EngineError, usesOfficeModule } from "@/engine/protocol";
import { describeKinds, FILE_KINDS, kindForExtension, olderFormatOf, type FileKind } from "@/lib/file-kinds";
import { fileExtension, plural } from "@/lib/format";
import type { PublicLimits } from "@/lib/limits";
import { sniffBlob } from "@/lib/sniff-content";
import type { ToolDefinition } from "@/lib/tools/types";

import { ensureVisitor } from "../providers";
import { engineClient, localLimits, roundedSize } from "./local-engine";

/** What the engine found in an Office document or an e-book when it was chosen (the question "describe-document"). */
export interface DocumentFacts {
  /** What its conversion would take, in bytes of memory. */
  estimateBytes: number;
  /** What it holds, in words: "120 slides, pictures of 300 megapixels". Empty for a document that holds nothing that counts. */
  holds: string;
  /** What the visitor should know before converting it: a Word document that places shapes or text boxes on its pages. Empty for most. */
  caution: string;
}

export interface UploadItem {
  localId: string;
  file: File;
  name: string;
  size: number;
  status: "uploading" | "ready" | "error";
  /** 0..1 while uploading. */
  progress: number;
  /** True for a file that stays on this device: it is never uploaded and has no `uploadId`. */
  local: boolean;
  uploadId: string | null;
  kind: FileKind | null;
  error: string | null;
  /** Password of a protected PDF, once the user has entered it. */
  password: string | null;
  /** For an Office document: what the engine found in it. */
  document?: DocumentFacts;
}

export interface UploadRules {
  toolSlug: string;
  kinds: FileKind[];
  maxFiles: number;
  maxBytes: number;
  /** Set when the files accompany the main input (watermark image, picture to place, certificate). */
  assetKey?: string;
  /** The files stay on this device: nothing is uploaded, and the size limit is that of the device. */
  local?: boolean;
}

/**
 * The rules for the files of a tool. For a tool that works on this device the largest file is
 * what the device can take (src/engine/limits.ts); until the device is known - on the server, and
 * for the first render in the browser - that limit is open, and no file can be added yet anyway.
 */
export function uploadRules(tool: ToolDefinition, limits: PublicLimits, device: DeviceProfile | null = null): UploadRules {
  if (tool.execution === "local") {
    // How many files a server may be given at once is the server's affair; here only the tool's own number counts.
    return { toolSlug: tool.slug, kinds: tool.accepts, maxFiles: tool.maxFiles, maxBytes: localLimits(tool.slug, device)?.largestBytes ?? Number.POSITIVE_INFINITY, local: true };
  }
  const configuredFiles = tool.batch ? limits.maxBatchFiles : limits.maxFilesPerTask;
  const maxFiles = Math.max(tool.minFiles, Math.min(tool.maxFiles, configuredFiles));
  return {
    toolSlug: tool.slug,
    kinds: tool.accepts,
    maxFiles,
    maxBytes: (tool.sizeClass === "office" ? limits.maxOfficeFileMb : limits.maxFileMb) * 1024 * 1024,
  };
}

let counter = 0;
function nextLocalId(): string {
  counter += 1;
  return `f${Date.now().toString(36)}${counter.toString(36)}`;
}

interface Transfer {
  abort: () => void;
  /** `id` is the name the server knows the file by; a file that stays on this device has none. */
  done: Promise<{ id: string | null; kind: FileKind; document?: DocumentFacts }>;
}

/**
 * What an Office document holds, asked of the engine: the worker looks into the archive - its
 * slides, its cells, the pixels of its pictures - and says what converting it would take. No
 * module is fetched for that, and the document goes nowhere. A file that is no such document -
 * one in an older format, under a password, of another kind - is refused here with the reason,
 * and not when the conversion is started. An e-book is asked about in the same way: the worker
 * reads it through, and a book that is damaged or protected against copying is refused here.
 */
async function lookInto(file: File, tool: string): Promise<DocumentFacts> {
  const client = await engineClient();
  try {
    const answer = await client.ask("describe-document", { blob: file, name: file.name }, { tool }).done;
    return {
      estimateBytes: Number(answer.estimateBytes) || 0,
      holds: typeof answer.holds === "string" ? answer.holds : "",
      caution: typeof answer.caution === "string" ? answer.caution : "",
    };
  } catch (error) {
    throw new Error(error instanceof EngineError ? error.message : `“${file.name}” could not be looked into. Remove it and choose it again.`);
  }
}

/**
 * A file that stays on this device: nothing is sent anywhere. Only its first bytes are read, to
 * see that it is what its name says - the check a server makes of an upload. An Office document
 * is looked into besides (`lookInto`).
 */
function checkFile(file: File, rules: UploadRules): Transfer {
  let cancelled = false;
  const done = sniffBlob(file, rules.kinds).then(
    async (kind) => {
      if (cancelled) {
        throw new Error("aborted");
      }
      if (!kind) {
        const expected = rules.kinds.map((candidate) => FILE_KINDS[candidate].label).join(" or ");
        throw new Error(`“${file.name}” does not contain a valid ${expected}. The file may be damaged or have the wrong extension.`);
      }
      if (!usesOfficeModule(rules.toolSlug) || rules.assetKey) {
        return { id: null, kind };
      }
      const document = await lookInto(file, rules.toolSlug).catch((error: Error) => {
        throw cancelled ? new Error("aborted") : error;
      });
      if (cancelled) {
        throw new Error("aborted");
      }
      return { id: null, kind, document };
    },
    () => {
      throw new Error(cancelled ? "aborted" : `“${file.name}” could not be read. It may have been moved or deleted since you chose it.`);
    },
  );
  return {
    abort: () => {
      cancelled = true;
    },
    done,
  };
}

/** Upload a file to the server of a development build. */
export function sendFile(file: File, rules: Pick<UploadRules, "toolSlug">, assetKey: string | undefined, onProgress: (fraction: number) => void): { abort: () => void; done: Promise<{ id: string; kind: FileKind }> } {
  const request = new XMLHttpRequest();
  let cancelled = false;
  let fail: (error: Error) => void = () => undefined;
  const done = new Promise<{ id: string; kind: FileKind }>((resolve, reject) => {
    fail = reject;
    const query = new URLSearchParams({ tool: rules.toolSlug });
    if (assetKey) {
      query.set("asset", assetKey);
    }
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(event.loaded / event.total);
      }
    };
    request.onload = () => {
      let body: { id?: string; kind?: FileKind; error?: { message?: string } } = {};
      try {
        body = JSON.parse(request.responseText);
      } catch {
        body = {};
      }
      if (request.status === 201 && body.id && body.kind) {
        resolve({ id: body.id, kind: body.kind });
      } else {
        reject(new Error(body.error?.message ?? `The upload failed (HTTP ${request.status}).`));
      }
    };
    request.onerror = () => reject(new Error("The upload failed. Check your connection and try again."));
    request.onabort = () => reject(new Error("aborted"));
    // Parallel uploads must share one visitor identity, so the first of them waits for it.
    void ensureVisitor().then(() => {
      if (cancelled) {
        return;
      }
      request.open("POST", `/api/uploads?${query.toString()}`);
      request.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
      request.setRequestHeader("Content-Type", "application/octet-stream");
      request.responseType = "text";
      request.send(file);
    });
  });
  const abort = () => {
    if (cancelled) {
      return;
    }
    cancelled = true;
    request.abort(); // fires onabort only when the request was already sent
    fail(new Error("aborted"));
  };
  return { abort, done };
}

export function useUploads(rules: UploadRules) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const requests = useRef(new Map<string, Transfer>());
  // The latest items and rules, for callbacks that must not be re-created on every change.
  const itemsRef = useRef<UploadItem[]>([]);
  const syncedItems = useRef<UploadItem[] | null>(null);
  const rulesRef = useRef(rules);
  useLayoutEffect(() => {
    // add() and replace() update the ref ahead of the next render. Only follow the state when it
    // really changed: in development React runs effects twice with the same state, and copying
    // that older state again would drop files that were added in between.
    if (syncedItems.current !== items) {
      syncedItems.current = items;
      itemsRef.current = items;
    }
    rulesRef.current = rules;
  }, [items, rules]);

  const patch = useCallback((localId: string, changes: Partial<UploadItem>) => {
    setItems((current) => current.map((item) => (item.localId === localId ? { ...item, ...changes } : item)));
  }, []);

  const start = useCallback(
    (item: UploadItem) => {
      const transfer: Transfer = item.local
        ? checkFile(item.file, rulesRef.current)
        : sendFile(item.file, rulesRef.current, rulesRef.current.assetKey, (fraction) => patch(item.localId, { progress: fraction }));
      requests.current.set(item.localId, transfer);
      transfer.done
        .then((result) => patch(item.localId, { status: "ready", progress: 1, uploadId: result.id, kind: result.kind, error: null, document: result.document }))
        .catch((error: Error) => {
          if (error.message !== "aborted") {
            patch(item.localId, { status: "error", error: error.message });
          }
        })
        .finally(() => {
          if (requests.current.get(item.localId) === transfer) {
            requests.current.delete(item.localId);
          }
        });
    },
    [patch],
  );

  /** Validate and add files. Returns the items that were accepted. */
  const add = useCallback(
    (files: File[], position?: number): UploadItem[] => {
      const active = rulesRef.current;
      const problems: string[] = [];
      const accepted: UploadItem[] = [];
      let room = active.maxFiles - itemsRef.current.length;
      for (const file of files) {
        const kind = kindForExtension(fileExtension(file.name), active.kinds, active.local);
        if (!kind) {
          // An older or a foreign format of the same kind of document: its program can save it in the one that is read here.
          const older = active.local ? olderFormatOf(fileExtension(file.name), active.kinds) : null;
          problems.push(
            older
              ? `“${file.name}” cannot be converted here: this tool reads ${describeKinds(active.kinds, true)}. Open the file in the program it comes from, save it as ${older.saveAs}, and convert that file.`
              : `“${file.name}” is not supported here. Accepted: ${describeKinds(active.kinds, active.local)}.`,
          );
          continue;
        }
        if (file.size === 0) {
          problems.push(`“${file.name}” is empty.`);
          continue;
        }
        if (file.size > active.maxBytes) {
          problems.push(
            active.local
              ? `“${file.name}” is too large to be processed on this device with this tool. The limit here is about ${roundedSize(active.maxBytes)}.`
              : `“${file.name}” is larger than the limit of ${Math.round(active.maxBytes / 1024 / 1024)} MB for this tool.`,
          );
          continue;
        }
        if (room <= 0) {
          problems.push(`Only ${plural(active.maxFiles, "file")} can be processed at once here. The rest were not added.`);
          break;
        }
        room -= 1;
        accepted.push({ localId: nextLocalId(), file, name: file.name, size: file.size, status: "uploading", progress: 0, local: active.local === true, uploadId: null, kind, error: null, password: null });
      }
      setNotice(problems.length ? [...new Set(problems)].join(" ") : null);
      if (accepted.length) {
        const merged = [...itemsRef.current];
        merged.splice(position ?? merged.length, 0, ...accepted);
        itemsRef.current = merged;
        setItems((current) => {
          const next = [...current];
          next.splice(position ?? next.length, 0, ...accepted);
          return next;
        });
        accepted.forEach(start);
      }
      return accepted;
    },
    [start],
  );

  const discard = useCallback((item: UploadItem) => {
    requests.current.get(item.localId)?.abort();
    requests.current.delete(item.localId);
    if (item.uploadId) {
      // Ask the server to delete the file now rather than at expiry. Best effort.
      void fetch(`/api/uploads/${item.uploadId}`, { method: "DELETE", keepalive: true }).catch(() => undefined);
    }
  }, []);

  const remove = useCallback(
    (localId: string) => {
      const item = itemsRef.current.find((entry) => entry.localId === localId);
      if (item) {
        discard(item);
      }
      setItems((current) => current.filter((entry) => entry.localId !== localId));
      setNotice(null);
    },
    [discard],
  );

  const replace = useCallback(
    (localId: string, file: File) => {
      const index = itemsRef.current.findIndex((entry) => entry.localId === localId);
      if (index < 0) {
        return;
      }
      const previous = itemsRef.current[index];
      // Free the slot first so the replacement is not rejected for exceeding the file limit.
      itemsRef.current = itemsRef.current.filter((entry) => entry.localId !== localId);
      setItems((current) => current.filter((entry) => entry.localId !== localId));
      if (add([file], index).length === 1) {
        discard(previous);
      } else {
        setItems((current) => {
          const next = [...current];
          next.splice(index, 0, previous);
          return next;
        });
      }
    },
    [add, discard],
  );

  const retry = useCallback(
    (localId: string) => {
      const item = itemsRef.current.find((entry) => entry.localId === localId);
      if (item && item.status === "error") {
        patch(localId, { status: "uploading", progress: 0, error: null });
        start(item);
      }
    },
    [patch, start],
  );

  const move = useCallback((from: number, to: number) => {
    setItems((current) => {
      if (from === to || from < 0 || to < 0 || from >= current.length || to >= current.length) {
        return current;
      }
      const next = [...current];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }, []);

  const sortByName = useCallback(() => {
    setItems((current) => [...current].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })));
  }, []);

  const setPassword = useCallback((localId: string, password: string | null) => patch(localId, { password }), [patch]);


  /** Forget everything without deleting server files (used after a job, which owns its inputs). */
  const reset = useCallback(() => {
    requests.current.forEach((request) => request.abort());
    requests.current.clear();
    setItems([]);
    setNotice(null);
  }, []);

  useEffect(() => {
    const pending = requests.current;
    // React re-runs effects once in development: resume anything the first cleanup interrupted.
    for (const item of itemsRef.current) {
      if (item.status === "uploading" && !pending.has(item.localId)) {
        start(item);
      }
    }
    return () => {
      pending.forEach((request) => request.abort());
      pending.clear();
    };
  }, [start]);

  return useMemo(
    () => ({
      items,
      notice,
      clearNotice: () => setNotice(null),
      add,
      remove,
      replace,
      retry,
      move,
      sortByName,
      setPassword,
      reset,
      uploading: items.some((item) => item.status === "uploading"),
      allReady: items.length > 0 && items.every((item) => item.status === "ready"),
      hasErrors: items.some((item) => item.status === "error"),
    }),
    [items, notice, add, remove, replace, retry, move, sortByName, setPassword, reset],
  );
}

export type Uploads = ReturnType<typeof useUploads>;

export function kindLabel(kinds: FileKind[], count: number): string {
  if (kinds.length === 1) {
    return count === 1 ? FILE_KINDS[kinds[0]].label : FILE_KINDS[kinds[0]].plural;
  }
  return count === 1 ? "file" : "files";
}
