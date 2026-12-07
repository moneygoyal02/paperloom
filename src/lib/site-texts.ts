/**
 * What the site says about itself in more than one place.
 *
 * The texts follow from the registry of tools - how many there are, what they do, which kinds of
 * file they take - and are not written by hand, so that a tool that comes or goes changes them
 * everywhere at once.
 */
import { FILE_KINDS, type FileKind } from "./file-kinds";
import { TOOLS } from "./tools/registry";

const has = (slug: string): boolean => TOOLS.some((tool) => tool.slug === slug);

/**
 * "merge, split, compress, convert, ..." - what the tools do, the first seven of them, in this
 * order: what most people come for first.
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

/** "Merge, split, compress, convert, edit, sign and protect" */
export const WHAT_IT_DOES = (() => {
  const text = listed(verbs.slice(0, 7));
  return text.charAt(0).toUpperCase() + text.slice(1);
})();

/** The kinds of file a visitor can start with: what the tools take, without the certificates that only accompany a task. */
export const ACCEPTED_KINDS: FileKind[] = (Object.keys(FILE_KINDS) as FileKind[]).filter((kind) => kind !== "certificate" && TOOLS.some((tool) => tool.accepts.includes(kind)));

const endings = (kind: FileKind): string => FILE_KINDS[kind].extensions.map((extension) => extension.toUpperCase()).join(", ");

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

/** "PDF, images, Word, Excel, PowerPoint, HTML, TXT and EPUB" for the file box of the homepage. */
export const ACCEPTED_KINDS_SHORT = listed(ACCEPTED_KINDS.map((kind) => SHORT_KIND_NAMES[kind]));

export const SITE_DESCRIPTION = `${WHAT_IT_DOES} PDF files. ${TOOLS.length} free PDF tools that work in your browser: your documents are processed on your own device and never uploaded.`;

/** One line under the logo of the footer. */
export const FOOTER_LINE = "PDF tools that work in your browser, free and without an account. Your files are processed on your own device and never uploaded.";

/** The line above the headline of the homepage. */
export const PRIVACY_BADGE = "Works on your device. Your files are never uploaded.";

/** The answer to "Are my files safe?" on every tool page. */
export const FILE_SAFETY_ANSWER =
  "Yes. This tool works entirely in your browser: the page reads the files you choose, processes them with your own device and hands you the result. Nothing is uploaded, nobody else can see the files, and the result exists only in this tab until you download it.";
