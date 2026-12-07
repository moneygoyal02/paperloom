/**
 * The chapters of an e-book, read into a tree.
 *
 * A chapter of an EPUB is a file of XHTML. A worker has no parser for it - the one a page has
 * (`DOMParser`) does not exist there -, and the books people have are not all well formed: a
 * tag that is never closed, an entity XML does not know, an ampersand that stands alone. So
 * this reader takes what it gets, the way a browser does: it never fails, it closes what was
 * left open, and it knows the entities of HTML.
 *
 * It keeps what a converter needs: the elements with their attributes, and the text between
 * them. Comments, instructions and the document type are passed over; what a script holds is
 * dropped, and what a style element holds is kept as its text.
 */

export interface MarkupElement {
  /** The name of the element in small letters, without a prefix: `svg:image` is `image`. */
  tag: string;
  /** The attributes by their names in small letters, prefixes kept: `xlink:href`, `epub:type`. */
  attributes: Record<string, string>;
  children: MarkupNode[];
}

export type MarkupNode = MarkupElement | string;

/** Elements that never hold anything, whether they are written as closed or not. */
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

/** Elements whose start ends a paragraph that is still open, as a browser ends it. */
const ENDS_A_PARAGRAPH = new Set([
  "address", "article", "aside", "blockquote", "div", "dl", "fieldset", "figure", "figcaption", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul",
]);

/** An element that is still open is ended by the start of one of these: a list item by the next one, a cell by the next cell. */
const ENDED_BY: Record<string, Set<string>> = {
  li: new Set(["li"]),
  dt: new Set(["dt", "dd"]),
  dd: new Set(["dt", "dd"]),
  tr: new Set(["tr", "tbody", "thead", "tfoot"]),
  td: new Set(["td", "th", "tr", "tbody", "thead", "tfoot"]),
  th: new Set(["td", "th", "tr", "tbody", "thead", "tfoot"]),
  thead: new Set(["tbody", "tfoot"]),
  tbody: new Set(["tbody", "tfoot"]),
  option: new Set(["option"]),
};

/**
 * The entities of HTML 4 by their names, which are the ones XHTML allows; the five of XML are
 * among them. Each name is followed by its character's number in base 36.
 */
const NAMED =
  "quot:y amp:12 apos:13 lt:1o gt:1q nbsp:4g iexcl:4h cent:4i pound:4j curren:4k yen:4l brvbar:4m sect:4n uml:4o copy:4p ordf:4q laquo:4r not:4s shy:4t reg:4u macr:4v deg:4w plusmn:4x sup2:4y sup3:4z acute:50 micro:51 para:52 middot:53 cedil:54 sup1:55 ordm:56 raquo:57 frac14:58 frac12:59 frac34:5a iquest:5b Agrave:5c Aacute:5d Acirc:5e Atilde:5f Auml:5g Aring:5h AElig:5i Ccedil:5j Egrave:5k Eacute:5l Ecirc:5m Euml:5n Igrave:5o Iacute:5p Icirc:5q Iuml:5r ETH:5s Ntilde:5t Ograve:5u Oacute:5v Ocirc:5w Otilde:5x Ouml:5y times:5z Oslash:60 Ugrave:61 Uacute:62 Ucirc:63 Uuml:64 Yacute:65 THORN:66 szlig:67 agrave:68 aacute:69 acirc:6a atilde:6b auml:6c aring:6d aelig:6e ccedil:6f egrave:6g eacute:6h ecirc:6i euml:6j igrave:6k iacute:6l icirc:6m iuml:6n eth:6o ntilde:6p ograve:6q oacute:6r ocirc:6s otilde:6t ouml:6u divide:6v oslash:6w ugrave:6x uacute:6y ucirc:6z uuml:70 yacute:71 thorn:72 yuml:73 OElig:9e oelig:9f Scaron:9s scaron:9t Yuml:ag fnof:b6 circ:jq tilde:kc Alpha:pd Beta:pe Gamma:pf Delta:pg Epsilon:ph Zeta:pi Eta:pj Theta:pk Iota:pl Kappa:pm Lambda:pn Mu:po Nu:pp Xi:pq Omicron:pr Pi:ps Rho:pt Sigma:pv Tau:pw Upsilon:px Phi:py Chi:pz Psi:q0 Omega:q1 alpha:q9 beta:qa gamma:qb delta:qc epsilon:qd zeta:qe eta:qf theta:qg iota:qh kappa:qi lambda:qj mu:qk nu:ql xi:qm omicron:qn pi:qo rho:qp sigmaf:qq sigma:qr tau:qs upsilon:qt phi:qu chi:qv psi:qw omega:qx thetasym:r5 upsih:r6 piv:ra ensp:6bm emsp:6bn thinsp:6bt zwnj:6bw zwj:6bx lrm:6by rlm:6bz ndash:6c3 mdash:6c4 lsquo:6c8 rsquo:6c9 sbquo:6ca ldquo:6cc rdquo:6cd bdquo:6ce dagger:6cg Dagger:6ch bull:6ci hellip:6cm permil:6cw prime:6cy Prime:6cz lsaquo:6d5 rsaquo:6d6 oline:6da frasl:6dg euro:6gc image:6j5 weierp:6jc real:6jg trade:6jm alefsym:6k5 larr:6mo uarr:6mp rarr:6mq darr:6mr harr:6ms crarr:6np lArr:6og uArr:6oh rArr:6oi dArr:6oj hArr:6ok forall:6ps part:6pu exist:6pv empty:6px nabla:6pz isin:6q0 notin:6q1 ni:6q3 prod:6q7 sum:6q9 minus:6qa lowast:6qf radic:6qi prop:6ql infin:6qm ang:6qo and:6qv or:6qw cap:6qx cup:6qy int:6qz there4:6r8 sim:6rg cong:6rp asymp:6rs ne:6sg equiv:6sh le:6sk ge:6sl sub:6te sup:6tf nsub:6tg sube:6ti supe:6tj oplus:6tx otimes:6tz perp:6ud sdot:6v9 lceil:6x4 rceil:6x5 lfloor:6x6 rfloor:6x7 lang:6y1 rang:6y2 loz:7gq spades:7kw clubs:7kz hearts:7l1 diams:7l2";

let entities: Map<string, string> | null = null;

function entityTable(): Map<string, string> {
  if (!entities) {
    entities = new Map();
    for (const pair of NAMED.split(" ")) {
      const colon = pair.indexOf(":");
      entities.set(pair.slice(0, colon), String.fromCodePoint(parseInt(pair.slice(colon + 1), 36)));
    }
  }
  return entities;
}

/** What a browser shows for the numbers 128 to 159, which old pages use for the characters of Windows. */
const WINDOWS_1252 = [
  0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161,
  0x203a, 0x153, 0x9d, 0x17e, 0x178,
];

/** Text with its entities written out. What looks like an entity and is none stays as it is written. */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) {
    return text;
  }
  return text.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});?/g, (whole, name: string) => {
    if (name.startsWith("#")) {
      const hexadecimal = name[1] === "x" || name[1] === "X";
      let code = parseInt(name.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
      if (code >= 0x80 && code <= 0x9f) {
        code = WINDOWS_1252[code - 0x80];
      }
      if (!(code > 0 && code <= 0x10ffff) || (code >= 0xd800 && code <= 0xdfff)) {
        return "\ufffd";
      }
      return String.fromCodePoint(code);
    }
    // A name counts when it is closed with a semicolon, as XML demands.
    return whole.endsWith(";") ? (entityTable().get(name) ?? whole) : whole;
  });
}

const isSpace = (code: number): boolean => code === 0x20 || code === 0x9 || code === 0xa || code === 0xd || code === 0xc;
const isNameStart = (code: number): boolean => (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f || code === 0x3a || code > 0x7f;

/** The name of an element without its prefix, in small letters. */
function localName(name: string): string {
  const colon = name.lastIndexOf(":");
  return (colon >= 0 ? name.slice(colon + 1) : name).toLowerCase();
}

/**
 * Read a document into a tree. The root is an element named "#document" that holds whatever
 * the text holds: this never throws, whatever it is given.
 */
export function parseMarkup(source: string): MarkupElement {
  const root: MarkupElement = { tag: "#document", attributes: {}, children: [] };
  const open: MarkupElement[] = [root];
  const length = source.length;
  let at = 0;

  const current = (): MarkupElement => open[open.length - 1];
  const addText = (text: string): void => {
    if (text === "") {
      return;
    }
    const children = current().children;
    const last = children[children.length - 1];
    if (typeof last === "string") {
      children[children.length - 1] = last + text;
    } else {
      children.push(text);
    }
  };

  while (at < length) {
    const tagAt = source.indexOf("<", at);
    if (tagAt < 0) {
      addText(decodeEntities(source.slice(at)));
      break;
    }
    if (tagAt > at) {
      addText(decodeEntities(source.slice(at, tagAt)));
    }
    at = tagAt;

    if (source.startsWith("<!--", at)) {
      const end = source.indexOf("-->", at + 4);
      at = end < 0 ? length : end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", at)) {
      const end = source.indexOf("]]>", at + 9);
      addText(source.slice(at + 9, end < 0 ? length : end));
      at = end < 0 ? length : end + 3;
      continue;
    }
    if (source.startsWith("<?", at)) {
      const end = source.indexOf("?>", at + 2);
      at = end < 0 ? length : end + 2;
      continue;
    }
    if (source.startsWith("<!", at)) {
      // A document type may hold a part in square brackets with ">" inside it.
      const bracket = source.indexOf("[", at);
      const close = source.indexOf(">", at);
      if (bracket >= 0 && close >= 0 && bracket < close) {
        const end = source.indexOf("]>", bracket);
        at = end < 0 ? length : end + 2;
      } else {
        at = close < 0 ? length : close + 1;
      }
      continue;
    }

    if (source.charCodeAt(at + 1) === 0x2f) {
      // An end tag: it ends the nearest open element of its name, and what was opened inside it.
      const close = source.indexOf(">", at + 2);
      const name = localName(source.slice(at + 2, close < 0 ? length : close).trim());
      at = close < 0 ? length : close + 1;
      for (let index = open.length - 1; index > 0; index -= 1) {
        if (open[index].tag === name) {
          open.length = index;
          break;
        }
      }
      continue;
    }

    if (!isNameStart(source.charCodeAt(at + 1))) {
      // A "<" that begins no tag is a character like any other.
      addText("<");
      at += 1;
      continue;
    }

    // A start tag: its name, then its attributes.
    let cursor = at + 1;
    while (cursor < length && !isSpace(source.charCodeAt(cursor)) && source[cursor] !== ">" && source[cursor] !== "/") {
      cursor += 1;
    }
    const tag = localName(source.slice(at + 1, cursor));
    const attributes: Record<string, string> = {};
    let closed = false;
    for (;;) {
      while (cursor < length && isSpace(source.charCodeAt(cursor))) {
        cursor += 1;
      }
      if (cursor >= length) {
        break;
      }
      if (source[cursor] === ">") {
        cursor += 1;
        break;
      }
      if (source[cursor] === "/") {
        closed = source[cursor + 1] === ">";
        cursor += 1;
        continue;
      }
      const nameStart = cursor;
      while (cursor < length && !isSpace(source.charCodeAt(cursor)) && source[cursor] !== "=" && source[cursor] !== ">" && !(source[cursor] === "/" && source[cursor + 1] === ">")) {
        cursor += 1;
      }
      const name = source.slice(nameStart, cursor).toLowerCase();
      while (cursor < length && isSpace(source.charCodeAt(cursor))) {
        cursor += 1;
      }
      let value = "";
      if (source[cursor] === "=") {
        cursor += 1;
        while (cursor < length && isSpace(source.charCodeAt(cursor))) {
          cursor += 1;
        }
        const quote = source[cursor];
        if (quote === '"' || quote === "'") {
          const end = source.indexOf(quote, cursor + 1);
          value = source.slice(cursor + 1, end < 0 ? length : end);
          cursor = end < 0 ? length : end + 1;
        } else {
          const valueStart = cursor;
          while (cursor < length && !isSpace(source.charCodeAt(cursor)) && source[cursor] !== ">") {
            cursor += 1;
          }
          value = source.slice(valueStart, cursor);
        }
      }
      if (name !== "" && !Object.hasOwn(attributes, name)) {
        attributes[name] = decodeEntities(value);
      }
      if (cursor === nameStart) {
        // Nothing was read: a character that fits nowhere. Step over it.
        cursor += 1;
      }
    }
    at = cursor;

    // What the start of this element ends, though no end tag said so.
    if (ENDS_A_PARAGRAPH.has(tag) && current().tag === "p") {
      open.length -= 1;
    }
    for (;;) {
      const ended = ENDED_BY[current().tag];
      if (open.length > 1 && ended?.has(tag)) {
        open.length -= 1;
      } else {
        break;
      }
    }

    const element: MarkupElement = { tag, attributes, children: [] };
    current().children.push(element);

    if (tag === "script" || tag === "style") {
      // What these hold is no markup: it runs to their end tag, whatever stands in it.
      if (!closed) {
        const pattern = tag === "script" ? /<\/(?:[A-Za-z0-9]+:)?script\s*>/i : /<\/(?:[A-Za-z0-9]+:)?style\s*>/i;
        pattern.lastIndex = 0;
        const rest = source.slice(at);
        const found = pattern.exec(rest);
        const inner = found ? rest.slice(0, found.index) : rest;
        if (tag === "style") {
          element.children.push(inner.replace(/^\s*<!\[CDATA\[/, "").replace(/\]\]>\s*$/, "").replace(/^\s*<!--/, "").replace(/-->\s*$/, ""));
        }
        at = found ? at + found.index + found[0].length : length;
      }
      continue;
    }
    if (!closed && !VOID.has(tag)) {
      open.push(element);
    }
  }
  return root;
}

/** The first element of a name below a node, in the order of the document; null where there is none. */
export function firstElement(node: MarkupElement, tag: string): MarkupElement | null {
  for (const child of node.children) {
    if (typeof child === "string") {
      continue;
    }
    if (child.tag === tag) {
      return child;
    }
    const inside = firstElement(child, tag);
    if (inside) {
      return inside;
    }
  }
  return null;
}

/** Every element of a name below a node, in the order of the document. */
export function allElements(node: MarkupElement, tag: string, found: MarkupElement[] = []): MarkupElement[] {
  for (const child of node.children) {
    if (typeof child !== "string") {
      if (child.tag === tag) {
        found.push(child);
      }
      allElements(child, tag, found);
    }
  }
  return found;
}

/** The elements directly inside a node, by name. */
export function childElements(node: MarkupElement, tag?: string): MarkupElement[] {
  return node.children.filter((child): child is MarkupElement => typeof child !== "string" && (tag === undefined || child.tag === tag));
}

/** All the text below a node, as it is written. */
export function textOf(node: MarkupNode): string {
  if (typeof node === "string") {
    return node;
  }
  let text = "";
  for (const child of node.children) {
    text += textOf(child);
  }
  return text;
}
