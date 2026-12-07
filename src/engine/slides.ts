/**
 * PDF to PowerPoint: one slide for every page, each a picture of its page.
 *
 * The module that draws pages makes the pictures, as it does for PDF to PNG and PDF to JPG, and
 * the worker puts them into a presentation: an archive of the pictures, one small description
 * for every slide, and the few parts every presentation has. Nothing of this is the engine's
 * own work beyond the drawing, and no program beside the worker does it; what it writes is
 * judged by programs that had no part in it (docs/19-phase-4b-verification.md).
 *
 * - Pages are drawn at 200 dots per inch, on white paper, as a reader shows them (turned pages
 *   upright).
 * - A page becomes a PNG file - every pixel as it was drawn, which is what text and line
 *   drawings want. Where that file would be large - more than `PNG_BYTES_PER_PIXEL` for every
 *   pixel, which only photographs and noisy scans reach - the page is drawn once more as a JPEG
 *   file, a fifth of the size or less. The large PNG file is let go as soon as it is written
 *   (`Keeps` in jobs.ts): a document full of photographs never holds more than one of them.
 * - The slides have the size of the first page. A page of another size is fitted into the
 *   slide and centred.
 *
 * The same pages give the same presentation, byte for byte: the archive carries no time of day
 * (`buildPackage`), and nothing in it is drawn by chance.
 */
import { knownFailure } from "./failures";
import type { Keeps } from "./jobs";
import { stemOf, uniqueName } from "./names";
import { EngineError, type JobFile, type JobMetrics, type JobOutput, type JobRequest, type JobResult } from "./protocol";
import { buildPackage, type PackagePart } from "./zip";

/** Runs a job of the engine: `runJob` of jobs.ts, handed in by it. */
export type RunsEngineJob = (job: JobRequest, progress: (fraction: number, message: string) => void, keeps?: Keeps) => Promise<JobResult>;

/** What a task of this tool needs from its surroundings besides the engine. */
export interface SlidesHost {
  progress(fraction: number, message: string): void;
  alive(): void;
  memoryBytes(): number;
  modules(): string[];
  loadLog(): { milliseconds: number; loaded: string[]; transferBytes: Array<number | null> };
}

export const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** Pages are drawn at this many dots per inch: sharp on a projector and in print, and a sheet of A4 is 1654 by 2339 pixels. */
export const SLIDE_DPI = 200;

/** The quality of a page that is stored as a JPEG file. */
export const SLIDE_JPEG_QUALITY = 88;

/**
 * A page stays a PNG file up to this many bytes for every pixel. Measured at 200 dots per inch
 * (docs/19-phase-4b-verification.md): pages of text take 0.013 to 0.03, tables and drawings up
 * to 0.07, a letter with one photograph 0.08 - and a page that is a photograph 0.4 and more,
 * where the same page as a JPEG file takes 0.07 to 0.1. Below the limit a sheet of A4 is at most
 * 0.8 MB, and keeps every pixel as it was drawn.
 */
export const PNG_BYTES_PER_PIXEL = 0.2;

const EMU_PER_INCH = 914_400;
/** A slide is between one inch and 56 inches wide and high: what PowerPoint accepts. */
const SLIDE_SIDE = { least: EMU_PER_INCH, most: 56 * EMU_PER_INCH };

/** A page as a slide shows it. */
export interface SlidePage {
  number: number;
  /** The size of its picture, in pixels, and the dots per inch it was drawn at. */
  width: number;
  height: number;
  dpi: number;
  picture: Blob;
  kind: "png" | "jpg";
}

// --------------------------------------------------------------------------- what a picture file says of itself

/** The dots per inch a PNG file states (its pHYs chunk, in pixels per metre), where it states them before its pixels. */
function pngDpi(head: Uint8Array): number | null {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  for (let at = 8; at + 12 <= head.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(head[at + 4], head[at + 5], head[at + 6], head[at + 7]);
    if (type === "IDAT" || type === "IEND") {
      return null;
    }
    if (type === "pHYs" && length === 9 && at + 8 + 9 <= head.length && head[at + 16] === 1) {
      const perMetre = view.getUint32(at + 8);
      return perMetre > 0 ? perMetre * 0.0254 : null;
    }
    at += 12 + length;
  }
  return null;
}

/** The dots per inch a JPEG file states (its JFIF segment), where it states them. */
function jpegDpi(head: Uint8Array): number | null {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  for (let at = 2; at + 4 <= head.length && head[at] === 0xff; ) {
    const marker = head[at + 1];
    const length = view.getUint16(at + 2);
    if (marker === 0xe0 && length >= 16 && at + 18 <= head.length && String.fromCharCode(head[at + 4], head[at + 5], head[at + 6], head[at + 7]) === "JFIF") {
      const unit = head[at + 11];
      const density = view.getUint16(at + 12);
      if (density === 0) {
        return null;
      }
      return unit === 1 ? density : unit === 2 ? density * 2.54 : null;
    }
    if (marker === 0xda) {
      return null;
    }
    at += 2 + length;
  }
  return null;
}

/**
 * The resolution a picture of a page was drawn at. The engine draws a very large page with
 * fewer dots per inch than it was asked for, and writes into the file what it used: that is
 * where the size of the page comes from. A file that does not say was drawn as asked.
 */
export async function pictureDpi(picture: Blob, kind: "png" | "jpg"): Promise<number> {
  const head = new Uint8Array(await picture.slice(0, 1024).arrayBuffer());
  const stated = kind === "png" ? pngDpi(head) : jpegDpi(head);
  // A PNG file counts its dots by the metre, in whole numbers: 200 to the inch come back as 199.9996.
  return stated === null || stated < 1 || Math.abs(stated - SLIDE_DPI) < 0.01 ? SLIDE_DPI : stated;
}

/** Width and height of a PNG file, from its first chunk. */
async function pngSize(file: Blob): Promise<{ width: number; height: number } | null> {
  const head = new Uint8Array(await file.slice(0, 24).arrayBuffer());
  if (head.length < 24 || head[0] !== 0x89 || head[1] !== 0x50 || head[12] !== 0x49 || head[13] !== 0x48) {
    return null;
  }
  const view = new DataView(head.buffer);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

// --------------------------------------------------------------------------- the parts of a presentation

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = {
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  p: "http://schemas.openxmlformats.org/presentationml/2006/main",
  relations: "http://schemas.openxmlformats.org/package/2006/relationships",
  types: "http://schemas.openxmlformats.org/package/2006/content-types",
};
const NAMESPACES = `xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"`;
const KIND = "application/vnd.openxmlformats-officedocument.presentationml";

/** Text as it may stand in XML, in an attribute or between tags. */
function escaped(text: string): string {
  let result = "";
  for (const letter of text) {
    const code = letter.codePointAt(0) ?? 0;
    if (letter === "&") {
      result += "&amp;";
    } else if (letter === "<") {
      result += "&lt;";
    } else if (letter === ">") {
      result += "&gt;";
    } else if (letter === '"') {
      result += "&quot;";
    } else if (code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code !== 0xfffe && code !== 0xffff && !(code >= 0xd800 && code <= 0xdfff))) {
      result += letter;
    } else {
      result += " ";
    }
  }
  return result;
}

const relations = (entries: Array<[kind: string, target: string]>): string =>
  `${XML}<Relationships xmlns="${NS.relations}">${entries.map(([kind, target], index) => `<Relationship Id="rId${index + 1}" Type="${kind.startsWith("http") ? kind : `${NS.r}/${kind}`}" Target="${target}"/>`).join("")}</Relationships>`;

/** The frame every slide, layout and master has: a group that holds its shapes. */
const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

/** The one master: white paper and nothing on it. */
const MASTER =
  `${XML}<p:sldMaster ${NAMESPACES}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}</p:spTree></p:cSld>` +
  '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
  '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>';

/** The one layout: an empty slide. */
const LAYOUT = `${XML}<p:sldLayout ${NAMESPACES} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
const line = (width: number): string => `<a:ln w="${width}" cap="flat" cmpd="sng" algn="ctr">${solid}<a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>`;
const face = (name: string): string => `<a:latin typeface="${name}"/><a:ea typeface=""/><a:cs typeface=""/>`;

/** Colours, fonts and line styles: every presentation has to name them, though a picture uses none. */
const THEME =
  `${XML}<a:theme xmlns:a="${NS.a}" name="Office Theme"><a:themeElements>` +
  '<a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>' +
  '<a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2>' +
  '<a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6>' +
  '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>' +
  `<a:fontScheme name="Office"><a:majorFont>${face("Calibri Light")}</a:majorFont><a:minorFont>${face("Calibri")}</a:minorFont></a:fontScheme>` +
  `<a:fmtScheme name="Office"><a:fillStyleLst>${solid}${solid}${solid}</a:fillStyleLst><a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst>` +
  "<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>" +
  `<a:bgFillStyleLst>${solid}${solid}${solid}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

/** The size of a page on paper, in the unit of presentations (914,400 to an inch). */
function paperSize(page: SlidePage): { width: number; height: number } {
  return { width: Math.round((page.width * EMU_PER_INCH) / page.dpi), height: Math.round((page.height * EMU_PER_INCH) / page.dpi) };
}

const within = (value: number): number => Math.min(SLIDE_SIDE.most, Math.max(SLIDE_SIDE.least, value));

/**
 * The size of the slides: that of the first page. A page that is larger or smaller than a slide
 * can be is made smaller or larger as a whole, so that the slide keeps its proportions - and
 * only a page so long and narrow that this is not enough loses them.
 */
export function slideSize(paper: { width: number; height: number }): { width: number; height: number } {
  let scale = Math.min(1, SLIDE_SIDE.most / Math.max(paper.width, paper.height));
  scale = Math.max(scale, SLIDE_SIDE.least / Math.min(paper.width, paper.height));
  return { width: within(Math.round(paper.width * scale)), height: within(Math.round(paper.height * scale)) };
}

/** Where the picture of a page stands on a slide: as large as fits, in the middle. */
export function placed(paper: { width: number; height: number }, slide: { width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const scale = Math.min(slide.width / paper.width, slide.height / paper.height);
  const width = Math.min(slide.width, Math.round(paper.width * scale));
  const height = Math.min(slide.height, Math.round(paper.height * scale));
  return { x: Math.floor((slide.width - width) / 2), y: Math.floor((slide.height - height) / 2), width, height };
}

/** A presentation of the pages of one PDF, as the parts of its archive. */
export function presentationParts(pages: SlidePage[], source: string): { parts: PackagePart[]; slide: { width: number; height: number }; fitted: number } {
  const encoder = new TextEncoder();
  const first = paperSize(pages[0]);
  const slide = slideSize(first);
  const parts: PackagePart[] = [];
  const text = (name: string, content: string): void => void parts.push({ name, data: encoder.encode(content) });
  let fitted = 0;

  // The list of what the archive holds comes first: programs look for it there.
  text(
    "[Content_Types].xml",
    `${XML}<Types xmlns="${NS.types}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      '<Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/>' +
      `<Override PartName="/ppt/presentation.xml" ContentType="${KIND}.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${KIND}.slideMaster+xml"/>` +
      `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${KIND}.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` +
      pages.map((_, index) => `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="${KIND}.slide+xml"/>`).join("") +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>',
  );
  text(
    "_rels/.rels",
    relations([
      ["officeDocument", "ppt/presentation.xml"],
      ["http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", "docProps/core.xml"],
      ["extended-properties", "docProps/app.xml"],
    ]),
  );
  text(
    "docProps/core.xml",
    `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escaped(stemOf(source))}</dc:title></cp:coreProperties>`,
  );
  text("docProps/app.xml", `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Slides>${pages.length}</Slides></Properties>`);
  text(
    "ppt/presentation.xml",
    `${XML}<p:presentation ${NAMESPACES}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
      `<p:sldIdLst>${pages.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 3}"/>`).join("")}</p:sldIdLst>` +
      `<p:sldSz cx="${slide.width}" cy="${slide.height}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
  );
  text("ppt/_rels/presentation.xml.rels", relations([["slideMaster", "slideMasters/slideMaster1.xml"], ["theme", "theme/theme1.xml"], ...pages.map((_, index): [string, string] => ["slide", `slides/slide${index + 1}.xml`])]));
  text("ppt/slideMasters/slideMaster1.xml", MASTER);
  text("ppt/slideMasters/_rels/slideMaster1.xml.rels", relations([["slideLayout", "../slideLayouts/slideLayout1.xml"], ["theme", "../theme/theme1.xml"]]));
  text("ppt/slideLayouts/slideLayout1.xml", LAYOUT);
  text("ppt/slideLayouts/_rels/slideLayout1.xml.rels", relations([["slideMaster", "../slideMasters/slideMaster1.xml"]]));
  text("ppt/theme/theme1.xml", THEME);

  for (const [index, page] of pages.entries()) {
    const paper = paperSize(page);
    const at = placed(paper, slide);
    // Of another size than the first page, by more than the half per cent that drawing in whole pixels can make.
    if (Math.abs(paper.width - first.width) > first.width / 200 || Math.abs(paper.height - first.height) > first.height / 200) {
      fitted += 1;
    }
    const label = escaped(`Page ${page.number} of ${source}`);
    text(
      `ppt/slides/slide${index + 1}.xml`,
      `${XML}<p:sld ${NAMESPACES}><p:cSld><p:spTree>${GROUP}<p:pic><p:nvPicPr><p:cNvPr id="2" name="Page ${page.number}" descr="${label}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
        `<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${at.x}" y="${at.y}"/><a:ext cx="${at.width}" cy="${at.height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>` +
        "</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>",
    );
    text(`ppt/slides/_rels/slide${index + 1}.xml.rels`, relations([["slideLayout", "../slideLayouts/slideLayout1.xml"], ["image", `../media/image${index + 1}.${page.kind}`]]));
  }
  // The pictures last, as they are: the archive is put together around them without copying them.
  for (const [index, page] of pages.entries()) {
    parts.push({ name: `ppt/media/image${index + 1}.${page.kind}`, data: page.picture });
  }
  return { parts, slide, fitted };
}

// --------------------------------------------------------------------------- the task

/** The pages of a list as the engine reads them: "3,7-9,12". */
export function pageList(numbers: number[]): string {
  const runs: string[] = [];
  for (let index = 0; index < numbers.length; index += 1) {
    let last = index;
    while (last + 1 < numbers.length && numbers[last + 1] === numbers[last] + 1) {
      last += 1;
    }
    runs.push(last > index ? `${numbers[index]}-${numbers[last]}` : String(numbers[index]));
    index = last;
  }
  return runs.join(",");
}

/** An answer of the engine about the one file it was given, as an answer about that file among those of the task. */
function about(thrown: unknown, file: JobFile, index: number): unknown {
  // What the engine says on purpose; anything else - it stopped - is passed on as it was thrown.
  const failure = knownFailure(thrown);
  if (!failure) {
    return thrown;
  }
  const detail = "index" in failure.detail ? { ...failure.detail, index } : failure.detail;
  if (failure.code === "LIMIT_EXCEEDED") {
    return new EngineError({ code: failure.code, message: `“${file.name}” has more than 2,000 pages. A presentation of that many slides is not made: split the PDF first.`, detail: { ...detail, file: file.name } });
  }
  if (failure.code === "TOO_LARGE_FOR_DEVICE" && typeof failure.detail.page === "number") {
    // The engine's own words end with advice about a choice this tool does not have.
    return new EngineError({ code: failure.code, message: `Page ${failure.detail.page} of “${file.name}” is too large to be drawn as a slide with the memory this device allows.`, detail });
  }
  return new EngineError({ code: failure.code, message: failure.message, detail });
}

export async function runSlidesJob(job: JobRequest, host: SlidesHost, run: RunsEngineJob): Promise<JobResult> {
  const started = performance.now();
  const count = job.files.length;
  if (count === 0) {
    throw new EngineError({ code: "INVALID_OPTIONS", message: "Add at least one PDF file.", detail: {} });
  }
  const outputs: JobOutput[] = [];
  const names: string[] = [];
  const notes: string[] = [];
  const say = (note: string): void => {
    // What the engine says of "the pictures" is said here of the slides they are on.
    const said = note.replace(/ from the pictures\.$/, " from the slides.");
    if (!notes.includes(said)) {
      notes.push(said);
    }
  };
  let slides = 0;
  let enginePeakBytes = 0;

  for (let index = 0; index < count; index += 1) {
    const file = job.files[index];
    // What the engine says while it draws is passed on, within the share of the task that step has - but not that it is done: it is not.
    const step = (from: number, to: number) => (fraction: number, message: string) => {
      if (fraction < 1) {
        host.progress((index + from + (to - from) * fraction) / count, message);
      }
    };
    const inner = (tool: "pdf-to-png" | "pdf-to-jpg", options: Record<string, unknown>): JobRequest => ({ tool, files: [file], options, memoryLimit: job.memoryLimit, seed: job.seed });

    // Every page as a PNG file - and those that would be large are not kept: they are drawn again below.
    const large = new Set<number>();
    let drawn: JobResult;
    try {
      drawn = await run(inner("pdf-to-png", { dpi: SLIDE_DPI }), step(0, 0.8), async (picture, position) => {
        const size = await pngSize(picture);
        const keep = !size || picture.size <= size.width * size.height * PNG_BYTES_PER_PIXEL;
        if (keep) {
          large.delete(position);
        } else {
          large.add(position);
        }
        return keep;
      });
    } catch (thrown) {
      throw about(thrown, file, index);
    }
    enginePeakBytes = Math.max(enginePeakBytes, drawn.metrics.enginePeakBytes);
    drawn.notes.forEach(say);

    const pages: SlidePage[] = [];
    for (const [position, output] of drawn.outputs.entries()) {
      const page: SlidePage = { number: Number(output.facts.page), width: Number(output.facts.width), height: Number(output.facts.height), dpi: SLIDE_DPI, picture: output.blob, kind: "png" };
      if (!large.has(position)) {
        page.dpi = await pictureDpi(output.blob, "png");
      }
      pages.push(page);
    }

    if (large.size > 0) {
      const again = pages.filter((_, position) => large.has(position));
      let photographs: JobResult;
      try {
        photographs = await run(inner("pdf-to-jpg", { dpi: SLIDE_DPI, jpegQuality: SLIDE_JPEG_QUALITY, pages: pageList(again.map((page) => page.number)) }), step(0.8, 0.95));
      } catch (thrown) {
        throw about(thrown, file, index);
      }
      enginePeakBytes = Math.max(enginePeakBytes, photographs.metrics.enginePeakBytes);
      photographs.notes.forEach(say);
      if (photographs.outputs.length !== again.length) {
        throw new Error(`The engine drew ${photographs.outputs.length} pages again instead of ${again.length}.`);
      }
      for (const [position, output] of photographs.outputs.entries()) {
        const page = again[position];
        if (Number(output.facts.page) !== page.number) {
          throw new Error(`The engine drew page ${String(output.facts.page)} again where page ${page.number} was asked for.`);
        }
        page.picture = output.blob;
        page.kind = "jpg";
        page.width = Number(output.facts.width);
        page.height = Number(output.facts.height);
        page.dpi = await pictureDpi(output.blob, "jpg");
      }
    }

    step(0.95, 1)(0, "Writing the presentation");
    const { parts, fitted } = presentationParts(pages, file.name);
    const presentation = await buildPackage(parts, PPTX_MIME);
    host.alive();
    if (fitted > 0) {
      say(`The pages of “${file.name}” are not all of one size. The slides have the size of the first page; ${fitted === 1 ? "one page of another size was" : `${fitted} pages of another size were`} fitted into it.`);
    }
    slides += pages.length;
    outputs.push({
      name: uniqueName(`${stemOf(file.name)}.pptx`, names),
      mime: PPTX_MIME,
      size: presentation.size,
      blob: presentation,
      facts: { pages: pages.length, slides: pages.length, jpegPages: pages.filter((page) => page.kind === "jpg").length },
    });
  }
  host.progress(1, "Done");

  const log = host.loadLog();
  const metrics: JobMetrics = {
    milliseconds: performance.now() - started,
    loadMilliseconds: log.milliseconds,
    inputBytes: job.files.reduce((sum, file) => sum + file.blob.size, 0),
    outputBytes: outputs.reduce((sum, output) => sum + output.size, 0),
    enginePeakBytes,
    memoryBytes: host.memoryBytes(),
    modulesLoaded: log.loaded,
    modulesLoadedBytes: log.transferBytes,
    modules: host.modules(),
    cipher: "none",
    platformStreams: 0,
    platformBytes: 0,
  };
  return { outputs, stats: { files: count, slides }, notes, metrics };
}
