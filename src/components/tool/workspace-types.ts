import type { PictureFact } from "@/engine/limits";

import type { ChosenFile } from "./use-chosen-files";

/** What a workspace view contributes to the task. */
export interface WorkspacePayload {
  /** Extra options merged over the option form's values. */
  options: Record<string, unknown>;
  /** Files that accompany the task and that a view took itself - the pictures placed on pages -, by the name the engine looks them up by. */
  assets: Record<string, ChosenFile>;
  /** What the view knows of the pictures it places - their files and their pixels - for the estimate of the task. */
  pictures?: PictureFact[];
  /** False while the view still needs input from the user. */
  ready: boolean;
  /** Shown next to the action button while not ready. */
  hint: string | null;
}

export const EMPTY_PAYLOAD: WorkspacePayload = { options: {}, assets: {}, ready: true, hint: null };

/** A picture that accompanies a task - a watermark, a picture placed on a page - may be this large. */
export const ASSET_BYTES = 50 * 1024 * 1024;

/** Which file stands behind which key: enough to tell two sets of files apart. */
function assetKeys(payload: WorkspacePayload): string {
  return JSON.stringify(Object.entries(payload.assets).map(([key, item]) => [key, item.localId]));
}

export function samePayload(a: WorkspacePayload, b: WorkspacePayload): boolean {
  return a.ready === b.ready && a.hint === b.hint && JSON.stringify(a.options) === JSON.stringify(b.options) && assetKeys(a) === assetKeys(b) && JSON.stringify(a.pictures ?? []) === JSON.stringify(b.pictures ?? []);
}
