/**
 * What this build can truthfully say about where files go.
 *
 * A tool either works on the visitor's device or sends files to the server of a development
 * build; its entry in the registry says which. The texts of the site follow from that - they are
 * never written by hand for "the local version": a build whose tools are all local says that
 * nothing is uploaded, and a build that still has server tools says which is which.
 */
import { FILE_KINDS, takenOf, type FileKind } from "./file-kinds";
import { RETENTION_TEXT } from "./site";
import { TOOLS } from "./tools/registry";

export const LOCAL_TOOL_COUNT = TOOLS.filter((tool) => tool.execution === "local").length;
export const SERVER_TOOL_COUNT = TOOLS.length - LOCAL_TOOL_COUNT;

/** True when no tool of this build sends a file anywhere. */
export const ALL_LOCAL = SERVER_TOOL_COUNT === 0;

const has = (slug: string): boolean => TOOLS.some((tool) => tool.slug === slug);

/**
 * "merge, split, compress, convert, ..." - only what this build can do, the first seven of
 * them, in this order: what most people come for first.
 */
const VERBS = [
  ["merge-pdf", "merge"],
  ["split-pdf", "split"],
  ["compress-pdf", "compress"],
  // Pages as pictures, pictures as pages, text out of a PDF and into one.
  ["pdf-to-jpg", "convert"],
  ["edit-pdf", "edit"],
  ["sign-pdf", "sign"],
  ["protect-pdf", "protect"],
  ["redact-pdf", "redact"],
  ["organize-pdf", "organize"],
  ["add-page-numbers", "number"],
  ["add-watermark", "watermark"],
] as const;
const verbs = VERBS.filter(([slug]) => has(slug)).map(([, verb]) => verb);

function listed(words: readonly string[]): string {
  return words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}` : (words[0] ?? "");
}

/** "Merge, split, compress, convert, edit, protect and redact" */
export const WHAT_IT_DOES = (() => {
  const text = listed(verbs.slice(0, 7));
  return text.charAt(0).toUpperCase() + text.slice(1);
})();

/** The kinds of file the tools of this build take. */
export const ACCEPTED_KINDS: FileKind[] = (Object.keys(FILE_KINDS) as FileKind[]).filter((kind) => kind !== "certificate" && TOOLS.some((tool) => tool.accepts.includes(kind)));

/**
 * Whether every tool of this build that takes a kind of file works on this device. What is
 * taken of the kind is then what those tools read themselves - Office documents in the formats
 * written since 2007 - and not what a server with an office program would take besides.
 */
export function takenOnDevice(kind: FileKind): boolean {
  const takers = TOOLS.filter((tool) => tool.accepts.includes(kind));
  return takers.length > 0 && takers.every((tool) => tool.execution === "local");
}

const endings = (kind: FileKind): string =>
  takenOf(kind, takenOnDevice(kind))
    .extensions.map((extension) => extension.toUpperCase())
    .join(", ");

const KIND_NAMES: Record<FileKind, string> = {
  pdf: "PDF",
  image: "JPG, PNG, WebP, GIF, BMP and TIFF images",
  word: `Word (${endings("word")})`,
  excel: `Excel (${endings("excel")})`,
  powerpoint: `PowerPoint (${endings("powerpoint")})`,
  html: "HTML",
  text: "plain text",
  epub: "EPUB",
  certificate: "certificates",
};

/** "PDF, JPG, PNG, ... images, Word (...), ..." for the question about file types. */
export const ACCEPTED_KINDS_TEXT = `${ACCEPTED_KINDS.map((kind) => KIND_NAMES[kind]).join(", ")}.`;

const SHORT_KIND_NAMES: Record<FileKind, string> = { pdf: "PDF", image: "images", word: "Word", excel: "Excel", powerpoint: "PowerPoint", html: "HTML", text: "TXT", epub: "EPUB", certificate: "certificates" };

/** "PDF, images, Word, Excel, PowerPoint, HTML, TXT and EPUB" for the upload box of the homepage. */
export const ACCEPTED_KINDS_SHORT = listed(ACCEPTED_KINDS.map((kind) => SHORT_KIND_NAMES[kind]));

export const SITE_DESCRIPTION = ALL_LOCAL
  ? `${WHAT_IT_DOES} PDF files. ${TOOLS.length} free PDF tools that work in your browser: your documents are processed on your own device and never uploaded.`
  : `Merge, split, compress, convert, edit, sign and protect PDF files. ${TOOLS.length} free online PDF tools; ${LOCAL_TOOL_COUNT} of them work on your own device without uploading anything, the others process your documents privately and delete them automatically.`;

/** One line under the logo of the footer. */
export const FOOTER_LINE = ALL_LOCAL
  ? "PDF tools that work in your browser, free and without an account. Your files are processed on your own device and never uploaded."
  : `Every PDF tool you need in one place, free and without an account. ${LOCAL_TOOL_COUNT} tools work on your own device; the others process files privately and delete them automatically.`;

/** The line above the headline of the homepage. */
export const PRIVACY_BADGE = ALL_LOCAL
  ? "Works on your device. Your files are never uploaded."
  : `${LOCAL_TOOL_COUNT} tools work on your device. The others delete files after ${RETENTION_TEXT}.`;

/** The answer to "Are my files safe?" on a tool page. */
export function fileSafetyAnswer(local: boolean): string {
  return local
    ? "Yes. This tool works entirely in your browser: the page reads the files you choose, processes them with your own device and hands you the result. Nothing is uploaded, nobody else can see the files, and the result exists only in this tab until you download it."
    : `Yes. Files are visible only to you, are processed on the server without anyone looking at them, and are deleted automatically after ${RETENTION_TEXT}. You can also delete them yourself as soon as you have downloaded the result.`;
}
