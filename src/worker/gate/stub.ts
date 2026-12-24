import { exports } from "cloudflare:workers";

/** The workspace's Gate. Check first that the caller may use this workspace. */
export const gateOf = (workspaceId: string) => exports.Gate.getByName(workspaceId);
