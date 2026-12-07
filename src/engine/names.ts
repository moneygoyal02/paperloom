/**
 * The names of results the worker makes itself - of the tools whose files are not written by the
 * engine (web-view.ts, slides.ts). The rules are the engine's own
 * (local-engine/crates/core/src/lib.rs, `stem` and `unique_name`), so that a result is named the
 * same way whoever wrote it; tests/engine/names.test.ts holds the two to the same examples.
 */

/** Characters no file system accepts. */
const UNSAFE = '<>:"/\\|?*';

/**
 * The name without its last ending, made safe as part of a file name: `report.final.pdf` gives
 * `report.final`. Characters no file system accepts become an underscore.
 */
export function stemOf(name: string): string {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  let cleaned = "";
  let replaced = false;
  for (const character of base) {
    if ((character.codePointAt(0) as number) < 0x20 || UNSAFE.includes(character)) {
      if (!replaced) {
        cleaned += "_";
      }
      replaced = true;
    } else {
      cleaned += character;
      replaced = false;
    }
  }
  const trimmed = [...cleaned.replace(/^[ ._]+|[ ._]+$/g, "")].slice(0, 120).join("");
  return trimmed === "" ? "document" : trimmed;
}

/** Capital letters of the Latin alphabet count as their small ones, and no others: as the engine compares names. */
const lowered = (name: string): string => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/**
 * A name none of the earlier results has: a second `report.pdf` becomes `report (2).pdf`.
 * `taken` holds the names in use; the new one is added to it.
 */
export function uniqueName(wanted: string, taken: string[]): string {
  const dot = wanted.lastIndexOf(".");
  const [base, ending] = dot > 0 ? [wanted.slice(0, dot), wanted.slice(dot)] : [wanted, ""];
  let candidate = wanted;
  for (let counter = 2; taken.some((name) => lowered(name) === lowered(candidate)); counter += 1) {
    candidate = `${base} (${counter})${ending}`;
  }
  taken.push(candidate);
  return candidate;
}
