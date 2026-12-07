"use client";

/**
 * The files of a task. They are checked in the browser and stay where they are: nothing is sent
 * anywhere, and a task reads them from the visitor's own disk when it runs.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { DeviceProfile } from "@/engine/limits";
import { EngineError, usesOfficeModule } from "@/engine/protocol";
import { describeKinds, FILE_KINDS, kindForExtension, olderFormatOf, type FileKind } from "@/lib/file-kinds";
import { fileExtension, plural } from "@/lib/format";
import { sniffBlob } from "@/lib/sniff-content";
import type { ToolDefinition } from "@/lib/tools/types";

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

/** A file the visitor chose for a task. */
export interface ChosenFile {
  localId: string;
  file: File;
  name: string;
  size: number;
  /** "checking" while its first bytes are read - and, for an Office document or an e-book, while the engine looks into it. */
  status: "checking" | "ready" | "error";
  kind: FileKind | null;
  error: string | null;
  /** Password of a protected PDF, once the user has entered it. */
  password: string | null;
  /** For an Office document or an e-book: what the engine found in it. */
  document?: DocumentFacts;
}

export interface FileRules {
  toolSlug: string;
  kinds: FileKind[];
  maxFiles: number;
  /** The largest file this device can take for the tool (src/engine/limits.ts). */
  maxBytes: number;
  /** Set when the files accompany the main input (watermark image, picture to place, certificate). */
  assetKey?: string;
}

/**
 * The rules for the files of a tool. The largest file is what the device can take; until the
 * device is known - while the page is built, and for the first render in the browser - that
 * limit is open, and no file can be added yet anyway.
 */
export function fileRules(tool: ToolDefinition, device: DeviceProfile | null = null): FileRules {
  return { toolSlug: tool.slug, kinds: tool.accepts, maxFiles: tool.maxFiles, maxBytes: localLimits(tool.slug, device)?.largestBytes ?? Number.POSITIVE_INFINITY };
}

let counter = 0;
function nextLocalId(): string {
  counter += 1;
  return `f${Date.now().toString(36)}${counter.toString(36)}`;
}

interface Check {
  abort: () => void;
  done: Promise<{ kind: FileKind; document?: DocumentFacts }>;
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
 * Check a file where it is. Only its first bytes are read, to see that it is what its name
 * says. An Office document or an e-book is looked into besides (`lookInto`).
 */
function checkFile(file: File, rules: FileRules): Check {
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
        return { kind };
      }
      const document = await lookInto(file, rules.toolSlug).catch((error: Error) => {
        throw cancelled ? new Error("aborted") : error;
      });
      if (cancelled) {
        throw new Error("aborted");
      }
      return { kind, document };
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

export function useChosenFiles(rules: FileRules) {
  const [items, setItems] = useState<ChosenFile[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const checks = useRef(new Map<string, Check>());
  // The latest items and rules, for callbacks that must not be re-created on every change.
  const itemsRef = useRef<ChosenFile[]>([]);
  const syncedItems = useRef<ChosenFile[] | null>(null);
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

  const patch = useCallback((localId: string, changes: Partial<ChosenFile>) => {
    setItems((current) => current.map((item) => (item.localId === localId ? { ...item, ...changes } : item)));
  }, []);

  const start = useCallback(
    (item: ChosenFile) => {
      const check = checkFile(item.file, rulesRef.current);
      checks.current.set(item.localId, check);
      check.done
        .then((result) => patch(item.localId, { status: "ready", kind: result.kind, error: null, document: result.document }))
        .catch((error: Error) => {
          if (error.message !== "aborted") {
            patch(item.localId, { status: "error", error: error.message });
          }
        })
        .finally(() => {
          if (checks.current.get(item.localId) === check) {
            checks.current.delete(item.localId);
          }
        });
    },
    [patch],
  );

  /** Validate and add files. Returns the items that were accepted. */
  const add = useCallback(
    (files: File[], position?: number): ChosenFile[] => {
      const active = rulesRef.current;
      const problems: string[] = [];
      const accepted: ChosenFile[] = [];
      let room = active.maxFiles - itemsRef.current.length;
      for (const file of files) {
        const kind = kindForExtension(fileExtension(file.name), active.kinds);
        if (!kind) {
          // An older or a foreign format of the same kind of document: its program can save it in the one that is read here.
          const older = olderFormatOf(fileExtension(file.name), active.kinds);
          problems.push(
            older
              ? `“${file.name}” cannot be converted here: this tool reads ${describeKinds(active.kinds)}. Open the file in the program it comes from, save it as ${older.saveAs}, and convert that file.`
              : `“${file.name}” is not supported here. Accepted: ${describeKinds(active.kinds)}.`,
          );
          continue;
        }
        if (file.size === 0) {
          problems.push(`“${file.name}” is empty.`);
          continue;
        }
        if (file.size > active.maxBytes) {
          problems.push(`“${file.name}” is too large to be processed on this device with this tool. The limit here is about ${roundedSize(active.maxBytes)}.`);
          continue;
        }
        if (room <= 0) {
          problems.push(`Only ${plural(active.maxFiles, "file")} can be processed at once here. The rest were not added.`);
          break;
        }
        room -= 1;
        accepted.push({ localId: nextLocalId(), file, name: file.name, size: file.size, status: "checking", kind, error: null, password: null });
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

  /** Stop looking at a file that is no longer wanted. */
  const discard = useCallback((item: ChosenFile) => {
    checks.current.get(item.localId)?.abort();
    checks.current.delete(item.localId);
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

  /** Look at a file again that could not be read the first time. */
  const retry = useCallback(
    (localId: string) => {
      const item = itemsRef.current.find((entry) => entry.localId === localId);
      if (item && item.status === "error") {
        patch(localId, { status: "checking", error: null });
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

  /** Forget every file: the page only ever held references to them. */
  const reset = useCallback(() => {
    checks.current.forEach((check) => check.abort());
    checks.current.clear();
    setItems([]);
    setNotice(null);
  }, []);

  useEffect(() => {
    const pending = checks.current;
    // React re-runs effects once in development: resume anything the first cleanup interrupted.
    for (const item of itemsRef.current) {
      if (item.status === "checking" && !pending.has(item.localId)) {
        start(item);
      }
    }
    return () => {
      pending.forEach((check) => check.abort());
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
      checking: items.some((item) => item.status === "checking"),
      allReady: items.length > 0 && items.every((item) => item.status === "ready"),
      hasErrors: items.some((item) => item.status === "error"),
    }),
    [items, notice, add, remove, replace, retry, move, sortByName, setPassword, reset],
  );
}

export type ChosenFiles = ReturnType<typeof useChosenFiles>;

export function kindLabel(kinds: FileKind[], count: number): string {
  if (kinds.length === 1) {
    return count === 1 ? FILE_KINDS[kinds[0]].label : FILE_KINDS[kinds[0]].plural;
  }
  return count === 1 ? "file" : "files";
}
