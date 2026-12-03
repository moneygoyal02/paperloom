"use client";

/**
 * Visual editor: elements are placed on top of the rendered page and sent to the
 * engine in normalized page coordinates (0..1 of the page as displayed).
 * Shared by Edit PDF, Add text / images / shapes / signatures, Highlight text,
 * Draw on PDF, Add annotations, Sign PDF and Redact PDF.
 */
import clsx from "clsx";
import {
  ArrowUpRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Circle,
  Eraser,
  EyeOff,
  Highlighter,
  ImagePlus,
  MessageSquare,
  Minus,
  MousePointer2,
  Pencil,
  Redo2,
  Search,
  Signature,
  Square,
  StickyNote,
  Strikethrough,
  Trash2,
  Type,
  Underline,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

import { pictureKind, type PictureFact } from "@/engine/limits";
import type { EditorToolId, ToolDefinition } from "@/lib/tools/types";
import { REDACTION_PATTERNS } from "@/lib/tools/validate";

import { DraftNumberInput } from "../draft-number-input";
import { renderPage } from "../pdf/pdfjs";
import { useFitWidth } from "../pdf/use-fit-width";
import { useLimits } from "../providers";
import { Alert, Button, Spinner } from "../ui";
import { engineClient } from "./local-engine";
import { SignatureModal, type SignatureResult } from "./signature-modal";
import type { PdfState } from "./use-pdf-documents";
import { useUploads, type UploadItem } from "./use-uploads";
import { LOCAL_ASSET_BYTES, type WorkspacePayload } from "./workspace-types";

type ElementType = "text" | "image" | "rect" | "ellipse" | "line" | "arrow" | "ink" | "highlight" | "underline" | "strikeout" | "note" | "comment" | "erase" | "redact";

interface EditorElement {
  id: string;
  page: number;
  type: ElementType;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  strokes?: number[][][];
  text?: string;
  fontSize?: number;
  fontFamily?: "sans" | "serif" | "mono";
  bold?: boolean;
  italic?: boolean;
  color?: string;
  stroke?: string;
  fill?: string | null;
  strokeWidth?: number;
  dataUrl?: string;
  assetLocalId?: string;
  previewUrl?: string;
  /** Created by a search rather than by hand. */
  auto?: boolean;
}

const TOOLS: Record<EditorToolId, { label: string; icon: LucideIcon; hint: string }> = {
  select: { label: "Select", icon: MousePointer2, hint: "Click an element to select it. Drag to move, use the handle to resize, press Delete to remove." },
  text: { label: "Text", icon: Type, hint: "Click on the page where the text should start, then type." },
  date: { label: "Date", icon: CalendarDays, hint: "Click on the page to insert today's date." },
  image: { label: "Image", icon: ImagePlus, hint: "Choose a picture. It is placed on the page, where you can move and resize it." },
  signature: { label: "Signature", icon: Signature, hint: "Create your signature, then drag it into position." },
  rect: { label: "Rectangle", icon: Square, hint: "Drag on the page to draw a rectangle." },
  ellipse: { label: "Ellipse", icon: Circle, hint: "Drag on the page to draw an ellipse." },
  line: { label: "Line", icon: Minus, hint: "Drag on the page to draw a line." },
  arrow: { label: "Arrow", icon: ArrowUpRight, hint: "Drag from the start of the arrow to its tip." },
  ink: { label: "Pen", icon: Pencil, hint: "Draw freehand on the page." },
  highlight: { label: "Highlight", icon: Highlighter, hint: "Drag over the text to highlight. The mark snaps to the text lines." },
  underline: { label: "Underline", icon: Underline, hint: "Drag over the text to underline." },
  strikeout: { label: "Strike out", icon: Strikethrough, hint: "Drag over the text to strike it out." },
  note: { label: "Note", icon: StickyNote, hint: "Click on the page to pin a sticky note." },
  comment: { label: "Comment", icon: MessageSquare, hint: "Drag a box, then type your comment." },
  erase: { label: "Eraser", icon: Eraser, hint: "Drag over content to delete it from the page for good: the letters, the part of a picture and the drawings under the box are taken out of the file, and the place is left white." },
  redact: { label: "Redact", icon: EyeOff, hint: "Drag over everything that must be removed permanently." },
};

const BOX_TOOLS = new Set<ElementType>(["rect", "ellipse", "highlight", "underline", "strikeout", "comment", "erase", "redact"]);
const TEXT_COLORS = ["#111827", "#dc2626", "#ea580c", "#16a34a", "#2563eb", "#7c3aed", "#ffffff"];
const MARK_COLORS = ["#ffe94d", "#86efac", "#7dd3fc", "#f9a8d4", "#fdba74"];
const FONT_CSS = { sans: "Helvetica, Arial, sans-serif", serif: '"Times New Roman", Times, serif', mono: '"Courier New", Courier, monospace' };
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const PATTERN_LABELS: Record<(typeof REDACTION_PATTERNS)[number], string> = { email: "E-mail addresses", phone: "Phone numbers", card: "Card numbers", ssn: "US social security numbers", date: "Dates", url: "Web addresses", iban: "IBANs" };

interface Style {
  textColor: string;
  fontSize: number;
  fontFamily: "sans" | "serif" | "mono";
  bold: boolean;
  italic: boolean;
  strokeColor: string;
  strokeWidth: number;
  fillColor: string | null;
  inkColor: string;
  inkWidth: number;
  markColor: string;
}

const DEFAULT_STYLE: Style = { textColor: "#111827", fontSize: 16, fontFamily: "sans", bold: false, italic: false, strokeColor: "#dc2626", strokeWidth: 2, fillColor: null, inkColor: "#1d4ed8", inkWidth: 2.5, markColor: "#ffe94d" };

let elementCounter = 0;
function newElementId(): string {
  elementCounter += 1;
  return `e${elementCounter}`;
}

const clamp = (value: number, minimum = 0, maximum = 1) => Math.min(maximum, Math.max(minimum, value));

type Drag =
  | { kind: "box"; id: string; originX: number; originY: number }
  | { kind: "line"; id: string }
  | { kind: "ink"; id: string }
  | { kind: "move"; id: string; startX: number; startY: number; snapshot: EditorElement; moved: boolean }
  | { kind: "resize"; id: string; handle: "se" | "p1" | "p2"; snapshot: EditorElement };

function describe(element: EditorElement): string {
  switch (element.type) {
    case "text":
      return element.text?.split("\n")[0].slice(0, 40) || "Text";
    case "image":
      return element.dataUrl ? "Signature / image" : "Image";
    case "note":
      return `Note: ${element.text?.slice(0, 30) ?? ""}`;
    case "comment":
      return `Comment: ${element.text?.slice(0, 30) ?? ""}`;
    case "redact":
      return element.text ? `Redaction: ${element.text.slice(0, 30)}` : "Redaction";
    case "ink":
      return "Drawing";
    default:
      return TOOLS[element.type as EditorToolId]?.label ?? element.type;
  }
}

interface EditorViewProps {
  tool: ToolDefinition;
  item: UploadItem;
  pdf: PdfState | undefined;
  busy: boolean;
  redactColor: string;
  onPayload: (payload: WorkspacePayload) => void;
}

export function EditorView({ tool, item, pdf, busy, redactColor, onPayload }: EditorViewProps) {
  const config = tool.workspace.type === "editor" ? tool.workspace : { type: "editor" as const, tools: ["select"] as EditorToolId[], search: undefined };
  const limits = useLimits();
  const document = pdf?.status === "ready" ? pdf.document : null;
  const pageCount = document?.numPages ?? 0;

  const [elements, setElements] = useState<EditorElement[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [activeTool, setActiveTool] = useState<EditorToolId>(config.tools.find((name) => name !== "select") ?? "select");
  const [pageNumber, setPageNumber] = useState(1);
  const [zoom, setZoom] = useState(1);
  // "100 %" is the page fitted to the frame: 720 px on a desktop, the screen width on a phone.
  const [frame, fitWidth, measured] = useFitWidth({ minimum: 260, maximum: 720, initial: 720 });
  const [view, setView] = useState<{ width: number; height: number; scale: number } | null>(null);
  const [rendering, setRendering] = useState(true);
  const [style, setStyle] = useState<Style>(DEFAULT_STYLE);
  const [signatureOpen, setSignatureOpen] = useState(false);
  const [history, setHistory] = useState<{ past: EditorElement[][]; future: EditorElement[][] }>({ past: [], future: [] });
  const [searches, setSearches] = useState<Array<{ text: string; color: string; type: "highlight" }>>([]);
  const [searchText, setSearchText] = useState("");
  const [patterns, setPatterns] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchMessage, setSearchMessage] = useState<{ tone: "info" | "warning" | "error" | "success"; text: string } | null>(null);

  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const drag = useRef<Drag | null>(null);
  const dragBase = useRef<EditorElement[] | null>(null);
  const elementsRef = useRef<EditorElement[]>([]);
  elementsRef.current = elements;
  /** Width times height of every picture file that was chosen, as the browser read it: what the picture needs unpacked. */
  const pixelsOf = useRef(new Map<string, number>());

  /** The tool works on this device: its pictures stay here too, and go to the engine as they are. */
  const local = tool.execution === "local";
  const images = useUploads(
    useMemo(
      () => ({ toolSlug: tool.slug, kinds: ["image" as const], maxFiles: 100, maxBytes: local ? LOCAL_ASSET_BYTES : limits.maxFileMb * 1024 * 1024, assetKey: "img-0", local }),
      [tool.slug, limits.maxFileMb, local],
    ),
  );

  // ------------------------------------------------------------------ history

  const historyRef = useRef(history);
  historyRef.current = history;

  const commit = useCallback((next: EditorElement[], previous?: EditorElement[]) => {
    setHistory((current) => ({ past: [...current.past.slice(-99), previous ?? elementsRef.current], future: [] }));
    setElements(next);
  }, []);

  const undo = useCallback(() => {
    const { past, future } = historyRef.current;
    if (past.length === 0) {
      return;
    }
    setHistory({ past: past.slice(0, -1), future: [elementsRef.current, ...future] });
    setElements(past[past.length - 1]);
    setSelectedId(null);
    setEditingId(null);
  }, []);

  const redo = useCallback(() => {
    const { past, future } = historyRef.current;
    if (future.length === 0) {
      return;
    }
    setHistory({ past: [...past, elementsRef.current], future: future.slice(1) });
    setElements(future[0]);
    setSelectedId(null);
  }, []);

  const removeElement = useCallback(
    (id: string) => {
      commit(elementsRef.current.filter((element) => element.id !== id));
      setSelectedId((current) => (current === id ? null : current));
      setEditingId((current) => (current === id ? null : current));
    },
    [commit],
  );

  // ------------------------------------------------------------------ page rendering

  useEffect(() => {
    if (!document || !canvas.current || !measured) {
      return;
    }
    let cancelled = false;
    setRendering(true);
    document
      .getPage(pageNumber)
      .then((page) => (cancelled || !canvas.current ? null : renderPage(page, canvas.current, Math.round(fitWidth * zoom))))
      .then((drawn) => {
        if (!cancelled && drawn) {
          setView(drawn);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) {
          setRendering(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [document, pageNumber, zoom, fitWidth, measured]);

  const scale = view?.scale ?? 1;
  const pageWidthPt = view ? view.width / view.scale : 595;
  const pageHeightPt = view ? view.height / view.scale : 842;

  // ------------------------------------------------------------------ payload

  // Reported before the browser paints (a layout effect, see `setPayload` in tool-workspace.tsx):
  // what the page shows and what a task would be started with are never a frame apart. A picture
  // arrives outside any click or key - when the browser has read it - and a task that is started
  // in that same moment must not run without it.
  useLayoutEffect(() => {
    const assets: Record<string, string> = {};
    const localAssets: Record<string, UploadItem> = {};
    // What the task has to hold besides its file: every picture once, however often it is placed.
    const pictures: PictureFact[] = [];
    const drawn = new Set<string>();
    const keys = new Map<string, string>();
    let waiting = false;
    let failed: string | null = null;
    const serialized = elements
      .filter((element) => !((element.type === "text" || element.type === "note" || element.type === "comment") && !element.text?.trim()))
      .map((element) => {
        const { id: _id, previewUrl: _previewUrl, auto: _auto, assetLocalId, ...rest } = element;
        const output: Record<string, unknown> = { ...rest };
        if (element.type === "redact") {
          output.color = redactColor;
          delete output.text;
          if (element.auto) {
            // A box the search made lies exactly around the letters it found: the engine fills
            // it a little larger than what it takes out, so that the letters next to it stay.
            output.auto = true;
          }
        }
        if (assetLocalId) {
          const upload = images.items.find((entry) => entry.localId === assetLocalId);
          if (!upload || upload.status === "uploading") {
            waiting = true;
          } else if (upload.status === "error" || (!upload.local && !upload.uploadId)) {
            failed = upload.error ?? (upload.local ? "An image could not be used." : "An image could not be uploaded.");
          } else {
            if (!keys.has(assetLocalId)) {
              keys.set(assetLocalId, `img-${keys.size + 1}`);
              // A picture that stays on this device goes to the engine as the file it is; one that
              // was uploaded is named by what the server calls it.
              if (upload.local) {
                localAssets[keys.get(assetLocalId) as string] = upload;
                pictures.push({ bytes: upload.size, kind: pictureKind(upload.file), pixels: pixelsOf.current.get(assetLocalId) });
              } else {
                assets[keys.get(assetLocalId) as string] = upload.uploadId as string;
              }
            }
            output.asset = keys.get(assetLocalId);
          }
        } else if (element.type === "image" && element.dataUrl && !drawn.has(element.dataUrl)) {
          // A signature that was drawn here travels inside its element, written out as text.
          drawn.add(element.dataUrl);
          pictures.push({ bytes: Math.floor(element.dataUrl.length * 0.75), kind: element.dataUrl.startsWith("data:image/jpeg") ? "jpeg" : element.dataUrl.startsWith("data:image/png") ? "png" : "other" });
        }
        return output;
      });
    const options: Record<string, unknown> = { elements: serialized };
    if (config.search === "highlight" && searches.length) {
      options.searches = searches;
    }
    const empty = serialized.length === 0 && searches.length === 0;
    const hint = failed ?? (waiting ? (local ? "An image is still being checked." : "An image is still uploading.") : empty ? (config.search === "redact" ? "Mark at least one area to redact." : "Add something to the page first.") : null);
    onPayload({ options, assets, localAssets, pictures: local ? pictures : undefined, ready: hint === null, hint });
  }, [elements, searches, images.items, redactColor, config.search, local, onPayload]);

  // ------------------------------------------------------------------ keyboard

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
        return;
      }
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) {
          redo();
        } else {
          undo();
        }
      } else if (modifier && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
      } else if ((event.key === "Delete" || event.key === "Backspace") && selectedId) {
        event.preventDefault();
        removeElement(selectedId);
      } else if (event.key === "Escape") {
        setSelectedId(null);
        setEditingId(null);
      } else if (selectedId && event.key.startsWith("Arrow")) {
        event.preventDefault();
        const step = event.shiftKey ? 0.01 : 0.002;
        const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
        const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
        commit(elementsRef.current.map((element) => (element.id === selectedId ? shift(element, element, dx, dy) : element)));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId, undo, redo, removeElement, commit]);

  // ------------------------------------------------------------------ pointer work

  const toPoint = (event: ReactPointerEvent | PointerEvent) => {
    const bounds = overlay.current?.getBoundingClientRect();
    if (!bounds || bounds.width === 0) {
      return { x: 0, y: 0 };
    }
    return { x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height };
  };

  const update = (id: string, changes: Partial<EditorElement>) => setElements((current) => current.map((element) => (element.id === id ? { ...element, ...changes } : element)));

  function shift(element: EditorElement, base: EditorElement, dx: number, dy: number): EditorElement {
    if (base.type === "line" || base.type === "arrow") {
      return { ...element, x1: (base.x1 ?? 0) + dx, y1: (base.y1 ?? 0) + dy, x2: (base.x2 ?? 0) + dx, y2: (base.y2 ?? 0) + dy };
    }
    if (base.type === "ink") {
      return { ...element, strokes: (base.strokes ?? []).map((stroke) => stroke.map(([px, py]) => [px + dx, py + dy])) };
    }
    return { ...element, x: clamp((base.x ?? 0) + dx, -0.2, 1.1), y: clamp((base.y ?? 0) + dy, -0.2, 1.1) };
  }

  const addImageElement = (source: { dataUrl?: string; assetLocalId?: string; previewUrl: string }, aspect: number, widthShare: number, anchor: { x: number; y: number }) => {
    const width = widthShare;
    const height = clamp((width * aspect * pageWidthPt) / pageHeightPt, 0.01, 0.9);
    const element: EditorElement = { id: newElementId(), page: pageNumber, type: "image", x: clamp(anchor.x, 0, 1 - width), y: clamp(anchor.y, 0, 1 - height), w: width, h: height, ...source };
    commit([...elementsRef.current, element]);
    setSelectedId(element.id);
    setActiveTool("select");
  };

  const onImageChosen = (file: File) => {
    const previewUrl = URL.createObjectURL(file);
    const probe = new Image();
    probe.onload = () => {
      const [created] = images.add([file]);
      if (!created) {
        URL.revokeObjectURL(previewUrl);
        return;
      }
      pixelsOf.current.set(created.localId, probe.naturalWidth * probe.naturalHeight);
      addImageElement({ assetLocalId: created.localId, previewUrl }, probe.naturalHeight / probe.naturalWidth, 0.4, { x: 0.3, y: 0.3 });
    };
    probe.onerror = () => {
      URL.revokeObjectURL(previewUrl);
      setSearchMessage({ tone: "error", text: `“${file.name}” is not an image this browser can read.` });
    };
    probe.src = previewUrl;
  };

  const onSignature = (signature: SignatureResult) => {
    setSignatureOpen(false);
    addImageElement({ dataUrl: signature.dataUrl, previewUrl: signature.dataUrl }, signature.aspect, 0.28, { x: 0.58, y: 0.78 });
  };

  const chooseTool = (name: EditorToolId) => {
    setEditingId(null);
    if (name === "image") {
      imageInput.current?.click();
      return;
    }
    if (name === "signature") {
      setSignatureOpen(true);
      return;
    }
    setActiveTool(name);
    if (name !== "select") {
      setSelectedId(null);
    }
  };

  const wasEditing = useRef(false);

  const onOverlayClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (busy || !view || (activeTool !== "text" && activeTool !== "date" && activeTool !== "note")) {
      return;
    }
    if (event.target !== event.currentTarget) {
      return; // clicks inside a text box that is being edited
    }
    if (wasEditing.current) {
      wasEditing.current = false; // this click only finished the text that was being typed
      return;
    }
    const point = toPoint(event.nativeEvent as unknown as PointerEvent);
    const base = { id: newElementId(), page: pageNumber };
    if (activeTool === "note") {
      const element: EditorElement = { ...base, type: "note", x: clamp(point.x), y: clamp(point.y), text: "", color: "#f59e0b" };
      commit([...elementsRef.current, element]);
      setSelectedId(element.id);
      setEditingId(element.id);
      return;
    }
    const element: EditorElement = {
      ...base,
      type: "text",
      x: clamp(point.x),
      y: clamp(point.y - (style.fontSize * 0.6 * scale) / view.height),
      text: activeTool === "date" ? new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }) : "",
      fontSize: style.fontSize,
      fontFamily: style.fontFamily,
      bold: style.bold,
      italic: style.italic,
      color: style.textColor,
    };
    commit([...elementsRef.current, element]);
    setSelectedId(element.id);
    if (activeTool === "text") {
      setEditingId(element.id);
    } else {
      setActiveTool("select");
    }
  };

  const onOverlayPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    wasEditing.current = editingId !== null;
    if (busy || event.button !== 0 || !view) {
      return;
    }
    const point = toPoint(event);
    if (activeTool === "select") {
      setSelectedId(null);
      setEditingId(null);
      return;
    }
    if (activeTool === "text" || activeTool === "date" || activeTool === "note") {
      return; // handled on click
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    dragBase.current = elementsRef.current;
    const base = { id: newElementId(), page: pageNumber };

    if (activeTool === "line" || activeTool === "arrow") {
      const element: EditorElement = { ...base, type: activeTool, x1: point.x, y1: point.y, x2: point.x, y2: point.y, stroke: style.strokeColor, strokeWidth: style.strokeWidth };
      setElements([...elementsRef.current, element]);
      drag.current = { kind: "line", id: element.id };
      return;
    }
    if (activeTool === "ink") {
      // Strokes drawn in a row on the same page form one drawing, so it moves as a whole.
      const last = elementsRef.current[elementsRef.current.length - 1];
      if (last && last.type === "ink" && last.page === pageNumber && last.color === style.inkColor && last.strokeWidth === style.inkWidth && selectedId === last.id) {
        update(last.id, { strokes: [...(last.strokes ?? []), [[point.x, point.y]]] });
        drag.current = { kind: "ink", id: last.id };
      } else {
        const element: EditorElement = { ...base, type: "ink", strokes: [[[point.x, point.y]]], color: style.inkColor, strokeWidth: style.inkWidth };
        setElements([...elementsRef.current, element]);
        setSelectedId(element.id);
        drag.current = { kind: "ink", id: element.id };
      }
      return;
    }
    if (BOX_TOOLS.has(activeTool as ElementType)) {
      const type = activeTool as ElementType;
      const element: EditorElement = { ...base, type, x: point.x, y: point.y, w: 0, h: 0 };
      if (type === "rect" || type === "ellipse") {
        element.stroke = style.strokeColor;
        element.strokeWidth = style.strokeWidth;
        element.fill = style.fillColor;
      } else if (type === "highlight" || type === "underline" || type === "strikeout") {
        element.color = type === "highlight" ? style.markColor : type === "underline" ? "#2563eb" : "#dc2626";
      } else if (type === "comment") {
        element.text = "";
        element.fontSize = 11;
      }
      setElements([...elementsRef.current, element]);
      drag.current = { kind: "box", id: element.id, originX: point.x, originY: point.y };
    }
  };

  const onOverlayPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current) {
      return;
    }
    const point = toPoint(event);
    if (current.kind === "box") {
      const x = clamp(Math.min(current.originX, point.x));
      const y = clamp(Math.min(current.originY, point.y));
      update(current.id, { x, y, w: clamp(Math.abs(point.x - current.originX), 0, 1 - x), h: clamp(Math.abs(point.y - current.originY), 0, 1 - y) });
    } else if (current.kind === "line") {
      update(current.id, { x2: clamp(point.x), y2: clamp(point.y) });
    } else if (current.kind === "ink") {
      setElements((list) =>
        list.map((element) => {
          if (element.id !== current.id || !element.strokes?.length) {
            return element;
          }
          const strokes = element.strokes.slice();
          const stroke = strokes[strokes.length - 1];
          const [lastX, lastY] = stroke[stroke.length - 1];
          if (Math.hypot(point.x - lastX, point.y - lastY) < 0.0025) {
            return element;
          }
          strokes[strokes.length - 1] = [...stroke, [clamp(point.x), clamp(point.y)]];
          return { ...element, strokes };
        }),
      );
    } else if (current.kind === "move") {
      const dx = point.x - current.startX;
      const dy = point.y - current.startY;
      if (!current.moved && Math.hypot(dx * (view?.width ?? 1), dy * (view?.height ?? 1)) < 3) {
        return;
      }
      current.moved = true;
      setElements((list) => list.map((element) => (element.id === current.id ? shift(element, current.snapshot, dx, dy) : element)));
    } else if (current.kind === "resize") {
      const base = current.snapshot;
      if (current.handle === "p1") {
        update(current.id, { x1: clamp(point.x), y1: clamp(point.y) });
      } else if (current.handle === "p2") {
        update(current.id, { x2: clamp(point.x), y2: clamp(point.y) });
      } else {
        let width = clamp(point.x - (base.x ?? 0), 0.01, 1.2);
        let height = clamp(point.y - (base.y ?? 0), 0.005, 1.2);
        if (base.type === "image" && base.w && base.h && !event.shiftKey) {
          const ratio = base.h / base.w; // keep the picture's proportions unless Shift is held
          height = width * ratio;
          if (height > 1.2) {
            height = 1.2;
            width = height / ratio;
          }
        }
        update(current.id, { w: width, h: height });
      }
    }
  };

  const onOverlayPointerUp = () => {
    const current = drag.current;
    drag.current = null;
    const base = dragBase.current;
    dragBase.current = null;
    if (!current || !base) {
      return;
    }
    const element = elementsRef.current.find((entry) => entry.id === current.id);
    if (!element) {
      return;
    }
    if (current.kind === "box") {
      const tooSmall = (element.w ?? 0) * (view?.width ?? 1) < 5 || (element.h ?? 0) * (view?.height ?? 1) < 5;
      if (tooSmall) {
        setElements(base);
        return;
      }
      setHistory((state) => ({ past: [...state.past.slice(-99), base], future: [] }));
      setSelectedId(element.id);
      if (element.type === "comment") {
        setEditingId(element.id);
      }
    } else if (current.kind === "line") {
      const length = Math.hypot(((element.x2 ?? 0) - (element.x1 ?? 0)) * (view?.width ?? 1), ((element.y2 ?? 0) - (element.y1 ?? 0)) * (view?.height ?? 1));
      if (length < 6) {
        setElements(base);
        return;
      }
      setHistory((state) => ({ past: [...state.past.slice(-99), base], future: [] }));
      setSelectedId(element.id);
    } else if (current.kind === "ink" || current.kind === "resize" || (current.kind === "move" && current.moved)) {
      setHistory((state) => ({ past: [...state.past.slice(-99), base], future: [] }));
    }
  };

  const startMove = (event: ReactPointerEvent, element: EditorElement) => {
    if (busy || activeTool !== "select" || editingId === element.id) {
      return;
    }
    event.stopPropagation();
    overlay.current?.setPointerCapture(event.pointerId);
    const point = toPoint(event);
    setSelectedId(element.id);
    setEditingId(null);
    dragBase.current = elementsRef.current;
    drag.current = { kind: "move", id: element.id, startX: point.x, startY: point.y, snapshot: element, moved: false };
  };

  const startResize = (event: ReactPointerEvent, element: EditorElement, handle: "se" | "p1" | "p2") => {
    if (busy) {
      return;
    }
    event.stopPropagation();
    overlay.current?.setPointerCapture(event.pointerId);
    dragBase.current = elementsRef.current;
    drag.current = { kind: "resize", id: element.id, handle, snapshot: element };
  };

  const finishEditing = (element: EditorElement) => {
    setEditingId(null);
    if (!element.text?.trim() && (element.type === "text" || element.type === "note")) {
      setElements((list) => list.filter((entry) => entry.id !== element.id));
      setHistory((state) => ({ ...state, past: state.past.slice(0, -1) }));
      setSelectedId(null);
    }
  };

  // ------------------------------------------------------------------ style

  const selected = elements.find((element) => element.id === selectedId) ?? null;
  const styleTarget: ElementType | null = selected?.type ?? (activeTool === "select" || activeTool === "image" || activeTool === "signature" ? null : activeTool === "date" ? "text" : (activeTool as ElementType));

  const applyStyle = (changes: Partial<Style>) => {
    setStyle((current) => ({ ...current, ...changes }));
    if (!selected) {
      return;
    }
    const patch: Partial<EditorElement> = {};
    if (selected.type === "text") {
      if (changes.textColor !== undefined) patch.color = changes.textColor;
      if (changes.fontSize !== undefined) patch.fontSize = changes.fontSize;
      if (changes.fontFamily !== undefined) patch.fontFamily = changes.fontFamily;
      if (changes.bold !== undefined) patch.bold = changes.bold;
      if (changes.italic !== undefined) patch.italic = changes.italic;
    } else if (selected.type === "rect" || selected.type === "ellipse" || selected.type === "line" || selected.type === "arrow") {
      if (changes.strokeColor !== undefined) patch.stroke = changes.strokeColor;
      if (changes.strokeWidth !== undefined) patch.strokeWidth = changes.strokeWidth;
      if (changes.fillColor !== undefined && (selected.type === "rect" || selected.type === "ellipse")) patch.fill = changes.fillColor;
    } else if (selected.type === "ink") {
      if (changes.inkColor !== undefined) patch.color = changes.inkColor;
      if (changes.inkWidth !== undefined) patch.strokeWidth = changes.inkWidth;
    } else if (selected.type === "highlight" && changes.markColor !== undefined) {
      patch.color = changes.markColor;
    }
    if (Object.keys(patch).length) {
      commit(elementsRef.current.map((element) => (element.id === selected.id ? { ...element, ...patch } : element)));
    }
  };

  // ------------------------------------------------------------------ search

  const runRedactSearch = async () => {
    const term = searchText.trim();
    if (term.length < 2 && patterns.length === 0) {
      setSearchMessage({ tone: "warning", text: "Type at least two characters, or tick a pattern." });
      return;
    }
    if (item.status !== "ready") {
      setSearchMessage({ tone: "warning", text: "Wait until the file has been checked." });
      return;
    }
    setSearching(true);
    setSearchMessage(null);
    try {
      // The engine of this device reads the pages and says where the text stands; the file goes nowhere.
      const client = await engineClient();
      const asked = client.ask("find-text", { blob: item.file, name: item.name, password: item.password ?? undefined }, { terms: term.length >= 2 ? [term] : [], patterns });
      const data = (await asked.done) as unknown as { matches: Array<{ page: number; rect: number[]; text: string }>; truncated: boolean; hasText: boolean };
      const existing = elementsRef.current.filter((element) => element.type === "redact");
      const additions: EditorElement[] = [];
      for (const match of data.matches) {
        const [x, y, w, h] = match.rect;
        const duplicate = [...existing, ...additions].some((element) => element.page === match.page && Math.abs((element.x ?? 0) - x) < 0.004 && Math.abs((element.y ?? 0) - y) < 0.004 && Math.abs((element.w ?? 0) - w) < 0.008);
        if (!duplicate) {
          // The box is exactly the place of the letters that were found - no wider, so that a
          // narrow letter next to it is not taken out with them.
          additions.push({ id: newElementId(), page: match.page, type: "redact", x: clamp(x), y: clamp(y), w, h, text: match.text, auto: true });
        }
      }
      if (additions.length) {
        commit([...elementsRef.current, ...additions]);
        const pages = new Set(additions.map((element) => element.page));
        setSearchMessage({ tone: "success", text: `${additions.length} match${additions.length === 1 ? "" : "es"} marked on ${pages.size} page${pages.size === 1 ? "" : "s"}. Review them before redacting.${data.truncated ? " More matches exist; search again after redacting." : ""}` });
        setPageNumber(Math.min(...pages));
      } else if (!data.hasText) {
        setSearchMessage({ tone: "warning", text: "This PDF has no selectable text (it looks scanned), so search cannot find anything. Draw boxes over the areas instead." });
      } else {
        setSearchMessage({ tone: "info", text: data.matches.length ? "Those matches are already marked." : "Nothing was found." });
      }
      setSearchText("");
    } catch (error) {
      setSearchMessage({ tone: "error", text: error instanceof Error ? error.message : "The search failed." });
    } finally {
      setSearching(false);
    }
  };

  const addHighlightSearch = () => {
    const term = searchText.trim();
    if (term.length < 2) {
      setSearchMessage({ tone: "warning", text: "Type at least two characters." });
      return;
    }
    if (!searches.some((entry) => entry.text.toLowerCase() === term.toLowerCase())) {
      setSearches([...searches, { text: term, color: style.markColor, type: "highlight" }]);
    }
    setSearchText("");
    setSearchMessage(null);
  };

  // ------------------------------------------------------------------ render

  if (pdf?.status === "failed") {
    return (
      <Alert tone="error" title="This PDF cannot be previewed">
        The file may be damaged. Try the Repair PDF tool first, then come back.
      </Alert>
    );
  }
  if (!document) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-2xl bg-white py-24 text-slate-500 shadow-card">
        <Spinner /> {pdf?.status === "locked" ? "Waiting for the password…" : "Opening the document…"}
      </div>
    );
  }

  const onPage = elements.filter((element) => element.page === pageNumber);
  const toolbarButton = (active: boolean) => clsx("flex h-10 min-w-10 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-sm font-medium transition", active ? "bg-brand-600 text-white shadow-sm" : "text-slate-700 hover:bg-slate-100");
  const handleClass = "absolute z-20 size-3.5 rounded-full border-2 border-white bg-brand-600 shadow touch-none";
  const swatch = (color: string, active: boolean, onPick: () => void) => (
    <button key={color} type="button" aria-label={`Colour ${color}`} onClick={onPick} className={clsx("size-6 shrink-0 rounded-full border border-slate-300 ring-offset-1 transition", active && "ring-2 ring-brand-600")} style={{ backgroundColor: color }} />
  );

  return (
    <div>
      {/* Stays in view while the page scrolls, unless the screen is too low for that (a phone held sideways). */}
      <div className="z-20 rounded-xl bg-white shadow-card ring-1 ring-slate-200 [@media(min-height:640px)]:sticky [@media(min-height:640px)]:top-16">
        {/* The buttons wrap onto further rows when they do not fit, so that none of them is ever hidden. */}
        <div className="flex flex-wrap items-center gap-1 px-2 py-1.5" role="toolbar" aria-label="Editing tools">
          {config.tools.map((name) => {
            const meta = TOOLS[name];
            return (
              <button key={name} type="button" title={meta.label} aria-label={meta.label} aria-pressed={activeTool === name} disabled={busy} className={toolbarButton(activeTool === name)} onClick={() => chooseTool(name)} data-testid={`tool-${name}`}>
                <meta.icon className="size-4.5" aria-hidden />
                {/* Names next to the icons only where few tools leave room for them. */}
                {config.tools.length <= 5 ? <span className="hidden xl:inline">{meta.label}</span> : null}
              </button>
            );
          })}
          <span className="mx-1 h-6 w-px shrink-0 bg-slate-200" />
          <button type="button" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={busy || history.past.length === 0} className={clsx(toolbarButton(false), "disabled:opacity-30")} onClick={undo}>
            <Undo2 className="size-4.5" />
          </button>
          <button type="button" title="Redo (Ctrl+Y)" aria-label="Redo" disabled={busy || history.future.length === 0} className={clsx(toolbarButton(false), "disabled:opacity-30")} onClick={redo}>
            <Redo2 className="size-4.5" />
          </button>
          <button type="button" title="Delete selected (Del)" aria-label="Delete selected" disabled={busy || !selected} className={clsx(toolbarButton(false), "disabled:opacity-30")} onClick={() => selected && removeElement(selected.id)}>
            <Trash2 className="size-4.5" />
          </button>
          <span className="ml-auto flex shrink-0 items-center gap-0.5 pl-2">
            <button type="button" aria-label="Previous page" disabled={pageNumber <= 1} className={clsx(toolbarButton(false), "disabled:opacity-30")} onClick={() => setPageNumber(pageNumber - 1)}>
              <ChevronLeft className="size-4.5" />
            </button>
            <DraftNumberInput
              label="Page number"
              value={pageNumber}
              min={1}
              max={pageCount}
              className="input w-14 px-1 py-1 text-center"
              onChange={(value) => {
                setPageNumber(value);
                setSelectedId(null);
              }}
            />
            <span className="whitespace-nowrap px-1 text-sm text-slate-600">/ {pageCount}</span>
            <button type="button" aria-label="Next page" disabled={pageNumber >= pageCount} className={clsx(toolbarButton(false), "disabled:opacity-30")} onClick={() => setPageNumber(pageNumber + 1)}>
              <ChevronRight className="size-4.5" />
            </button>
            <span className="mx-1 h-6 w-px bg-slate-200" />
            <button type="button" aria-label="Zoom out" disabled={zoom <= ZOOM_STEPS[0]} className={clsx(toolbarButton(false), "disabled:opacity-30")} onClick={() => setZoom(ZOOM_STEPS[Math.max(0, ZOOM_STEPS.findIndex((step) => step >= zoom) - 1)])}>
              <ZoomOut className="size-4.5" />
            </button>
            <button type="button" className="w-12 rounded-lg py-1 text-center text-xs tabular-nums text-slate-700 hover:bg-slate-100" title="Fit width" onClick={() => setZoom(1)}>
              {Math.round(zoom * 100)}%
            </button>
            <button type="button" aria-label="Zoom in" disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} className={clsx(toolbarButton(false), "disabled:opacity-30")} onClick={() => setZoom(ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, ZOOM_STEPS.findIndex((step) => step > zoom))] ?? zoom)}>
              <ZoomIn className="size-4.5" />
            </button>
          </span>
        </div>

        <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-200 px-3 py-2 text-sm">
          {styleTarget === "text" ? (
            <>
              <span className="flex items-center gap-1.5">{TEXT_COLORS.map((color) => swatch(color, (selected?.color ?? style.textColor) === color, () => applyStyle({ textColor: color })))}</span>
              <label className="flex items-center gap-1.5 text-slate-600">
                Size
                <DraftNumberInput label="Font size" value={selected?.fontSize ?? style.fontSize} min={4} max={200} className="input w-16 px-2 py-1" onChange={(size) => applyStyle({ fontSize: size })} />
              </label>
              <select aria-label="Font" className="input w-auto py-1" value={selected?.fontFamily ?? style.fontFamily} onChange={(event) => applyStyle({ fontFamily: event.target.value as Style["fontFamily"] })}>
                <option value="sans">Sans serif</option>
                <option value="serif">Serif</option>
                <option value="mono">Monospace</option>
              </select>
              <button type="button" aria-pressed={selected?.bold ?? style.bold} className={clsx("size-8 rounded-lg font-bold", (selected?.bold ?? style.bold) ? "bg-slate-900 text-white" : "hover:bg-slate-100")} onClick={() => applyStyle({ bold: !(selected?.bold ?? style.bold) })}>
                B
              </button>
              <button type="button" aria-pressed={selected?.italic ?? style.italic} className={clsx("size-8 rounded-lg font-serif italic", (selected?.italic ?? style.italic) ? "bg-slate-900 text-white" : "hover:bg-slate-100")} onClick={() => applyStyle({ italic: !(selected?.italic ?? style.italic) })}>
                I
              </button>
            </>
          ) : styleTarget === "rect" || styleTarget === "ellipse" || styleTarget === "line" || styleTarget === "arrow" ? (
            <>
              <span className="flex items-center gap-1.5">
                <span className="text-slate-600">Line</span>
                {TEXT_COLORS.slice(0, 6).map((color) => swatch(color, (selected?.stroke ?? style.strokeColor) === color, () => applyStyle({ strokeColor: color })))}
              </span>
              <label className="flex items-center gap-2 text-slate-600">
                Width
                <input type="range" min={0.5} max={12} step={0.5} value={selected?.strokeWidth ?? style.strokeWidth} className="w-24 accent-brand-600" onChange={(event) => applyStyle({ strokeWidth: Number(event.target.value) })} />
              </label>
              {styleTarget === "rect" || styleTarget === "ellipse" ? (
                <span className="flex items-center gap-1.5">
                  <span className="text-slate-600">Fill</span>
                  <button type="button" onClick={() => applyStyle({ fillColor: null })} className={clsx("rounded-md border px-2 py-0.5 text-xs", (selected ? selected.fill : style.fillColor) ? "border-slate-300" : "border-brand-600 bg-brand-50 text-brand-800")}>
                    None
                  </button>
                  {["#fef08a", "#bbf7d0", "#bfdbfe", "#fecaca", "#ffffff"].map((color) => swatch(color, (selected ? selected.fill : style.fillColor) === color, () => applyStyle({ fillColor: color })))}
                </span>
              ) : null}
            </>
          ) : styleTarget === "ink" ? (
            <>
              <span className="flex items-center gap-1.5">{TEXT_COLORS.slice(0, 6).map((color) => swatch(color, (selected?.color ?? style.inkColor) === color, () => applyStyle({ inkColor: color })))}</span>
              <label className="flex items-center gap-2 text-slate-600">
                Width
                <input type="range" min={0.5} max={12} step={0.5} value={selected?.strokeWidth ?? style.inkWidth} className="w-24 accent-brand-600" onChange={(event) => applyStyle({ inkWidth: Number(event.target.value) })} />
              </label>
            </>
          ) : styleTarget === "highlight" ? (
            <span className="flex items-center gap-1.5">{MARK_COLORS.map((color) => swatch(color, (selected?.color ?? style.markColor) === color, () => applyStyle({ markColor: color })))}</span>
          ) : null}
          <p className="min-w-0 basis-full text-slate-500 sm:flex-1 sm:basis-0">{selected ? "Drag to move. Press Delete to remove." : TOOLS[activeTool].hint}</p>
        </div>
      </div>

      {config.search ? (
        <div className="mt-3 rounded-xl bg-white p-3 shadow-card ring-1 ring-slate-200">
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (config.search === "redact") {
                void runRedactSearch();
              } else {
                addHighlightSearch();
              }
            }}
          >
            <label className="relative min-w-48 flex-1">
              <span className="sr-only">Search text</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
              <input type="search" className="input pl-9" placeholder={config.search === "redact" ? "Find text to redact, e.g. a name" : "Highlight every occurrence of a phrase"} value={searchText} maxLength={200} onChange={(event) => setSearchText(event.target.value)} data-testid="editor-search" />
            </label>
            <Button type="submit" variant="secondary" loading={searching} disabled={busy}>
              {config.search === "redact" ? "Find and mark" : "Add phrase"}
            </Button>
          </form>
          {config.search === "redact" ? (
            <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5">
              {REDACTION_PATTERNS.map((name) => (
                <label key={name} className="flex items-center gap-1.5 text-sm text-slate-700">
                  <input type="checkbox" className="size-4 accent-brand-600" checked={patterns.includes(name)} onChange={(event) => setPatterns(event.target.checked ? [...patterns, name] : patterns.filter((entry) => entry !== name))} />
                  {PATTERN_LABELS[name]}
                </label>
              ))}
            </div>
          ) : null}
          {searches.length ? (
            <ul className="mt-2.5 flex flex-wrap gap-1.5">
              {searches.map((entry) => (
                <li key={entry.text} className="flex items-center gap-1.5 rounded-full border border-slate-300 py-0.5 pl-1.5 pr-1 text-sm">
                  <span className="size-3 rounded-full" style={{ backgroundColor: entry.color }} />
                  {entry.text}
                  <button type="button" aria-label={`Remove ${entry.text}`} className="rounded-full p-0.5 text-slate-500 hover:bg-slate-100" onClick={() => setSearches(searches.filter((item) => item.text !== entry.text))}>
                    <X className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {searchMessage ? (
            <Alert tone={searchMessage.tone} className="mt-2.5" onClose={() => setSearchMessage(null)}>
              {searchMessage.text}
            </Alert>
          ) : null}
        </div>
      ) : searchMessage ? (
        <Alert tone={searchMessage.tone} className="mt-3" onClose={() => setSearchMessage(null)}>
          {searchMessage.text}
        </Alert>
      ) : null}
      {images.notice ? (
        <Alert tone="error" className="mt-3" onClose={images.clearNotice}>
          {images.notice}
        </Alert>
      ) : null}

      <div ref={frame} className="mt-3 overflow-auto rounded-2xl bg-slate-200/70 p-3">
        <div className="relative mx-auto w-fit bg-white page-shadow" style={view ? { width: view.width, height: view.height } : undefined}>
          <canvas ref={canvas} className="block" />
          {view ? (
            <div
              ref={overlay}
              data-testid="editor-overlay"
              data-count={elements.length}
              className={clsx("absolute inset-0 touch-none select-none", activeTool === "select" ? "cursor-default" : activeTool === "text" || activeTool === "date" ? "cursor-text" : "cursor-crosshair")}
              onPointerDown={onOverlayPointerDown}
              onClick={onOverlayClick}
              onPointerMove={onOverlayPointerMove}
              onPointerUp={onOverlayPointerUp}
              onPointerCancel={onOverlayPointerUp}
            >
              <svg viewBox={`0 0 ${pageWidthPt} ${pageHeightPt}`} className="pointer-events-none absolute inset-0 size-full" preserveAspectRatio="none">
                <defs>
                  {onPage
                    .filter((element) => element.type === "arrow")
                    .map((element) => (
                      <marker key={element.id} id={`arrow-${element.id}`} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="4.5" markerHeight="4.5" orient="auto-start-reverse">
                        <path d="M0 0 10 5 0 10z" fill={element.stroke} />
                      </marker>
                    ))}
                </defs>
                {onPage.map((element) => {
                  const interactive = activeTool === "select" && !busy;
                  if (element.type === "line" || element.type === "arrow") {
                    const points = { x1: (element.x1 ?? 0) * pageWidthPt, y1: (element.y1 ?? 0) * pageHeightPt, x2: (element.x2 ?? 0) * pageWidthPt, y2: (element.y2 ?? 0) * pageHeightPt };
                    return (
                      <g key={element.id}>
                        <line {...points} stroke={element.stroke} strokeWidth={element.strokeWidth} strokeLinecap="round" markerEnd={element.type === "arrow" ? `url(#arrow-${element.id})` : undefined} />
                        <line {...points} stroke="transparent" strokeWidth={Math.max(element.strokeWidth ?? 2, 14 / scale)} style={{ pointerEvents: interactive ? "stroke" : "none", cursor: "move" }} onPointerDown={(event) => startMove(event, element)} />
                      </g>
                    );
                  }
                  if (element.type === "ink") {
                    return (
                      <g key={element.id}>
                        {(element.strokes ?? []).map((stroke, index) => {
                          const path = stroke.map(([px, py], position) => `${position ? "L" : "M"}${(px * pageWidthPt).toFixed(2)} ${(py * pageHeightPt).toFixed(2)}`).join(" ") + (stroke.length === 1 ? " l0.01 0" : "");
                          return (
                            <g key={index}>
                              <path d={path} fill="none" stroke={element.color} strokeWidth={element.strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
                              <path d={path} fill="none" stroke="transparent" strokeWidth={Math.max(element.strokeWidth ?? 2, 14 / scale)} style={{ pointerEvents: interactive ? "stroke" : "none", cursor: "move" }} onPointerDown={(event) => startMove(event, element)} />
                            </g>
                          );
                        })}
                      </g>
                    );
                  }
                  return null;
                })}
              </svg>

              {onPage.map((element) => {
                const isSelected = element.id === selectedId;
                const isEditing = element.id === editingId;
                const interactive = activeTool === "select" && !busy;
                const box = { left: `${(element.x ?? 0) * 100}%`, top: `${(element.y ?? 0) * 100}%`, width: `${(element.w ?? 0) * 100}%`, height: `${(element.h ?? 0) * 100}%` };
                const common = { onPointerDown: (event: ReactPointerEvent) => startMove(event, element), style: { pointerEvents: interactive || isEditing ? ("auto" as const) : ("none" as const) } };
                const ring = isSelected ? "outline outline-2 outline-offset-2 outline-brand-600" : interactive ? "hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-brand-400" : "";
                const resizeHandle = isSelected && interactive ? <span className={clsx(handleClass, "-bottom-2 -right-2 cursor-nwse-resize")} onPointerDown={(event) => startResize(event, element, "se")} /> : null;

                if (element.type === "text") {
                  const fontSize = (element.fontSize ?? 14) * scale;
                  const textStyle = { fontSize, lineHeight: 1.2, fontFamily: FONT_CSS[element.fontFamily ?? "sans"], fontWeight: element.bold ? 700 : 400, fontStyle: element.italic ? "italic" : "normal", color: element.color };
                  return (
                    <div key={element.id} className={clsx("absolute whitespace-pre", ring, interactive && !isEditing && "cursor-move")} {...common} style={{ ...common.style, left: box.left, top: box.top, ...textStyle }} onDoubleClick={() => interactive && setEditingId(element.id)}>
                      {isEditing ? (
                        <span className="inline-grid">
                          <span className="invisible col-start-1 row-start-1 whitespace-pre">{`${element.text ?? ""} `}</span>
                          <textarea
                            autoFocus
                            aria-label="Text"
                            data-testid="text-editor"
                            className="col-start-1 row-start-1 min-w-[3ch] resize-none overflow-hidden whitespace-pre bg-brand-50/70 p-0 outline outline-2 outline-offset-2 outline-brand-600"
                            style={{ font: "inherit", color: "inherit", lineHeight: "inherit" }}
                            value={element.text ?? ""}
                            maxLength={5000}
                            onChange={(event) => update(element.id, { text: event.target.value })}
                            onBlur={() => finishEditing(element)}
                            onPointerDown={(event) => event.stopPropagation()}
                            onKeyDown={(event) => {
                              if (event.key === "Escape") {
                                event.currentTarget.blur();
                              }
                            }}
                          />
                        </span>
                      ) : (
                        element.text || " "
                      )}
                    </div>
                  );
                }
                if (element.type === "image") {
                  return (
                    <div key={element.id} className={clsx("absolute", ring, interactive && "cursor-move")} {...common} style={{ ...common.style, ...box }}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- local object or data URL */}
                      <img src={element.previewUrl} alt="" draggable={false} className="size-full" />
                      {resizeHandle}
                    </div>
                  );
                }
                if (element.type === "note") {
                  return (
                    <div key={element.id} className="absolute" style={{ left: box.left, top: box.top, pointerEvents: interactive || isEditing ? "auto" : "none" }}>
                      <button type="button" aria-label="Sticky note" className={clsx("flex size-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-md text-white shadow", isSelected && "ring-2 ring-brand-600 ring-offset-1", interactive && "cursor-move")} style={{ backgroundColor: element.color }} onPointerDown={(event) => startMove(event, element)} onDoubleClick={() => setEditingId(element.id)}>
                        <StickyNote className="size-4" />
                      </button>
                      {isEditing || isSelected ? (
                        <textarea
                          autoFocus={isEditing}
                          aria-label="Note text"
                          placeholder="Type your note"
                          className="absolute left-4 top-4 z-30 h-24 w-52 resize-none rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm text-slate-900 shadow-lift outline-none"
                          value={element.text ?? ""}
                          maxLength={5000}
                          onPointerDown={(event) => event.stopPropagation()}
                          onChange={(event) => update(element.id, { text: event.target.value })}
                          onBlur={() => finishEditing(element)}
                        />
                      ) : null}
                    </div>
                  );
                }
                if (element.type === "line" || element.type === "arrow") {
                  if (!isSelected || !interactive) {
                    return null;
                  }
                  return (
                    <span key={element.id}>
                      <span className={clsx(handleClass, "-translate-x-1/2 -translate-y-1/2 cursor-move")} style={{ left: `${(element.x1 ?? 0) * 100}%`, top: `${(element.y1 ?? 0) * 100}%` }} onPointerDown={(event) => startResize(event, element, "p1")} />
                      <span className={clsx(handleClass, "-translate-x-1/2 -translate-y-1/2 cursor-move")} style={{ left: `${(element.x2 ?? 0) * 100}%`, top: `${(element.y2 ?? 0) * 100}%` }} onPointerDown={(event) => startResize(event, element, "p2")} />
                    </span>
                  );
                }
                if (element.type === "ink") {
                  return null;
                }

                // Box-shaped elements.
                const strokeWidth = (element.strokeWidth ?? 2) * scale;
                let inner: CSSProperties = {};
                let content: ReactNode = null;
                if (element.type === "rect" || element.type === "ellipse") {
                  inner = { border: `${strokeWidth}px solid ${element.stroke}`, backgroundColor: element.fill ?? "transparent", borderRadius: element.type === "ellipse" ? "50%" : 0 };
                } else if (element.type === "highlight") {
                  inner = { backgroundColor: element.color, opacity: 0.45, mixBlendMode: "multiply" };
                } else if (element.type === "underline") {
                  inner = { borderBottom: `${Math.max(1.5, 1.2 * scale)}px solid ${element.color}` };
                } else if (element.type === "strikeout") {
                  inner = { background: `linear-gradient(${element.color}, ${element.color}) center / 100% ${Math.max(1.5, 1.2 * scale)}px no-repeat` };
                } else if (element.type === "erase") {
                  inner = { backgroundColor: "#ffffff", outline: "1px dashed #94a3b8" };
                } else if (element.type === "redact") {
                  inner = { backgroundColor: redactColor === "#ffffff" ? "rgba(255,255,255,0.8)" : "rgba(15,23,42,0.72)", outline: "1.5px solid #dc2626" };
                } else if (element.type === "comment") {
                  inner = { backgroundColor: "#fef9c3", border: "1px solid #facc15", fontSize: (element.fontSize ?? 11) * scale, lineHeight: 1.25, padding: 2 * scale, overflow: "hidden" };
                  content = isEditing ? (
                    <textarea
                      autoFocus
                      aria-label="Comment text"
                      placeholder="Type your comment"
                      className="size-full resize-none bg-transparent outline-none"
                      style={{ font: "inherit" }}
                      value={element.text ?? ""}
                      maxLength={5000}
                      onPointerDown={(event) => event.stopPropagation()}
                      onChange={(event) => update(element.id, { text: event.target.value })}
                      onBlur={() => setEditingId(null)}
                    />
                  ) : (
                    <span className="whitespace-pre-wrap text-slate-900">{element.text || "Double-click to type"}</span>
                  );
                }
                return (
                  <div key={element.id} className={clsx("absolute", ring, interactive && !isEditing && "cursor-move")} {...common} style={{ ...common.style, ...box }} onDoubleClick={() => element.type === "comment" && interactive && setEditingId(element.id)}>
                    <div className="size-full" style={inner}>
                      {content}
                    </div>
                    {resizeHandle}
                  </div>
                );
              })}
            </div>
          ) : null}
          {rendering ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-white/40">
              <Spinner className="size-7 text-brand-600" />
            </div>
          ) : null}
        </div>
      </div>

      {elements.length ? (
        <details className="mt-3 rounded-xl bg-white shadow-card ring-1 ring-slate-200" open={elements.length <= 8}>
          <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-2.5 text-sm font-semibold text-slate-900 [&::-webkit-details-marker]:hidden">
            <span>
              {elements.length} element{elements.length === 1 ? "" : "s"} in this document
            </span>
            <button
              type="button"
              className="rounded-lg px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
              onClick={(event) => {
                event.preventDefault();
                commit([]);
                setSelectedId(null);
              }}
            >
              Remove all
            </button>
          </summary>
          <ul className="max-h-56 divide-y divide-slate-100 overflow-auto border-t border-slate-200">
            {elements.map((element) => (
              <li key={element.id} className={clsx("flex items-center gap-2 px-4 py-1.5 text-sm", element.id === selectedId && "bg-brand-50")}>
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  onClick={() => {
                    setPageNumber(element.page);
                    setSelectedId(element.id);
                    setActiveTool("select");
                  }}
                >
                  <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-xs tabular-nums text-slate-600">p. {element.page}</span>
                  <span className="truncate text-slate-800">{describe(element)}</span>
                </button>
                <button type="button" aria-label="Remove element" className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-red-600" onClick={() => removeElement(element.id)}>
                  <X className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <input
        ref={imageInput}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
        className="hidden"
        data-testid="editor-image-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) {
            onImageChosen(file);
          }
          event.target.value = "";
        }}
      />
      {signatureOpen ? <SignatureModal onDone={onSignature} onCancel={() => setSignatureOpen(false)} /> : null}
    </div>
  );
}
