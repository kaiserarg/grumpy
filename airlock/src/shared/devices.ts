import { z } from "zod";
import { signedApprovalSchema } from "../gate/envelope";
import { nameField } from "./schemas";

/** 65 bytes, the first of which is always 4. */
const publicKey = z.string().regex(/^B[\w-]{86}$/, "That isn't a device's key");
export const deviceInput = z.object({ name: nameField("Name the device"), publicKey });

export const approveInput = z.object(
	{ approval: signedApprovalSchema },
	{ error: "That isn't a signed approval" },
);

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
		// The most the command takes.
		.slice(0, 60)
		.trim();
	return `sudo airlock devices accept ${key} --name '${name || "device"}'`;
}
export const removeCommand = (key: string) =>
	`sudo airlock devices remove ${/^[0-9a-f]+$/.test(key) ? key : "INVALID"}`;
