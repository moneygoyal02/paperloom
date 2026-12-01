/**
 * A valid request for every tool, built from the tool registry. The unit tests feed these
 * to the option validator, so a change to a tool's options that breaks ordinary use is
 * noticed without starting a server.
 */
import type { FieldCondition, ToolDefinition } from "../../src/lib/tools/types";

/** Element types each editing tool accepts. Mirrors TOOL_ELEMENT_TYPES in engine/pdfengine/edit.py (checked by unit.test.ts). */
export const ELEMENT_TYPES_BY_TOOL: Record<string, string[]> = {
  "edit-pdf": ["text", "image", "rect", "ellipse", "line", "arrow", "ink", "highlight", "underline", "strikeout", "note", "erase"],
  "add-text": ["text"],
  "add-images": ["image"],
  "add-shapes": ["rect", "ellipse", "line", "arrow"],
  "add-signatures": ["image", "text"],
  "highlight-text": ["highlight", "underline", "strikeout"],
  "draw-on-pdf": ["ink"],
  "add-annotations": ["note", "comment", "highlight", "underline", "strikeout", "rect", "ellipse", "line", "arrow", "ink"],
  "sign-pdf": ["image", "text"],
  "redact-pdf": ["redact"],
};

function exampleOptions(tool: ToolDefinition): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  const workspace = tool.workspace;
  if (workspace.type === "pages") {
    if (workspace.mode === "organize") {
      options.pages = [
        { source: 0, page: 2, rotate: 0 },
        { source: 0, page: 1, rotate: 90 },
      ];
    } else if (workspace.mode === "rotate") {
      options.angle = 90;
      options.scope = "all";
    } else {
      options.pages = workspace.mode === "remove" ? "2" : "1-2";
    }
  } else if (workspace.type === "editor") {
    const tools = workspace.tools;
    if (workspace.search === "redact") {
      options.terms = ["Confidential"];
      options.patterns = ["email"];
      options.elements = [{ type: "redact", page: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.04 }];
    } else if (tools.includes("text")) {
      options.elements = [{ type: "text", page: 1, x: 0.1, y: 0.08, w: 0.5, h: 0.05, text: "Approved", fontSize: 18, color: "#1f2333" }];
    } else if (tools.includes("image")) {
      options.elements = [{ type: "image", page: 1, x: 0.6, y: 0.05, w: 0.3, h: 0.12, asset: "img-logo" }];
    } else if (tools.includes("rect")) {
      options.elements = [{ type: "rect", page: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.1, stroke: "#e11d48", strokeWidth: 2, fill: "none" }];
    } else if (tools.includes("ink")) {
      options.elements = [
        {
          type: "ink",
          page: 1,
          strokes: [
            [
              [0.2, 0.2],
              [0.3, 0.25],
              [0.4, 0.2],
            ],
          ],
          color: "#2563eb",
          strokeWidth: 2,
        },
      ];
    } else if (tools.includes("highlight")) {
      options.elements = [{ type: "highlight", page: 1, x: 0.1, y: 0.1, w: 0.4, h: 0.03, color: "#ffe066" }];
    }
  } else if (workspace.type === "crop") {
    options.box = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
  } else if (workspace.type === "forms") {
    options.values = { "Full name": "Ada Lovelace", Subscribe: true };
  } else if (workspace.type === "html") {
    options.source = { type: "url", url: "https://example.com" };
  }
  // The tool's own options: everything that is required, plus a few defaults to show the shape.
  const current: Record<string, unknown> = {};
  const visible = (condition: FieldCondition | undefined): boolean => {
    if (!condition) {
      return true;
    }
    if (condition.filled !== undefined) {
      return false; // depends on an optional attachment, which the example leaves out
    }
    const expected = Array.isArray(condition.is) ? condition.is : [condition.is];
    return expected.some((candidate) => String(candidate) === String(current[condition.field]));
  };
  let shown = 0;
  for (const field of tool.fields) {
    if (field.type === "asset" || !visible(field.showWhen)) {
      continue;
    }
    if (field.type === "password") {
      if (field.required) {
        options[field.key] = "correct horse battery staple";
      }
      continue;
    }
    if (field.type === "pages") {
      if (field.required) {
        options[field.key] = "1-3, 5";
      }
      continue;
    }
    if (field.type === "text" || field.type === "textarea") {
      current[field.key] = field.default;
      if (field.required && !field.default) {
        options[field.key] = field.placeholder ?? "Text";
      }
      continue;
    }
    const value = (field.type === "select" || field.type === "segmented") && field.numeric ? Number(field.default) : field.default;
    current[field.key] = field.default;
    if (shown < 3) {
      options[field.key] = value;
      shown += 1;
    }
  }
  return options;
}

export interface ExampleRequest {
  /** Number of main input files. */
  fileCount: number;
  /** Keys of the accompanying files (watermark image, certificate, pictures to place). */
  assetKeys: string[];
  options: Record<string, unknown>;
}

export function exampleRequest(tool: ToolDefinition): ExampleRequest {
  const assetKeys = tool.fields.filter((field) => field.type === "asset" && field.required).map((field) => (field.type === "asset" ? field.assetKey : ""));
  const options = exampleOptions(tool);
  if (JSON.stringify(options).includes('"asset":"img-logo"')) {
    assetKeys.push("img-logo");
  }
  return { fileCount: Math.max(tool.minFiles, tool.workspace.type === "html" ? 0 : 1), assetKeys, options };
}
