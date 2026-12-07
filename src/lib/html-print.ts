/**
 * HTML to PDF on the visitor's device: the document is shown in a frame without rights and
 * printed by the browser itself, through its print dialog, where the visitor chooses "Save as
 * PDF". Nothing is uploaded, and nothing the document names is fetched from anywhere.
 *
 * This file makes the document that goes into the frame. Three things keep it to itself:
 *
 * 1. What is taken out before it is shown (`prepareForPrint`): scripts, frames, plug-ins, film
 *    and sound, links to style sheets, and every address of a picture, a font or a file that is
 *    not written into the document itself - in its elements and in its styles. A web page saved
 *    as one file - pictures and styles inside it - loses nothing; one that points to files
 *    beside it or on the web loses those, and the page says so.
 * 2. A policy of its own, first thing in the document (`FRAME_POLICY`): styles written into the
 *    document, pictures and fonts written into it as `data:`, and nothing else. A frame takes
 *    over the policy of the page around it and may only add to it; this one closes what the
 *    page's policy leaves open for the site's own files - a relative address in the document
 *    would otherwise be asked of this site (measured in three browsers:
 *    docs/19-phase-4b-verification.md).
 * 3. The frame itself (html-source.tsx): `sandbox` without the right to run scripts, to send
 *    forms, to open windows or to leave - and `inert`, so that nothing in it can be clicked or
 *    reached with the keyboard: it is a picture of the document, and the thing that is printed.
 *
 * The first is tidiness - what is not there is not asked for, and can be counted and told. The
 * other two are the guard: a document that slipped something past the first would still fetch
 * nothing and run nothing.
 */

/** The paper sizes of the tool, in millimetres. */
export const PAPER: Record<string, { width: number; height: number; label: string }> = {
  a4: { width: 210, height: 297, label: "A4" },
  letter: { width: 215.9, height: 279.4, label: "US Letter" },
  a3: { width: 297, height: 420, label: "A3" },
  a5: { width: 148, height: 210, label: "A5" },
  legal: { width: 215.9, height: 355.6, label: "US Legal" },
};

/** The margins of the tool, in millimetres. */
export const MARGINS: Record<string, number> = { none: 0, small: 10, big: 20 };

export interface PrintSettings {
  pageSize: string;
  orientation: string;
  margin: string;
  printBackground: boolean;
}

/** What the options of the tool say, with what holds when one of them says nothing known. */
export function printSettings(values: Record<string, unknown>): PrintSettings {
  return {
    pageSize: typeof values.pageSize === "string" && values.pageSize in PAPER ? values.pageSize : "a4",
    orientation: values.orientation === "landscape" ? "landscape" : "portrait",
    margin: typeof values.margin === "string" && values.margin in MARGINS ? values.margin : "small",
    printBackground: values.printBackground !== false,
  };
}

/**
 * The policy of the document in the frame: nothing by default; styles as the document writes
 * them; pictures and fonts only where they are written into the document as `data:`.
 */
export const FRAME_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/** What the frame may do: be read and printed by this page (`allow-same-origin`), and show the print dialog (`allow-modals`). No scripts. */
export const FRAME_SANDBOX = "allow-same-origin allow-modals";

/** The rules the tool adds to the document: the paper, its margins, and whether backgrounds are printed. */
export function printRules(settings: PrintSettings): string {
  const paper = PAPER[settings.pageSize] ?? PAPER.a4;
  const [width, height] = settings.orientation === "landscape" ? [paper.height, paper.width] : [paper.width, paper.height];
  const margin = MARGINS[settings.margin] ?? MARGINS.small;
  const rules = [`@page { size: ${width}mm ${height}mm; margin: ${margin}mm; }`];
  if (settings.printBackground) {
    // Without this a browser leaves background colours and pictures out of a printout to save ink.
    rules.push("html, body, *, *::before, *::after { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }");
  }
  return rules.join("\n");
}

/** What was taken out of a document, counted. */
export interface LeftOut {
  /** Scripts: they are not run. */
  scripts: number;
  /** Pictures behind an address. */
  pictures: number;
  /** Style sheets behind an address: links to them, and `@import` rules. */
  styleSheets: number;
  /** Addresses inside the styles of the document: background pictures, fonts. */
  styleAddresses: number;
  /** Other pages inside the page, plug-ins, sound and film. */
  embedded: number;
}

export interface Prepared {
  /** The document for the frame. */
  document: string;
  leftOut: LeftOut;
  /** The document shows nothing: no text and nothing that is drawn. */
  empty: boolean;
  /** The title the printout gets: the document's own, or the name it was given here. */
  title: string;
}

const isData = (address: string): boolean => /^\s*data:/i.test(address);

/**
 * A short name for a document: its length and a checksum of its text. The page makes a frame of
 * its own for every document it shows, and knows the frames apart by this.
 */
export function documentKey(text: string): string {
  let sum = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    sum = Math.imul(sum ^ text.charCodeAt(index), 0x01000193);
  }
  return `${text.length}-${(sum >>> 0).toString(16)}`;
}

/** Whether a list of pictures for several screen sizes names only pictures written into the document. */
function onlyData(srcset: string): boolean {
  return srcset
    .split(/\s+/)
    .filter((token) => token !== "" && !/^\d+(\.\d+)?[wxh],?$/.test(token))
    .every((token) => isData(token));
}

/** Where a link may lead: to the web, to a mail program, to a telephone, or to a place in the document itself. */
const isDestination = (address: string): boolean => /^\s*(https?:|mailto:|tel:|#)/i.test(address);

/**
 * Styles without the addresses of other files: a rule that takes in another style sheet goes,
 * and where a picture or a font behind an address is named, `none` stands - which is what a
 * browser makes of a file it may not fetch. What is written into the styles themselves
 * (`data:`), and what points to a place in the document (`#...`), stays as it is.
 */
export function withoutAddresses(css: string): { css: string; addresses: number; imports: number } {
  let imports = 0;
  let addresses = 0;
  const inside = (address: string): boolean => isData(address) || address.trim().startsWith("#") || address.trim() === "";
  const cleaned = css
    .replace(/@import\s+(?:url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)|"[^"]*"|'[^']*')[^;]*(?:;|$)/gi, () => {
      imports += 1;
      return "";
    })
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^"'()\s][^()\s]*))\s*\)/gi, (whole: string, double?: string, single?: string, bare?: string) => {
      if (inside(double ?? single ?? bare ?? "")) {
        return whole;
      }
      addresses += 1;
      return "none";
    });
  return { css: cleaned, addresses, imports };
}

const XLINK = "http://www.w3.org/1999/xlink";

/** Elements whose content is text up to their own end tag, whatever stands in it. */
const HOLDS_TEXT_ONLY = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes"]);

const isBlank = (code: number): boolean => code === 0x20 || code === 0x9 || code === 0xa || code === 0xc || code === 0xd;
const isLetter = (code: number): boolean => (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);

/**
 * The text of a document without the event handlers written on its elements (`onclick="..."`).
 *
 * They are taken out of the document after it was read, like everything else that would run
 * (`prepareForPrint`). That is enough to keep them from running - a document that is only read
 * runs nothing - but not to keep a browser quiet: Brave judges such an attribute by the policy
 * of the page the moment it reads it, and writes an error into the console for each, twice
 * (seen with Brave 1.100, Chromium 158; Chrome 139 and Edge 159 say nothing). A page saved from
 * the web has hundreds of them. So they are taken out of the text first.
 *
 * The text is gone through the way a browser goes through it, as far as that takes to know
 * where a start tag is: remarks, the document type, and the elements whose content is text and
 * no markup are passed over. Only attributes of start tags are ever removed, and where it is
 * not certain what something is, it is left alone: what is left is removed after the reading,
 * as before.
 */
export function withoutHandlers(html: string): { html: string; removed: number } {
  if (!/[\s"'/]on[a-z]/i.test(html)) {
    return { html, removed: 0 };
  }
  const length = html.length;
  let result = "";
  let copied = 0;
  let removed = 0;
  let at = 0;
  while (at < length) {
    const open = html.indexOf("<", at);
    if (open < 0) {
      break;
    }
    const next = html.charCodeAt(open + 1);
    if (html.startsWith("<!--", open)) {
      if (html.startsWith("<!-->", open)) {
        at = open + 5;
      } else if (html.startsWith("<!--->", open)) {
        at = open + 6;
      } else {
        const plain = html.indexOf("-->", open + 4);
        const other = html.indexOf("--!>", open + 4);
        const end = plain >= 0 && (other < 0 || plain < other) ? plain + 3 : other >= 0 ? other + 4 : length;
        at = end;
      }
      continue;
    }
    if (html.startsWith("<![CDATA[", open)) {
      // Text inside a drawing; in ordinary markup a remark that ends earlier - then what follows it stays as it is.
      const end = html.indexOf("]]>", open + 9);
      at = end < 0 ? length : end + 3;
      continue;
    }
    if (next === 0x21 || next === 0x3f || next === 0x2f) {
      // The document type, a remark of another kind, an end tag: up to the next ">".
      const end = html.indexOf(">", open + 2);
      at = end < 0 ? length : end + 1;
      continue;
    }
    if (!isLetter(next)) {
      at = open + 1;
      continue;
    }

    let cursor = open + 1;
    while (cursor < length && !isBlank(html.charCodeAt(cursor)) && html[cursor] !== "/" && html[cursor] !== ">") {
      cursor += 1;
    }
    const tag = html.slice(open + 1, cursor).toLowerCase();
    for (;;) {
      while (cursor < length && (isBlank(html.charCodeAt(cursor)) || html[cursor] === "/")) {
        cursor += 1;
      }
      if (cursor >= length) {
        break;
      }
      if (html[cursor] === ">") {
        cursor += 1;
        break;
      }
      const nameStart = cursor;
      // The first character belongs to the name whatever it is - an "=" too.
      cursor += 1;
      while (cursor < length && !isBlank(html.charCodeAt(cursor)) && html[cursor] !== "/" && html[cursor] !== ">" && html[cursor] !== "=") {
        cursor += 1;
      }
      const name = html.slice(nameStart, cursor);
      let end = cursor;
      let look = cursor;
      while (look < length && isBlank(html.charCodeAt(look))) {
        look += 1;
      }
      if (html[look] === "=") {
        look += 1;
        while (look < length && isBlank(html.charCodeAt(look))) {
          look += 1;
        }
        const quote = html[look];
        if (quote === '"' || quote === "'") {
          const close = html.indexOf(quote, look + 1);
          end = close < 0 ? length : close + 1;
        } else {
          while (look < length && !isBlank(html.charCodeAt(look)) && html[look] !== ">") {
            look += 1;
          }
          end = look;
        }
        cursor = end;
      }
      // Every name that begins like one, as after the reading (`prepareForPrint`): better one attribute too many than one handler too few.
      if (/^on/i.test(name)) {
        result += html.slice(copied, nameStart);
        copied = end;
        removed += 1;
      }
    }
    at = cursor;
    if (tag === "plaintext") {
      break;
    }
    if (HOLDS_TEXT_ONLY.has(tag)) {
      const ends = new RegExp(`</${tag}(?=[\\s/>])`, "ig");
      ends.lastIndex = at;
      const found = ends.exec(html);
      at = found ? found.index : length;
    }
  }
  if (removed === 0) {
    return { html, removed };
  }
  return { html: result + html.slice(copied), removed };
}

/**
 * The text of a document with the address taken out of its `<base>` elements, where it has any.
 * Such an element says where relative addresses start from. It is removed like everything else
 * that speaks to the browser - but a browser already looks at it while it reads the text, finds
 * that the policy of this site forbids it, and writes an error into its console for every
 * reading. With the address gone before the text is read there is nothing to refuse.
 *
 * Text is changed here before a parser has said what is an element and what is not: the same
 * letters can stand in a text field or in a remark, where they are not a `<base>` element at
 * all. So the change is only kept when it is certain that nothing else was touched - when the
 * document, read both ways and without its `<base>` elements, is the same document. Otherwise
 * the text is read as it came, error in the console and all.
 */
function withoutBaseAddress(html: string): string {
  if (!/<base[\s/>]/i.test(html)) {
    return html;
  }
  const changed = html.replace(/(<base\b[^>]*?\s)href(?=[\s=/>])/gi, "$1data-was-href");
  if (changed === html) {
    return html;
  }
  // Read as parts of a page that is never shown: nothing in them is fetched, run or looked at by the policy.
  const rest = (source: string): string => {
    const holder = document.createElement("template");
    holder.innerHTML = source;
    holder.content.querySelectorAll("base").forEach((base) => base.remove());
    return holder.innerHTML;
  };
  return rest(changed) === rest(html) ? changed : html;
}

/**
 * The document for the frame: `html` as a browser reads it, without what would run, lead away
 * or be fetched; with the policy first, a title, and the rules of the tool last - after the
 * document's own, so that the paper chosen here is the paper that is used.
 */
export function prepareForPrint(html: string, settings: PrintSettings, name: string): Prepared {
  const parsed = new DOMParser().parseFromString(withoutBaseAddress(withoutHandlers(html).html), "text/html");
  const leftOut: LeftOut = { scripts: 0, pictures: 0, styleSheets: 0, styleAddresses: 0, embedded: 0 };
  const remove = (selector: string): number => {
    const found = [...parsed.querySelectorAll(selector)];
    found.forEach((element) => element.remove());
    return found.length;
  };

  leftOut.scripts += remove("script");
  // A style sheet behind an address; every other kind of link (icons, files to fetch ahead) goes without a word.
  leftOut.styleSheets += [...parsed.querySelectorAll("link")].filter((link) => /\bstylesheet\b/i.test(link.getAttribute("rel") ?? "")).length;
  remove("link");
  // Other pages inside the page, plug-ins - and film and sound, which a sheet of paper cannot play.
  leftOut.embedded += remove("iframe, frame, frameset, object, embed, applet, portal, fencedframe, video, audio");
  // What speaks to the browser instead of to the reader: another base for addresses, a policy, a jump elsewhere.
  remove("base, meta[http-equiv], meta[charset]");

  for (const element of [...parsed.querySelectorAll("*")]) {
    // (The names of the elements of a drawing keep their capitals.)
    const tag = element.localName.toLowerCase();
    for (const attribute of [...element.attributes]) {
      const key = attribute.name.toLowerCase();
      if (key.startsWith("on") || key === "srcdoc" || key === "ping" || key === "formaction" || key === "manifest" || (tag === "form" && key === "action")) {
        element.removeAttribute(attribute.name);
      }
    }
    let picture = false;
    if (tag === "img" || tag === "source" || tag === "input") {
      const src = element.getAttribute("src");
      if (src !== null && !isData(src)) {
        element.removeAttribute("src");
        picture = true;
      }
      const srcset = element.getAttribute("srcset");
      if (srcset !== null && !onlyData(srcset)) {
        element.removeAttribute("srcset");
        picture = true;
      }
    }
    if (tag === "a" || tag === "area") {
      const href = element.getAttribute("href");
      if (href !== null && !isDestination(href)) {
        element.removeAttribute("href");
      }
      // A link inside a drawing may be written the older way.
      const older = element.getAttributeNS(XLINK, "href");
      if (older !== null && !isDestination(older)) {
        element.removeAttributeNS(XLINK, "href");
      }
      element.removeAttribute("target");
      element.removeAttribute("download");
    }
    // Drawings: a picture inside one, and a shape taken from elsewhere.
    if (tag === "image" || tag === "feimage" || tag === "use") {
      for (const read of [() => element.getAttribute("href"), () => element.getAttributeNS(XLINK, "href")]) {
        const value = read();
        if (value !== null && !(tag === "use" ? value.trim().startsWith("#") : isData(value))) {
          element.removeAttribute("href");
          element.removeAttributeNS(XLINK, "href");
          picture = picture || tag !== "use";
        }
      }
    }
    const background = element.getAttribute("background");
    if (background !== null && !isData(background)) {
      element.removeAttribute("background");
      picture = true;
    }
    leftOut.pictures += picture ? 1 : 0;
    const inline = element.getAttribute("style");
    if (inline && /url\(|@import/i.test(inline)) {
      const cleaned = withoutAddresses(inline);
      leftOut.styleAddresses += cleaned.addresses;
      if (cleaned.css !== inline) {
        element.setAttribute("style", cleaned.css);
      }
    }
  }
  for (const style of parsed.querySelectorAll("style")) {
    const written = style.textContent ?? "";
    const cleaned = withoutAddresses(written);
    leftOut.styleAddresses += cleaned.addresses;
    leftOut.styleSheets += cleaned.imports;
    if (cleaned.css !== written) {
      style.textContent = cleaned.css;
    }
  }

  const head = parsed.head ?? parsed.documentElement.insertBefore(parsed.createElement("head"), parsed.documentElement.firstChild);
  const body = parsed.body ?? parsed.documentElement.appendChild(parsed.createElement("body"));
  // Does it show anything? Text that is not the text of a style sheet, or something that is drawn.
  let shown = body.querySelector("img[src], svg, canvas, table, hr, input, select, textarea, button") !== null;
  const texts = parsed.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node && !shown; node = texts.nextNode()) {
    shown = (node.nodeValue ?? "").trim() !== "" && node.parentElement?.closest("style, template") == null;
  }
  const title = parsed.title.trim() || name;
  parsed.title = title;
  const policy = parsed.createElement("meta");
  policy.setAttribute("http-equiv", "Content-Security-Policy");
  policy.setAttribute("content", FRAME_POLICY);
  head.insertBefore(policy, head.firstChild);
  const rules = parsed.createElement("style");
  rules.setAttribute("data-paperloom", "print");
  rules.textContent = printRules(settings);
  body.appendChild(rules);

  // The document says how it wants to be read - by the rules of today or by those of old pages - in its first line, which is kept.
  const kind = parsed.doctype;
  const firstLine = kind ? `<!DOCTYPE ${kind.name}${kind.publicId ? ` PUBLIC "${kind.publicId}"` : ""}${kind.systemId ? `${kind.publicId ? "" : " SYSTEM"} "${kind.systemId}"` : ""}>\n` : "";
  return { document: `${firstLine}${parsed.documentElement.outerHTML}`, leftOut, empty: !shown, title };
}

/** What was left out, in a sentence for the visitor; nothing when nothing was. */
export function leftOutInWords(leftOut: LeftOut): string[] {
  const counted = (count: number, one: string, many: string): string => (count === 1 ? one : `${count.toLocaleString("en-US")} ${many}`);
  const sentences: string[] = [];
  const behind: string[] = [];
  if (leftOut.pictures > 0) {
    behind.push(counted(leftOut.pictures, "one picture", "pictures"));
  }
  if (leftOut.styleSheets > 0) {
    behind.push(counted(leftOut.styleSheets, "one style sheet", "style sheets"));
  }
  if (leftOut.styleAddresses > 0) {
    behind.push(counted(leftOut.styleAddresses, "one picture or font named in the styles", "pictures or fonts named in the styles"));
  }
  if (behind.length > 0) {
    const list = behind.length === 1 ? behind[0] : `${behind.slice(0, -1).join(", ")} and ${behind[behind.length - 1]}`;
    const verb = behind.length === 1 && /^one /.test(behind[0]) ? "is" : "are";
    sentences.push(`Not shown: ${list} that ${verb} not part of this file but ${verb === "is" ? "lies" : "lie"} behind an address. Nothing is fetched from anywhere.`);
  }
  if (leftOut.embedded > 0) {
    sentences.push(`Left out: ${counted(leftOut.embedded, "one embedded page, plug-in or media file", "embedded pages, plug-ins or media files")}.`);
  }
  if (leftOut.scripts > 0) {
    sentences.push(`${counted(leftOut.scripts, "One script was", "scripts were")} not run: what a script would have written into the page is not there.`);
  }
  return sentences;
}

/** The characters a file of HTML is written in, as a browser finds them out: a mark at its start, what it says of itself, or what its bytes allow. */
export function decodeHtml(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
    return new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be").decode(bytes.subarray(2));
  }
  // What the file says in its first 1024 bytes, which are written in letters every encoding shares.
  let start = "";
  for (let index = 0; index < Math.min(bytes.length, 1024); index += 1) {
    start += String.fromCharCode(bytes[index]);
  }
  const named = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(start)?.[1];
  if (named && !/^utf-?16/i.test(named)) {
    try {
      return new TextDecoder(named).decode(bytes);
    } catch {
      // A name no browser knows: the bytes decide.
    }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}
