import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import type {
	AdminAction,
	AdminLogLine,
	AdminWorkspace,
	AdminWorkspaceDetails,
	Email,
	EmailDetails,
	List,
	Overview,
	Person,
	PersonDetails,
	Problem,
	ProblemDetails,
	SupportMessage,
} from "../../shared/admin";
import { planById } from "../../shared/plans";
import { readActivity } from "../activity";
import { isAdmin, isAdminEmail } from "../admins";
import { background, sendNotice } from "../email";
import { closeScreens } from "../gate/screens";
import { type AppEnv, fail } from "../http";
import { signedIn } from "../session";
import { isTwoStepOn, turnOffTwoStep } from "../two-step";

const DAY = 24 * 60 * 60 * 1000;
const PAGE = 50;
/** Opening the same thing again within this time is one line in the log. */
const SAME_VISIT = 10 * 60 * 1000;

/** Everyone else gets the answer of an address that doesn't exist, signed in or not. */
const adminsOnly = createMiddleware<AppEnv>(async (c, next) => {
	try {
		await signedIn(c, async () => {});
	} catch (error) {
		if (error instanceof HTTPException && error.status === 401) return c.notFound();
		throw error;
	}
	if (!(await isAdmin(c.env, c.var.user))) return c.notFound();
	await next();
});

/** The business owner's page. The only routes that read data across workspaces. */
export const admin = new Hono<AppEnv>();
admin.use(adminsOnly);

const logging = (c: Context<AppEnv>, action: AdminAction, target: string) =>
	c.env.DB.prepare(
		"INSERT INTO admin_log (admin_id, action, target, created_at) VALUES (?, ?, ?, ?)",
	).bind(c.var.user.id, action, target, Date.now());

/** Records that an admin looked at something. Call it before answering: what can't be recorded isn't shown. */
const logView = (c: Context<AppEnv>, action: AdminAction, target: string) =>
	c.env.DB.prepare(
		`INSERT INTO admin_log (admin_id, action, target, created_at)
		 SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (
			SELECT 1 FROM admin_log
			WHERE target = ?3 AND admin_id = ?1 AND action = ?2 AND created_at > ?5)`,
	)
		.bind(c.var.user.id, action, target, Date.now(), Date.now() - SAME_VISIT)
		.run();

/** Runs a query for the page in `?page=`, counted from 1. */
async function list<T>(c: Context<AppEnv>, sql: string, ...values: unknown[]): Promise<List<T>> {
	const page = Number(c.req.query("page") ?? 1);
	if (!Number.isInteger(page) || page < 1 || page > 1e6) return fail(400, "Invalid page");
	const { results } = await c.env.DB.prepare(`${sql} LIMIT ${PAGE + 1} OFFSET ${(page - 1) * PAGE}`)
		.bind(...values)
		.all<T>();
	return { items: results.slice(0, PAGE), more: results.length > PAGE };
}

/** What was searched for, and the same in lower case. */
async function search(c: Context<AppEnv>, action: AdminAction) {
	const text = (c.req.query("q") ?? "").trim().slice(0, 254);
	if (text) await logView(c, action, text);
	return [text, text.toLowerCase()];
}

admin.get("/overview", async (c) => {
	const db = c.env.DB;
	const now = Date.now();
	const today = Math.floor(now / DAY);
	const first = today - 29;
	const [totals, signups] = await db.batch<Record<string, number>>([
		db
			.prepare(
				`SELECT (SELECT count(*) FROM users) AS people,
				        (SELECT count(*) FROM workspaces) AS workspaces,
				        (SELECT count(*) FROM users WHERE last_seen_at > ?) AS active,
				        (SELECT count(*) FROM workspace_plans WHERE status != 'trialing') AS paying,
				        (SELECT count(*) FROM support_messages WHERE done_at IS NULL) AS openMessages,
				        (SELECT count(*) FROM outbox WHERE status = 'failed') AS failedEmails,
				        (SELECT count(*) FROM workspace_plans WHERE payment_problem) AS paymentProblems,
				        (SELECT count(*) FROM problems WHERE fixed_at IS NULL) AS problems`,
			)
			.bind(now - 7 * DAY),
		db
			.prepare(
				`SELECT created_at / ${DAY} AS day, count(*) AS count FROM users
				 WHERE created_at >= ? GROUP BY day`,
			)
			.bind(first * DAY),
	]);
	const counts = new Map(signups?.results.map((row) => [row.day, row.count]));
	return c.json({
		...(totals?.results[0] as Omit<Overview, "signups">),
		signups: Array.from({ length: 30 }, (_, i) => ({
			day: new Date((first + i) * DAY).toISOString().slice(0, 10),
			count: counts.get(first + i) ?? 0,
		})),
	} satisfies Overview);
});

const PERSON = `id, name, email, confirmed_email IS email AS confirmed, created_at AS createdAt,
	last_seen_at AS lastSeenAt, suspended_at AS suspendedAt`;
const toPerson = (row: Person): Person => ({ ...row, confirmed: !!row.confirmed });

admin.get("/people", async (c) => {
	const [text, lower] = await search(c, "people.searched");
	// instr, because D1 refuses LIKE patterns over 50 bytes.
	const { items, more } = await list<Person>(
		c,
		`SELECT ${PERSON} FROM users
		 WHERE ?1 = '' OR instr(email, ?2) OR instr(lower(name), ?2) OR instr(name, ?1) OR id = ?1
		 ORDER BY created_at DESC, id`,
		text,
		lower,
	);
	return c.json<List<Person>>({ items: items.map(toPerson), more });
});

const findPerson = async (c: Context<AppEnv>) =>
	toPerson(
		(await c.env.DB.prepare(`SELECT ${PERSON} FROM users WHERE id = ?`)
			.bind(c.req.param("id"))
			.first<Person>()) ?? fail(404, "There is nobody with that id"),
	);

admin.get("/people/:id", async (c) => {
	const person = await findPerson(c);
	await logView(c, "person.viewed", person.id);
	const { results } = await c.env.DB.prepare(
		`SELECT workspaces.id, workspaces.name, members.role FROM members
		 JOIN workspaces ON workspaces.id = members.workspace_id
		 WHERE members.user_id = ? ORDER BY members.created_at`,
	)
		.bind(person.id)
		.all<PersonDetails["workspaces"][number]>();
	return c.json<PersonDetails>({
		...person,
		admin: person.confirmed && isAdminEmail(c.env, person.email),
		twoStep: await isTwoStepOn(c.env.DB, person.id),
		workspaces: results,
	});
});

admin.get("/people/:id/activity", async (c) => {
	const userId = c.req.param("id");
	await logView(c, "person.viewed", userId);
	return c.json(await readActivity(c.env.DB, { userId }, c.req.query("before")));
});

/** Signs the person out everywhere, and keeps them out. */
admin.post("/people/:id/suspend", async (c) => {
	const person = await findPerson(c);
	if (person.confirmed && isAdminEmail(c.env, person.email)) {
		return fail(409, "Admins can't be suspended. Take them out of ADMIN_EMAILS first.");
	}
	if (person.suspendedAt) return c.json({ ok: true });
	const db = c.env.DB;
	await db.batch([
		db.prepare("UPDATE users SET suspended_at = ? WHERE id = ?").bind(Date.now(), person.id),
		db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(person.id),
		logging(c, "person.suspended", person.id),
	]);
	closeScreens(db, person.id);
	return c.json({ ok: true });
});

admin.post("/people/:id/restore", async (c) => {
	const person = await findPerson(c);
	if (!person.suspendedAt) return c.json({ ok: true });
	await c.env.DB.batch([
		c.env.DB.prepare("UPDATE users SET suspended_at = NULL WHERE id = ?").bind(person.id),
		logging(c, "person.restored", person.id),
	]);
	return c.json({ ok: true });
});

/** For someone who lost both their phone and their recovery codes. They still need their password. */
admin.post("/people/:id/two-step-off", async (c) => {
	const person = await findPerson(c);
	if (!(await isTwoStepOn(c.env.DB, person.id))) return c.json({ ok: true });
	await c.env.DB.batch([
		...turnOffTwoStep(c.env.DB, person.id),
		logging(c, "person.two_step_off", person.id),
	]);
	background(sendNotice(c, person.email, "two-step reset"));
	return c.json({ ok: true });
});

const WORKSPACE = `id, name, created_at AS createdAt,
	(SELECT count(*) FROM members WHERE members.workspace_id = workspaces.id) AS members,
	(SELECT plan FROM workspace_plans WHERE workspace_id = workspaces.id) AS plan,
	(SELECT payment_problem FROM workspace_plans WHERE workspace_id = workspaces.id) AS problem`;
type WorkspaceRow = Omit<AdminWorkspace, "plan"> & { plan: string | null; problem: number | null };
const toWorkspace = ({ problem, plan, ...row }: WorkspaceRow): AdminWorkspace => ({
	...row,
	plan: planById(plan).id,
});

admin.get("/workspaces", async (c) => {
	const [text, lower] = await search(c, "workspaces.searched");
	const { items, more } = await list<WorkspaceRow>(
		c,
		`SELECT ${WORKSPACE} FROM workspaces
		 WHERE (?1 = '' OR instr(lower(name), ?2) OR instr(name, ?1) OR id = ?1)
		 AND (?3 != 'problem' OR
		      id IN (SELECT workspace_id FROM workspace_plans WHERE payment_problem))
		 ORDER BY created_at DESC, id`,
		text,
		lower,
		c.req.query("show") ?? "",
	);
	return c.json<List<AdminWorkspace>>({ items: items.map(toWorkspace), more });
});

admin.get("/workspaces/:id", async (c) => {
	const workspace =
		(await c.env.DB.prepare(`SELECT ${WORKSPACE} FROM workspaces WHERE id = ?`)
			.bind(c.req.param("id"))
			.first<WorkspaceRow>()) ?? fail(404, "There is no workspace with that id");
	await logView(c, "workspace.viewed", workspace.id);
	const { results } = await c.env.DB.prepare(
		`SELECT users.id, users.name, users.email, members.role,
		        users.suspended_at IS NOT NULL AS suspended
		 FROM members JOIN users ON users.id = members.user_id
		 WHERE members.workspace_id = ? ORDER BY members.created_at LIMIT 500`,
	)
		.bind(workspace.id)
		.all<AdminWorkspaceDetails["people"][number]>();
	return c.json<AdminWorkspaceDetails>({
		...toWorkspace(workspace),
		paymentProblem: !!workspace.problem,
		people: results.map((person) => ({ ...person, suspended: !!person.suspended })),
	});
});

admin.get("/workspaces/:id/activity", async (c) => {
	const workspaceId = c.req.param("id");
	await logView(c, "workspace.viewed", workspaceId);
	return c.json(await readActivity(c.env.DB, { workspaceId }, c.req.query("before")));
});

const EMAIL = 'id, to_email AS "to", subject, status, created_at AS createdAt';

admin.get("/emails", async (c) =>
	c.json(
		await list<Email>(
			c,
			`SELECT ${EMAIL} FROM outbox WHERE ?1 IN ('', status) ORDER BY created_at DESC, id`,
			c.req.query("show") ?? "",
		),
	),
);

/** The text is only here, and not in the list, because it can hold a link that signs someone in. */
admin.get("/emails/:id", async (c) => {
	const email =
		(await c.env.DB.prepare(
			`SELECT ${EMAIL}, text, error, sent_at AS sentAt FROM outbox WHERE id = ?`,
		)
			.bind(c.req.param("id"))
			.first<EmailDetails>()) ?? fail(404, "That email isn't here any more");
	await logView(c, "email.viewed", email.id);
	return c.json<EmailDetails>(email);
});

const MESSAGE = "id, email, user_id AS userId, created_at AS createdAt, done_at AS doneAt";

/** The ones still to be answered first. */
admin.get("/messages", async (c) =>
	c.json(
		await list<SupportMessage>(
			c,
			`SELECT ${MESSAGE}, substr(text, 1, 200) AS text FROM support_messages
			 ORDER BY done_at IS NOT NULL, created_at DESC, id`,
		),
	),
);

const findMessage = async (c: Context<AppEnv>) =>
	(await c.env.DB.prepare(`SELECT ${MESSAGE}, text FROM support_messages WHERE id = ?`)
		.bind(c.req.param("id"))
		.first<SupportMessage>()) ?? fail(404, "That message isn't here any more");

admin.get("/messages/:id", async (c) => {
	const message = await findMessage(c);
	await logView(c, "message.viewed", message.id);
	return c.json<SupportMessage>(message);
});

async function setDone(c: Context<AppEnv>, action: "message.done" | "message.reopened") {
	const { id } = await findMessage(c);
	await c.env.DB.batch([
		c.env.DB.prepare("UPDATE support_messages SET done_at = ? WHERE id = ?").bind(
			action === "message.done" ? Date.now() : null,
			id,
		),
		logging(c, action, id),
	]);
	return c.json({ ok: true });
}
admin.post("/messages/:id/done", (c) => setDone(c, "message.done"));
admin.post("/messages/:id/reopen", (c) => setDone(c, "message.reopened"));

const PROBLEM = "id, source, place, message, count, last_at AS lastAt";

admin.get("/problems", async (c) =>
	c.json(
		await list<Problem>(
			c,
			`SELECT ${PROBLEM} FROM problems WHERE (fixed_at IS NOT NULL) = (?1 = 'fixed')
			 ORDER BY last_at DESC, id`,
			c.req.query("show") ?? "",
		),
	),
);

const findProblem = async (c: Context<AppEnv>) =>
	(await c.env.DB.prepare(
		`SELECT ${PROBLEM}, stack, first_at AS firstAt, fixed_at AS fixedAt FROM problems WHERE id = ?`,
	)
		.bind(c.req.param("id"))
		.first<ProblemDetails>()) ?? fail(404, "That problem isn't here any more");

admin.get("/problems/:id", async (c) => c.json<ProblemDetails>(await findProblem(c)));

admin.post("/problems/:id/fixed", async (c) => {
	const { id } = await findProblem(c);
	await c.env.DB.batch([
		c.env.DB.prepare("UPDATE problems SET fixed_at = ? WHERE id = ?").bind(Date.now(), id),
		logging(c, "problem.fixed", id),
	]);
	return c.json({ ok: true });
});

admin.get("/log", async (c) =>
	c.json(
		await list<AdminLogLine>(
			c,
			`SELECT admin_log.id, admin_log.action, admin_log.created_at AS at,
			        coalesce(admins.name, 'A deleted account') AS who,
			        CASE
			          WHEN action LIKE '%.searched' THEN '“' || target || '”'
			          WHEN action LIKE 'person.%' THEN
			            coalesce((SELECT name || ' (' || email || ')' FROM users WHERE id = target), 'a deleted account')
			          WHEN action LIKE 'workspace.%' THEN
			            coalesce((SELECT name FROM workspaces WHERE id = target), 'a deleted workspace')
			          WHEN action LIKE 'message.%' THEN
			            coalesce((SELECT email FROM support_messages WHERE id = target), 'a deleted account')
			          WHEN action LIKE 'problem.%' THEN
			            coalesce((SELECT '“' || message || '”' FROM problems WHERE id = target), 'an old problem')
			          ELSE
			            coalesce((SELECT '“' || subject || '” to ' || to_email FROM outbox WHERE id = target), 'a deleted email')
			        END AS target
			 FROM admin_log LEFT JOIN users admins ON admins.id = admin_log.admin_id
			 ORDER BY admin_log.id DESC`,
		),
	),
);
