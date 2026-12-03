import type { WebExtensionApi } from "@codexhost/shared-contracts";
import { activateWebHandoffs } from "./handoff-web.js";
import { activateWebPath } from "./path-web.js";
import { activateWebRoleRows } from "./role-web.js";

/** codexhost Web loads this module and calls `activate` once per activation. */
export function activate(api: WebExtensionApi): () => void {
  const stops = [activateWebHandoffs(api), activateWebPath(api), activateWebRoleRows(api)];
  return () => {
    for (const stop of stops) stop();
  };
}
