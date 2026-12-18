/**
 * How much a visitor's browser fetches, once, before the first Office document or e-book is
 * converted: the Office module, its fonts and the decoder that unpacks them, in whole megabytes.
 * Said on the pages of those tools and in the registry; kept apart from the registry so that
 * the workspace, which runs in the browser, can read it without the registry.
 */
import { ENGINE_MANIFEST } from "@/engine/generated/manifest";

export const OFFICE_DOWNLOAD_MB = Math.round((ENGINE_MANIFEST.office.module.bytes + ENGINE_MANIFEST.office.fonts.bytes + ENGINE_MANIFEST.modules.brotli.brotliBytes) / 1_000_000);
