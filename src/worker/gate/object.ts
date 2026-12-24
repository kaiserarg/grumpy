import { DurableObject } from "cloudflare:workers";
import type { Approval } from "../../gate/messages";
import type { Operation } from "../../gate/operations";
import type { Policy } from "../../gate/policy";
import type { OperationRecord, OperationState } from "../../gate/records";
import type { Signed } from "../../gate/sign";

/** Who asked for something: an agent's token, or a person for an undo. */
export type Asker = { id: string; name: string };
export type Ask = {
	server: { id: string; name: string };
	operation: Operation;
	policy: Policy;
	asker: Asker;
};
export type Filter = {
	askerId?: string;
	serverId?: string;
	states?: OperationState[];
	/** Only older than this operation. */
	before?: string;
	limit?: number;
};

const MIGRATIONS = [
	`
	CREATE TABLE operations (
		id TEXT PRIMARY KEY,
		server_id TEXT NOT NULL,
		asked_by TEXT NOT NULL,
		-- The token or person that asked, so an agent only sees its own.
		asker_id TEXT NOT NULL,
		operation TEXT NOT NULL,
		state TEXT NOT NULL,
		summary TEXT NOT NULL,
		plan TEXT,
		plan_hash TEXT,
		answer TEXT,
		answer_id TEXT,
		decided_by TEXT,
		undoable INTEGER NOT NULL DEFAULT 0,
		undone_by TEXT,
		undoes TEXT,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	CREATE INDEX operations_recent ON operations(created_at DESC);
	CREATE INDEX operations_state ON operations(state) WHERE state IN ('sent', 'waiting', 'approved');
	-- The highest sequence number sent to and seen from each server.
	CREATE TABLE sequences (server_id TEXT PRIMARY KEY, sent INTEGER NOT NULL, seen INTEGER NOT NULL);
	`,
];

/**
 * One per workspace, named by its id: the queue of operations, the live connections of its servers and of
 * open screens, and the workspace's signing key. Who may ask for what is checked before anything gets here.
 */
export class Gate extends DurableObject<Env> {
	/** Tests replace this to set the time. */
	clock = () => Date.now();

	constructor(state: DurableObjectState, env: Env) {
		super(state, env);
		state.blockConcurrencyWhile(async () => {
			const done = (await state.storage.get<number>("migrations")) ?? 0;
			for (const migration of MIGRATIONS.slice(done)) state.storage.sql.exec(migration);
			if (done < MIGRATIONS.length) await state.storage.put("migrations", MIGRATIONS.length);
		});
	}

	/** Stores it and sends it to the server. Answers at once: `wait` gives the result. */
	async ask(_ask: Ask): Promise<OperationRecord> {
		throw new Error("Not built yet");
	}

	/** The operation once it is no longer just sent or approved, or as it is after `ms`. */
	async wait(_operationId: string, _ms: number): Promise<OperationRecord | null> {
		throw new Error("Not built yet");
	}

	async get(_operationId: string): Promise<OperationRecord | null> {
		throw new Error("Not built yet");
	}

	/** Newest first. */
	async list(_filter: Filter): Promise<OperationRecord[]> {
		throw new Error("Not built yet");
	}

	/** Passes a phone's approval to the server, which checks it for itself. */
	async approve(
		_operationId: string,
		_approval: Signed<Approval>,
		_device: { publicKey: string; person: string },
	): Promise<{ ok: true; record: OperationRecord } | { ok: false; error: string }> {
		throw new Error("Not built yet");
	}

	async deny(_operationId: string, _person: string): Promise<OperationRecord | null> {
		throw new Error("Not built yet");
	}

	/** Which servers are connected now. */
	async online(): Promise<string[]> {
		throw new Error("Not built yet");
	}

	/** The workspace's public key, made on first use. A server keeps it from its enrollment on. */
	async publicKey(): Promise<string> {
		throw new Error("Not built yet");
	}

	/** Disconnects a server and forgets everything about it. */
	async dropServer(_serverId: string): Promise<void> {
		throw new Error("Not built yet");
	}

	/** For a deleted workspace: closes every connection and erases everything here. */
	async erase(): Promise<void> {
		throw new Error("Not built yet");
	}
}
