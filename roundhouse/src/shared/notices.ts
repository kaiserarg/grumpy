import { z } from "zod";

/** Who takes the message to a phone or a chat, by the shape it wants. */
export const PushKind = z.enum(["ntfy", "slack", "discord"]);
export type PushKind = z.infer<typeof PushKind>;

export const NoticeChoice = z
	.object({
		/** A task needs a person: to look at, stuck, or with a command to allow. */
		needs: z.boolean(),
		/** Agents have nothing left they could do. */
		done: z.boolean(),
		/** A limit is used up. */
		limits: z.boolean(),
		/** Shown by this machine's own notifications. */
		here: z.boolean(),
	})
	.strict();
export type NoticeChoice = z.infer<typeof NoticeChoice>;
export const noticeChoice: NoticeChoice = { needs: true, done: true, limits: true, here: true };

export const PushAddress = z.object({
	kind: PushKind,
	address: z
		.url({ protocol: /^https?$/, error: "Give the whole address, starting with https://." })
		.max(2000),
});
export type PushAddress = z.infer<typeof PushAddress>;

/** How the last one went. `problem` is null when it arrived. */
export type Sent = { at: string; problem: string | null };
export type NoticeState = {
	choice: NoticeChoice;
	/** Why this machine can't show any, or null when it can. */
	hereMissing: string | null;
	hereSent: Sent | null;
	/** The address itself stays on the server: whoever has it can read or write there. */
	push: { kind: PushKind; host: string; sent: Sent | null } | null;
};
