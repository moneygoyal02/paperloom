/** What a workspace view contributes to the job request. */
export interface WorkspacePayload {
  /** Extra options merged over the option form's values. */
  options: Record<string, unknown>;
  /** Accompanying files: engine asset key to upload id. */
  assets: Record<string, string>;
  /** False while the view still needs input from the user. */
  ready: boolean;
  /** Shown next to the action button while not ready. */
  hint: string | null;
}

export const EMPTY_PAYLOAD: WorkspacePayload = { options: {}, assets: {}, ready: true, hint: null };

export function samePayload(a: WorkspacePayload, b: WorkspacePayload): boolean {
  return a.ready === b.ready && a.hint === b.hint && JSON.stringify(a.options) === JSON.stringify(b.options) && JSON.stringify(a.assets) === JSON.stringify(b.assets);
}
