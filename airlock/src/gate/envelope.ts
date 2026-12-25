import { z } from "zod";
import { canonical, type Json } from "./canonical.ts";
import {
	type Answer,
	APPROVAL_TIME,
	type Approval,
	CLOCK_SKEW,
	type EnrollRequest,
	type EnrollResponse,
	type Envelope,
	type Hello,
	MAX_AGE,
	type Plan,
	type ServerInfo,
	type ToServer,
	type ToService,
	type Welcome,
} from "./messages.ts";
import { operationSchema } from "./operations.ts";
import { OUTCOMES, policySchema } from "./policy.ts";
import { type Purpose, type Signed, sign, verify } from "./sign.ts";

/** Longer texts than this are refused before anything reads them. */
export const MAX_MESSAGE = 8 * 1024 * 1024;

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const time = z.number().int().min(0);
const count = z.number().int().min(0);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const signedShape = z.object({
	body: z.unknown(),
	key: z.string().max(64),
	signature: z.string().max(128),
});

const envelope = {
	v: z.literal(1),
	serverId: id,
	id,
	seq: z.number().int().min(1),
	issuedAt: time,
	expiresAt: time,
};

// What a person signs or what gets hashed is strict: a field nobody knows must not be dropped in silence.
export const approvalSchema = z.strictObject({
	v: z.literal(1),
	operationId: id,
	serverId: id,
	planHash: hash,
	issuedAt: time,
	expiresAt: time,
	nonce: z.string().min(16).max(128),
}) satisfies z.ZodType<Approval>;
export const signedApprovalSchema = z.strictObject({
	body: approvalSchema,
	key: z.string().max(64),
	signature: z.string().max(128),
}) satisfies z.ZodType<Signed<Approval>>;

const cells = z.array(z.string().nullable());
const decision = z.strictObject({
	outcome: z.enum(OUTCOMES),
	critical: z.boolean(),
	reason: z.string(),
	ruleId: z.string().nullable(),
});
export const planSchema = z.strictObject({
	v: z.literal(1),
	operationId: id,
	serverId: id,
	operation: operationSchema,
	policyHash: hash,
	decision,
	summary: z.string(),
	preview: z.discriminatedUnion("type", [
		z.strictObject({
			type: z.literal("file"),
			path: z.string(),
			before: z.string().nullable(),
			after: z.string().nullable(),
			mode: z.string().nullable(),
		}),
		z.strictObject({
			type: z.literal("rows"),
			table: z.string(),
			columns: z.array(z.string()),
			key: z.array(z.string()),
			changes: z.array(z.strictObject({ before: cells.nullable(), after: cells.nullable() })),
			more: count,
		}),
		z.strictObject({
			type: z.literal("container"),
			name: z.string(),
			image: z.string(),
			from: z.string(),
			to: z.string(),
		}),
		z.strictObject({ type: z.literal("look") }),
	]),
	before: z.string().nullable(),
	after: z.string().nullable(),
	rows: count.nullable(),
	undoable: z.boolean(),
	createdAt: time,
}) satisfies z.ZodType<Plan>;

const output = z.discriminatedUnion("type", [
	z.object({ type: z.literal("text"), text: z.string(), truncated: z.boolean(), hidden: count }),
	z.object({
		type: z.literal("rows"),
		columns: z.array(z.string()),
		rows: z.array(cells),
		truncated: z.boolean(),
		hidden: count,
	}),
	z.object({ type: z.literal("nothing") }),
]);
export const answerSchema = z.discriminatedUnion("state", [
	z.object({ state: z.literal("waiting"), plan: planSchema, planHash: hash }),
	z.object({ state: z.literal("refused"), decision }),
	z.object({ state: z.literal("failed"), message: z.string() }),
	z.object({
		state: z.literal("done"),
		output,
		undoable: z.boolean(),
		plan: planSchema.nullable(),
	}),
]) satisfies z.ZodType<Answer>;

export const serverInfoSchema = z.object({
	hostname: z.string().max(255),
	version: z.string().max(64),
	policyHash: hash,
	policy: policySchema,
	databases: z.array(z.string().max(63)).max(1000),
	devices: z.array(z.string().max(64)).max(1000),
	paused: z.boolean(),
}) satisfies z.ZodType<ServerInfo>;

export const toServerSchema = z.discriminatedUnion("type", [
	z.object({
		...envelope,
		type: z.literal("ask"),
		operationId: id,
		operation: operationSchema,
		policy: policySchema,
		askedBy: z.string().max(200),
	}),
	z.object({
		...envelope,
		type: z.literal("approved"),
		operationId: id,
		approval: signedApprovalSchema,
	}),
	z.object({ ...envelope, type: z.literal("denied"), operationId: id }),
	z.object({ ...envelope, type: z.literal("received"), answerTo: id }),
]) satisfies z.ZodType<ToServer>;
export const toServiceSchema = z.discriminatedUnion("type", [
	z.object({
		...envelope,
		type: z.literal("answer"),
		answerId: id,
		operationId: id,
		answer: answerSchema,
	}),
	z.object({ ...envelope, type: z.literal("about"), about: serverInfoSchema }),
]) satisfies z.ZodType<ToService>;

export const helloSchema = z.strictObject({
	v: z.literal(1),
	serverId: id,
	challenge: z.string().min(16).max(128),
	ownChallenge: z.string().min(16).max(128),
	lastSeq: count,
	now: time,
}) satisfies z.ZodType<Hello>;
export const welcomeSchema = z.strictObject({
	v: z.literal(1),
	serverId: id,
	challenge: z.string().min(16).max(128),
	lastSeq: count,
}) satisfies z.ZodType<Welcome>;

const publicKey = z.string().min(80).max(100);
export const enrollRequestSchema = z.object({
	code: z.string().min(1).max(100),
	publicKey,
	hostname: z.string().max(255),
}) satisfies z.ZodType<EnrollRequest>;
export const enrollResponseSchema = z.object({
	serverId: id,
	workspaceKey: publicKey,
	serverName: z.string().max(200),
}) satisfies z.ZodType<EnrollResponse>;

const SCHEMAS = { "to-server": toServerSchema, "to-service": toServiceSchema };
type Messages = { "to-server": ToServer; "to-service": ToService };
export type Direction = keyof Messages;

/** The fields a sender chooses. `seal` fills in the rest. */
type Content<M> = M extends unknown ? Omit<M, keyof Envelope> : never;
export type Keys = { privateKey: CryptoKey; publicKey: string };
export type Opened<T> = { ok: true; body: T } | { ok: false; reason: string };

/**
 * Whether a message is new. Called last, once everything else is right. It must have saved `id` and `seq`
 * for good before it answers true, and answer false for an id it knows or a `seq` not above the highest.
 */
export type Seen = (message: { id: string; seq: number }) => boolean | Promise<boolean>;

/** Signs a message for the other side, and throws when it isn't one. Save `seq` before sending, and never use one twice. */
export async function seal<D extends Direction>(
	direction: D,
	content: Content<Messages[D]>,
	{ serverId, seq, now, keys }: { serverId: string; seq: number; now: number; keys: Keys },
): Promise<string> {
	// With every default filled in, because `open` refuses a message that leaves them out.
	const body = SCHEMAS[direction].parse({
		...content,
		v: 1,
		serverId,
		id: crypto.randomUUID(),
		seq,
		issuedAt: now,
		expiresAt: now + MAX_AGE,
	});
	return JSON.stringify(await sign(direction, body, keys));
}

const refuse = (reason: string) => ({ ok: false, reason }) as const;

/** Checks who signed something and then its shape, for what isn't an envelope: `hello` and `welcome`. */
export async function openSigned<T>(
	purpose: Purpose,
	schema: z.ZodType<T>,
	message: unknown,
	publicKey: string,
): Promise<Opened<T>> {
	const signed = await signedBody(purpose, message, publicKey);
	if (!signed.ok) return signed;
	const parsed = schema.safeParse(signed.body);
	return parsed.success ? { ok: true, body: parsed.data } : refuse("It isn't a message we know");
}

async function signedBody(
	purpose: Purpose,
	message: unknown,
	publicKey: string,
): Promise<Opened<unknown>> {
	let value = message;
	if (typeof message === "string") {
		if (message.length > MAX_MESSAGE) return refuse("It is too long");
		try {
			value = JSON.parse(message);
		} catch {
			return refuse("It isn't a message we know");
		}
	}
	const outer = signedShape.safeParse(value);
	if (!outer.success) return refuse("It isn't a message we know");
	if (!(await verify(purpose, outer.data, publicKey))) return refuse("The signature is wrong");
	return { ok: true, body: outer.data.body };
}

/**
 * Checks a message from the other side in the fixed order: signature, version, server, time, and that it
 * is new. Open one at a time, in the order they came, or a later one makes an earlier one look old.
 */
export async function open<D extends Direction>(
	direction: D,
	message: unknown,
	{
		publicKey,
		serverId,
		now,
		seen,
	}: { publicKey: string; serverId: string; now: number; seen: Seen },
): Promise<Opened<Messages[D]>> {
	const signed = await signedBody(direction, message, publicKey);
	if (!signed.ok) return signed;
	if ((signed.body as { v?: unknown } | null)?.v !== 1) return refuse("Its version isn't known");
	const parsed = SCHEMAS[direction].safeParse(signed.body);
	if (!parsed.success) return refuse("It isn't a message we know");
	const body = parsed.data;
	// The signed text itself may be passed on, so it must say all of what was checked and nothing else.
	if (canonical(body as Json) !== canonical(signed.body as Json)) {
		return refuse("It has fields we don't know");
	}
	if (body.serverId !== serverId) return refuse("It is for another server");
	const late = lateness(body, now, MAX_AGE);
	if (late) return refuse(late);
	if (!(await seen({ id: body.id, seq: body.seq }))) return refuse("It came before");
	return { ok: true, body: body as Messages[D] };
}

function lateness(
	{ issuedAt, expiresAt }: Pick<Envelope, "issuedAt" | "expiresAt">,
	now: number,
	max: number,
) {
	if (expiresAt <= issuedAt || expiresAt - issuedAt > max) return "Its times don't fit";
	if (issuedAt > now + CLOCK_SKEW) return "Its time is in the future";
	return now > expiresAt ? "It has expired" : null;
}

/**
 * Checks a phone's approval against the one plan it is for. `publicKey` is that of a device the server's
 * owner accepted, never one that came with the message. The caller still has to save the nonce, and
 * refuse one it has seen.
 */
export async function openApproval(
	approval: unknown,
	expected: {
		publicKey: string;
		serverId: string;
		operationId: string;
		planHash: string;
		now: number;
	},
): Promise<Opened<Approval>> {
	const opened = await openSigned("approval", approvalSchema, approval, expected.publicKey);
	if (!opened.ok) return opened;
	const { body } = opened;
	if (body.serverId !== expected.serverId) return refuse("It is for another server");
	if (body.operationId !== expected.operationId) return refuse("It is for another operation");
	if (body.planHash !== expected.planHash) return refuse("It is for another plan");
	const late = lateness(body, expected.now, APPROVAL_TIME);
	return late ? refuse(late) : opened;
}
