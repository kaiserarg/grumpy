import { hasRoom, planOf } from "./billing";
import { hashToken, newToken } from "./crypto";
import { fail } from "./http";

const LIFETIME = 7 * 24 * 60 * 60 * 1000;

/** Makes an invite and returns its token, which is stored nowhere. The link is /join/<token>. Refused when the plan has no room. */
export async function createInvite(
	db: D1Database,
	invite: {
		workspaceId: string;
		createdBy: string;
		role: "admin" | "member";
		singleUse: boolean;
		email?: string;
	},
) {
	const room = await db
		.prepare(`SELECT ${hasRoom("?1")} AS room`)
		.bind(invite.workspaceId)
		.first<number>("room");
	if (!room) {
		const { name, limits } = await planOf(db, invite.workspaceId);
		return fail(
			409,
			`The ${name} plan allows ${limits.members} members. Upgrade or remove someone first.`,
		);
	}
	const token = newToken();
	await db
		.prepare(
			`INSERT INTO invites (id, workspace_id, role, created_by, expires_at, single_use, email)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			await hashToken(token),
			invite.workspaceId,
			invite.role,
			invite.createdBy,
			Date.now() + LIFETIME,
			invite.singleUse ? 1 : 0,
			invite.email ?? null,
		)
		.run();
	return token;
}

/** Added to a query on `invites`: the invite's workspace may take another member. */
export const INVITE_HAS_ROOM = hasRoom("invites.workspace_id");
export const FULL = "This workspace is full. Ask its owner to make room or upgrade the plan.";

/**
 * The statements that use up an invite, for one `batch`: the person joins, and a single-use invite is deleted.
 * The first one changes no row if the invite is gone, the workspace is full, or the person is already a member.
 */
export const redeemInvite = (db: D1Database, inviteId: string, userId: string, now: number) => [
	db
		.prepare(
			`INSERT INTO members (workspace_id, user_id, role, created_at)
			 SELECT workspace_id, ?, role, ? FROM invites WHERE id = ? AND expires_at > ?
			 AND ${INVITE_HAS_ROOM}
			 ON CONFLICT DO NOTHING`,
		)
		.bind(userId, now, inviteId, now),
	// changes() is what the insert did: someone who was already a member doesn't use the invite up.
	db
		.prepare("DELETE FROM invites WHERE id = ? AND single_use = 1 AND changes() > 0")
		.bind(inviteId),
];

/** Someone who can no longer invite people leaves no working links behind. */
export const dropInvitesBy = (db: D1Database, workspaceId: string, userId: string) =>
	db
		.prepare(
			`DELETE FROM invites WHERE workspace_id = ? AND created_by = ? AND NOT EXISTS (
				SELECT 1 FROM members WHERE workspace_id = invites.workspace_id
				AND user_id = invites.created_by AND role != 'member')`,
		)
		.bind(workspaceId, userId);
