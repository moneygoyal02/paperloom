/**
 * The names of results the worker makes itself (src/engine/names.ts) follow the rules of the
 * engine (local-engine/crates/core/src/lib.rs, `stem` and `unique_name`). The examples here are
 * the examples of the engine's own test (`stems_and_unique_names`), and a few more: whoever
 * changes one side changes the other.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { stemOf, uniqueName } from "../../src/engine/names";

test("the name of a result starts with the name of its file, made safe", () => {
  // The engine's own examples.
  assert.equal(stemOf("report.final.pdf"), "report.final");
  assert.equal(stemOf(".hidden"), "hidden");
  assert.equal(stemOf("plain"), "plain");
  assert.equal(stemOf("a/b\\c:d.pdf"), "a_b_c_d");
  assert.equal(stemOf("  ...pdf"), "document");
  assert.equal(stemOf("Résumé – 履歴書.pdf"), "Résumé – 履歴書");
  // Several characters no file system accepts, one after the other, become one underscore.
  assert.equal(stemOf('what?*"is"<this>.pdf'), "what_is_this");
  assert.equal(stemOf("tab\tand\nline.pdf"), "tab_and_line");
  assert.equal(stemOf(""), "document");
  assert.equal(stemOf("___.pdf"), "document");
  // No longer than 120 characters - characters, not bytes and not halves of one.
  assert.equal(stemOf(`${"x".repeat(200)}.pdf`), "x".repeat(120));
  assert.equal([...stemOf(`${"😀".repeat(130)}.pdf`)].length, 120);
  assert.equal(stemOf(`${"😀".repeat(130)}.pdf`), "😀".repeat(120));
});

test("two results never have the same name, whatever the case of their letters", () => {
  const names: string[] = [];
  // The engine's own examples.
  assert.equal(uniqueName("a.pdf", names), "a.pdf");
  assert.equal(uniqueName("A.pdf", names), "A (2).pdf");
  assert.equal(uniqueName("a.pdf", names), "a (3).pdf");
  assert.deepEqual(names, ["a.pdf", "A (2).pdf", "a (3).pdf"]);
  // Only the letters A to Z count as their small ones: the engine compares names that way.
  assert.equal(uniqueName("É.pdf", names), "É.pdf");
  assert.equal(uniqueName("é.pdf", names), "é.pdf");
  // A name without an ending, and one that begins with a dot.
  assert.equal(uniqueName("notes", names), "notes");
  assert.equal(uniqueName("notes", names), "notes (2)");
  assert.equal(uniqueName(".pdf", names), ".pdf");
  assert.equal(uniqueName(".pdf", names), ".pdf (2)");
});
