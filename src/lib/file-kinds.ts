/** The kinds of file the tools take, and how a file is taken for one of them. */

export type FileKind = "pdf" | "image" | "word" | "excel" | "powerpoint" | "html" | "text" | "epub" | "certificate";

export interface FileKindInfo {
  /** Singular noun used in messages: "a PDF", "an image". */
  label: string;
  plural: string;
  /** The endings of the files that are read. */
  extensions: string[];
  /** MIME types offered to the browser's file picker. */
  mime: string[];
  /**
   * Endings of files of the same kind of document that are not read: older formats and those of
   * other programs. The converter in the browser reads the formats Office has written since 2007
   * (docs/17-phase-4-plan.md); a visitor who chooses another one is told to save it in the first
   * of `extensions`, which its program can do.
   */
  notRead?: string[];
}

export const FILE_KINDS: Record<FileKind, FileKindInfo> = {
  pdf: { label: "PDF", plural: "PDFs", extensions: ["pdf"], mime: ["application/pdf"] },
  image: {
    label: "image",
    plural: "images",
    extensions: ["jpg", "jpeg", "jfif", "png", "webp", "gif", "bmp", "tif", "tiff"],
    mime: ["image/jpeg", "image/png", "image/webp", "image/gif", "image/bmp", "image/tiff"],
  },
  word: {
    label: "Word document",
    plural: "Word documents",
    extensions: ["docx"],
    mime: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    notRead: ["doc", "odt", "rtf"],
  },
  excel: {
    label: "spreadsheet",
    plural: "spreadsheets",
    extensions: ["xlsx", "csv"],
    mime: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/csv"],
    notRead: ["xls", "ods"],
  },
  powerpoint: {
    label: "presentation",
    plural: "presentations",
    extensions: ["pptx", "ppsx"],
    mime: ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/vnd.openxmlformats-officedocument.presentationml.slideshow"],
    notRead: ["ppt", "odp"],
  },
  html: { label: "HTML file", plural: "HTML files", extensions: ["html", "htm"], mime: ["text/html"] },
  text: { label: "text file", plural: "text files", extensions: ["txt", "text", "md", "log"], mime: ["text/plain", "text/markdown"] },
  epub: { label: "EPUB e-book", plural: "EPUB e-books", extensions: ["epub"], mime: ["application/epub+zip"] },
  certificate: { label: "certificate", plural: "certificates", extensions: ["p12", "pfx"], mime: ["application/x-pkcs12"] },
};

export function kindForExtension(extension: string, allowed: FileKind[]): FileKind | null {
  const normalized = extension.toLowerCase();
  for (const kind of allowed) {
    if (FILE_KINDS[kind].extensions.includes(normalized)) {
      return kind;
    }
  }
  return null;
}

/**
 * The kind a file is of though it is not read: an older or a foreign format of the same kind of
 * document, which its program can save in the format the tool reads.
 */
export function olderFormatOf(extension: string, allowed: FileKind[]): { kind: FileKind; saveAs: string } | null {
  const normalized = extension.toLowerCase();
  for (const kind of allowed) {
    const info = FILE_KINDS[kind];
    if (info.notRead?.includes(normalized)) {
      return { kind, saveAs: `.${info.extensions[0]}` };
    }
  }
  return null;
}

/** Value for an `<input type="file" accept>` attribute. */
export function acceptAttribute(kinds: FileKind[]): string {
  const parts = new Set<string>();
  for (const kind of kinds) {
    for (const extension of FILE_KINDS[kind].extensions) {
      parts.add(`.${extension}`);
    }
    for (const mime of FILE_KINDS[kind].mime) {
      parts.add(mime);
    }
  }
  return [...parts].join(",");
}

export function describeKinds(kinds: FileKind[]): string {
  const extensions = kinds.flatMap((kind) => FILE_KINDS[kind].extensions.slice(0, kind === "image" ? 9 : 4));
  return extensions.map((extension) => extension.toUpperCase()).join(", ");
}
