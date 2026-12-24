import type { Output, Plan, Preview } from "../../src/gate/messages.ts";
import type { Kind, OperationOf } from "../../src/gate/operations.ts";

/** What each executor gets. It never sees policy or signatures: by the time it runs, those are settled. */
export type Context = {
	operationId: string;
	settings: Settings;
	restorePoints: RestorePoints;
	/** Aborted when the time for this operation is up. */
	signal: AbortSignal;
};

/** Looks at something. Returns what it found; hiding secrets happens after. */
export type Look<K extends Kind> = (operation: OperationOf<K>, context: Context) => Promise<Output>;

/** The parts of a plan that only the executor can know. */
export type Draft = Pick<Plan, "summary" | "before" | "after" | "rows" | "undoable"> & {
	preview: Preview;
};

export type Change<K extends Kind> = {
	/** Works out exactly what would happen, without changing anything. Throws `Refusal` when it can't be done safely. */
	plan: (operation: OperationOf<K>, context: Context) => Promise<Draft>;
	/**
	 * Does it, only if `plan.before` and `plan.rows` still hold: checks and changes under one lock or in one
	 * transaction. Saves a restore point first. If that can't be saved, nothing changes.
	 */
	run: (operation: OperationOf<K>, plan: Plan, context: Context) => Promise<void>;
	/** The same two for taking it back, from what was saved. Refuses if somebody changed it since. */
	planUndo: (saved: unknown, context: Context) => Promise<Draft>;
	runUndo: (saved: unknown, plan: Plan, context: Context) => Promise<void>;
};

/** Something that must not go ahead, with the reason in words for the agent and the person. */
export class Refusal extends Error {}

/** Restore points, by operation id. They stay on this server. */
export type RestorePoints = {
	/** Returns only once it is safely on disk. */
	save: (operationId: string, kind: Kind, data: unknown) => Promise<void>;
	load: (operationId: string) => Promise<{ kind: Kind; data: unknown } | null>;
};

/** /etc/airlock/connector.json. Owned by root, and only ever changed on the server itself. */
export type Settings = {
	serverId: string;
	/** Where the service is, such as https://example.com. */
	service: string;
	workspaceKey: string;
	/** Folders agents may be let into at all. The policy decides within them. */
	folders: string[];
	databases: Record<string, { readUrl: string; writeUrl: string }>;
	dockerSocket: string | null;
	/** Phones that may approve, accepted with a command on this server. */
	devices: { key: string; publicKey: string; name: string }[];
	/** Where restore points, the journal and keys are kept. */
	stateFolder: string;
};
