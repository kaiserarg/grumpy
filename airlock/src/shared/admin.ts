import type { PlanId } from "./plans";
import type { Role } from "./schemas";

/** Answers of /api/admin, which only the business's admins can read. */
export type Overview = {
	people: number;
	workspaces: number;
	/** People who used the app in the last 7 days. */
	active: number;
	/** Workspaces on a paid plan, without the ones on a free trial. */
	paying: number;
	/** What needs a person to look at it. Emails count for 30 days, as long as the outbox keeps them. */
	openMessages: number;
	failedEmails: number;
	paymentProblems: number;
	/** Errors in the app itself, not marked as fixed. */
	problems: number;
	/** One entry for each of the last 30 days (UTC), oldest first. `day` is like "2026-01-31". */
	signups: { day: string; count: number }[];
};

export type Person = {
	id: string;
	name: string;
	email: string;
	confirmed: boolean;
	createdAt: number;
	/** 0 when never. */
	lastSeenAt: number;
	suspendedAt: number | null;
};
export type PersonDetails = Person & {
	admin: boolean;
	twoStep: boolean;
	workspaces: { id: string; name: string; role: Role }[];
};

export type AdminWorkspace = {
	id: string;
	name: string;
	members: number;
	createdAt: number;
	plan: PlanId;
};
export type AdminWorkspaceDetails = AdminWorkspace & {
	paymentProblem: boolean;
	people: { id: string; name: string; email: string; role: Role; suspended: boolean }[];
};

export type Email = {
	id: string;
	to: string;
	subject: string;
	status: "waiting" | "sent" | "failed";
	createdAt: number;
};
export type EmailDetails = Email & { text: string; error: string | null; sentAt: number | null };

export type SupportMessage = {
	id: string;
	email: string;
	/** Who was signed in while writing it. Without one, the email may not be the writer's. */
	userId: string | null;
	/** Its first words in the list, and all of it on its own page. */
	text: string;
	createdAt: number;
	doneAt: number | null;
};

/** An error in the app, however often it happened. */
export type Problem = {
	id: string;
	source: "browser" | "server";
	/** The page's path, or the route or job on the server. */
	place: string;
	message: string;
	count: number;
	lastAt: number;
};
export type ProblemDetails = Problem & { stack: string; firstAt: number; fixedAt: number | null };

export const ADMIN_ACTIONS = {
	"people.searched": "searched people for",
	"workspaces.searched": "searched workspaces for",
	"person.viewed": "looked at",
	"workspace.viewed": "looked at the workspace",
	"email.viewed": "read the email",
	"message.viewed": "read the message from",
	"message.done": "marked as done the message from",
	"message.reopened": "reopened the message from",
	"problem.fixed": "marked as fixed the problem",
	"person.suspended": "suspended",
	"person.restored": "restored",
	"person.two_step_off": "turned off two-step sign-in for",
};
export type AdminAction = keyof typeof ADMIN_ACTIONS;
export type AdminLogLine = {
	id: number;
	who: string;
	action: AdminAction;
	/** What it was done to, in words. */
	target: string;
	at: number;
};

/** One page of a list. `more` says whether there is a page after it. */
export type List<T> = { items: T[]; more: boolean };
