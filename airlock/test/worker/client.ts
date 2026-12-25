import { exports } from "cloudflare:workers";

let nextIp = 1;

/** A person using the API: keeps their own cookie, and has their own address for rate limits. */
export class Person {
	cookie = "";
	ip = `10.0.0.${nextIp++}`;

	async call<T = Record<string, unknown>>(method: string, path: string, body?: unknown) {
		const response = await exports.default!.fetch(`https://app.test/api${path}`, {
			method,
			headers: {
				cookie: this.cookie,
				origin: "https://app.test",
				"cf-connecting-ip": this.ip,
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const set = response.headers.get("set-cookie");
		if (set) this.cookie = set.split(";")[0] ?? "";
		return { status: response.status, data: (await response.json()) as T };
	}

	/** Signs up a new account and returns the id of its workspace. */
	async signUp(name: string, extra: object = {}) {
		const { data } = await this.call<{ workspaceId: string }>("POST", "/auth/signup", {
			name,
			email: `${name.toLowerCase()}-${crypto.randomUUID()}@example.com`,
			password: "correct horse battery",
			...extra,
		});
		return data.workspaceId;
	}
}
