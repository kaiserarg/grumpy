import { expect, it } from "vitest";
import { returnPath } from "../../src/shared/paths";

it("returns only to paths inside the app", () => {
	const go = (to: string | null) => returnPath(to, "https://app.test");
	for (const path of ["/w/1/settings/members", "/join/abc?a=1&b=2#c", "/account"]) {
		expect(go(path)).toBe(path);
	}
	for (const bad of [
		null,
		"",
		"account",
		"https://evil.test/",
		"//evil.test",
		"/\\evil.test",
		"/\t/evil.test",
		"/.//evil.test",
		"/x/..//evil.test",
		"javascript:alert(1)",
		"/login?next=/login",
		"/signup",
	]) {
		expect(go(bad)).toBe("/");
	}
});
