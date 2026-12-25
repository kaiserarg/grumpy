import type { Hub } from "../hub.ts";
import { Files } from "./files.ts";
import type { Runner } from "./runner.ts";

export type { Loan } from "./runner.ts";

const all = new WeakMap<Hub, Files>();

/** The hub's model files. `options` count the first time only; tests use them. */
export function localFiles(hub: Hub, options?: ConstructorParameters<typeof Files>[1]): Files {
	let files = all.get(hub);
	if (!files) {
		files = new Files(hub, options);
		all.set(hub, files);
	}
	return files;
}
export const localModels = (hub: Hub): Runner => localFiles(hub).runner;
