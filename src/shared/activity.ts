import type { Role } from "./schemas";

/**
 * Everything the activity log can hold, with what is stored for each. Admins read these details, so
 * never add a secret, token, password or email address. Name a person by `userId`: the log looks up
 * their name when it is read.
 */
export type Actions = {
	"workspace.created": Record<string, never>;
	"workspace.renamed": { from: string; to: string };
	"workspace.owner": { userId: string };
	"member.joined": { role: Role };
	"member.left": Record<string, never>;
	"member.removed": { userId: string };
	"member.role": { userId: string; role: Role };
	"invite.created": { role: Role; emailed?: boolean };
	"invite.revoked": { role: Role };
	"agent.created": { name: string };
	"agent.revoked": { name: string };
	"billing.plan": { plan: string };
	"billing.failed": Record<string, never>;
	"server.added": { server: string };
	"server.code": { server: string };
	"server.enrolled": { server: string };
	"server.renamed": { from: string; to: string };
	"server.rules": { server: string; own: boolean };
	"server.removed": { server: string };
	/** Not its name, which often has a person's name in it. */
	"device.added": Record<string, never>;
	"device.removed": { userId: string };
	/** An agent's token tried what only people may do. */
	"agent.refused": { agent: string; tried: "approve" | "deny" | "undo" | "other" };
	"rules.changed": { rules: number };
};
export type Action = keyof Actions;

/** One line of the log. `who` is a name: null means the app itself did it. */
export type Activity = {
	id: number;
	who: string | null;
	what: string;
	at: number;
	workspace: { id: string; name: string };
};
/** `next` is what to ask for to get the page after this one, or null at the end. */
export type ActivityPage = { activity: Activity[]; next: number | null };

const SENTENCES: { [A in Action]: (details: Actions[A], whom: string) => string } = {
	"workspace.created": () => "created the workspace",
	"workspace.renamed": ({ from, to }) => `renamed the workspace from “${from}” to “${to}”`,
	"workspace.owner": (_, whom) => `made ${whom} the owner`,
	"member.joined": ({ role }) => `joined as ${a(role)}`,
	"member.left": () => "left the workspace",
	"member.removed": (_, whom) => `removed ${whom}`,
	"member.role": ({ role }, whom) => `made ${whom} ${a(role)}`,
	"invite.created": ({ role, emailed }) =>
		emailed ? `emailed an invite to join as ${a(role)}` : `created a link to join as ${a(role)}`,
	"invite.revoked": ({ role }) => `cancelled an invite to join as ${a(role)}`,
	"agent.created": ({ name }) => `made a token for the agent “${name}”`,
	"agent.revoked": ({ name }) => `revoked the token of the agent “${name}”`,
	"billing.plan": ({ plan }) => `changed the plan to ${plan}`,
	"billing.failed": () => "couldn't collect a payment",
	"server.added": ({ server }) => `added the server “${server}”`,
	"server.code": ({ server }) => `made a new code to connect “${server}”`,
	"server.enrolled": ({ server }) => `connected the server “${server}”`,
	"server.renamed": ({ from, to }) => `renamed the server “${from}” to “${to}”`,
	"server.rules": ({ server, own }) =>
		own ? `changed the rules for “${server}”` : `made “${server}” follow the workspace's rules`,
	"server.removed": ({ server }) => `removed the server “${server}”`,
	"device.added": () => "paired a device for approvals",
	"device.removed": (_, whom) => `removed an approval device of ${whom}`,
	"agent.refused": ({ agent, tried }) =>
		`refused the agent “${agent}”, which tried to ${TRIED[tried]} with its token`,
	"rules.changed": ({ rules }) =>
		`changed what agents may do, now with ${rules} ${rules === 1 ? "rule" : "rules"}`,
};

const TRIED = {
	approve: "approve an operation",
	deny: "deny an operation",
	undo: "undo an operation",
	other: "use the app",
};

const a = (role: Role) => (role === "member" ? "a member" : `an ${role}`);

/** What happened, in plain words that follow the person's name. */
export function sentence<A extends Action>(action: A, details: Actions[A], whom: string) {
	return SENTENCES[action]?.(details, whom) ?? action;
}
