"use client";

/** Create a signature by drawing, typing or choosing a picture of it. The result is a picture kept in the browser. */
import clsx from "clsx";
import { Eraser, ImagePlus } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { Alert, Button, Modal } from "../ui";

export interface SignatureResult {
  dataUrl: string;
  /** Height divided by width. */
  aspect: number;
}

const INK_COLORS = ["#111827", "#1d4ed8", "#b91c1c"];
const SCRIPT_FONTS = [
  { label: "Flowing", css: '"Segoe Script", "Brush Script MT", "Apple Chancery", cursive' },
  { label: "Classic", css: '"Lucida Handwriting", "Snell Roundhand", "URW Chancery L", cursive' },
  { label: "Simple", css: '"Bradley Hand", "Comic Sans MS", "Segoe Print", cursive' },
];

/** Crop a canvas to its non-transparent pixels and return it as a PNG data URL. */
function trimmedPng(source: HTMLCanvasElement): SignatureResult | null {
  const context = source.getContext("2d");
  if (!context) {
    return null;
  }
  const { width, height } = source;
  const pixels = context.getImageData(0, 0, width, height).data;
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (pixels[(y * width + x) * 4 + 3] > 8) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
  }
  if (right < left || bottom < top) {
    return null;
  }
  const padding = 6;
  left = Math.max(0, left - padding);
  top = Math.max(0, top - padding);
  right = Math.min(width - 1, right + padding);
  bottom = Math.min(height - 1, bottom + padding);
  const target = document.createElement("canvas");
  target.width = right - left + 1;
  target.height = bottom - top + 1;
  target.getContext("2d")?.drawImage(source, left, top, target.width, target.height, 0, 0, target.width, target.height);
  return { dataUrl: target.toDataURL("image/png"), aspect: target.height / target.width };
}

export function SignatureModal({ onDone, onCancel }: { onDone: (signature: SignatureResult) => void; onCancel: () => void }) {
  const [tab, setTab] = useState<"draw" | "type" | "picture">("draw");
  const [color, setColor] = useState(INK_COLORS[0]);
  const [typed, setTyped] = useState("");
  const [font, setFont] = useState(0);
  const [chosenPicture, setChosenPicture] = useState<SignatureResult | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [hasInk, setHasInk] = useState(false);
  const pad = useRef<HTMLCanvasElement>(null);
  const drawing = useRef<{ x: number; y: number } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const canvas = pad.current;
    if (!canvas || tab !== "draw") {
      return;
    }
    // Match the canvas resolution to its displayed size for crisp lines.
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(canvas.clientWidth * ratio);
    canvas.height = Math.round(canvas.clientHeight * ratio);
    setHasInk(false);
  }, [tab]);

  const position = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    const bounds = canvas.getBoundingClientRect();
    return { x: ((event.clientX - bounds.left) / bounds.width) * canvas.width, y: ((event.clientY - bounds.top) / bounds.height) * canvas.height };
  };

  const strokeTo = (canvas: HTMLCanvasElement, from: { x: number; y: number }, to: { x: number; y: number }) => {
    const context = canvas.getContext("2d");
    if (!context) {
      return;
    }
    context.strokeStyle = color;
    context.lineWidth = Math.max(2, canvas.width / 220);
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.stroke();
  };

  const clearPad = () => {
    const canvas = pad.current;
    canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    setHasInk(false);
  };

  const typedSignature = (): SignatureResult | null => {
    const text = typed.trim();
    if (!text) {
      return null;
    }
    const canvas = document.createElement("canvas");
    canvas.width = 1400;
    canvas.height = 360;
    const context = canvas.getContext("2d");
    if (!context) {
      return null;
    }
    let size = 190;
    do {
      context.font = `${size}px ${SCRIPT_FONTS[font].css}`;
      size -= 8;
    } while (context.measureText(text).width > canvas.width - 60 && size > 40);
    context.fillStyle = color;
    context.textBaseline = "middle";
    context.fillText(text, 30, canvas.height / 2);
    return trimmedPng(canvas);
  };

  const readPicture = (file: File) => {
    setProblem(null);
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      setProblem("Choose a PNG, JPG, WebP or GIF image.");
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      setProblem("The image is larger than 3 MB. Use a smaller picture of your signature.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const image = new Image();
      image.onload = () => setChosenPicture({ dataUrl: String(reader.result), aspect: image.naturalHeight / image.naturalWidth });
      image.onerror = () => setProblem("That image could not be read.");
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const finish = () => {
    const result = tab === "draw" ? (pad.current ? trimmedPng(pad.current) : null) : tab === "type" ? typedSignature() : chosenPicture;
    if (!result) {
      setProblem(tab === "draw" ? "Draw your signature in the box first." : tab === "type" ? "Type your name first." : "Choose an image first.");
      return;
    }
    onDone(result);
  };

  const tabClass = (active: boolean) => clsx("flex-1 rounded-lg px-3 py-2 text-sm font-semibold transition", active ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900");
  const canFinish = tab === "draw" ? hasInk : tab === "type" ? typed.trim().length > 0 : chosenPicture !== null;

  return (
    <Modal
      open
      onClose={onCancel}
      title="Create your signature"
      footer={
        <>
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          <Button onClick={finish} disabled={!canFinish} data-testid="signature-apply">
            Use this signature
          </Button>
        </>
      }
    >
      <div className="flex gap-1 rounded-xl bg-slate-100 p-1" role="tablist">
        {(["draw", "type", "picture"] as const).map((name) => (
          <button key={name} type="button" role="tab" aria-selected={tab === name} className={tabClass(tab === name)} onClick={() => { setTab(name); setProblem(null); }}>
            {name === "draw" ? "Draw" : name === "type" ? "Type" : "Picture"}
          </button>
        ))}
      </div>

      {tab !== "picture" ? (
        <div className="mt-4 flex items-center gap-2">
          <span className="text-sm text-slate-600">Ink</span>
          {INK_COLORS.map((ink) => (
            <button key={ink} type="button" aria-label={`Ink colour ${ink}`} onClick={() => setColor(ink)} className={clsx("size-6 rounded-full ring-offset-2 transition", color === ink && "ring-2 ring-brand-600")} style={{ backgroundColor: ink }} />
          ))}
        </div>
      ) : null}

      {tab === "draw" ? (
        <div className="mt-3">
          <canvas
            ref={pad}
            data-testid="signature-pad"
            className="h-44 w-full touch-none rounded-xl border-2 border-dashed border-slate-300 bg-white"
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              drawing.current = position(event);
              strokeTo(event.currentTarget, drawing.current, { x: drawing.current.x + 0.1, y: drawing.current.y + 0.1 });
              setHasInk(true);
            }}
            onPointerMove={(event) => {
              if (drawing.current) {
                const next = position(event);
                strokeTo(event.currentTarget, drawing.current, next);
                drawing.current = next;
              }
            }}
            onPointerUp={() => {
              drawing.current = null;
            }}
            onPointerCancel={() => {
              drawing.current = null;
            }}
          />
          <div className="mt-2 flex items-center justify-between">
            <p className="text-xs text-slate-500">Sign with your mouse, finger or pen.</p>
            <button type="button" onClick={clearPad} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-semibold text-slate-700 hover:bg-slate-100">
              <Eraser className="size-4" /> Clear
            </button>
          </div>
        </div>
      ) : null}

      {tab === "type" ? (
        <div className="mt-3 space-y-3">
          <input type="text" className="input" placeholder="Your name" value={typed} maxLength={60} autoFocus onChange={(event) => setTyped(event.target.value)} />
          <div className="grid gap-2">
            {SCRIPT_FONTS.map((option, index) => (
              <button key={option.label} type="button" onClick={() => setFont(index)} className={clsx("flex items-center justify-between rounded-xl border px-4 py-2 text-left transition", font === index ? "border-brand-600 bg-brand-50 ring-1 ring-brand-600" : "border-slate-300 hover:border-slate-400")}>
                <span className="truncate text-3xl" style={{ fontFamily: option.css, color }}>
                  {typed.trim() || "Your name"}
                </span>
                <span className="ml-3 shrink-0 text-xs text-slate-500">{option.label}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {tab === "picture" ? (
        <div className="mt-4">
          <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) { readPicture(file); } event.target.value = ""; }} />
          {chosenPicture ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-slate-300 bg-[repeating-conic-gradient(#f1f5f9_0_25%,#fff_0_50%)] bg-[length:16px_16px] p-4">
              {/* eslint-disable-next-line @next/next/no-img-element -- a local data URL */}
              <img src={chosenPicture.dataUrl} alt="Your signature" className="max-h-36 max-w-full" />
              <button type="button" onClick={() => fileInput.current?.click()} className="text-sm font-semibold text-brand-700 hover:underline">
                Choose another image
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => fileInput.current?.click()} className="flex w-full flex-col items-center gap-2 rounded-xl border border-dashed border-slate-300 px-4 py-10 text-slate-600 transition-colors hover:border-slate-400 hover:bg-slate-50">
              <ImagePlus className="size-6" />
              <span className="text-sm font-semibold">Choose a picture of your signature</span>
              <span className="text-xs text-slate-500">A PNG with a transparent background works best.</span>
            </button>
          )}
        </div>
      ) : null}

      {problem ? (
        <Alert tone="error" className="mt-3">
          {problem}
        </Alert>
      ) : null}
    </Modal>
  );
}
