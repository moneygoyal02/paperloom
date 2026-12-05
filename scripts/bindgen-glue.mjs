// The JavaScript side of a module, as the application takes it: what wasm-bindgen writes,
// without the part that fetches the module. Shared by scripts/build-engine.mjs and
// scripts/build-office.mjs.

/**
 * The JavaScript wasm-bindgen writes can fetch its module itself. That part is cut out: one place
 * in the application fetches engine files (src/engine/assets.ts), and nothing else may.
 * `writtenBy` is the first line of the result, which says where the file comes from.
 */
export function withoutLoader(script, name, writtenBy) {
  const loaderStart = script.indexOf("async function __wbg_load(");
  const syncStart = script.indexOf("function initSync(");
  const asyncStart = script.indexOf("let __wbg_init_promise;");
  const exportLine = "export { initSync, __wbg_init as default };";
  if (loaderStart < 0 || syncStart < loaderStart || asyncStart < syncStart || !script.includes(exportLine)) {
    throw new Error(`The script written by wasm-bindgen for "${name}" does not have the expected layout.`);
  }
  const result = `${script.slice(0, loaderStart)}${script.slice(syncStart, asyncStart)}export { initSync };\n`;
  for (const forbidden of ["fetch(", "import.meta", "new URL(", "XMLHttpRequest", "importScripts"]) {
    if (result.includes(forbidden)) {
      throw new Error(`The script for "${name}" still contains "${forbidden}".`);
    }
  }
  return `${writtenBy}\n${result}`;
}

/** The type declarations that belong to it, without those of the part that was cut out. */
export function withoutLoaderTypes(declarations, name, writtenBy) {
  const start = declarations.indexOf("export type InitInput");
  const output = declarations.indexOf("export interface InitOutput");
  const asyncStart = declarations.lastIndexOf("/**", declarations.indexOf("export default function __wbg_init"));
  if (start < 0 || output < start || asyncStart < output) {
    throw new Error(`The type declarations written by wasm-bindgen for "${name}" do not have the expected layout.`);
  }
  return `${writtenBy}\n${declarations.slice(0, start)}${declarations.slice(output, asyncStart).trimEnd()}\n`;
}
