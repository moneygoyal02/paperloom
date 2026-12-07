/**
 * The tool registry: one declarative entry per tool.
 *
 * Pages, navigation, option forms, server-side option validation and the API
 * reference are all generated from this file. Field keys are the option names
 * the processing engine reads.
 */
import { ENGINE_MANIFEST } from "../../engine/generated/manifest";
import { ocrLanguageNames, ocrLanguages } from "../../engine/languages";
import { STATIC_BUILD } from "../build-target";
import type { OptionField, ToolCategory, ToolCategoryId, ToolDefinition, ToolEntry } from "./types";

export const CATEGORIES: ToolCategory[] = [
  { id: "organize", title: "Organize PDF", description: "Merge, split and rearrange pages." },
  { id: "optimize", title: "Optimize PDF", description: "Make files smaller, flatter and faster." },
  { id: "to-pdf", title: "Convert to PDF", description: "Turn images, Office files and web pages into PDF." },
  { id: "from-pdf", title: "Convert from PDF", description: "Export PDF pages to images, slides, web pages and text." },
  { id: "edit", title: "Edit PDF", description: "Add text, images, drawings and annotations." },
  { id: "security", title: "PDF Security", description: "Protect, sign, redact and compare documents." },
];

// --------------------------------------------------------------------------- shared fields

const PAGE_SIZES = [
  { value: "a4", label: "A4 (210 x 297 mm)" },
  { value: "letter", label: "US Letter (8.5 x 11 in)" },
  { value: "a3", label: "A3 (297 x 420 mm)" },
  { value: "a5", label: "A5 (148 x 210 mm)" },
  { value: "legal", label: "US Legal (8.5 x 14 in)" },
];

const FONT_CHOICES = [
  { value: "sans", label: "Sans serif (Helvetica)" },
  { value: "serif", label: "Serif (Times)" },
  { value: "mono", label: "Monospace (Courier)" },
];

const PORTRAIT_LANDSCAPE = [
  { value: "portrait", label: "Portrait" },
  { value: "landscape", label: "Landscape" },
];

const pageWindow = (group: string): OptionField[] => [
  { key: "fromPage", type: "number", label: "From page", default: 1, min: 1, max: 100000, group },
  { key: "toPage", type: "number", label: "To page", help: "0 means the last page.", default: 0, min: 0, max: 100000, group },
];

const textStyle = (group: string, defaults: { size: number; color: string }): OptionField[] => [
  { key: "font", type: "select", label: "Font", choices: FONT_CHOICES, default: "sans", group },
  { key: "fontSize", type: "number", label: "Size", default: defaults.size, min: 4, max: 400, unit: "pt", group },
  { key: "bold", type: "toggle", label: "Bold", default: false, group },
  { key: "italic", type: "toggle", label: "Italic", default: false, group },
  { key: "color", type: "color", label: "Colour", default: defaults.color, group },
];

const ocrField: OptionField = {
  key: "ocr",
  type: "toggle",
  label: "Recognise text in scanned pages (OCR)",
  help: "Use for scans and photos. Slower, and accuracy depends on scan quality.",
  default: false,
  requires: "ocr",
};

/**
 * The same switch for a tool that recognises text on the device: the reader is fetched once,
 * when the first page needs it, with what it has learned about one language. Which languages
 * there are is a list of the build (src/engine/languages.ts): English only today, and the
 * switch says so. With a second language in that list a choice appears below the switch.
 */
const localOcrFields: OptionField[] = [
  {
    ...ocrField,
    help: `Use for scans and photos: pages without text of their own are read from their picture. It reads ${
      ocrLanguages.length === 1 ? `${ocrLanguageNames()} only` : "the language you choose"
    }, takes a few seconds a page, and fetches a few megabytes the first time. Accuracy depends on the scan.`,
  },
  ...(ocrLanguages.length > 1
    ? [
        {
          key: "ocrLanguage",
          type: "select",
          label: "Language of the scanned pages",
          choices: ocrLanguages.map((language) => ({ value: language.code, label: language.name })),
          default: ocrLanguages[0].code,
          showWhen: { field: "ocr", is: true },
        } satisfies OptionField,
      ]
    : []),
];

const permissionFields = (group: string, defaults: boolean): OptionField[] => [
  {
    key: "allowPrinting",
    type: "select",
    label: "Printing",
    choices: [
      { value: "high", label: "Allowed" },
      { value: "low", label: "Low resolution only" },
      { value: "none", label: "Not allowed" },
    ],
    default: defaults ? "high" : "none",
    group,
  },
  { key: "allowCopying", type: "toggle", label: "Allow copying text and images", default: defaults, group },
  { key: "allowModifying", type: "toggle", label: "Allow changing the document", default: defaults, group },
  { key: "allowAnnotating", type: "toggle", label: "Allow comments and annotations", default: defaults, group },
  { key: "allowFormFilling", type: "toggle", label: "Allow filling in forms", default: defaults, group },
  { key: "allowAssembly", type: "toggle", label: "Allow inserting, deleting and rotating pages", default: defaults, group },
];

const encryptionField: OptionField = {
  key: "encryption",
  type: "select",
  label: "Encryption",
  choices: [
    { value: "aes256", label: "AES 256-bit (recommended)" },
    { value: "aes128", label: "AES 128-bit (very old readers)" },
  ],
  default: "aes256",
  group: "Advanced",
};

const authorField: OptionField = {
  key: "author",
  type: "text",
  label: "Author name",
  help: "Shown next to each comment in PDF readers.",
  default: "",
  maxLength: 80,
  placeholder: "Optional",
};

/**
 * What a task of the three Office tools fetches before its first document: the converter and
 * the fonts that stand in for those of Office documents, in megabytes as they travel. The
 * numbers are those of the build (public/engine/manifest.json).
 */
export const OFFICE_DOWNLOAD_MB = Math.round((ENGINE_MANIFEST.office.module.bytes + ENGINE_MANIFEST.office.fonts.bytes + ENGINE_MANIFEST.modules.brotli.brotliBytes) / 1_000_000);

/** What the three Office tools say about fonts: which are replaced by what, and what that means for the layout. */
const OFFICE_FONTS_NOTE =
  "Fonts are replaced by free ones. Calibri, Cambria, Arial, Times New Roman and Courier New get stand-ins of the same widths (Carlito, Caladea and the Liberation fonts), so their lines break where they broke. Any other font is replaced by the one of its kind - with serifs, without, or typewriter type - that is nearest to it in width; lines can then break at other places, and the result names every font that was replaced.";

/**
 * What the three Office tools say about charts. Charts are drawn - from the numbers a document
 * saves with them, which every program of Office saves; one that comes without them cannot be.
 */
const OFFICE_CHARTS_NOTE = "A chart is drawn from the numbers saved with it. One that was saved without them - as some programs other than Office leave it - is shown as a frame with its title, and the result says so.";

/** What the three Office tools say about writing systems. */
const OFFICE_SCRIPTS_NOTE =
  "Latin, Greek and Cyrillic text is drawn, and so is Chinese, Japanese and Korean text - in one font, whatever font the document names, which is fetched when a document needs it. Other writing systems, such as Arabic, Devanagari or Thai, are not drawn yet: such text appears as empty boxes, and the result says so.";

const flattenAnnotationsField: OptionField = {
  key: "flatten",
  type: "toggle",
  label: "Make the marks permanent",
  help: "Flattens them into the page so they can no longer be edited or removed.",
  default: false,
};

const imageToPdfFields: OptionField[] = [
  {
    key: "pageSize",
    type: "select",
    label: "Page size",
    choices: [{ value: "fit", label: "Fit to image" }, ...PAGE_SIZES],
    default: "fit",
  },
  {
    key: "orientation",
    type: "segmented",
    label: "Orientation",
    choices: [{ value: "auto", label: "Auto" }, ...PORTRAIT_LANDSCAPE],
    default: "auto",
    showWhen: { field: "pageSize", is: ["a4", "letter", "a3", "a5", "legal"] },
  },
  {
    key: "margin",
    type: "segmented",
    label: "Margin",
    choices: [
      { value: "none", label: "None" },
      { value: "small", label: "Small" },
      { value: "big", label: "Big" },
    ],
    default: "none",
  },
  { key: "merge", type: "toggle", label: "Put all images in one PDF", default: true },
];

const pdfToImageFields = (format: "jpg" | "png"): OptionField[] => [
  {
    key: "mode",
    type: "segmented",
    label: "What to export",
    choices: [
      { value: "pages", label: "Whole pages", hint: `Every page becomes one ${format.toUpperCase()} image.` },
      { value: "extract", label: "Embedded images", hint: "Pull out the pictures stored inside the PDF." },
    ],
    default: "pages",
  },
  {
    key: "quality",
    type: "segmented",
    label: "Resolution",
    choices: [
      { value: "screen", label: "Screen", hint: "96 dpi" },
      { value: "normal", label: "Normal", hint: "150 dpi" },
      { value: "high", label: "High", hint: "300 dpi" },
    ],
    default: "normal",
    showWhen: { field: "mode", is: "pages" },
  },
  { key: "pages", type: "pages", label: "Pages", help: "Leave empty for all pages.", default: "", placeholder: "e.g. 1-3, 7", showWhen: { field: "mode", is: "pages" } },
  { key: "grayscale", type: "toggle", label: "Greyscale", default: false, showWhen: { field: "mode", is: "pages" } },
  format === "jpg"
    ? { key: "jpegQuality", type: "slider", label: "JPG quality", default: 88, min: 30, max: 100, step: 1 }
    : { key: "transparent", type: "toggle", label: "Transparent background", default: false, showWhen: { field: "mode", is: "pages" } },
];

// --------------------------------------------------------------------------- tools

const ENTRIES: ToolEntry[] = [
  // ----------------------------------------------------------------- Organize
  {
    slug: "merge-pdf",
    title: "Merge PDF",
    category: "organize",
    icon: "Combine",
    tagline: "Combine PDFs in the order you want.",
    description: "Join several PDF files into a single document. Drag the files into the order you need, then merge.",
    accepts: ["pdf"],
    minFiles: 2,
    maxFiles: 100,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "files", sortable: true },
    fields: [{ key: "fileBookmarks", type: "toggle", label: "Add a bookmark for each file", help: "Creates an outline entry named after every merged file.", default: false }],
    actionLabel: "Merge PDF",
    busyLabel: "Merging PDFs",
    doneTitle: "Your PDFs have been merged",
    steps: ["Select or drop the PDF files you want to combine.", "Drag the files into the right order.", "Press Merge PDF and download the combined file."],
    faq: [
      { question: "In which order are the files merged?", answer: "In the order shown on screen, left to right and top to bottom. Drag a file to move it, or use the sort button to order by name." },
      { question: "Are bookmarks and links kept?", answer: "Yes. Existing bookmarks and internal links are carried over with their page numbers adjusted." },
    ],
    popular: true,
    next: ["compress-pdf", "add-page-numbers", "protect-pdf"],
  },
  {
    slug: "split-pdf",
    title: "Split PDF",
    category: "organize",
    icon: "Scissors",
    tagline: "Separate a PDF into several files.",
    description: "Split one PDF by page ranges, every few pages, by file size or by its bookmarks.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: [
      {
        key: "mode",
        type: "segmented",
        label: "Split mode",
        choices: [
          { value: "ranges", label: "Custom ranges", hint: "You choose where each file starts and ends." },
          { value: "fixed", label: "Fixed size", hint: "A new file every N pages." },
          { value: "each", label: "Every page", hint: "One file per page." },
          { value: "size", label: "By file size", hint: "Files no larger than a limit." },
          { value: "bookmarks", label: "By bookmarks", hint: "One file per top-level bookmark." },
        ],
        default: "ranges",
      },
      { key: "ranges", type: "pages", label: "Page ranges", help: "Each comma-separated range becomes one file.", default: "", placeholder: "e.g. 1-3, 4-8, 9-", required: true, showWhen: { field: "mode", is: "ranges" } },
      { key: "mergeRanges", type: "toggle", label: "Merge all ranges into one PDF", default: false, showWhen: { field: "mode", is: "ranges" } },
      { key: "every", type: "number", label: "Pages per file", default: 2, min: 1, max: 10000, showWhen: { field: "mode", is: "fixed" } },
      { key: "maxSize", type: "number", label: "Maximum size per file", default: 5, min: 0.05, max: 4000, step: 0.5, showWhen: { field: "mode", is: "size" } },
      {
        key: "sizeUnit",
        type: "segmented",
        label: "Unit",
        choices: [
          { value: "MB", label: "MB" },
          { value: "KB", label: "KB" },
        ],
        default: "MB",
        showWhen: { field: "mode", is: "size" },
      },
    ],
    actionLabel: "Split PDF",
    busyLabel: "Splitting PDF",
    doneTitle: "Your PDF has been split",
    steps: ["Select the PDF you want to split.", "Choose how to split it and set the ranges or size.", "Press Split PDF and download the files, one by one or as a ZIP."],
    faq: [
      { question: "How do I write page ranges?", answer: "Separate ranges with commas: 1-3, 4-8, 9- creates three files. A dash without an end means “to the last page”." },
      { question: "What happens to a page that is larger than the size limit?", answer: "It is placed in a file of its own, and the result tells you which page it was." },
    ],
    popular: true,
    next: ["merge-pdf", "compress-pdf"],
  },
  {
    slug: "remove-pages",
    title: "Remove pages",
    category: "organize",
    icon: "FileMinus",
    tagline: "Delete the pages you do not need.",
    description: "Click the pages you want to delete and download a new PDF without them.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "pages", mode: "remove" },
    fields: [],
    actionLabel: "Remove pages",
    busyLabel: "Removing pages",
    doneTitle: "The pages have been removed",
    steps: ["Select the PDF.", "Click the pages to delete. Hold Shift to select a range.", "Press Remove pages and download the new file."],
    faq: [{ question: "Can I type the page numbers instead?", answer: "Yes. The “Pages to remove” box accepts lists such as 2, 5-7 and stays in sync with your clicks." }],
    next: ["compress-pdf", "merge-pdf"],
  },
  {
    slug: "extract-pages",
    title: "Extract pages",
    category: "organize",
    icon: "FileOutput",
    tagline: "Pull selected pages into a new PDF.",
    description: "Pick the pages you want to keep and save them as one new PDF or as separate files.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "pages", mode: "extract" },
    fields: [{ key: "separate", type: "toggle", label: "Save each page as its own PDF", default: false }],
    actionLabel: "Extract pages",
    busyLabel: "Extracting pages",
    doneTitle: "The pages have been extracted",
    steps: ["Select the PDF.", "Click the pages you want to extract.", "Press Extract pages and download the result."],
    faq: [{ question: "Is the original file changed?", answer: "No. The selected pages are copied into a new file; your original stays as it is." }],
    next: ["merge-pdf", "pdf-to-jpg"],
  },
  {
    slug: "organize-pdf",
    title: "Organize pages",
    category: "organize",
    icon: "LayoutGrid",
    tagline: "Reorder, rotate, delete and add pages.",
    description: "Drag page thumbnails into a new order, rotate or delete single pages, insert blank pages and add pages from other PDFs.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 10,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "pages", mode: "organize" },
    fields: [],
    actionLabel: "Organize PDF",
    busyLabel: "Organizing pages",
    doneTitle: "Your PDF has been organized",
    steps: ["Select one or more PDFs.", "Drag the pages into place, rotate or delete them, and add blank pages where needed.", "Press Organize PDF and download the new document."],
    faq: [{ question: "Can I combine pages from several PDFs?", answer: "Yes. Add more files and their pages appear in the same grid, so you can interleave them freely." }],
    popular: true,
    next: ["add-page-numbers", "compress-pdf"],
  },
  {
    slug: "rotate-pdf",
    title: "Rotate PDF",
    category: "organize",
    icon: "RotateCw",
    tagline: "Turn pages the right way up.",
    description: "Rotate every page or only the ones that need it. Works on several PDFs at once.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 20,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "pages", mode: "rotate" },
    fields: [],
    actionLabel: "Rotate PDF",
    busyLabel: "Rotating pages",
    doneTitle: "Your pages have been rotated",
    steps: ["Select the PDF files.", "Rotate all pages with the buttons, or a single page with the buttons on it.", "Press Rotate PDF and download the result."],
    faq: [{ question: "Is the rotation permanent?", answer: "Yes. The rotation is saved in the file, so every PDF reader shows the pages the same way." }],
    popular: true,
    next: ["organize-pdf", "merge-pdf"],
  },
  {
    slug: "add-page-numbers",
    title: "Add page numbers",
    category: "organize",
    icon: "Hash",
    tagline: "Number the pages of a PDF.",
    description: "Stamp page numbers in the position, format and style you choose.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 20,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: [
      { key: "position", type: "position", label: "Position", default: "bottom-center", rows: ["top", "bottom"] },
      {
        key: "margin",
        type: "segmented",
        label: "Distance from the edge",
        choices: [
          { value: "14", label: "Small" },
          { value: "28", label: "Recommended" },
          { value: "50", label: "Big" },
        ],
        default: "28",
        numeric: true,
      },
      { key: "template", type: "text", label: "Text", help: "{n} is the page number, {p} the total number of pages.", default: "{n}", maxLength: 200, required: true, suggestions: ["{n}", "Page {n}", "Page {n} of {p}", "- {n} -"] },
      { key: "firstNumber", type: "number", label: "First number", default: 1, min: -100000, max: 1000000, group: "Pages" },
      ...pageWindow("Pages"),
      { key: "coverPage", type: "toggle", label: "First page is a cover (leave it unnumbered)", default: false, group: "Pages" },
      { key: "facingPages", type: "toggle", label: "Facing pages (mirror left and right)", default: false, group: "Pages" },
      ...textStyle("Text style", { size: 11, color: "#1f2333" }),
    ],
    actionLabel: "Add page numbers",
    busyLabel: "Adding page numbers",
    doneTitle: "Page numbers have been added",
    steps: ["Select the PDF files.", "Choose the position, the text and which pages to number.", "Press Add page numbers and download the result."],
    faq: [
      { question: "Can I write “Page 3 of 12”?", answer: "Yes. Use the text Page {n} of {p}. {n} is replaced by the page number and {p} by the page count." },
      { question: "Do rotated or landscape pages work?", answer: "Yes. Numbers are always placed relative to the page as you see it on screen." },
    ],
    next: ["merge-pdf", "add-watermark"],
  },
  {
    slug: "add-watermark",
    title: "Add watermark",
    category: "organize",
    icon: "Stamp",
    tagline: "Stamp text or an image over your pages.",
    description: "Add a text or image watermark with the position, transparency and rotation you choose.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 20,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: [
      {
        key: "type",
        type: "segmented",
        label: "Watermark",
        choices: [
          { value: "text", label: "Text" },
          { value: "image", label: "Image" },
        ],
        default: "text",
      },
      { key: "text", type: "text", label: "Text", default: "CONFIDENTIAL", maxLength: 200, required: true, showWhen: { field: "type", is: "text" } },
      { key: "font", type: "select", label: "Font", choices: FONT_CHOICES, default: "sans", showWhen: { field: "type", is: "text" } },
      { key: "fontSize", type: "number", label: "Size", default: 48, min: 4, max: 400, unit: "pt", showWhen: { field: "type", is: "text" } },
      { key: "bold", type: "toggle", label: "Bold", default: true, showWhen: { field: "type", is: "text" } },
      { key: "italic", type: "toggle", label: "Italic", default: false, showWhen: { field: "type", is: "text" } },
      { key: "color", type: "color", label: "Colour", default: "#d92d20", showWhen: { field: "type", is: "text" } },
      { key: "image", type: "asset", label: "Image", assetKey: "watermark", kinds: ["image"], required: true, buttonLabel: "Choose image", showWhen: { field: "type", is: "image" } },
      { key: "scale", type: "slider", label: "Image width (% of page)", default: 40, min: 5, max: 100, step: 5, showWhen: { field: "type", is: "image" } },
      { key: "position", type: "position", label: "Position", default: "middle-center", rows: ["top", "middle", "bottom"], mosaic: true },
      {
        key: "rotation",
        type: "select",
        label: "Rotation",
        choices: [
          { value: "0", label: "None" },
          { value: "45", label: "45° (diagonal up)" },
          { value: "-45", label: "-45° (diagonal down)" },
          { value: "90", label: "90°" },
          { value: "180", label: "180°" },
          { value: "270", label: "270°" },
        ],
        default: "45",
        numeric: true,
      },
      { key: "opacity", type: "slider", label: "Opacity", default: 0.3, min: 0.05, max: 1, step: 0.05, percent: true },
      {
        key: "layer",
        type: "segmented",
        label: "Layer",
        choices: [
          { value: "over", label: "Over the content" },
          { value: "under", label: "Below the content" },
        ],
        default: "over",
        help: "“Below” is hidden by scanned pages, which are one large image.",
      },
      ...pageWindow("Pages"),
    ],
    actionLabel: "Add watermark",
    busyLabel: "Adding watermark",
    doneTitle: "The watermark has been added",
    steps: ["Select the PDF files.", "Type your text or choose an image, then set position, rotation and opacity.", "Press Add watermark and download the result."],
    faq: [{ question: "Can someone remove the watermark?", answer: "It is written into the page content, which makes it hard to remove, but no watermark is impossible to remove. For confidentiality, also use Protect PDF." }],
    next: ["protect-pdf", "compress-pdf"],
  },
  {
    slug: "crop-pdf",
    title: "Crop PDF",
    category: "organize",
    icon: "Crop",
    tagline: "Trim margins or keep a selected area.",
    description: "Draw the area to keep, trim fixed margins, or let the tool trim white margins automatically.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "crop" },
    fields: [
      {
        key: "mode",
        type: "segmented",
        label: "How to crop",
        choices: [
          { value: "box", label: "Draw area", hint: "Drag the frame on the page." },
          { value: "margins", label: "Trim margins", hint: "Cut a fixed amount from each side." },
          { value: "auto", label: "Auto-trim", hint: "Remove white space around the content." },
        ],
        default: "box",
      },
      { key: "top", type: "number", label: "Top", default: 10, min: 0, max: 1000, unit: "mm", showWhen: { field: "mode", is: "margins" } },
      { key: "right", type: "number", label: "Right", default: 10, min: 0, max: 1000, unit: "mm", showWhen: { field: "mode", is: "margins" } },
      { key: "bottom", type: "number", label: "Bottom", default: 10, min: 0, max: 1000, unit: "mm", showWhen: { field: "mode", is: "margins" } },
      { key: "left", type: "number", label: "Left", default: 10, min: 0, max: 1000, unit: "mm", showWhen: { field: "mode", is: "margins" } },
      { key: "padding", type: "number", label: "Space to keep around the content", default: 3, min: 0, max: 100, unit: "mm", showWhen: { field: "mode", is: "auto" } },
      {
        key: "scope",
        type: "segmented",
        label: "Apply to",
        choices: [
          { value: "all", label: "All pages" },
          { value: "current", label: "This page only" },
        ],
        default: "all",
      },
    ],
    actionLabel: "Crop PDF",
    busyLabel: "Cropping pages",
    doneTitle: "Your PDF has been cropped",
    steps: ["Select the PDF.", "Drag the frame around the area to keep, or choose margins or auto-trim.", "Press Crop PDF and download the result."],
    faq: [{ question: "Is the cropped-away content deleted?", answer: "Cropping hides everything outside the frame in every PDF reader, but the hidden content still exists in the file. Use Redact PDF to delete content permanently." }],
    next: ["compress-pdf", "organize-pdf"],
  },
  {
    slug: "repair-pdf",
    title: "Repair PDF",
    category: "organize",
    icon: "Wrench",
    tagline: "Recover a damaged or unreadable PDF.",
    description: "Upload a PDF that will not open. The structure is rebuilt and every page that can be recovered is saved to a new file.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: [],
    actionLabel: "Repair PDF",
    busyLabel: "Trying to repair the PDF",
    doneTitle: "Your PDF has been repaired",
    steps: ["Select the damaged PDF.", "Press Repair PDF.", "Download the recovered file and check its pages."],
    faq: [
      { question: "Can every damaged PDF be repaired?", answer: "No. Broken structure and cut-off files can usually be recovered at least partly. If the page data itself is missing, there is nothing left to recover and the tool says so." },
      { question: "My file is fine. What happens?", answer: "It is rebuilt cleanly and the result tells you that no damage was found." },
    ],
    next: ["compress-pdf", "merge-pdf"],
  },

  // ----------------------------------------------------------------- Optimize
  {
    slug: "compress-pdf",
    title: "Compress PDF",
    category: "optimize",
    icon: "Minimize2",
    tagline: "Reduce file size, keep quality.",
    description: "Shrink PDF files by recompressing images and removing unused data. Choose how strong the compression should be.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 20,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: [
      {
        key: "level",
        type: "segmented",
        label: "Compression level",
        choices: [
          { value: "extreme", label: "Extreme", hint: "Smallest file, lower image quality (96 dpi)." },
          { value: "recommended", label: "Recommended", hint: "Good quality, good compression (150 dpi)." },
          { value: "low", label: "Low", hint: "High quality, less compression (220 dpi)." },
        ],
        default: "recommended",
      },
    ],
    actionLabel: "Compress PDF",
    busyLabel: "Compressing PDF",
    doneTitle: "Your PDF has been compressed",
    steps: ["Select the PDF files.", "Pick a compression level.", "Press Compress PDF and download the smaller file."],
    faq: [
      { question: "Why did my file not get smaller?", answer: "Files without large images, or files that were already compressed, have little left to remove. In that case you are told so and no larger file is ever returned." },
      { question: "Does compression change the text?", answer: "No. Text and vector graphics stay sharp. Only images are resampled, and unused data is dropped." },
      {
        question: "Which pictures are left alone?",
        answer: "Pictures in print colours (CMYK), black-and-white pictures of one bit a pixel, and any picture that would not get smaller. Fonts are kept as they are.",
      },
    ],
    popular: true,
    next: ["merge-pdf", "protect-pdf"],
  },
  {
    slug: "optimize-pdf",
    title: "Optimize PDF",
    category: "optimize",
    icon: "Gauge",
    tagline: "Fine-tune images, fonts and structure.",
    description: "Take full control: set image resolution and quality, compress what is stored uncompressed, strip thumbnails, metadata, bookmarks, scripts and attachments, and arrange the file for fast web view.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: [
      {
        key: "imageDpi",
        type: "select",
        label: "Maximum image resolution",
        choices: [
          { value: "0", label: "Keep original" },
          { value: "300", label: "300 dpi (print)" },
          { value: "200", label: "200 dpi" },
          { value: "150", label: "150 dpi (office)" },
          { value: "96", label: "96 dpi (screen)" },
          { value: "72", label: "72 dpi (smallest)" },
        ],
        default: "150",
        numeric: true,
        group: "Images",
      },
      { key: "imageQuality", type: "slider", label: "JPEG quality", default: 75, min: 10, max: 100, step: 5, group: "Images" },
      { key: "grayscale", type: "toggle", label: "Convert images to greyscale", default: false, group: "Images" },
      // Unused objects are always left out and the rest is always packed into compressed object
      // streams: that is how the engine writes every file, so there is nothing to switch.
      { key: "compressStreams", type: "toggle", label: "Compress streams that are stored uncompressed", default: true, group: "Structure" },
      {
        key: "linearize",
        type: "toggle",
        label: "Linearize for fast web view",
        help: "A reader that opens the file from a web address can show the first page before the rest has arrived. Fetches a helper of about 0.4 MB the first time.",
        default: false,
        group: "Structure",
      },
      { key: "removeThumbnails", type: "toggle", label: "Embedded page thumbnails", default: true, group: "Remove" },
      { key: "removeMetadata", type: "toggle", label: "Document metadata", default: false, group: "Remove" },
      { key: "removeBookmarks", type: "toggle", label: "Bookmarks", default: false, group: "Remove" },
      { key: "removeJavascript", type: "toggle", label: "JavaScript", default: false, group: "Remove" },
      { key: "removeAttachments", type: "toggle", label: "File attachments", default: false, group: "Remove" },
    ],
    actionLabel: "Optimize PDF",
    busyLabel: "Optimizing PDF",
    doneTitle: "Your PDF has been optimized",
    steps: ["Select the PDF.", "Choose exactly what to change.", "Press Optimize PDF and compare the size before and after."],
    faq: [
      { question: "How is this different from Compress PDF?", answer: "Compress PDF offers three presets. Optimize PDF exposes each setting, so you can, for example, keep images untouched and only clean up the structure." },
      {
        question: "What is done to the structure of the file in any case?",
        answer: "Objects that nothing refers to are left out, identical ones are stored once, and everything is packed into compressed object streams. Fonts are kept as they are: they are not cut down to the characters in use.",
      },
      {
        question: "Which pictures are left alone?",
        answer: "Pictures in print colours (CMYK), black-and-white pictures of one bit a pixel, and any picture that would not get smaller. A picture is never made larger.",
      },
    ],
    next: ["linearize-pdf", "protect-pdf"],
  },
  {
    slug: "flatten-pdf",
    title: "Flatten PDF",
    category: "optimize",
    icon: "Layers",
    tagline: "Make forms and annotations permanent.",
    description: "Merge form fields and annotations into the page so they can no longer be edited, or flatten whole pages to images.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 20,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: [
      { key: "forms", type: "toggle", label: "Flatten form fields", default: true },
      { key: "annotations", type: "toggle", label: "Flatten annotations and comments", default: true },
      { key: "rasterize", type: "toggle", label: "Flatten to images", help: "Turns every page into a picture. Text can no longer be selected or searched.", default: false },
      {
        key: "dpi",
        type: "select",
        label: "Image resolution",
        choices: [
          { value: "150", label: "150 dpi" },
          { value: "200", label: "200 dpi" },
          { value: "300", label: "300 dpi" },
        ],
        default: "200",
        numeric: true,
        showWhen: { field: "rasterize", is: true },
      },
    ],
    actionLabel: "Flatten PDF",
    busyLabel: "Flattening PDF",
    doneTitle: "Your PDF has been flattened",
    steps: ["Select the PDF files.", "Choose what to flatten.", "Press Flatten PDF and download the result."],
    faq: [{ question: "When should I flatten a PDF?", answer: "Before sending a filled-in form or a reviewed document that nobody should change, and before printing files whose annotations do not print reliably." }],
    next: ["compress-pdf", "protect-pdf"],
  },
  {
    slug: "remove-metadata",
    title: "Remove metadata",
    category: "optimize",
    icon: "Eraser",
    tagline: "Strip author, title and hidden details.",
    description: "Delete the document information (author, title, software, dates) and XMP metadata stored inside a PDF.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 20,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "files", showDocumentInfo: true },
    fields: [
      { key: "thumbnails", type: "toggle", label: "Also remove embedded thumbnails", default: true },
      { key: "attachments", type: "toggle", label: "Also remove file attachments", default: false },
      { key: "javascript", type: "toggle", label: "Also remove JavaScript", default: false },
    ],
    actionLabel: "Remove metadata",
    busyLabel: "Removing metadata",
    doneTitle: "The metadata has been removed",
    steps: ["Select the PDF files.", "Review the metadata that was found.", "Press Remove metadata and download the clean file."],
    faq: [{ question: "Is the metadata really gone?", answer: "Yes. The file is rewritten from scratch, so the old metadata objects are not left behind in unused space." }],
    next: ["redact-pdf", "protect-pdf"],
  },
  {
    slug: "linearize-pdf",
    title: "Linearize PDF",
    category: "optimize",
    icon: "Zap",
    tagline: "Fast web view: first page opens at once.",
    description: "Reorganize a PDF so browsers can show the first page while the rest is still downloading.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 20,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: [],
    actionLabel: "Linearize PDF",
    busyLabel: "Linearizing PDF",
    doneTitle: "Your PDF is ready for fast web view",
    steps: ["Select the PDF files.", "Press Linearize PDF. A helper of about 0.4 MB is fetched the first time; after that your browser has it.", "Download the web-optimized file and publish it."],
    notes: [
      "Nothing but the order of the data is changed. A password-protected file stays protected exactly as it was - with the same password and the same permissions - and its password is needed to work on it.",
      "A file whose structure cannot be read as it is - a damaged file, mostly - is not linearized: Repair PDF writes a clean copy of it first, and that copy can be linearized.",
    ],
    faq: [
      { question: "What does linearizing change?", answer: "Only the internal order of the data. Pages, text and images look exactly the same; the file simply starts to display sooner when served over the web." },
      {
        question: "Does it matter where I publish the file?",
        answer: "Yes. Fast web view pays off when a reader fetches the file piece by piece from a web server that allows that, which most do. Opened from a disk, a linearized file behaves like any other.",
      },
      { question: "My file was signed. Is the signature still valid afterwards?", answer: "No. The file is written again in another order, and a digital signature covers the bytes as they were. Sign the file after linearizing it." },
    ],
    next: ["compress-pdf"],
  },

  // ----------------------------------------------------------------- Convert to PDF
  {
    slug: "jpg-to-pdf",
    title: "JPG to PDF",
    category: "to-pdf",
    icon: "Image",
    tagline: "Turn photos and scans into a PDF.",
    description: "Convert JPG images to PDF. Set the page size, orientation and margins, and put everything in one file.",
    accepts: ["image"],
    minFiles: 1,
    maxFiles: 100,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "files", sortable: true },
    fields: imageToPdfFields,
    actionLabel: "Convert to PDF",
    busyLabel: "Converting images to PDF",
    doneTitle: "Your images have been converted to PDF",
    steps: ["Select or drop your JPG images.", "Drag them into order and choose the page settings.", "Press Convert to PDF and download the file."],
    faq: [
      { question: "Is the image quality reduced?", answer: "No. JPG files are embedded as they are, without being recompressed." },
      { question: "My phone photos come out sideways elsewhere. Here too?", answer: "No. The orientation stored by the camera is respected, so photos appear upright." },
    ],
    popular: true,
    next: ["compress-pdf", "merge-pdf"],
  },
  {
    slug: "png-to-pdf",
    title: "PNG to PDF",
    category: "to-pdf",
    icon: "FileImage",
    tagline: "Convert PNG images, transparency included.",
    description: "Convert PNG images (and other picture formats) to PDF without losing sharpness or transparency.",
    accepts: ["image"],
    minFiles: 1,
    maxFiles: 100,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "files", sortable: true },
    fields: imageToPdfFields,
    actionLabel: "Convert to PDF",
    busyLabel: "Converting images to PDF",
    doneTitle: "Your images have been converted to PDF",
    steps: ["Select or drop your PNG images.", "Drag them into order and choose the page settings.", "Press Convert to PDF and download the file."],
    faq: [{ question: "Is transparency kept?", answer: "Yes. Transparent areas stay transparent in the PDF, and the pixels are stored losslessly." }],
    next: ["compress-pdf", "merge-pdf"],
  },
  {
    slug: "word-to-pdf",
    title: "Word to PDF",
    category: "to-pdf",
    icon: "FileText",
    tagline: "Convert Word documents (.docx) to PDF.",
    description: "Turn Word documents into PDFs on your own device: text and lists, tables, pictures, headers and footers, footnotes and charts.",
    accepts: ["word"],
    minFiles: 1,
    maxFiles: 10,
    batch: true,
    sizeClass: "office",
    workspace: { type: "files" },
    fields: [],
    actionLabel: "Convert to PDF",
    busyLabel: "Converting Word to PDF",
    doneTitle: "Your document has been converted to PDF",
    steps: ["Select the Word documents (.docx).", "Press Convert to PDF. The converter is fetched the first time; after that your browser has it.", "Download the PDF, and read what the result says about fonts."],
    notes: [
      "Reads .docx, the format Word has written since 2007. An older .doc file, an .odt or an .rtf file has to be saved as .docx first, and a document that is protected with a password has to be saved without it.",
      "Made for documents whose text runs from line to line and from page to page: letters, reports, contracts and papers, with their tables, pictures, lists, headers and footnotes. A document that is laid out like a poster - with shapes, text boxes, a designed cover or a sidebar that are placed on the page - does not always come out as Word shows it: a shape can lose its fill or its place, and text can run over it. The tool says so when you choose such a document, and again with the result.",
      OFFICE_FONTS_NOTE,
      "Text that flows around a picture is narrowed by the whole paragraph, not line by line, so the pages after it can break at other places than in Word. The result says when a document has such text.",
      OFFICE_CHARTS_NOTE,
      OFFICE_SCRIPTS_NOTE,
    ],
    faq: [
      {
        question: "Will the PDF look like the document does in Word?",
        answer:
          "For the documents this tool was measured with - text, lists, tables that run over pages, pictures, text boxes, columns, sections, headers, footers, footnotes, a table of contents and charts - the pages matched those of Word closely, with the same page breaks. Three things move a layout: a font that has no stand-in of the same widths, text that flows around a picture, and shapes or text boxes that are placed on the page - of the designed templates that come with Word, few came out as Word prints them. The tool names all three when they occur. Compare the PDF with the document before you pass it on.",
      },
      { question: "Why is a converter fetched?", answer: `Converting Office documents needs far more program than the other tools: about ${OFFICE_DOWNLOAD_MB} MB, fetched when the first document is converted and kept by your browser after that. Your document is not sent anywhere: the converter comes to your device, not the document to a server.` },
    ],
    popular: true,
    next: ["compress-pdf", "protect-pdf"],
  },
  {
    slug: "excel-to-pdf",
    title: "Excel to PDF",
    category: "to-pdf",
    icon: "FileSpreadsheet",
    tagline: "Convert workbooks (.xlsx) and tables (.csv) to PDF.",
    description: "Turn Excel workbooks and CSV files into PDFs on your own device, each sheet printed the way the workbook sets it up.",
    accepts: ["excel"],
    minFiles: 1,
    maxFiles: 10,
    batch: true,
    sizeClass: "office",
    workspace: { type: "files" },
    fields: [
      {
        key: "paper",
        type: "select",
        label: "Paper for .csv files",
        help: "A workbook says what paper each of its sheets is printed on. A .csv file does not, so it is said here.",
        choices: [
          { value: "auto", label: "A4 or Letter, by the language of your browser" },
          { value: "a4", label: "A4 (210 x 297 mm)" },
          { value: "letter", label: "US Letter (8.5 x 11 in)" },
        ],
        default: "auto",
      },
    ],
    actionLabel: "Convert to PDF",
    busyLabel: "Converting Excel to PDF",
    doneTitle: "Your spreadsheet has been converted to PDF",
    steps: ["Select the workbooks (.xlsx) or tables (.csv).", "Press Convert to PDF. The converter is fetched the first time; after that your browser has it.", "Download the PDFs, one for every file."],
    notes: [
      OFFICE_CHARTS_NOTE,
      "Reads .xlsx, the format Excel has written since 2007, and .csv. An older .xls file or an .ods file has to be saved as .xlsx first, and a workbook that is protected with a password has to be saved without it.",
      "A sheet is printed the way the workbook sets it up: its paper and orientation, its print area, its scaling and page breaks, the rows it repeats. Sheets the workbook hides are not printed. To change how a sheet prints, change its page setup in Excel and save.",
      "Columns are as wide as Excel for Windows prints them. A row can be a few hundredths higher or lower than Excel prints it, so a long sheet can end a page a row or two earlier or later.",
      "What a workbook works out with a formula when it prints is not worked out here: a conditional format that depends on a formula is not always applied, and a print area that is calculated is taken as the whole sheet. Such a sheet can print cells that Excel leaves out.",
      "A sheet that is set not to show zero values shows them here: a cell that holds 0 is printed as 0, where Excel leaves it empty. Text in a shape or a text box that is drawn on a sheet can be cut off where it is longer than its box.",
      "The values saved in the workbook are printed; no formula is calculated again. Numbers, dates and currencies are written the way Excel writes them with English (United States) settings, whatever the language of your device.",
      "A .csv file is a table of text: every field is printed as it is written - nothing is taken for a number or a date and written another way - on the paper you choose, turned or made smaller where the table is wide.",
      OFFICE_FONTS_NOTE,
      OFFICE_SCRIPTS_NOTE,
    ],
    faq: [
      { question: "Are formulas recalculated?", answer: "No. The values saved in the workbook are used. If formulas have changed since the workbook was saved, open it in your spreadsheet program and save it again first." },
      { question: "A column shows number signs (####) in the PDF. Why?", answer: "The column is too narrow for the number in it, and Excel prints number signs in that case - so does this tool. Widen the column in the workbook and save it." },
      { question: "Why is a converter fetched?", answer: `Converting Office documents needs far more program than the other tools: about ${OFFICE_DOWNLOAD_MB} MB, fetched when the first workbook is converted and kept by your browser after that. Your workbook is not sent anywhere: the converter comes to your device, not the workbook to a server.` },
    ],
    next: ["compress-pdf", "merge-pdf"],
  },
  {
    slug: "powerpoint-to-pdf",
    title: "PowerPoint to PDF",
    category: "to-pdf",
    icon: "Presentation",
    tagline: "Convert presentations (.pptx) to PDF.",
    description: "Turn PowerPoint presentations into PDFs on your own device, one slide a page.",
    accepts: ["powerpoint"],
    minFiles: 1,
    maxFiles: 10,
    batch: true,
    sizeClass: "office",
    workspace: { type: "files" },
    fields: [{ key: "hiddenSlides", type: "toggle", label: "Include hidden slides", help: "A presentation can hide slides from its show. They are left out unless you switch this on.", default: false }],
    actionLabel: "Convert to PDF",
    busyLabel: "Converting PowerPoint to PDF",
    doneTitle: "Your presentation has been converted to PDF",
    steps: ["Select the presentations (.pptx or .ppsx).", "Press Convert to PDF. The converter is fetched the first time; after that your browser has it.", "Download the PDF, one slide a page."],
    notes: [
      "Reads .pptx and .ppsx, the formats PowerPoint has written since 2007. An older .ppt file or an .odp file has to be saved as .pptx first, and a presentation that is protected with a password has to be saved without it.",
      "Every slide becomes a page of its own size, complete: a PDF has no animations and no transitions. Speaker notes are not printed.",
      "A background that runs from one colour into another keeps its colours, but they can be spread differently than PowerPoint spreads them.",
      "Decoration is drawn in part: text that is filled with a gradient or mirrored below itself is drawn in one colour, a picture does not get the frame its layout gives it, and a SmartArt diagram is written as a list of its text - the result says where that happened.",
      OFFICE_FONTS_NOTE,
      OFFICE_CHARTS_NOTE,
      OFFICE_SCRIPTS_NOTE,
    ],
    faq: [
      { question: "Are animations kept?", answer: "No. A PDF is static, so each slide is shown in its final state." },
      { question: "How long may a presentation be?", answer: "Every slide takes memory while it is laid out - about 6 MB a slide of text, more with photographs. How many slides your device can take is shown above the button; a presentation beyond that is turned away before anything is fetched, with the reason." },
      { question: "Why is a converter fetched?", answer: `Converting Office documents needs far more program than the other tools: about ${OFFICE_DOWNLOAD_MB} MB, fetched when the first presentation is converted and kept by your browser after that. Your presentation is not sent anywhere: the converter comes to your device, not the presentation to a server.` },
    ],
    next: ["compress-pdf", "add-page-numbers"],
  },
  {
    slug: "html-to-pdf",
    title: "HTML to PDF",
    category: "to-pdf",
    icon: "Globe",
    tagline: "Save an HTML file or pasted HTML as PDF.",
    description: "Print an HTML file or pasted HTML code to a PDF with your own browser: set the paper, the margins and the backgrounds, and save the result from the print dialog.",
    accepts: ["html"],
    minFiles: 0,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "html" },
    fields: [
      { key: "pageSize", type: "select", label: "Page size", choices: PAGE_SIZES, default: "a4" },
      { key: "orientation", type: "segmented", label: "Orientation", choices: PORTRAIT_LANDSCAPE, default: "portrait" },
      {
        key: "margin",
        type: "segmented",
        label: "Margin",
        choices: [
          { value: "none", label: "None" },
          { value: "small", label: "Small" },
          { value: "big", label: "Big" },
        ],
        default: "small",
      },
      { key: "printBackground", type: "toggle", label: "Print background colours and images", default: true },
    ],
    actionLabel: "Print to PDF",
    busyLabel: "Opening the print dialog",
    doneTitle: "The print dialog was opened",
    steps: ["Choose an HTML file or paste HTML code.", "Choose the page size, the margins and whether backgrounds are printed.", "Press Print to PDF, and choose “Save as PDF” in the print dialog of your browser."],
    notes: [
      "Your browser itself prints the document: the button opens its print dialog, where you choose “Save as PDF” as the printer and say where the file goes. This page never holds the PDF, so there is nothing to download here afterwards.",
      "What is shown is what is written in the file. Pictures, style sheets and fonts that lie behind an address - on the web, or in a folder beside the file - are not fetched: nothing leaves this device, and nothing is asked of any server. A page saved as a single file, with its pictures and styles inside it, loses nothing.",
      "Scripts in the document are not run, so what a script would have written into the page is missing. A web address cannot be converted: save the page as an HTML file first.",
      "The document is printed the way it says a printout should look: where it has rules of its own for print, those apply.",
    ],
    faq: [
      {
        question: "Why is there no web address to enter any more?",
        answer: "A page of this application cannot read another site, and this application fetches nothing for you. Open the page in your browser and use its own “Print” and “Save as PDF” - or save the page as an HTML file and bring it here.",
      },
      {
        question: "The date and an address are printed at the top and bottom of every page. How do I get rid of them?",
        answer: "Those are the headers and footers of your browser. Switch them off in its print dialog: “Headers and footers” under “More settings” in Chrome and Edge, “Print headers and footers” in Firefox.",
      },
      {
        question: "My pictures are missing.",
        answer: "They are not part of the HTML file: the file only names where they are. Save the page as a single file (“Web page, single file” in Chrome and Edge), or use a version of the document with the pictures written into it.",
      },
      {
        question: "Which page size wins when the document sets its own?",
        answer: "The one chosen here. The rules of this tool are added after those of the document.",
      },
    ],
    next: ["compress-pdf", "merge-pdf"],
  },
  {
    slug: "txt-to-pdf",
    title: "TXT to PDF",
    category: "to-pdf",
    icon: "FileType",
    tagline: "Turn plain text into a tidy PDF.",
    description: "Convert text files to PDF with the page size, font and spacing you choose.",
    accepts: ["text"],
    minFiles: 1,
    maxFiles: 20,
    batch: true,
    sizeClass: "office",
    workspace: { type: "files" },
    fields: [
      { key: "pageSize", type: "select", label: "Page size", choices: PAGE_SIZES, default: "a4" },
      { key: "orientation", type: "segmented", label: "Orientation", choices: PORTRAIT_LANDSCAPE, default: "portrait" },
      { key: "font", type: "select", label: "Font", choices: [FONT_CHOICES[2], FONT_CHOICES[0], FONT_CHOICES[1]], default: "mono" },
      { key: "fontSize", type: "number", label: "Font size", default: 11, min: 6, max: 36, unit: "pt" },
      {
        key: "lineHeight",
        type: "select",
        label: "Line spacing",
        choices: [
          { value: "1", label: "Single" },
          { value: "1.3", label: "1.3" },
          { value: "1.5", label: "1.5" },
          { value: "2", label: "Double" },
        ],
        default: "1.3",
        numeric: true,
      },
      { key: "margin", type: "number", label: "Margin", default: 20, min: 5, max: 60, unit: "mm" },
    ],
    actionLabel: "Convert to PDF",
    busyLabel: "Converting text to PDF",
    doneTitle: "Your text has been converted to PDF",
    steps: ["Select the text files.", "Choose the page size, font and spacing.", "Press Convert to PDF and download the result."],
    faq: [{ question: "Which characters are supported?", answer: "Latin, Greek and Cyrillic scripts and Chinese, Japanese and Korean characters. UTF-8, UTF-16 and Windows-1252 files are detected automatically." }],
    next: ["merge-pdf", "add-page-numbers"],
  },
  {
    slug: "epub-to-pdf",
    title: "EPUB to PDF",
    category: "to-pdf",
    icon: "BookOpen",
    tagline: "Convert e-books to PDF.",
    description: "Set an EPUB e-book on pages of the size you choose, on your own device, and save it as a PDF with its headings as bookmarks.",
    accepts: ["epub"],
    minFiles: 1,
    maxFiles: 5,
    batch: true,
    sizeClass: "office",
    workspace: { type: "files" },
    fields: [
      { key: "pageSize", type: "select", label: "Page size", choices: [PAGE_SIZES[3], PAGE_SIZES[0], PAGE_SIZES[1]], default: "a5" },
      { key: "orientation", type: "segmented", label: "Orientation", choices: PORTRAIT_LANDSCAPE, default: "portrait" },
      { key: "fontSize", type: "number", label: "Base font size", default: 11, min: 6, max: 30, unit: "pt" },
      { key: "margin", type: "number", label: "Margin", default: 15, min: 0, max: 50, unit: "mm" },
    ],
    actionLabel: "Convert to PDF",
    busyLabel: "Converting EPUB to PDF",
    doneTitle: "Your e-book has been converted to PDF",
    steps: ["Select the EPUB file.", "Choose the page and font size, and press Convert to PDF. The converter is fetched the first time; after that your browser has it.", "Download the PDF, and read what the result says about the book."],
    notes: [
      "An e-book has no pages: its text is set anew for the paper you choose. All of the text is kept, in its order, with what the book says its parts are - headings, lists, tables, quotations, verse in fixed lines - and how it marks words: italics, bold, small capitals, raised and lowered letters, sizes. Paragraphs are centred, justified, indented and spaced as the book's style sheets say, and a new page begins where the book asks for one and with every chapter file.",
      "The headings of the book become the bookmarks of the PDF. A link to the web works. A link inside the book - to a note, to a chapter - is plain text in the PDF, not a link, and the result says how many there were.",
      "Not kept: the fonts and the colours of the book - the text is set in Liberation Serif, Sans and Mono -, text that flows around a picture, columns and backgrounds, and whatever a script would do. Space between lines is that of a printed book, whatever the style sheet says.",
      "Pictures are placed in the PNG, JPEG, GIF and BMP formats. A picture in another format (WebP, SVG), a drawing written into the text, a formula, film and sound are left out; where the book says what a picture shows, those words stand in its place. The result names what a book had of these.",
      "Where a book sets its text to both edges, words are divided at the ends of lines, as in a printed book.",
      "A book that is protected against copying (DRM) cannot be read by anybody but the program of its shop, and is turned away.",
      OFFICE_SCRIPTS_NOTE,
    ],
    faq: [
      { question: "Can protected e-books be converted?", answer: "No. A book whose chapters are encrypted (DRM) can only be read by the program of the shop it came from. It is turned away when you choose it, with that reason. A book that only hides the fonts it brings is not protected in this sense, and is converted." },
      {
        question: "Will the PDF look like the book does in my reader?",
        answer:
          "It will read like it: the same text, headings, lists, tables and pictures, in the same order. It will not look the same: every reader sets a book in its own fonts and sizes, and this tool sets it in Liberation Serif on the paper you choose. Designed layouts - text around pictures, coloured boxes, fonts the book brings - are not kept.",
      },
      { question: "Do the links and the table of contents work?", answer: "The headings of the book are the bookmarks of the PDF, which every PDF reader shows as a list beside the pages. Links to the web work. Links inside the book - from a contents page to a chapter, from a number to its note - are plain text in the PDF." },
      { question: "How long does it take, and how large a book can it be?", answer: "A novel of 400 pages takes about a quarter of a minute on a computer and some 350 MB of memory; a book with many pictures takes more. When you choose a book the tool reads it and says what converting it will take, and asks first where that is much for the device." },
      { question: "Why is a converter fetched?", answer: `Setting text on pages needs far more program than the other tools: about ${OFFICE_DOWNLOAD_MB} MB, fetched when the first book is converted and kept by your browser after that - it is the converter of Word to PDF. Your book is not sent anywhere: the converter comes to your device, not the book to a server.` },
    ],
    next: ["compress-pdf"],
  },

  // ----------------------------------------------------------------- Convert from PDF
  {
    slug: "pdf-to-jpg",
    title: "PDF to JPG",
    category: "from-pdf",
    icon: "Image",
    tagline: "Save pages as JPG images.",
    description: "Convert every page to a JPG image, or extract the pictures embedded in the PDF.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 5,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: pdfToImageFields("jpg"),
    actionLabel: "Convert to JPG",
    busyLabel: "Converting PDF to JPG",
    doneTitle: "Your PDF has been converted to JPG",
    steps: ["Select the PDF.", "Choose whole pages or embedded images, and the resolution.", "Press Convert to JPG and download the images or a ZIP."],
    faq: [
      { question: "Which resolution should I choose?", answer: "Normal (150 dpi) suits screens and e-mail. Choose High (300 dpi) for printing." },
      {
        question: "What about very large pages?",
        answer: "A picture gets at most 40 million pixels, which is a sheet of A2 at 300 dpi. A larger sheet - a poster, a building plan - is drawn at a lower resolution, and the result says at which.",
      },
      {
        question: "Is anything left out of the pictures?",
        answer: "If something on a page could not be drawn, the result says so. Known today: Chinese, Japanese or Korean text in a font that is not stored in the PDF itself is not drawn yet.",
      },
    ],
    popular: true,
    next: ["jpg-to-pdf"],
  },
  {
    slug: "pdf-to-png",
    title: "PDF to PNG",
    category: "from-pdf",
    icon: "FileImage",
    tagline: "Save pages as lossless PNG images.",
    description: "Convert pages to sharp PNG images, optionally with a transparent background.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 5,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: pdfToImageFields("png"),
    actionLabel: "Convert to PNG",
    busyLabel: "Converting PDF to PNG",
    doneTitle: "Your PDF has been converted to PNG",
    steps: ["Select the PDF.", "Choose the resolution and whether the background is transparent.", "Press Convert to PNG and download the images or a ZIP."],
    faq: [
      { question: "PNG or JPG?", answer: "PNG keeps text and line art perfectly sharp and supports transparency. JPG files are smaller for photos." },
      {
        question: "What about very large pages?",
        answer: "A picture gets at most 40 million pixels, which is a sheet of A2 at 300 dpi. A larger sheet - a poster, a building plan - is drawn at a lower resolution, and the result says at which.",
      },
      {
        question: "Is anything left out of the pictures?",
        answer: "If something on a page could not be drawn, the result says so. Known today: Chinese, Japanese or Korean text in a font that is not stored in the PDF itself is not drawn yet.",
      },
    ],
    next: ["png-to-pdf"],
  },
  {
    slug: "pdf-to-powerpoint",
    title: "PDF to PowerPoint",
    category: "from-pdf",
    icon: "Presentation",
    tagline: "Turn pages into slides.",
    description: "Make a PowerPoint presentation of a PDF: one slide for every page, each showing the page exactly as it is.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 5,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: [],
    actionLabel: "Convert to PowerPoint",
    busyLabel: "Converting PDF to PowerPoint",
    doneTitle: "Your PDF has been converted to PowerPoint",
    steps: ["Select the PDF.", "Press Convert to PowerPoint.", "Download the presentation (.pptx), one for every PDF."],
    notes: [
      "Every slide is a picture of its page, drawn at 200 dots per inch: it looks exactly like the page - fonts, layout and all - and can be shown, moved, cropped and drawn over in PowerPoint. The text on it is part of the picture and cannot be changed there.",
      "The slides have the size of the first page. A page of another size is fitted into the slide and centred.",
    ],
    faq: [
      { question: "What slide size is used?", answer: "The size of the first PDF page, so the slides keep the proportions of your document." },
      {
        question: "Can I edit the text of the slides?",
        answer: "No. A PDF says where every letter stands, not which words form a paragraph or which font a program on your computer should use; text boxes made from it come out with other fonts and other line breaks than the page. This tool makes slides that look like the pages. To change words, put a text box of PowerPoint over them.",
      },
      {
        question: "How large does the presentation get?",
        answer: "A page of text takes about 50 kB, a page that is a photograph about 300 kB. Pages are stored without loss where that is small, and as JPEG pictures where they are photographs or noisy scans.",
      },
      {
        question: "Is anything left out of the slides?",
        answer: "If something on a page could not be drawn, the result says so. Known today: Chinese, Japanese or Korean text in a font that is not stored in the PDF itself is not drawn yet.",
      },
    ],
    next: ["powerpoint-to-pdf"],
  },
  {
    slug: "pdf-to-html",
    title: "PDF to HTML",
    category: "from-pdf",
    icon: "Code",
    tagline: "Convert a PDF to a web page.",
    description: "Convert a PDF to a single self-contained HTML file, either keeping the page layout or as flowing text.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 5,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: [
      {
        key: "mode",
        type: "segmented",
        label: "Output",
        choices: [
          { value: "layout", label: "Keep the layout", hint: "Pages look like the PDF." },
          { value: "flow", label: "Flowing text", hint: "A simple, responsive article." },
        ],
        default: "layout",
      },
      { key: "images", type: "toggle", label: "Include images", default: true },
    ],
    actionLabel: "Convert to HTML",
    busyLabel: "Converting PDF to HTML",
    doneTitle: "Your PDF has been converted to HTML",
    steps: ["Select the PDF.", "Choose whether to keep the layout.", "Press Convert to HTML and download the file."],
    faq: [
      { question: "Does the HTML need extra files?", answer: "No. Images are embedded in the file, so one .html file is all you need. It contains no scripts and no links to other addresses." },
      {
        question: "What is not converted?",
        answer: "The text of the pages and their pictures are. Drawings made of lines and shapes - charts, rules, the frames of a table - are not part of the web page, and fonts are replaced by similar ones of the device that shows it.",
      },
    ],
    next: ["html-to-pdf"],
  },
  {
    slug: "pdf-to-txt",
    title: "PDF to TXT",
    category: "from-pdf",
    icon: "FileType",
    tagline: "Extract all text from a PDF.",
    description: "Pull the text out of a PDF into a plain UTF-8 text file.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 10,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: [
      {
        key: "order",
        type: "segmented",
        label: "Text order",
        choices: [
          { value: "reading", label: "Reading order", hint: "Top to bottom, as you read the page." },
          { value: "raw", label: "As stored", hint: "The order used inside the file." },
        ],
        default: "reading",
      },
      {
        key: "pageBreaks",
        type: "select",
        label: "Between pages",
        choices: [
          { value: "marker", label: "A line such as --- Page 2 ---" },
          { value: "formfeed", label: "A form-feed character" },
          { value: "none", label: "Nothing" },
        ],
        default: "marker",
      },
      { key: "pages", type: "pages", label: "Pages", help: "Leave empty for all pages.", default: "", placeholder: "e.g. 1-3, 7" },
      ...localOcrFields,
    ],
    actionLabel: "Convert to TXT",
    busyLabel: "Extracting text",
    doneTitle: "The text has been extracted",
    steps: ["Select the PDF.", "Choose the text order and page separators.", "Press Convert to TXT and download the text file."],
    faq: [
      {
        question: "The result is empty. Why?",
        answer: "The PDF is probably a scan, which holds pictures instead of text. Turn on OCR to recognise the text.",
      },
      {
        question: "How good is the text recognition?",
        answer: "It reads printed English well from a clean scan of 200 dpi or more, and worse from photos, small print, handwriting and other languages - accented letters are often missed. It runs on your device like everything else: the pages are not sent anywhere. Pages that already have their text are not touched by it.",
      },
      {
        question: "What is the difference between the two text orders?",
        answer: "Reading order lays the text out as it stands on the page: rows from top to bottom, columns side by side, gaps as spaces. “As stored” gives the lines in the order the file holds them, which for some documents is the better order to read a column at a time.",
      },
      {
        question: "Is any text left out?",
        answer: "If text could not be read, the result says so. Known today: Chinese, Japanese or Korean text in a font that is not stored in the PDF itself is not read yet.",
      },
    ],
    next: ["txt-to-pdf"],
  },

  // ----------------------------------------------------------------- Edit
  {
    slug: "edit-pdf",
    title: "Edit PDF",
    category: "edit",
    icon: "PenLine",
    tagline: "Add text, images, shapes and notes.",
    description: "A full editor: type on the page, place images, draw shapes and freehand lines, highlight text, add notes and erase content.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "editor", tools: ["select", "text", "image", "rect", "ellipse", "line", "arrow", "ink", "highlight", "note", "erase"] },
    fields: [],
    actionLabel: "Save PDF",
    busyLabel: "Saving your changes",
    doneTitle: "Your PDF has been edited",
    steps: ["Select the PDF.", "Pick a tool from the toolbar and click or drag on the page.", "Press Save PDF and download the edited document."],
    faq: [
      {
        question: "Can I change text that is already in the PDF?",
        answer: "Use the eraser to remove the old text - it is deleted from the file, not just covered - then type the new text in its place. A filled rectangle only covers what is under it: what is covered stays in the file, so do not use that to hide anything confidential.",
      },
      {
        question: "What exactly does the eraser take out?",
        answer: "Letters whose middle lies under the eraser, the part of a picture under it, and drawings it covers completely; a link, comment or form field it touches goes as a whole. The place is left white unless you choose a colour. On a few pages - where a picture is stored inside the page's own instructions, or a pattern is painted under the eraser - the page is turned into a picture so that nothing stays underneath; the result tells you which pages.",
      },
      { question: "Can I undo?", answer: "Yes. Use the undo and redo buttons or Ctrl+Z and Ctrl+Y until you press Save PDF." },
    ],
    popular: true,
    next: ["compress-pdf", "protect-pdf"],
  },
  {
    slug: "add-text",
    title: "Add text",
    category: "edit",
    icon: "Type",
    tagline: "Type anywhere on a PDF.",
    description: "Click on a page and type. Choose the font, size and colour, then drag the text into place.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "editor", tools: ["select", "text", "date"] },
    fields: [],
    actionLabel: "Save PDF",
    busyLabel: "Adding your text",
    doneTitle: "Your text has been added",
    steps: ["Select the PDF.", "Click where the text should go and type.", "Press Save PDF and download the result."],
    faq: [{ question: "Can I fill in a form that has no fields?", answer: "Yes. That is exactly what this tool is for: click on each blank and type." }],
    next: ["add-signatures", "flatten-pdf"],
  },
  {
    slug: "add-images",
    title: "Add images",
    category: "edit",
    icon: "ImagePlus",
    tagline: "Place pictures and logos on pages.",
    description: "Insert JPG or PNG images, then move and resize them on the page.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "editor", tools: ["select", "image"] },
    fields: [],
    actionLabel: "Save PDF",
    busyLabel: "Adding your images",
    doneTitle: "Your images have been added",
    steps: ["Select the PDF.", "Choose an image and drag it into position.", "Press Save PDF and download the result."],
    faq: [{ question: "Are transparent PNGs supported?", answer: "Yes. Transparent areas stay transparent, which is ideal for logos and stamps." }],
    next: ["compress-pdf"],
  },
  {
    slug: "add-shapes",
    title: "Add shapes",
    category: "edit",
    icon: "Shapes",
    tagline: "Draw rectangles, ellipses, lines and arrows.",
    description: "Mark up a PDF with rectangles, ellipses, lines and arrows in any colour and thickness.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "editor", tools: ["select", "rect", "ellipse", "line", "arrow"] },
    fields: [],
    actionLabel: "Save PDF",
    busyLabel: "Adding your shapes",
    doneTitle: "Your shapes have been added",
    steps: ["Select the PDF.", "Choose a shape and drag on the page to draw it.", "Press Save PDF and download the result."],
    faq: [{ question: "Can shapes be filled?", answer: "Yes. Rectangles and ellipses can have a fill colour as well as an outline." }],
    next: ["flatten-pdf"],
  },
  {
    slug: "add-signatures",
    title: "Add signatures",
    category: "edit",
    icon: "Signature",
    tagline: "Draw or type your signature, or use a picture of it.",
    description: "Create a signature by drawing, typing or choosing a picture of it, and place it on any page.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "editor", tools: ["select", "signature", "text", "date"] },
    fields: [],
    actionLabel: "Save PDF",
    busyLabel: "Adding your signature",
    doneTitle: "Your signature has been added",
    steps: ["Select the PDF.", "Create your signature and click where it belongs.", "Press Save PDF and download the signed document."],
    faq: [{ question: "Is my signature stored?", answer: "No. It is created in your browser and put into your PDF there. It is not sent anywhere, and it is gone when you close the page." }],
    next: ["protect-pdf", "sign-pdf"],
  },
  {
    slug: "highlight-text",
    title: "Highlight text",
    category: "edit",
    icon: "Highlighter",
    tagline: "Highlight, underline or strike out text.",
    description: "Drag over text to highlight, underline or strike it out, or highlight every occurrence of a phrase at once.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "editor", tools: ["select", "highlight", "underline", "strikeout"], search: "highlight" },
    fields: [flattenAnnotationsField],
    actionLabel: "Save PDF",
    busyLabel: "Highlighting text",
    doneTitle: "Your highlights have been added",
    steps: ["Select the PDF.", "Drag over the text, or search for a phrase to highlight every match.", "Press Save PDF and download the result."],
    faq: [{ question: "Do the highlights follow the text?", answer: "Yes. Marks snap to the lines of text inside the area you drag, like in a desktop PDF reader." }],
    next: ["add-annotations", "flatten-pdf"],
  },
  {
    slug: "draw-on-pdf",
    title: "Draw on PDF",
    category: "edit",
    icon: "Pencil",
    tagline: "Sketch and write freehand.",
    description: "Draw freehand with your mouse, finger or pen in any colour and thickness.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "editor", tools: ["select", "ink"] },
    fields: [],
    actionLabel: "Save PDF",
    busyLabel: "Saving your drawing",
    doneTitle: "Your drawing has been added",
    steps: ["Select the PDF.", "Pick the pen and draw on the page.", "Press Save PDF and download the result."],
    faq: [{ question: "Does it work on tablets and phones?", answer: "Yes. Touch and pen input are supported." }],
    next: ["flatten-pdf"],
  },
  {
    slug: "add-annotations",
    title: "Add annotations",
    category: "edit",
    icon: "MessageSquare",
    tagline: "Comment with notes and review marks.",
    description: "Add sticky notes, text comments, highlights and shapes as standard PDF annotations that reviewers can reply to or remove.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "editor", tools: ["select", "note", "comment", "highlight", "underline", "strikeout", "rect", "ellipse", "arrow", "ink"] },
    fields: [authorField, flattenAnnotationsField],
    actionLabel: "Save PDF",
    busyLabel: "Adding annotations",
    doneTitle: "Your annotations have been added",
    steps: ["Select the PDF.", "Place notes, comments and marks on the pages.", "Press Save PDF and download the reviewed document."],
    faq: [{ question: "How is this different from Edit PDF?", answer: "Edit PDF changes the page itself. Annotations sit on top of the page as separate review marks, so other people can see who wrote them, reply, or delete them." }],
    next: ["flatten-pdf"],
  },
  {
    slug: "fill-pdf-forms",
    title: "Fill PDF forms",
    category: "edit",
    icon: "ClipboardList",
    tagline: "Fill in interactive PDF forms.",
    description: "Fill text fields, tick boxes and choose from lists in a PDF form, then save it filled in or flattened.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "forms" },
    fields: [{ key: "flatten", type: "toggle", label: "Lock the form after filling", help: "Flattens the fields so the answers can no longer be changed.", default: false }],
    actionLabel: "Save form",
    busyLabel: "Filling the form",
    doneTitle: "Your form has been filled in",
    steps: ["Select the PDF form.", "Type into the fields shown on the page.", "Press Save form and download the completed document."],
    faq: [{ question: "The tool says there are no fields. Now what?", answer: "The form is a flat document without interactive fields. Use Add text to type on top of it." }],
    next: ["add-signatures", "flatten-pdf"],
  },

  // ----------------------------------------------------------------- Security
  {
    slug: "protect-pdf",
    title: "Protect PDF",
    category: "security",
    icon: "Lock",
    tagline: "Encrypt a PDF with a password.",
    description: "Encrypt PDF files with AES-256 so that they can only be opened with your password.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 20,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: [
      { key: "password", type: "password", label: "Password to open the file", required: true, create: true },
      { key: "restrict", type: "toggle", label: "Also restrict what readers may do", help: "Sets a separate permissions password.", default: false, group: "Advanced" },
      { key: "ownerPassword", type: "password", label: "Permissions password", required: true, create: true, group: "Advanced", showWhen: { field: "restrict", is: true } },
      ...permissionFields("Advanced", true).map((field) => ({ ...field, showWhen: { field: "restrict", is: true } })),
      encryptionField,
    ],
    actionLabel: "Protect PDF",
    busyLabel: "Encrypting PDF",
    doneTitle: "Your PDF is now password protected",
    steps: ["Select the PDF files.", "Type a strong password, twice.", "Press Protect PDF and download the encrypted file."],
    faq: [
      { question: "What if I forget the password?", answer: "The file cannot be opened without it, and passwords are not stored anywhere. Keep it in a password manager." },
      { question: "How strong is the encryption?", answer: "AES with a 256-bit key, the strongest scheme the PDF standard defines. Its real strength depends on the password you choose." },
    ],
    popular: true,
    next: ["change-permissions"],
  },
  {
    slug: "unlock-pdf",
    title: "Unlock PDF",
    category: "security",
    icon: "LockOpen",
    tagline: "Remove a PDF password you know.",
    description: "Remove password protection and restrictions from PDFs you are allowed to open, so they no longer ask for a password.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 20,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: [],
    actionLabel: "Unlock PDF",
    busyLabel: "Unlocking PDF",
    doneTitle: "Your PDF has been unlocked",
    steps: ["Select the protected PDF.", "Enter its password when asked.", "Press Unlock PDF and download the file without protection."],
    faq: [
      { question: "Can you unlock a PDF without the password?", answer: "No. Passwords are never guessed or cracked. If a file needs a password to open, you have to enter it." },
      { question: "My PDF opens but cannot be printed or copied.", answer: "That file has restrictions but no open password. Unlocking removes them; only do this for documents you have the right to change." },
    ],
    next: ["protect-pdf", "merge-pdf"],
  },
  {
    slug: "sign-pdf",
    title: "Sign PDF",
    category: "security",
    icon: "FilePenLine",
    tagline: "Sign visibly, or digitally with a certificate.",
    description: "Place your signature on the document and, optionally, seal it with a cryptographic digital signature from your own certificate.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "editor", tools: ["select", "signature", "text", "date"] },
    fields: [
      {
        key: "certificate",
        type: "asset",
        label: "Certificate (.p12 or .pfx)",
        help: "Optional. Adds a digital signature that reveals any later change. The file, its password and its key are read on this device and go nowhere.",
        assetKey: "certificate",
        kinds: ["certificate"],
        buttonLabel: "Choose certificate",
        group: "Digital signature",
      },
      { key: "certificatePassword", type: "password", label: "Certificate password", group: "Digital signature", showWhen: { field: "certificate", filled: true } },
      { key: "signerName", type: "text", label: "Signer name", default: "", maxLength: 120, placeholder: "Optional", group: "Digital signature", showWhen: { field: "certificate", filled: true } },
      { key: "reason", type: "text", label: "Reason", default: "", maxLength: 200, placeholder: "e.g. Approval", group: "Digital signature", showWhen: { field: "certificate", filled: true } },
      { key: "location", type: "text", label: "Location", default: "", maxLength: 200, placeholder: "Optional", group: "Digital signature", showWhen: { field: "certificate", filled: true } },
      { key: "lockDocument", type: "toggle", label: "Certify: forbid any further changes", default: false, group: "Digital signature", showWhen: { field: "certificate", filled: true } },
    ],
    actionLabel: "Sign PDF",
    busyLabel: "Signing PDF",
    doneTitle: "Your PDF has been signed",
    steps: ["Select the PDF.", "Create your signature and place it. Add a certificate if you need a digital signature.", "Press Sign PDF and download the signed document."],
    notes: [
      "With a certificate and nothing placed on the pages, the signature is added to your file as it is: nothing else in it changes, and a signature it already carries stays valid. If you also place something on the pages, the file is written anew with it and then signed.",
      "A digital signature carries the time of this device. A time stamp from a time-stamping service is not added: that would be a request to another computer, and this tool makes none.",
    ],
    faq: [
      { question: "What is the difference between the two kinds of signature?", answer: "A visible signature is a picture of your signature on the page. A digital signature is cryptographic: it identifies the certificate holder and shows whether the file was changed afterwards." },
      {
        question: "Where do I get a certificate?",
        answer: "From a certificate authority or your organisation's IT department, as a .p12 or .pfx file with a password. It is read on this device, used for this one task and not kept; neither the file nor its password is sent anywhere.",
      },
      {
        question: "Which certificates can be used?",
        answer: "PKCS#12 files (.p12 or .pfx) with an RSA key of 2048 bits or more, or an elliptic-curve key on P-256 or P-384 - protected the current way (AES) or the older ways (Triple DES, RC2). The certificates of the issuers that the file brings are put into the signature with yours.",
      },
      {
        question: "Why does my PDF reader say that the signer could not be verified?",
        answer: "A reader trusts a signature when its certificate leads to an issuer the reader knows. With a certificate you made yourself, or one from an issuer the reader does not know, the signature is shown as intact and its signer as not verified, until that certificate is trusted in the reader. The reader decides that, not this tool.",
      },
      {
        question: "Can I sign a file that is signed already?",
        answer: "Yes - with a certificate, and without placing anything on the pages. Your signature is then added after the earlier one, which stays valid. A file whose signer certified it with “no changes allowed” cannot take another signature.",
      },
      {
        question: "What does “Certify” do?",
        answer: "It makes yours the signature that certifies the document and allows no change after it: a reader reports every later change, another signature included. Only the first signature of a document can certify it.",
      },
    ],
    next: ["protect-pdf"],
  },
  {
    slug: "redact-pdf",
    title: "Redact PDF",
    category: "security",
    icon: "EyeOff",
    tagline: "Permanently remove sensitive content.",
    description: "Black out text and images for good. Mark areas by hand or find e-mail addresses, phone numbers, card numbers and any phrase automatically.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 1,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "editor", tools: ["select", "redact"], search: "redact" },
    fields: [
      {
        key: "color",
        type: "segmented",
        label: "Redaction colour",
        choices: [
          { value: "#000000", label: "Black" },
          { value: "#ffffff", label: "White" },
        ],
        default: "#000000",
      },
      { key: "removeMetadata", type: "toggle", label: "Also remove document metadata", help: "Author, title and similar details can reveal what was redacted.", default: true },
      { key: "strictGraphics", type: "toggle", label: "Remove vector graphics touching a redaction", help: "Stricter, but may delete lines or backgrounds that only partly overlap.", default: false },
    ],
    actionLabel: "Redact PDF",
    busyLabel: "Redacting PDF",
    doneTitle: "Your PDF has been redacted",
    steps: ["Select the PDF.", "Drag over what must disappear, or search for text and patterns and review the matches.", "Press Redact PDF and download the cleaned document."],
    faq: [
      { question: "Is the content really removed?", answer: "Yes. Text under a redaction is deleted from the file and image pixels are destroyed, so nothing can be recovered by copying or by removing the black box." },
      { question: "What about scanned pages?", answer: "Draw boxes over the areas to hide; the pixels underneath are destroyed. Automatic search needs selectable text, so it cannot find words inside scans." },
      {
        question: "Does the search find every occurrence?",
        answer:
          "It finds a phrase wherever its letters stand in the text of a page, also across the end of a line and where a word is divided with a hyphen. It cannot find a word that the file breaks in two without a hyphen, text inside pictures, or text it cannot read. Look through the marks before you redact, and draw a box over anything the search missed.",
      },
      {
        question: "Why did a page become a picture?",
        answer:
          "After removing content, every changed page is read again to make sure that nothing under a mark is left and that the rest of the page is unchanged. A page for which that cannot be shown - for example one with a picture written into the page itself - is replaced by a picture of itself with the marks painted in, and the result says so. Its text can then no longer be selected.",
      },
      { question: "What happens to comments, links and form fields?", answer: "A comment, a link or a form field that a redaction touches is removed as a whole, together with what it says. Those that no redaction touches stay." },
    ],
    next: ["remove-metadata", "protect-pdf"],
  },
  {
    slug: "compare-pdf",
    title: "Compare PDFs",
    category: "security",
    icon: "GitCompare",
    tagline: "Find what changed between two versions.",
    description: "Compare two PDFs and get a side-by-side report with every added, removed and changed passage marked.",
    accepts: ["pdf"],
    minFiles: 2,
    maxFiles: 2,
    batch: false,
    sizeClass: "standard",
    workspace: { type: "compare" },
    fields: [
      {
        key: "mode",
        type: "segmented",
        label: "Comparison",
        choices: [
          { value: "text", label: "Text changes", hint: "Finds added, removed and changed wording." },
          { value: "overlay", label: "Content overlay", hint: "Lays the pages over each other. Works for scans and drawings." },
        ],
        default: "text",
      },
    ],
    actionLabel: "Compare",
    busyLabel: "Comparing documents",
    doneTitle: "The comparison is ready",
    steps: ["Select the old version and the new version.", "Choose a text comparison or a content overlay.", "Press Compare, read the change list and download the report."],
    faq: [
      { question: "What do the colours mean?", answer: "Red marks content that was removed or changed in the old version. Green marks content that was added or changed in the new version." },
      {
        question: "What exactly is compared?",
        answer:
          "“Text changes” compares the text of the two documents and shows their pages side by side, with the passages that differ marked. “Content overlay” compares what the pages look like, so it also finds changes in scans, pictures and drawings. Comments and what is typed into form fields are not part of the comparison, and the sheets of the report show the pages without them. Documents of up to 500 pages can be compared.",
      },
    ],
  },
  {
    slug: "change-permissions",
    title: "Change permissions",
    category: "security",
    icon: "ShieldCheck",
    tagline: "Control printing, copying and editing.",
    description: "Decide what readers may do with a PDF: printing, copying, editing, commenting and form filling. Enforced with a permissions password.",
    accepts: ["pdf"],
    minFiles: 1,
    maxFiles: 20,
    batch: true,
    sizeClass: "standard",
    workspace: { type: "files" },
    fields: [
      { key: "ownerPassword", type: "password", label: "Permissions password", help: "Needed later to change these permissions.", required: true, create: true },
      ...permissionFields("Allowed actions", false),
      { key: "allowAccessibility", type: "toggle", label: "Allow screen readers to read the text", default: true, group: "Allowed actions" },
      {
        key: "openPassword",
        type: "segmented",
        label: "Password to open the file",
        choices: [
          { value: "keep", label: "Keep as it is" },
          { value: "set", label: "Set a new one" },
          { value: "remove", label: "Remove" },
        ],
        default: "keep",
        group: "Opening the file",
      },
      { key: "userPassword", type: "password", label: "New open password", required: true, create: true, group: "Opening the file", showWhen: { field: "openPassword", is: "set" } },
      encryptionField,
    ],
    actionLabel: "Apply permissions",
    busyLabel: "Applying permissions",
    doneTitle: "The permissions have been applied",
    steps: ["Select the PDF files.", "Choose a permissions password and what readers may do.", "Press Apply permissions and download the result."],
    faq: [{ question: "How strong are these restrictions?", answer: "They are respected by PDF readers that follow the standard, such as Adobe Acrobat and browsers. They discourage copying and printing, but software that ignores the standard can bypass them. Use an open password to keep a file confidential." }],
    next: ["protect-pdf"],
  },
];

// --------------------------------------------------------------------------- where each tool runs

/**
 * The tools that process files in the visitor's browser, with the local engine (src/engine).
 * Every other tool uses the server of a development build until its phase has moved it.
 *
 * These are the 16 tools of phase 2 of the local-processing plan (docs/09-phase-2-plan.md,
 * section 3.1) - everything that rearranges, marks or protects a PDF without having to draw it -,
 * the 19 tools of phase 3 (docs/12-phase-3-plan.md): those that draw pages and read their
 * text, those that put something on pages - the editor, the form filler and Flatten PDF - and
 * those of its last step: TXT to PDF, PDF to HTML, Compress PDF, Optimize PDF, Compare PDF and
 * Redact PDF -, the three of step 4a (docs/17-phase-4-plan.md) that convert Office
 * documents with a module of their own: Word to PDF, Excel to PDF and PowerPoint to PDF - and
 * the tools of step 4b, which are built around what was there: Linearize PDF, PDF to
 * PowerPoint, Sign PDF and HTML to PDF, which is no work of the engine at all
 * (`PRINTED_TOOLS`) - and, since step 4c, EPUB to PDF: the worker writes a book as a Word
 * document, and the module of the Office tools sets its pages. With it every tool is local.
 */
export const LOCAL_TOOLS: ReadonlySet<string> = new Set<string>([
  "merge-pdf",
  "split-pdf",
  "remove-pages",
  "extract-pages",
  "organize-pdf",
  "rotate-pdf",
  "add-page-numbers",
  "add-watermark",
  "crop-pdf",
  "repair-pdf",
  "remove-metadata",
  "jpg-to-pdf",
  "png-to-pdf",
  "protect-pdf",
  "unlock-pdf",
  "change-permissions",
  "pdf-to-jpg",
  "pdf-to-png",
  "pdf-to-txt",
  "edit-pdf",
  "add-text",
  "add-images",
  "add-shapes",
  "add-signatures",
  "highlight-text",
  "draw-on-pdf",
  "add-annotations",
  "fill-pdf-forms",
  "flatten-pdf",
  "txt-to-pdf",
  "pdf-to-html",
  "compress-pdf",
  "optimize-pdf",
  "compare-pdf",
  "redact-pdf",
  "word-to-pdf",
  "excel-to-pdf",
  "powerpoint-to-pdf",
  "linearize-pdf",
  "pdf-to-powerpoint",
  "sign-pdf",
  "html-to-pdf",
  "epub-to-pdf",
]);

/**
 * The local tools whose PDF the browser itself writes: the document is shown in a frame without
 * rights and printed through the browser's own print dialog (src/lib/html-print.ts). No task of
 * the engine is started for them and no result is handed back: the engine does not know them.
 */
export const PRINTED_TOOLS: ReadonlySet<string> = new Set<string>(["html-to-pdf"]);

/**
 * The tools that left with step 4b of phase 4: PDF to Word, PDF to Excel and PDF to PDF/A. What
 * they made was not good enough for version 1 of the local application
 * (docs/08-local-processing-plan.md, section 6), so they never became local; they kept the
 * server path of development builds until the other tools had moved, and are gone from the
 * registry, the pages and the server since. Their addresses answer "not found". The list is
 * kept so that a test can hold that none of them comes back by accident.
 */
export const REMOVED_TOOLS: readonly string[] = ["pdf-to-word", "pdf-to-excel", "pdf-to-pdfa"];

/** Every tool, whatever the build. */
export const ALL_TOOLS: ToolDefinition[] = ENTRIES.map((entry) => ({
  ...entry,
  execution: LOCAL_TOOLS.has(entry.slug) ? "local" : "server",
}));

/**
 * What is wrong with a list of tools meant for a static build; empty when nothing is. A static
 * build has no server, so a tool that needs one must not be in it.
 */
export function staticBuildProblems(tools: ReadonlyArray<Pick<ToolDefinition, "slug" | "execution">>): string[] {
  const problems: string[] = [];
  for (const tool of tools) {
    if (tool.execution !== "local") {
      problems.push(`${tool.slug} still needs the server and must not be in a static build.`);
    }
  }
  return problems;
}

/** What is wrong with the lists above themselves; empty when nothing is. */
export function registryProblems(): string[] {
  const slugs = new Set(ENTRIES.map((entry) => entry.slug));
  const problems: string[] = [];
  for (const slug of LOCAL_TOOLS) {
    if (!slugs.has(slug)) {
      problems.push(`${slug} is listed as a place to run but is not a tool.`);
    }
  }
  for (const slug of PRINTED_TOOLS) {
    if (!LOCAL_TOOLS.has(slug)) {
      problems.push(`${slug} is printed by the browser and is not listed as local.`);
    }
  }
  for (const slug of REMOVED_TOOLS) {
    if (slugs.has(slug)) {
      problems.push(`${slug} was removed and is a tool again.`);
    }
  }
  return problems;
}

/**
 * The tools of this build: all of them where there is a server, only the local ones in a static
 * build. Pages, menus, counts and searches all read this list.
 */
export const TOOLS: ToolDefinition[] = STATIC_BUILD ? ALL_TOOLS.filter((tool) => tool.execution === "local") : ALL_TOOLS;

/** The categories that have a tool in this build. A static build holds the local tools only, so some are empty there. */
export const ACTIVE_CATEGORIES: ToolCategory[] = CATEGORIES.filter((category) => TOOLS.some((tool) => tool.category === category.id));

// --------------------------------------------------------------------------- lookups

const TOOL_BY_SLUG = new Map(TOOLS.map((tool) => [tool.slug, tool]));

export function getTool(slug: string): ToolDefinition | undefined {
  return TOOL_BY_SLUG.get(slug);
}

export function toolsInCategory(category: ToolCategoryId): ToolDefinition[] {
  return TOOLS.filter((tool) => tool.category === category);
}

export function getCategory(id: ToolCategoryId): ToolCategory {
  return CATEGORIES.find((category) => category.id === id) as ToolCategory;
}

export const POPULAR_TOOLS = TOOLS.filter((tool) => tool.popular);

/** Tools that can take a PDF as their only input: offered when a PDF is dropped on the homepage. */
export const PDF_INPUT_TOOLS = TOOLS.filter((tool) => tool.accepts.includes("pdf") && tool.minFiles <= 1);
