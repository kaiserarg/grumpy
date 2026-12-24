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
	"rules.changed": ({ rules }) =>
		`changed what agents may do, now with ${rules} ${rules === 1 ? "rule" : "rules"}`,
};

const a = (role: Role) => (role === "member" ? "a member" : `an ${role}`);

/** What happened, in plain words that follow the person's name. */
export function sentence<A extends Action>(action: A, details: Actions[A], whom: string) {
	return SENTENCES[action]?.(details, whom) ?? action;
}
