/**
 * The languages the reader of scanned pages knows.
 *
 * Tesseract reads a page with what it has learned about one language: a file of its own for
 * every language (`.traineddata`). This build ships English and nothing else, and the page says
 * so. The files are listed in scripts/engine-helpers.mjs; the manifest of the build names them,
 * and everything here follows that list - the choice the page offers, the file a worker
 * fetches for a job, the answer to a job that asks for a language the build does not have.
 * Adding a language is adding its file to that list and running `npm run build:helpers`; the
 * engine does not change and is not built again, because it hands the picture of a page to
 * whatever reader it is given.
 */
import { OCR_LANGUAGES, type EngineHelperName } from "./generated/manifest";
import { EngineError } from "./protocol";

export interface OcrLanguage {
  /** The name Tesseract knows the language by: "eng". */
  code: string;
  /** Its name for a visitor: "English". */
  name: string;
  /** The file of language data, by its name among the helpers of the build. */
  helper: EngineHelperName;
}

/** The languages of this build. The first is the one a job gets that names none. */
export const ocrLanguages: readonly OcrLanguage[] = OCR_LANGUAGES;

/**
 * The language a job is to be read in: the one its options name, or the first of the build. A
 * language this build has no data for is refused - a page read with the letters of another
 * language is worse than no text.
 */
export function ocrLanguageOf(options: Record<string, unknown>): OcrLanguage {
  const asked = options.ocrLanguage;
  if (asked === undefined || asked === null || asked === "") {
    return ocrLanguages[0];
  }
  const known = ocrLanguages.find((language) => language.code === asked);
  if (!known) {
    throw new EngineError({
      code: "INVALID_OPTIONS",
      message: `Text recognition reads ${ocrLanguageNames()} in this application. Choose ${ocrLanguages.length === 1 ? "that language" : "one of them"}, or turn text recognition off.`,
      detail: { field: "ocrLanguage" },
    });
  }
  return known;
}

/** The languages as a part of a sentence: "English", "English or German", "English, German or French". */
export function ocrLanguageNames(): string {
  const names = ocrLanguages.map((language) => language.name);
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}
