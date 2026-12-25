// Asked by the page before it saves, and by the server again. Without zod, which pages leave out.
import type { PushAddress } from "./notices.ts";

/** What is wrong with an address before anything is sent there. */
export function addressProblem({ kind, address }: PushAddress): string | null {
	if (!URL.canParse(address) || !/^https?:$/.test(new URL(address).protocol))
		return "Give the whole address, starting with https://.";
	const url = new URL(address);
	if (url.username || url.password) return "Leave the name and password out of the address.";
	if (kind === "ntfy" && !/\/[\w-]{1,64}\/?$/.test(url.pathname))
		return "An ntfy address ends in a topic, such as https://ntfy.sh/a-name-nobody-guesses.";
	if (kind !== "ntfy" && url.pathname.length < 2) return "This isn't a webhook's address: copy all of it.";
	return null;
}
