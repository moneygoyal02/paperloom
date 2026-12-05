import type { FileKind } from "@/lib/file-kinds";

export type ToolCategoryId = "organize" | "optimize" | "to-pdf" | "from-pdf" | "edit" | "security";

export interface ToolCategory {
  id: ToolCategoryId;
  title: string;
  description: string;
}

export interface FieldChoice {
  value: string;
  label: string;
  hint?: string;
}

/** Shows a field only while another field has one of the given values, or is filled in. */
export interface FieldCondition {
  field: string;
  is?: string | boolean | Array<string | boolean>;
  filled?: boolean;
}

interface FieldBase {
  key: string;
  label: string;
  help?: string;
  /** Heading the field is grouped under in the options panel. */
  group?: string;
  showWhen?: FieldCondition;
  /** Server capability the field needs, e.g. OCR language data. Disabled with an explanation when missing. */
  requires?: "ocr";
}

export interface SelectField extends FieldBase {
  type: "select" | "segmented";
  choices: FieldChoice[];
  default: string;
  /** Send the chosen value to the engine as a number. */
  numeric?: boolean;
}

export interface ToggleField extends FieldBase {
  type: "toggle";
  default: boolean;
}

export interface NumberField extends FieldBase {
  type: "number" | "slider";
  default: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  /** Sliders holding 0..1 values are displayed as percentages. */
  percent?: boolean;
}

export interface TextField extends FieldBase {
  type: "text" | "textarea";
  default: string;
  placeholder?: string;
  maxLength: number;
  required?: boolean;
  /** One-click values shown as chips under the input. */
  suggestions?: string[];
}

export interface PasswordField extends FieldBase {
  type: "password";
  required?: boolean;
  /** Ask for the password twice and show strength hints (for passwords the user is creating). */
  create?: boolean;
}

export interface ColorField extends FieldBase {
  type: "color";
  default: string;
}

export interface PositionField extends FieldBase {
  type: "position";
  default: string;
  /** Which rows of the 3 x 3 grid can be chosen. */
  rows: Array<"top" | "middle" | "bottom">;
  mosaic?: boolean;
}

export interface PagesField extends FieldBase {
  type: "pages";
  default: string;
  placeholder?: string;
  required?: boolean;
}

/** An extra file that accompanies the job (a watermark image, a signing certificate). */
export interface AssetField extends FieldBase {
  type: "asset";
  /** Name the engine looks the file up by. */
  assetKey: string;
  kinds: FileKind[];
  required?: boolean;
  buttonLabel: string;
}

export type OptionField =
  | SelectField
  | ToggleField
  | NumberField
  | TextField
  | PasswordField
  | ColorField
  | PositionField
  | PagesField
  | AssetField;

export type EditorToolId =
  | "select"
  | "text"
  | "image"
  | "signature"
  | "rect"
  | "ellipse"
  | "line"
  | "arrow"
  | "ink"
  | "highlight"
  | "underline"
  | "strikeout"
  | "note"
  | "comment"
  | "erase"
  | "redact"
  | "date";

export type WorkspaceConfig =
  | { type: "files"; sortable?: boolean; showDocumentInfo?: boolean }
  | { type: "pages"; mode: "remove" | "extract" | "organize" | "rotate" }
  | { type: "editor"; tools: EditorToolId[]; search?: "highlight" | "redact" }
  | { type: "crop" }
  | { type: "forms" }
  | { type: "compare" }
  | { type: "html" };

export interface ToolFaq {
  question: string;
  answer: string;
}

export interface ToolDefinition {
  slug: string;
  title: string;
  category: ToolCategoryId;
  /** Name of a Lucide icon (see src/components/tool-icon.tsx). */
  icon: string;
  /** One line for cards and menus. */
  tagline: string;
  /** Sentence or two under the page title. */
  description: string;
  accepts: FileKind[];
  minFiles: number;
  maxFiles: number;
  /** True when every file is processed on its own (the batch limit applies). */
  batch: boolean;
  /** Which size limit applies. */
  sizeClass: "standard" | "office";
  workspace: WorkspaceConfig;
  fields: OptionField[];
  actionLabel: string;
  busyLabel: string;
  doneTitle: string;
  steps: [string, string, string];
  faq: ToolFaq[];
  popular?: boolean;
  /**
   * What a visitor has to know before the tool is used - what it reads, what it does not do,
   * where its result can differ - said on the page itself, under the tool, and not left to the
   * questions further down.
   */
  notes?: string[];
  /** Tools worth offering as a next step on the result screen. */
  next?: string[];
  /**
   * Where the tool processes files: "local" in the visitor's browser, with the local engine, or
   * "server" on the server of a development build. Set in one place (registry.ts); pages, texts
   * and the build checks are derived from it, so a tool that uses the server is never shown as local.
   */
  execution: ToolExecution;
  /** True for the tools that never become local and leave the interface in phase 4. */
  neverLocal: boolean;
}

export type ToolExecution = "local" | "server";

/** A tool as it is written down in the registry, before where it runs is filled in. */
export type ToolEntry = Omit<ToolDefinition, "execution" | "neverLocal">;
