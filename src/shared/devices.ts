import { z } from "zod";
import type { Approval } from "../gate/messages";
import type { Signed } from "../gate/sign";
import { nameField } from "./schemas";

/** 65 bytes, the first of which is always 4. */
const publicKey = z.string().regex(/^B[\w-]{86}$/, "That isn't a device's key");
export const deviceInput = z.object({ name: nameField("Name the device"), publicKey });

const hex = (length: number) => z.string().regex(new RegExp(`^[0-9a-f]{${length}}$`));
const time = z.number().int().positive();
const unreadable = { error: "That isn't a signed approval" };
/** Strict, because the signature covers the whole body: anything else in it would go unread. */
const signedApproval: z.ZodType<Signed<Approval>> = z.strictObject(
	{
		body: z.strictObject({
			v: z.literal(1),
			operationId: z.string().min(1).max(64),
			serverId: z.string().min(1).max(64),
			planHash: hex(64),
			issuedAt: time,
			expiresAt: time,
			nonce: z.string().min(16).max(100),
		}),
		key: hex(32),
		signature: z.string().regex(/^[\w-]{86}$/),
	},
	unreadable,
);
export const approveInput = z.object({ approval: signedApproval }, unreadable);

/** A key's id as people compare it on two screens. The `airlock` command prints it the same way. */
export const fingerprint = (key: string) => key.match(/.{1,4}/g)?.join(" ") ?? "";

/**
 * What someone pastes into a root shell to make a server trust a device. Anyone in the workspace can
 * name a device, so only harmless characters of the name are kept, and it can't be read as an option.
 */
export function acceptCommand(device: { publicKey: string; name: string }) {
	const key = /^[\w-]+$/.test(device.publicKey) ? device.publicKey : "INVALID";
	const name = device.name
		.normalize("NFKD")
		.replace(/[^A-Za-z0-9 ._-]/g, "")
		.replace(/^[^A-Za-z0-9]+/, "")
		.trim();
	return `sudo airlock devices accept ${key} --name '${name || "device"}'`;
}
export const removeCommand = (key: string) =>
	`sudo airlock devices remove ${/^[0-9a-f]+$/.test(key) ? key : "INVALID"}`;
