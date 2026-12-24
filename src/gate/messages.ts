import type { Operation } from "./operations.ts";
import type { Decision, Policy } from "./policy.ts";
import type { Signed } from "./sign.ts";

/**
 * What the service and a server's connector say to each other, over a WebSocket the connector opened.
 * Every message is signed. The receiver checks, in this order: signature, version, server, time, then that
 * `id` and `seq` are new, and saves them before acting.
 */
export type Envelope = {
	v: 1;
	serverId: string;
	id: string;
	/** Counts up by sender, across reconnects. */
	seq: number;
	issuedAt: number;
	/** Refused after this. At most five minutes after issuedAt. */
	expiresAt: number;
};
export const MAX_AGE = 5 * 60 * 1000;
/** How far apart two clocks may be. */
export const CLOCK_SKEW = 30 * 1000;

/** Service to connector. */
export type ToServer = Envelope &
	(
		| {
				type: "ask";
				operationId: string;
				operation: Operation;
				/** The service's own rules, which the connector joins with the server's file. */
				policy: Policy;
				/** Who asked: an agent's name, for the server's own log. */
				askedBy: string;
		  }
		| { type: "approved"; operationId: string; approval: Signed<Approval> }
		| { type: "denied"; operationId: string }
		/** The service has stored this answer, so the connector can stop sending it. */
		| { type: "received"; answerTo: string }
	);

/** Connector to service. `answer` is sent again after a reconnect until the service has it. */
export type ToService = Envelope &
	(
		| { type: "answer"; answerId: string; operationId: string; answer: Answer }
		| { type: "about"; about: ServerInfo }
	);

export type Answer =
	/** A change that waits. The plan is all a person sees and all they approve. */
	| { state: "waiting"; plan: Plan; planHash: string }
	| { state: "refused"; decision: Decision }
	| { state: "failed"; message: string }
	| {
			state: "done";
			/** What came back: text for the agent, already cleaned of secrets that were recognized. */
			output: Output;
			/** Whether a restore point exists, so that `undo` can work. */
			undoable: boolean;
			/** The plan it ran, for changes. For changes a rule let through, this is the only record of it. */
			plan: Plan | null;
	  };

export type Output =
	| { type: "text"; text: string; truncated: boolean; hidden: number }
	| {
			type: "rows";
			columns: string[];
			rows: (string | null)[][];
			truncated: boolean;
			/** How many secrets were replaced. */
			hidden: number;
	  }
	| { type: "nothing" };

export type ServerInfo = {
	hostname: string;
	version: string;
	/** Hash of the server's own policy file. */
	policyHash: string;
	/** The file's rules, to show in the app. Never taken from the app. */
	policy: Policy;
	databases: string[];
	/** Key ids of the phones this server trusts. */
	devices: string[];
	/** The oldest connector that can talk to this service ignores what it doesn't know. */
	paused: boolean;
};

/**
 * Exactly what will happen. Made on the server, which works it all out again when it runs and stops if
 * anything differs. Its hash covers every field, so what the person read is what they approved.
 */
export type Plan = {
	v: 1;
	operationId: string;
	serverId: string;
	operation: Operation;
	/** Hash of the server's file joined with the service's rules, when this was planned. */
	policyHash: string;
	decision: Decision;
	/** One sentence: "Change 37 rows in shop/public.orders". */
	summary: string;
	/** What it looks like before and after. Whole for files, and the first rows for databases. */
	preview: Preview;
	/** Hash of what is there now. For rows: of all of them, keys and values, in key order. */
	before: string | null;
	/** Hash of what will be there. */
	after: string | null;
	rows: number | null;
	undoable: boolean;
	createdAt: number;
};

export type Preview =
	| { type: "file"; path: string; before: string | null; after: string | null; mode: string | null }
	| {
			type: "rows";
			table: string;
			columns: string[];
			/** Which columns identify a row. */
			key: string[];
			changes: { before: (string | null)[] | null; after: (string | null)[] | null }[];
			/** Rows that aren't in `changes`. */
			more: number;
	  }
	| { type: "container"; name: string; image: string; from: string; to: string }
	/** A look that a rule makes wait. Nothing changes, and the plan's operation says all there is. */
	| { type: "look" };

/** Signed by a person's phone. The connector checks it against the phones its own owner accepted. */
export type Approval = {
	v: 1;
	operationId: string;
	serverId: string;
	planHash: string;
	issuedAt: number;
	/** At most APPROVAL_TIME after issuedAt. */
	expiresAt: number;
	nonce: string;
};
export const APPROVAL_TIME = 5 * 60 * 1000;

/**
 * Opening the connection. The service sends a random challenge, the connector signs it, and the service
 * answers with its own signature over the connector's challenge.
 */
export type Challenge = { type: "challenge"; challenge: string };
export type Hello = {
	v: 1;
	serverId: string;
	challenge: string;
	/** For the service to sign in return. */
	ownChallenge: string;
	/** The highest `seq` the connector has seen from the service. */
	lastSeq: number;
	/** The server's time. When it is off by more than CLOCK_SKEW, both sides would refuse every message. */
	now: number;
};
export type Welcome = { v: 1; serverId: string; challenge: string; lastSeq: number };

/** POST /api/connector/enroll, once per code. */
export type EnrollRequest = { code: string; publicKey: string; hostname: string };
export type EnrollResponse = { serverId: string; workspaceKey: string; serverName: string };
