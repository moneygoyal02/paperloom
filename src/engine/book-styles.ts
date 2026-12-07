/**
 * The style sheets of an e-book, as far as running text on paper needs them.
 *
 * A book says with CSS how it wants to look. Most of that is about a screen, and none of it is
 * needed to read the book; but some of it carries meaning a reader would miss: a line that is
 * centred, words in italics or small capitals that are marked by a class and not by an element,
 * a paragraph that is indented, a part that is not to be shown at all. Those are read here.
 *
 * What is understood: selectors made of element names, classes and identifiers, alone or
 * inside one another (`div.poem p`, `ul > li`), and lists of them. A selector with anything
 * else in it - a pseudo-class, an attribute, a neighbour - is passed over with its rule, as a
 * browser passes over what it does not know. Rules for a kind of screen (`@media` with a
 * condition) are passed over as well; fonts a book brings (`@font-face`) are not used.
 */
import type { MarkupElement } from "./markup";

/** The declarations of a rule: property names in small letters, values as written. */
export type Declarations = Record<string, string>;

interface Compound {
  tag: string | null;
  id: string | null;
  classes: string[];
}

interface Selector {
  /** From the outermost element to the one the rule is for. */
  parts: Compound[];
  /** `child[n]` says that part n must be the parent of part n + 1, not any element around it. */
  child: boolean[];
  specificity: number;
}

interface Rule {
  selector: Selector;
  declarations: Declarations;
  order: number;
}

/** Where the next of two characters stands outside quotes and brackets; -1 where there is none. */
function findOutside(text: string, wanted: string, from: number): number {
  let quote = "";
  let depth = 0;
  for (let at = from; at < text.length; at += 1) {
    const character = text[at];
    if (quote) {
      if (character === "\\") {
        at += 1;
      } else if (character === quote) {
        quote = "";
      }
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
    } else if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && wanted.includes(character)) {
      return at;
    }
  }
  return -1;
}

/** The brace that closes the one at `open`. */
function closingBrace(text: string, open: number): number {
  let depth = 0;
  let quote = "";
  for (let at = open; at < text.length; at += 1) {
    const character = text[at];
    if (quote) {
      if (character === "\\") {
        at += 1;
      } else if (character === quote) {
        quote = "";
      }
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
    } else if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        return at;
      }
    }
  }
  return text.length;
}

const SIDES = ["top", "right", "bottom", "left"] as const;

/** A value of several parts, split where spaces stand outside brackets. */
function partsOf(value: string): string[] {
  const parts: string[] = [];
  let from = 0;
  for (;;) {
    const space = findOutside(value, " \t\n", from);
    const part = (space < 0 ? value.slice(from) : value.slice(from, space)).trim();
    if (part) {
      parts.push(part);
    }
    if (space < 0) {
      return parts;
    }
    from = space + 1;
  }
}

const FONT_SIZE = /^(?:xx-small|x-small|small|medium|large|x-large|xx-large|smaller|larger|[\d.]+(?:px|pt|em|rem|ex|%|pc|cm|mm|in))$/;

/** Put one declaration into a record, with the short forms written out as the long ones. */
function declare(into: Declarations, property: string, value: string): void {
  if (property === "margin" || property === "padding") {
    const parts = partsOf(value);
    if (parts.length === 0 || parts.length > 4) {
      return;
    }
    const [top, right = top, bottom = top, left = right] = parts;
    const each = [top, right, bottom, left];
    SIDES.forEach((side, index) => {
      into[`${property}-${side}`] = each[index];
    });
    return;
  }
  if (property === "font") {
    // Style, variant and weight in any order, then the size - with a line height behind a stroke - and the families.
    const parts = partsOf(value);
    let index = 0;
    for (; index < parts.length; index += 1) {
      const part = parts[index].toLowerCase();
      const size = part.split("/")[0];
      if (FONT_SIZE.test(size)) {
        into["font-size"] = size;
        index += 1;
        break;
      }
      if (part === "italic" || part === "oblique") {
        into["font-style"] = part;
      } else if (part === "small-caps") {
        into["font-variant"] = part;
      } else if (part === "bold" || part === "bolder" || part === "lighter" || /^[1-9]00$/.test(part)) {
        into["font-weight"] = part;
      }
    }
    if (index < parts.length) {
      into["font-family"] = parts.slice(index).join(" ");
    }
    return;
  }
  if (property === "text-decoration-line") {
    into["text-decoration"] = value;
    return;
  }
  if (property === "list-style") {
    into["list-style-type"] = value;
    return;
  }
  if (property === "page-break-before" || property === "page-break-after") {
    const side = property.endsWith("before") ? "break-before" : "break-after";
    into[side] = /^(always|left|right)$/i.test(value) ? "page" : "auto";
    return;
  }
  into[property] = value;
}

/** What stands between the braces of a rule, or in a `style` attribute. */
export function parseDeclarations(text: string): Declarations {
  const declarations: Declarations = {};
  let from = 0;
  while (from < text.length) {
    const end = findOutside(text, ";", from);
    const one = end < 0 ? text.slice(from) : text.slice(from, end);
    from = end < 0 ? text.length : end + 1;
    const colon = one.indexOf(":");
    if (colon <= 0) {
      continue;
    }
    const property = one.slice(0, colon).trim().toLowerCase();
    const value = one
      .slice(colon + 1)
      .replace(/!\s*important\s*$/i, "")
      .trim();
    if (/^-?[a-z][a-z0-9-]*$/.test(property) && value !== "") {
      declare(declarations, property, value);
    }
  }
  return declarations;
}

const COMPOUND = /^([A-Za-z][A-Za-z0-9-]*|\*)?((?:[.#][A-Za-z_][\w-]*)*)$/;

function parseCompound(text: string): Compound | null {
  const match = COMPOUND.exec(text);
  if (!match || text === "") {
    return null;
  }
  const compound: Compound = { tag: match[1] && match[1] !== "*" ? match[1].toLowerCase() : null, id: null, classes: [] };
  for (const piece of match[2].match(/[.#][A-Za-z_][\w-]*/g) ?? []) {
    if (piece[0] === "#") {
      compound.id = piece.slice(1);
    } else {
      compound.classes.push(piece.slice(1));
    }
  }
  return compound;
}

function parseSelector(text: string): Selector | null {
  // A namespace before a name ("svg|image") and everything this reader does not judge.
  if (/[+~[\]:()|\\@]/.test(text)) {
    return null;
  }
  const tokens = text
    .replace(/\s*>\s*/g, " > ")
    .trim()
    .split(/\s+/);
  const parts: Compound[] = [];
  const child: boolean[] = [];
  let direct = false;
  for (const token of tokens) {
    if (token === ">") {
      if (parts.length === 0 || direct) {
        return null;
      }
      direct = true;
      continue;
    }
    const compound = parseCompound(token);
    if (!compound) {
      return null;
    }
    if (parts.length > 0) {
      child.push(direct);
    }
    parts.push(compound);
    direct = false;
  }
  if (parts.length === 0 || direct) {
    return null;
  }
  let specificity = 0;
  for (const part of parts) {
    specificity += (part.id ? 10_000 : 0) + part.classes.length * 100 + (part.tag ? 1 : 0);
  }
  return { parts, child, specificity };
}

/** The classes of an element, read once. */
const classesOf = (element: MarkupElement): string[] => {
  const written = element.attributes.class;
  return written ? written.split(/\s+/).filter(Boolean) : [];
};

function fits(compound: Compound, element: MarkupElement, classes: string[]): boolean {
  if (compound.tag && compound.tag !== element.tag) {
    return false;
  }
  if (compound.id && compound.id !== element.attributes.id) {
    return false;
  }
  for (const wanted of compound.classes) {
    if (!classes.includes(wanted)) {
      return false;
    }
  }
  return true;
}

/** Whether a rule is for an element that stands inside these elements, the outermost first. */
function applies(selector: Selector, around: MarkupElement[]): boolean {
  let depth = around.length - 1;
  for (let index = selector.parts.length - 2; index >= 0; index -= 1) {
    const part = selector.parts[index];
    if (selector.child[index]) {
      if (depth < 0 || !fits(part, around[depth], classesOf(around[depth]))) {
        return false;
      }
      depth -= 1;
      continue;
    }
    while (depth >= 0 && !fits(part, around[depth], classesOf(around[depth]))) {
      depth -= 1;
    }
    if (depth < 0) {
      return false;
    }
    depth -= 1;
  }
  return true;
}

/** The rules of a book, in the order they were given. */
export class BookStyles {
  private readonly byTag = new Map<string, Rule[]>();
  private readonly byClass = new Map<string, Rule[]>();
  private readonly byId = new Map<string, Rule[]>();
  private readonly forAny: Rule[] = [];
  private order = 0;

  /** How many rules were understood. */
  get size(): number {
    return this.order;
  }

  /** Read a style sheet. What is not understood in it is passed over; nothing here fails. */
  add(css: string): void {
    this.read(css.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/<!--|-->/g, " "), 0);
  }

  private read(css: string, depth: number): void {
    let at = 0;
    while (at < css.length) {
      const open = findOutside(css, "{", at);
      const semicolon = findOutside(css, ";", at);
      if (semicolon >= 0 && (open < 0 || semicolon < open)) {
        // A statement without braces: @import, @charset, @namespace - or something left over.
        at = semicolon + 1;
        continue;
      }
      if (open < 0) {
        return;
      }
      const close = closingBrace(css, open);
      const prelude = css.slice(at, open).trim();
      const body = css.slice(open + 1, close);
      at = close + 1;
      if (prelude.startsWith("@")) {
        // Rules for print and for every medium count; rules for a screen of some width do not.
        const media = /^@media\s+(.*)$/is.exec(prelude);
        if (media && depth < 4 && media[1].split(",").some((query) => /^(?:only\s+)?(?:all|print)$/i.test(query.trim()))) {
          this.read(body, depth + 1);
        }
        continue;
      }
      const declarations = parseDeclarations(body);
      if (Object.keys(declarations).length === 0) {
        continue;
      }
      let from = 0;
      while (from <= prelude.length) {
        const comma = findOutside(prelude, ",", from);
        const selector = parseSelector((comma < 0 ? prelude.slice(from) : prelude.slice(from, comma)).trim());
        from = comma < 0 ? prelude.length + 1 : comma + 1;
        if (selector) {
          this.keep({ selector, declarations, order: this.order });
          this.order += 1;
        }
      }
    }
  }

  private keep(rule: Rule): void {
    const last = rule.selector.parts[rule.selector.parts.length - 1];
    const put = (map: Map<string, Rule[]>, key: string): void => {
      const list = map.get(key);
      if (list) {
        list.push(rule);
      } else {
        map.set(key, [rule]);
      }
    };
    if (last.id) {
      put(this.byId, last.id);
    } else if (last.classes.length > 0) {
      put(this.byClass, last.classes[0]);
    } else if (last.tag) {
      put(this.byTag, last.tag);
    } else {
      this.forAny.push(rule);
    }
  }

  /**
   * What the rules say for an element that stands inside `around` (the outermost first): the
   * declarations of every rule that is for it, a later or a more particular one over an
   * earlier or a more general one. The element's own `style` attribute is not looked at here.
   */
  declarationsFor(element: MarkupElement, around: MarkupElement[]): Declarations {
    const classes = classesOf(element);
    const candidates: Rule[] = [...this.forAny, ...(this.byTag.get(element.tag) ?? [])];
    for (const name of classes) {
      const rules = this.byClass.get(name);
      if (rules) {
        candidates.push(...rules);
      }
    }
    if (element.attributes.id) {
      candidates.push(...(this.byId.get(element.attributes.id) ?? []));
    }
    const matching = candidates.filter((rule) => fits(rule.selector.parts[rule.selector.parts.length - 1], element, classes) && applies(rule.selector, around));
    if (matching.length === 0) {
      return {};
    }
    matching.sort((one, other) => one.selector.specificity - other.selector.specificity || one.order - other.order);
    const result: Declarations = {};
    for (const rule of matching) {
      Object.assign(result, rule.declarations);
    }
    return result;
  }
}

/**
 * A length of CSS in points. `em` is the size of the text it stands in, `basis` what a percentage
 * is a share of (null where a percentage means nothing), and `root` the size of the book's
 * ordinary text: a pixel is taken as the sixteenth of that, so that a book that says "16px"
 * for its text gets the size that was chosen for the PDF. Null for what is no length.
 */
export function lengthInPoints(value: string | undefined, em: number, root: number, basis: number | null = null): number | null {
  if (!value) {
    return null;
  }
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|pt|em|rem|ex|ch|%|pc|cm|mm|in|q)?$/i.exec(value.trim());
  if (!match) {
    return null;
  }
  const number = Number(match[1]);
  const unit = (match[2] ?? "").toLowerCase();
  const scale = root / 12;
  switch (unit) {
    case "":
      return number === 0 ? 0 : null;
    case "em":
      return number * em;
    case "rem":
      return number * root;
    case "ex":
    case "ch":
      return number * em * 0.5;
    case "%":
      return basis === null ? null : (number / 100) * basis;
    case "px":
      return number * 0.75 * scale;
    case "pt":
      return number * scale;
    case "pc":
      return number * 12 * scale;
    case "in":
      return number * 72 * scale;
    case "cm":
      return ((number * 72) / 2.54) * scale;
    case "mm":
      return ((number * 72) / 25.4) * scale;
    case "q":
      return ((number * 72) / 101.6) * scale;
    default:
      return null;
  }
}

const NAMED_SIZES: Record<string, number> = { "xx-small": 0.6, "x-small": 0.75, small: 0.89, medium: 1, large: 1.2, "x-large": 1.5, "xx-large": 2 };

/** The size of text in points that `font-size` asks for, given the size around it; null where it says nothing usable. */
export function fontSizeInPoints(value: string | undefined, parent: number, root: number): number | null {
  if (!value) {
    return null;
  }
  const word = value.trim().toLowerCase();
  if (word === "smaller") {
    return parent / 1.2;
  }
  if (word === "larger") {
    return parent * 1.2;
  }
  if (Object.hasOwn(NAMED_SIZES, word)) {
    return root * NAMED_SIZES[word];
  }
  const size = lengthInPoints(word, parent, root, parent);
  return size !== null && size > 0 ? size : null;
}
