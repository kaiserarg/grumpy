import type { RunRequest } from "../../shared/llm.ts";
import type { Model } from "../../shared/model.ts";
import type { Hub } from "../hub.ts";
import type { Limit } from "../providers/adapter.ts";

/** Keeps the limits a provider reported in its response headers. */
export function reported(_hub: Hub, _provider: string, _model: string, _limits: Limit[]) {}

export type Room = {
	/** 0 plenty left, 1 about to run out. */
	pressure: number;
	/** A lot is left shortly before a reset. */
	spare: boolean;
	/** A hard quota is used up: a sentence that says which, and when it resets. */
	out: string | null;
};
/** What the quotas say about each model. Models with nothing to say are left out. */
export function quotaFor(_hub: Hub, _request: RunRequest, _models: Model[]): Map<string, Room> {
	return new Map();
}
