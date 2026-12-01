/** The file families the toolkit understands. Shared by client-side checks and server-side sniffing. */

export type FileKind = "pdf" | "image" | "word" | "excel" | "powerpoint" | "html" | "text" | "epub" | "certificate";

export interface FileKindInfo {
  /** Singular noun used in messages: "a PDF", "an image". */
  label: string;
  plural: string;
  extensions: string[];
  /** MIME types offered to the browser's file picker. */
  mime: string[];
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
