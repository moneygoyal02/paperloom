import type { PictureFact } from "@/engine/limits";

import type { UploadItem } from "./use-uploads";

/** What a workspace view contributes to the job request. */
export interface WorkspacePayload {
  /** Extra options merged over the option form's values. */
  options: Record<string, unknown>;
  /** Accompanying files that a view uploaded itself, for a tool that uses the server: engine asset key to upload id. */
  assets: Record<string, string>;
  /** Accompanying files that stay on this device, for a tool that works here: engine asset key to the file. */
  localAssets?: Record<string, UploadItem>;
  /** What the view knows of the pictures it places - their files and their pixels - for the estimate of a task on this device. */
  pictures?: PictureFact[];
  /** False while the view still needs input from the user. */
  ready: boolean;
  /** Shown next to the action button while not ready. */
  hint: string | null;
}

export const EMPTY_PAYLOAD: WorkspacePayload = { options: {}, assets: {}, ready: true, hint: null };

/** A picture that accompanies a task on this device - a watermark, a picture placed on a page - may be this large. */
export const LOCAL_ASSET_BYTES = 50 * 1024 * 1024;

/** Which file stands behind which key: enough to tell two sets of local files apart. */
function localKeys(payload: WorkspacePayload): string {
  return JSON.stringify(Object.entries(payload.localAssets ?? {}).map(([key, item]) => [key, item.localId]));
}

export function samePayload(a: WorkspacePayload, b: WorkspacePayload): boolean {
  return (
    a.ready === b.ready &&
    a.hint === b.hint &&
    JSON.stringify(a.options) === JSON.stringify(b.options) &&
    JSON.stringify(a.assets) === JSON.stringify(b.assets) &&
    localKeys(a) === localKeys(b) &&
    JSON.stringify(a.pictures ?? []) === JSON.stringify(b.pictures ?? [])
  );
}
