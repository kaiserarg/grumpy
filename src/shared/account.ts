import { z } from "zod";
import { signupInput } from "./schemas";

const password = z.string().min(1, "Enter your password").max(200);

export const profileInput = signupInput.pick({ name: true });
export const emailInput = signupInput.pick({ email: true }).extend({ password });
export const passwordInput = z.object({ current: password, password: signupInput.shape.password });
export const deleteAccountInput = z.object({ password });

/** A place where the person is signed in. `current` is the one asking. */
export type Session = {
	id: string;
	device: string;
	createdAt: number;
	lastSeenAt: number;
	current: boolean;
};

// The first match wins: Edge also says Chrome, Chrome also says Safari, and Android also says Linux.
const BROWSERS = [
	["Edge", /Edg(e|A|iOS)?\//],
	["Opera", /OPR\//],
	["Samsung Internet", /SamsungBrowser\//],
	["Firefox", /Firefox\/|FxiOS\//],
	["Chrome", /Chrome\/|CriOS\//],
	["Safari", /Safari\//],
] as const;
const SYSTEMS = [
	["iPhone", /iPhone/],
	["iPad", /iPad/],
	["Android", /Android/],
	["Windows", /Windows/],
	["Mac", /Mac OS X|Macintosh/],
	["ChromeOS", /CrOS/],
	["Linux", /Linux/],
] as const;

/** A name for a device that its owner recognizes, such as "Firefox on Windows". */
export function deviceName(userAgent: string) {
	const browser = BROWSERS.find(([, pattern]) => pattern.test(userAgent))?.[0];
	const system = SYSTEMS.find(([, pattern]) => pattern.test(userAgent))?.[0];
	if (browser && system) return `${browser} on ${system}`;
	return browser ?? system ?? "Unknown device";
}
