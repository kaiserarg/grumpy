import type { Answer, Plan, ServerInfo } from "./messages.ts";
import type { Operation } from "./operations.ts";
import type { Policy } from "./policy.ts";

/** How long an operation waits for its server, and for a person. Both count from `createdAt`. */
export const SENT_TIME = 10 * 60 * 1000;
export const WAITING_TIME = 24 * 60 * 60 * 1000;

/** What the app's API returns. Times are milliseconds since 1970. */

export type OperationState =
	/** Sent to the server, or kept until it is back online. */
	"sent" | "waiting" | "approved" | "done" | "refused" | "denied" | "expired" | "failed";

export type OperationRecord = {
	id: string;
	serverId: string;
	serverName: string;
	/** The agent's token by name, or the person for an undo. */
	askedBy: string;
	operation: Operation;
	state: OperationState;
	summary: string;
	plan: Plan | null;
	planHash: string | null;
	/** For looks, kept only until the agent has it. For changes, there is no output to keep. */
	answer: Answer | null;
	/** Who approved or denied it. */
	decidedBy: string | null;
	undoable: boolean;
	/** The operation that undid this one, and the one this undoes. */
	undoneBy: string | null;
	undoes: string | null;
	createdAt: number;
	updatedAt: number;
};

export type Server = {
	id: string;
	name: string;
	online: boolean;
	enrolledAt: number | null;
	lastSeenAt: number | null;
	about: ServerInfo | null;
	/** False when the workspace has more servers than its plan allows. Agents can't ask this one for anything. */
	inPlan: boolean;
	/** The service's rules for this server, or null when it uses the workspace's. */
	policy: Policy | null;
};

export type Device = {
	id: string;
	/** `keyId` of its public key. */
	key: string;
	/** For the command that accepts it on a server. */
	publicKey: string;
	name: string;
	person: string;
	mine: boolean;
	createdAt: number;
};

export type AgentToken = {
	id: string;
	name: string;
	/** Servers it may use. Null means every server in the workspace, new ones included. */
	serverIds: string[] | null;
	createdBy: string;
	createdAt: number;
	lastUsedAt: number | null;
};
