import type { Output, Plan } from "../../src/gate/messages.ts";
import type { Kind, Operation } from "../../src/gate/operations.ts";
import { containerExecutors } from "./containers.ts";
import { databaseDelete, databaseUpdate } from "./db/change.ts";
import { databaseInsert } from "./db/insert.ts";
import { readDatabase } from "./db/read.ts";
import { OutcomeUnknown } from "./db/safety.ts";
import { readSchema } from "./db/schema.ts";
import { type Change, type Context, type Draft, type Look, Refusal } from "./executor.ts";
import { fileExecutors } from "./files.ts";
import { hostExecutors } from "./host.ts";
import { hideInOutput, hideInPreview, hideSecrets } from "./secrets.ts";

type LookKind = Extract<
	Kind,
	| `host.${string}`
	| `${string}.list`
	| `${string}.read`
	| `database.schema`
	| `container.${"inspect" | "logs"}`
>;
type ChangeKind = Exclude<Kind, LookKind | "undo">;

/** What each package exports: its kinds, each with the code that does it. */
export type Executors = { [K in LookKind]?: Look<K> } & { [K in ChangeKind]?: Change<K> };

/** Every operation this server can do. Each package adds one line here, and nothing else in this file. */
export const executors: Executors = {
	"database.schema": readSchema,
	"database.read": readDatabase,
	...hostExecutors,
	...containerExecutors,
	"database.update": databaseUpdate,
	"database.delete": databaseDelete,
	"database.insert": databaseInsert,
	...fileExecutors(),
};

/**
 * Does operations of any kind. There are two: `runnerFor` does them here, and the helper's client passes
 * them to the root helper. Whoever calls it has settled policy and approval first.
 */
export type Runner<C extends Context = Context> = {
	look: (operation: Operation, context: C) => Promise<Output>;
	plan: (operation: Operation, context: C) => Promise<Draft>;
	run: (operation: Operation, plan: Plan, context: C) => Promise<void>;
};

/** Errors can quote what they failed on, such as a row or an address with its password. */
async function withoutSecrets<T>(work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (error) {
		// Its words are always the same, and whoever gets it must be able to tell it from a failure.
		if (error instanceof OutcomeUnknown) throw error;
		const text = hideSecrets(error instanceof Error ? error.message : "It failed").text;
		throw error instanceof Refusal ? new Refusal(text) : new Error(text);
	}
}

/**
 * Does operations in this process. An undo goes to whoever made the change, with what was saved then.
 * Secrets are hidden here, in one place for all, before a plan is hashed or anything is sent.
 */
export function runnerFor(all: Executors): Runner {
	const find = (kind: Kind): unknown => (Object.hasOwn(all, kind) ? all[kind as LookKind] : null);
	const change = (kind: Kind) => {
		const found = find(kind);
		if (!found || typeof found === "function") throw new Refusal(`This server can't do ${kind}`);
		return found as Change<Kind>;
	};
	const saved = async (operationId: string, context: Context) => {
		const point = await context.restorePoints.load(operationId);
		if (!point) throw new Refusal("There is no restore point for that operation on this server");
		return { data: point.data, change: change(point.kind) };
	};
	const draft = async (operation: Operation, context: Context): Promise<Draft> => {
		if (operation.kind !== "undo") return change(operation.kind).plan(operation, context);
		const { data, change: original } = await saved(operation.operationId, context);
		// What an undo replaces isn't saved, so it can't be undone itself.
		return { ...(await original.planUndo(data, context)), undoable: false };
	};
	return {
		look: (operation, context) =>
			withoutSecrets(async () => {
				const found = find(operation.kind);
				if (typeof found !== "function") {
					throw new Refusal(`This server can't do ${operation.kind}`);
				}
				return hideInOutput(await (found as Look<Kind>)(operation, context));
			}),
		plan: (operation, context) =>
			withoutSecrets(async () => {
				const found = await draft(operation, context);
				return {
					...found,
					summary: hideSecrets(found.summary).text,
					preview: hideInPreview(found.preview, operation),
				};
			}),
		run: (operation, plan, context) =>
			withoutSecrets(async () => {
				if (operation.kind !== "undo") return change(operation.kind).run(operation, plan, context);
				const { data, change: original } = await saved(operation.operationId, context);
				return original.runUndo(data, plan, context);
			}),
	};
}
