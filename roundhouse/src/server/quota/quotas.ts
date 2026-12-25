import type { Hub } from "../hub.ts";
import type { Limit } from "../providers/adapter.ts";

/** Keeps the limits a provider reported in its response headers. */
export function reported(_hub: Hub, _provider: string, _model: string, _limits: Limit[]) {}
