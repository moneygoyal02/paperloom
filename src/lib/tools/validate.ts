/**
 * Server-side validation of job options against the tool registry.
 *
 * Only keys a tool declares (plus the structured payloads of its workspace)
 * reach the engine. Values are coerced to their declared types and bounds;
 * anything else is rejected with a message that names the field.
 */
import type { FieldCondition, OptionField, ToolDefinition } from "./types";

export class OptionError extends Error {}

export interface ValidatedOptions {
  /** Safe to store in clear text with the record of the task. */
  options: Record<string, unknown>;
  /** Password-type values. Kept encrypted and erased when the job ends. */
  secrets: Record<string, string>;
}

const MAX_ELEMENTS = 3000;
const MAX_STRING = 20000;
const MAX_DATA_URL = 12 * 1024 * 1024;

function conditionMet(condition: FieldCondition | undefined, values: Record<string, unknown>, assets: Record<string, unknown>): boolean {
  if (!condition) {
    return true;
  }
  const actual = values[condition.field];
  if (condition.filled !== undefined) {
    const filled = (typeof actual === "string" && actual.length > 0) || Boolean(assets[condition.field]);
    return filled === condition.filled;
  }
  const expected = Array.isArray(condition.is) ? condition.is : [condition.is];
  return expected.some((candidate) => candidate === actual || String(candidate) === String(actual));
}

function asNumber(value: unknown, field: OptionField & { min: number; max: number }): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    throw new OptionError(`“${field.label}” must be a number.`);
  }
  if (number < field.min || number > field.max) {
    throw new OptionError(`“${field.label}” must be between ${field.min} and ${field.max}.`);
  }
  return number;
}

function asString(value: unknown, label: string, maxLength: number): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value !== "string") {
    throw new OptionError(`“${label}” must be text.`);
  }
  if (value.length > maxLength) {
    throw new OptionError(`“${label}” can be at most ${maxLength} characters long.`);
  }
  return value;
}

function validateField(field: OptionField, raw: unknown): unknown {
  switch (field.type) {
    case "select":
    case "segmented": {
      const value = raw === undefined || raw === null ? field.default : String(raw);
      if (!field.choices.some((choice) => choice.value === value)) {
        throw new OptionError(`“${value}” is not a valid choice for “${field.label}”.`);
      }
      return field.numeric ? Number(value) : value;
    }
    case "toggle":
      return raw === undefined || raw === null ? field.default : raw === true || raw === "true" || raw === 1 || raw === "1";
    case "number":
    case "slider":
      return raw === undefined || raw === null || raw === "" ? field.default : asNumber(raw, field);
    case "text":
    case "textarea": {
      const value = asString(raw === undefined ? field.default : raw, field.label, field.maxLength);
      if (field.required && !value.trim()) {
        throw new OptionError(`“${field.label}” is required.`);
      }
      return value;
    }
    case "pages": {
      const value = asString(raw === undefined ? field.default : raw, field.label, 5000).trim();
      if (field.required && !value) {
        throw new OptionError(`“${field.label}” is required.`);
      }
      if (value && !/^[0-9,\-;\s]*(?:last|odd|even|all)?[0-9,\-;\s]*$/i.test(value)) {
        throw new OptionError(`“${field.label}” may only contain page numbers and ranges, such as 1-3, 7.`);
      }
      return value;
    }
    case "color": {
      const value = raw === undefined || raw === null || raw === "" ? field.default : String(raw);
      if (!/^#[0-9a-fA-F]{6}$/.test(value)) {
        throw new OptionError(`“${field.label}” must be a colour such as #1F2333.`);
      }
      return value.toLowerCase();
    }
    case "position": {
      const value = raw === undefined || raw === null ? field.default : String(raw);
      const allowed = field.rows.flatMap((row) => ["left", "center", "right"].map((column) => `${row}-${column}`));
      if (field.mosaic) {
        allowed.push("mosaic");
      }
      if (!allowed.includes(value)) {
        throw new OptionError(`“${field.label}” is not a valid position.`);
      }
      return value;
    }
    default:
      return undefined;
  }
}

// --------------------------------------------------------------------------- structured payloads

function unit(value: unknown, label: string, minimum = -0.5, maximum = 2): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum || number > maximum) {
    throw new OptionError(`An element has an invalid ${label}.`);
  }
  return number;
}

function optionalColor(value: unknown): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || value === "none" || value === "") {
    return null;
  }
  if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value)) {
    throw new OptionError("An element has an invalid colour.");
  }
  return value.toLowerCase();
}

function boundedNumber(value: unknown, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new OptionError("An element has an invalid number.");
  }
  return Math.min(maximum, Math.max(minimum, number));
}

const ELEMENT_TYPES = new Set(["text", "image", "rect", "ellipse", "line", "arrow", "ink", "highlight", "underline", "strikeout", "note", "comment", "erase", "redact"]);

export function validateElements(raw: unknown, assetKeys: Set<string>): Array<Record<string, unknown>> {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new OptionError("The list of elements is not valid.");
  }
  if (raw.length > MAX_ELEMENTS) {
    throw new OptionError(`A document can hold at most ${MAX_ELEMENTS} added elements per task.`);
  }
  let inlineBytes = 0;
  return raw.map((entry) => {
    if (typeof entry !== "object" || entry === null) {
      throw new OptionError("The list of elements is not valid.");
    }
    const source = entry as Record<string, unknown>;
    const type = String(source.type);
    if (!ELEMENT_TYPES.has(type)) {
      throw new OptionError(`“${type}” is not a supported element.`);
    }
    const page = Number(source.page);
    if (!Number.isInteger(page) || page < 1 || page > 100000) {
      throw new OptionError("An element refers to an invalid page.");
    }
    const element: Record<string, unknown> = { type, page, opacity: boundedNumber(source.opacity, 1, 0.05, 1) };

    if (type === "line" || type === "arrow") {
      element.x1 = unit(source.x1, "position");
      element.y1 = unit(source.y1, "position");
      element.x2 = unit(source.x2, "position");
      element.y2 = unit(source.y2, "position");
    } else if (type === "ink") {
      if (!Array.isArray(source.strokes) || source.strokes.length > 2000) {
        throw new OptionError("A drawing is not valid.");
      }
      let points = 0;
      element.strokes = source.strokes.map((stroke) => {
        if (!Array.isArray(stroke)) {
          throw new OptionError("A drawing is not valid.");
        }
        points += stroke.length;
        if (points > 200000) {
          throw new OptionError("A drawing has too many points.");
        }
        return stroke.map((point) => {
          if (!Array.isArray(point) || point.length < 2) {
            throw new OptionError("A drawing is not valid.");
          }
          return [Math.round(unit(point[0], "point") * 1e5) / 1e5, Math.round(unit(point[1], "point") * 1e5) / 1e5];
        });
      });
    } else {
      element.x = unit(source.x, "position");
      element.y = unit(source.y, "position");
      if (type !== "note") {
        element.w = unit(source.w ?? 0, "size", 0, 2);
        element.h = unit(source.h ?? 0, "size", 0, 2);
      }
    }

    if (type === "text" || type === "note" || type === "comment") {
      element.text = asString(source.text, "Text", MAX_STRING);
    }
    if (type === "text" || type === "comment") {
      element.fontSize = boundedNumber(source.fontSize, 14, 2, 600);
    }
    if (type === "text") {
      element.fontFamily = ["sans", "serif", "mono"].includes(String(source.fontFamily)) ? source.fontFamily : "sans";
      element.bold = source.bold === true;
      element.italic = source.italic === true;
      element.align = ["left", "center", "right"].includes(String(source.align)) ? source.align : "left";
      element.lineHeight = boundedNumber(source.lineHeight, 1.2, 0.8, 3);
      const background = optionalColor(source.background);
      if (background) {
        element.background = background;
      }
    }
    if (type === "image") {
      if (typeof source.asset === "string" && source.asset) {
        if (!assetKeys.has(source.asset)) {
          throw new OptionError("An image element refers to a file that was not uploaded.");
        }
        element.asset = source.asset;
      } else if (typeof source.dataUrl === "string" && /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/.test(source.dataUrl)) {
        inlineBytes += source.dataUrl.length;
        if (inlineBytes > MAX_DATA_URL) {
          throw new OptionError("The inline images are too large. Upload them as files instead.");
        }
        element.dataUrl = source.dataUrl;
      } else {
        throw new OptionError("An image element has no image data.");
      }
    }
    for (const key of ["color", "stroke", "fill"] as const) {
      const color = optionalColor(source[key]);
      if (color !== undefined) {
        element[key] = color ?? "none";
      }
    }
    if (source.strokeWidth !== undefined) {
      element.strokeWidth = boundedNumber(source.strokeWidth, 2, 0.1, 80);
    }
    return element;
  });
}

function validatePagePlan(raw: unknown, fileCount: number): Array<Record<string, unknown>> {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new OptionError("The page order is missing.");
  }
  if (raw.length > 10000) {
    throw new OptionError("A document can hold at most 10,000 pages in this tool.");
  }
  return raw.map((entry) => {
    const source = (entry ?? {}) as Record<string, unknown>;
    const rotate = Number(source.rotate ?? 0);
    if (![0, 90, 180, 270].includes(((rotate % 360) + 360) % 360)) {
      throw new OptionError("Pages can only be rotated in steps of 90 degrees.");
    }
    if (source.blank === true) {
      return { blank: true, rotate, width: boundedNumber(source.width, 595.28, 72, 14400), height: boundedNumber(source.height, 841.89, 72, 14400) };
    }
    const file = Number(source.source ?? 0);
    const page = Number(source.page);
    if (!Number.isInteger(file) || file < 0 || file >= fileCount || !Number.isInteger(page) || page < 1) {
      throw new OptionError("The page order is not valid.");
    }
    return { source: file, page, rotate };
  });
}

function validateRotations(raw: unknown, fileCount: number): Array<Record<string, unknown>> {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new OptionError("Rotate at least one page first.");
  }
  if (raw.length > 100000) {
    throw new OptionError("Too many rotations.");
  }
  return raw.map((entry) => {
    const source = (entry ?? {}) as Record<string, unknown>;
    const file = Number(source.file ?? 0);
    const page = Number(source.page);
    const angle = ((Number(source.angle) % 360) + 360) % 360;
    if (!Number.isInteger(file) || file < 0 || file >= fileCount || !Number.isInteger(page) || page < 1 || ![90, 180, 270].includes(angle)) {
      throw new OptionError("The rotation list is not valid.");
    }
    return { file, page, angle };
  });
}

function stringList(raw: unknown, label: string, maxItems: number, maxLength: number): string[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw) || raw.length > maxItems) {
    throw new OptionError(`“${label}” is not valid.`);
  }
  return raw.map((item) => asString(item, label, maxLength)).filter((item) => item.trim().length > 0);
}

export const REDACTION_PATTERNS = ["email", "phone", "card", "ssn", "date", "url", "iban"] as const;

// --------------------------------------------------------------------------- entry point

export function validateOptions(tool: ToolDefinition, raw: unknown, context: { fileCount: number; assetKeys: string[] }): ValidatedOptions {
  const input = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const options: Record<string, unknown> = {};
  const secrets: Record<string, string> = {};
  const assets = Object.fromEntries(context.assetKeys.map((key) => [key, true]));
  const assetKeySet = new Set(context.assetKeys);

  // Asset fields are "filled" when their file was supplied; expose that to conditions by field key.
  const filledAssets: Record<string, unknown> = {};
  for (const field of tool.fields) {
    if (field.type === "asset" && assets[field.assetKey]) {
      filledAssets[field.key] = true;
    }
  }

  for (const field of tool.fields) {
    if (!conditionMet(field.showWhen, { ...input, ...options }, filledAssets)) {
      continue;
    }
    if (field.type === "asset") {
      if (field.required && !assets[field.assetKey]) {
        throw new OptionError(`“${field.label}” is required.`);
      }
      continue;
    }
    if (field.type === "password") {
      const value = asString(input[field.key], field.label, 200);
      if (field.required && !value) {
        throw new OptionError(`“${field.label}” is required.`);
      }
      if (value) {
        secrets[field.key] = value;
      }
      continue;
    }
    const value = validateField(field, input[field.key]);
    if (value !== undefined) {
      options[field.key] = value;
    }
  }

  const workspace = tool.workspace;
  if (workspace.type === "pages") {
    if (workspace.mode === "organize") {
      options.pages = validatePagePlan(input.pages, context.fileCount);
    } else if (workspace.mode === "rotate") {
      if (input.rotations !== undefined) {
        options.rotations = validateRotations(input.rotations, context.fileCount);
      } else {
        // API clients may use the simpler form: one angle for a scope of pages.
        const angle = Number(input.angle ?? 90);
        if (![90, 180, 270].includes(angle)) {
          throw new OptionError("Rotation must be 90, 180 or 270 degrees.");
        }
        const scope = String(input.scope ?? "all");
        if (!["all", "portrait", "landscape", "pages"].includes(scope)) {
          throw new OptionError("“scope” is not valid.");
        }
        options.angle = angle;
        options.scope = scope;
        if (scope === "pages") {
          options.pages = asString(input.pages, "Pages", 5000);
        }
      }
    } else {
      const pages = asString(input.pages, "Pages", 20000).trim();
      if (!pages) {
        throw new OptionError(workspace.mode === "remove" ? "Select the pages to remove." : "Select the pages to extract.");
      }
      options.pages = pages;
    }
  } else if (workspace.type === "editor") {
    options.elements = validateElements(input.elements, assetKeySet);
    if (workspace.search === "highlight" && input.searches !== undefined) {
      if (!Array.isArray(input.searches) || input.searches.length > 50) {
        throw new OptionError("The search list is not valid.");
      }
      options.searches = input.searches.map((entry) => {
        const source = typeof entry === "string" ? { text: entry } : ((entry ?? {}) as Record<string, unknown>);
        const text = asString(source.text, "Search text", 200).trim();
        const type = ["highlight", "underline", "strikeout"].includes(String(source.type)) ? String(source.type) : "highlight";
        const color = optionalColor(source.color);
        return { text, type, ...(color ? { color } : {}) };
      });
    }
    if (workspace.search === "redact") {
      options.terms = stringList(input.terms, "Search terms", 100, 200);
      const patterns = stringList(input.patterns, "Patterns", 20, 20);
      for (const pattern of patterns) {
        if (!(REDACTION_PATTERNS as readonly string[]).includes(pattern)) {
          throw new OptionError(`Unknown pattern “${pattern}”.`);
        }
      }
      options.patterns = patterns;
    }
  } else if (workspace.type === "crop") {
    if (options.mode === "box") {
      const box = (input.box ?? {}) as Record<string, unknown>;
      const side = (value: unknown): number => {
        const number = Number(value);
        if (value === undefined || value === null || !Number.isFinite(number) || number < 0 || number > 1) {
          throw new OptionError("Draw the area to keep first. As an API option, “box” needs x, y, w and h as fractions of the page between 0 and 1.");
        }
        return number;
      };
      options.box = { x: side(box.x), y: side(box.y), w: side(box.w), h: side(box.h) };
      if ((options.box as { w: number }).w < 0.01 || (options.box as { h: number }).h < 0.01) {
        throw new OptionError("The area to keep is too small.");
      }
    }
    options.currentPage = boundedNumber(input.currentPage, 1, 1, 100000);
    options.unit = "mm";
  } else if (workspace.type === "forms") {
    const values = input.values;
    if (typeof values !== "object" || values === null || Array.isArray(values)) {
      throw new OptionError("The form values are missing.");
    }
    const cleaned: Record<string, string | boolean> = {};
    const entries = Object.entries(values as Record<string, unknown>);
    if (entries.length > 5000) {
      throw new OptionError("The form has too many fields.");
    }
    for (const [name, value] of entries) {
      if (name.length > 500) {
        throw new OptionError("A field name is too long.");
      }
      cleaned[name] = typeof value === "boolean" ? value : asString(value, name, MAX_STRING);
    }
    options.values = cleaned;
  } else if (workspace.type === "html") {
    const source = (input.source ?? {}) as Record<string, unknown>;
    const kind = String(source.type ?? "");
    if (kind === "url") {
      const url = asString(source.url, "Web address", 2000).trim();
      if (!/^https?:\/\//i.test(url)) {
        throw new OptionError("Enter a web address that starts with http:// or https://.");
      }
      options.source = { type: "url", url };
    } else if (kind === "code") {
      const html = asString(source.html, "HTML code", 2_000_000);
      if (!html.trim()) {
        throw new OptionError("Paste some HTML code to convert.");
      }
      options.source = { type: "code", html };
    } else if (kind === "file") {
      if (context.fileCount !== 1) {
        throw new OptionError("Upload the HTML file to convert.");
      }
      options.source = { type: "file" };
    } else {
      throw new OptionError("Choose a web address, an HTML file or HTML code to convert.");
    }
  }
  return { options, secrets };
}
