/** The file families the toolkit understands. Shared by client-side checks and server-side sniffing. */

export type FileKind = "pdf" | "image" | "word" | "excel" | "powerpoint" | "html" | "text" | "epub" | "certificate";

export interface FileKindInfo {
  /** Singular noun used in messages: "a PDF", "an image". */
  label: string;
  plural: string;
  extensions: string[];
  /** MIME types offered to the browser's file picker. */
  mime: string[];
  /**
   * What a tool that works on this device takes of this kind, where that is less than a server
   * with an office program takes: the converter in the browser reads the formats Office has
   * written since 2007, and no older or foreign one (docs/17-phase-4-plan.md).
   */
  onDevice?: { extensions: string[]; mime: string[] };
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
    extensions: ["docx", "doc", "odt", "rtf"],
    mime: [
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/msword",
      "application/vnd.oasis.opendocument.text",
      "application/rtf",
    ],
    onDevice: { extensions: ["docx"], mime: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"] },
  },
  excel: {
    label: "spreadsheet",
    plural: "spreadsheets",
    extensions: ["xlsx", "xls", "ods", "csv"],
    mime: [
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.ms-excel",
      "application/vnd.oasis.opendocument.spreadsheet",
      "text/csv",
    ],
    onDevice: { extensions: ["xlsx", "csv"], mime: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/csv"] },
  },
  powerpoint: {
    label: "presentation",
    plural: "presentations",
    extensions: ["pptx", "ppt", "odp", "ppsx"],
    mime: [
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/vnd.ms-powerpoint",
      "application/vnd.oasis.opendocument.presentation",
    ],
    onDevice: {
      extensions: ["pptx", "ppsx"],
      mime: ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/vnd.openxmlformats-officedocument.presentationml.slideshow"],
    },
  },
  html: { label: "HTML file", plural: "HTML files", extensions: ["html", "htm"], mime: ["text/html"] },
  text: { label: "text file", plural: "text files", extensions: ["txt", "text", "md", "log"], mime: ["text/plain", "text/markdown"] },
  epub: { label: "EPUB e-book", plural: "EPUB e-books", extensions: ["epub"], mime: ["application/epub+zip"] },
  certificate: { label: "certificate", plural: "certificates", extensions: ["p12", "pfx"], mime: ["application/x-pkcs12"] },
};

/** What is taken of a kind: by a tool that works on this device (`onDevice`), or by the server of a development build. */
export function takenOf(kind: FileKind, onDevice = false): { extensions: string[]; mime: string[] } {
  const info = FILE_KINDS[kind];
  return (onDevice && info.onDevice) || info;
}

export function kindForExtension(extension: string, allowed: FileKind[], onDevice = false): FileKind | null {
  const normalized = extension.toLowerCase();
  for (const kind of allowed) {
    if (takenOf(kind, onDevice).extensions.includes(normalized)) {
      return kind;
    }
  }
  return null;
}

/**
 * The kind a file would be of where a server took it, though a tool on this device does not:
 * an older or a foreign format of the same kind of document, which its program can save in the
 * format the tool reads.
 */
export function olderFormatOf(extension: string, allowed: FileKind[]): { kind: FileKind; saveAs: string } | null {
  const normalized = extension.toLowerCase();
  for (const kind of allowed) {
    const info = FILE_KINDS[kind];
    if (info.onDevice && info.extensions.includes(normalized) && !info.onDevice.extensions.includes(normalized)) {
      return { kind, saveAs: `.${info.onDevice.extensions[0]}` };
    }
  }
  return null;
}

/** Value for an `<input type="file" accept>` attribute. */
export function acceptAttribute(kinds: FileKind[], onDevice = false): string {
  const parts = new Set<string>();
  for (const kind of kinds) {
    const taken = takenOf(kind, onDevice);
    for (const extension of taken.extensions) {
      parts.add(`.${extension}`);
    }
    for (const mime of taken.mime) {
      parts.add(mime);
    }
  }
  return [...parts].join(",");
}

export function describeKinds(kinds: FileKind[], onDevice = false): string {
  const extensions = kinds.flatMap((kind) => takenOf(kind, onDevice).extensions.slice(0, kind === "image" ? 9 : 4));
  return extensions.map((extension) => extension.toUpperCase()).join(", ");
}
