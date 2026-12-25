import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Alerts, alertId, isPushService } from "../../src/shared/alerts";
import type { Me } from "../../src/shared/schemas";
import { encrypt, fromUrl, toUrl } from "../../src/worker/push";
import { Person } from "./client";
import { FakeConnector } from "./fake-connector";

/** Every request to a push service. None leaves this machine. */
type Sent = { url: string; headers: Headers; redirect: string; body: Uint8Array<ArrayBuffer> };
let sent: Sent[] = [];
let status = 201;
const bytes = async (request: Request) => new Uint8Array(await request.arrayBuffer());
beforeEach(() => {
	sent = [];
	status = 201;
	vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
		const request = new Request(input, init);
		const { url, headers, redirect } = request;
		sent.push({ url, headers: new Headers(headers), redirect, body: await bytes(request) });
		return new Response(null, { status });
	});
});
afterEach(() => vi.unstubAllGlobals());

const CURVE = { name: "ECDH", namedCurve: "P-256" };
type Keys = { publicKey: CryptoKey; privateKey: CryptoKey };

/** What a browser does: it makes the keys, and opens what arrives. */
async function newBrowser(endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`) {
	const keys = (await crypto.subtle.generateKey(CURVE, true, ["deriveBits"])) as Keys;
	const raw = (await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer;
	const auth = crypto.getRandomValues(new Uint8Array(16));
	const input = { endpoint, p256dh: toUrl(raw), auth: toUrl(auth) };
	const hkdf = async (secret: BufferSource, salt: BufferSource, info: BufferSource, size: number) =>
		crypto.subtle.deriveBits(
			{ name: "HKDF", hash: "SHA-256", salt, info },
			await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]),
			size * 8,
		);
	const text = (value: string) => new TextEncoder().encode(value);
	const read = async ({ body }: Sent) => {
		const [salt, theirs] = [body.slice(0, 16), body.slice(21, 86)];
		const shared = await crypto.subtle.deriveBits(
			{
				name: "ECDH",
				public: await crypto.subtle.importKey("raw", theirs, CURVE, false, []),
			} as unknown as SubtleCryptoDeriveKeyAlgorithm,
			keys.privateKey,
			256,
		);
		const both = new Uint8Array([...text("WebPush: info\0"), ...new Uint8Array(raw), ...theirs]);
		const secret = await hkdf(shared, auth, both, 32);
		const key = await hkdf(secret, salt, text("Content-Encoding: aes128gcm\0"), 16);
		const iv = await hkdf(secret, salt, text("Content-Encoding: nonce\0"), 12);
		const plain = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv },
			await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]),
			body.slice(86),
		);
		return JSON.parse(new TextDecoder().decode(new Uint8Array(plain).slice(0, -1)));
	};
	return { input, read };
}

const idOf = async (person: Person) => (await person.call<Me>("GET", "/auth/me")).data.user.id;
async function start() {
	const [owner, member] = [new Person(), new Person()];
	const workspace = await owner.signUp("Olga");
	await member.signUp("Mia");
	const memberId = await idOf(member);
	await env.DB.prepare(
		"INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'member', 1)",
	)
		.bind(workspace, memberId)
		.run();
	const path = `/workspaces/${workspace}/gate/alerts`;
	const ids = async (person: Person) => (await person.call<Alerts>("GET", path)).data.ids;
	const connect = async () => {
		const connector = await FakeConnector.enroll(workspace);
		await connector.connect();
		return connector;
	};
	return { owner, member, memberId, workspace, path, ids, connect };
}

describe("alerts", () => {
	it("encrypts as the standard's own example does", async () => {
		// RFC 8291, appendix A.
		const ourPublic =
			"BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
		const point = fromUrl(ourPublic);
		const jwk = {
			kty: "EC",
			crv: "P-256",
			x: toUrl(point.slice(1, 33)),
			y: toUrl(point.slice(33)),
			d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
		};
		const body = await encrypt(
			"When I grow up, I want to be a watermelon",
			{
				p256dh:
					"BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
				auth: "BTBZMqHH6r4Tts7J_aSIgg",
			},
			{
				salt: fromUrl("DGv6ra1nlYgDCS1FRnbzlw"),
				keys: {
					publicKey: await crypto.subtle.importKey("raw", point, CURVE, true, []),
					privateKey: await crypto.subtle.importKey("jwk", jwk, CURVE, false, ["deriveBits"]),
				},
			},
		);
		expect(toUrl(body)).toBe(
			"DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
		);
	});

	it("sends one, encrypted and signed, when a change starts to wait", async () => {
		const { member, workspace, path, ids, connect } = await start();
		const phone = await newBrowser();
		expect((await member.call("PUT", path, phone.input)).status).toBe(200);
		expect(await ids(member)).toEqual([await alertId(workspace, phone.input.endpoint)]);

		const connector = await connect();
		const change = await connector.propose();
		await vi.waitFor(() => expect(sent).toHaveLength(1));
		const request = sent[0] as Sent;
		expect(request.url).toBe(phone.input.endpoint);
		expect(request.headers.get("ttl")).toBe("86400");
		const { title, text, path: opens } = await phone.read(request);
		expect(title).toContain("a change waits for you");
		expect(text).toContain(change.plan.summary);
		expect(opens).toBe(`/w/${workspace}/approvals/${change.id}`);

		const { data } = await member.call<Alerts>("GET", path);
		const [, token = "", key = ""] =
			/^vapid t=(.+), k=(.+)$/.exec(request.headers.get("authorization") ?? "") ?? [];
		expect(key).toBe(data.publicKey);
		const [head, claims = "", signature = ""] = token.split(".");
		expect(JSON.parse(new TextDecoder().decode(fromUrl(claims)))).toMatchObject({
			aud: "https://fcm.googleapis.com",
			sub: "https://app.test",
		});
		const signing = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
		const isOurs = await crypto.subtle.verify(
			signing,
			await crypto.subtle.importKey("raw", fromUrl(key), signing, false, ["verify"]),
			fromUrl(signature),
			new TextEncoder().encode(`${head}.${claims}`),
		);
		expect(isOurs).toBe(true);

		// A second one right after joins the first, which is still waiting.
		await connector.propose();
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(sent).toHaveLength(1);
	});

	it("sends nothing for what runs without asking", async () => {
		const { member, path, connect } = await start();
		await member.call("PUT", path, (await newBrowser()).input);
		const connector = await connect();
		await connector.ask({ kind: "host.info" });
		await connector.next("ask");
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(sent).toHaveLength(0);
	});

	it("keeps an operation waiting when the push service fails, and forgets a browser that is gone", async () => {
		const { member, path, ids, connect } = await start();
		const phone = await newBrowser();
		await member.call("PUT", path, phone.input);
		const [id] = await ids(member);
		status = 500;
		expect((await member.call("POST", `${path}/${id}/test`)).status).toBe(409);
		expect(await ids(member)).toEqual([id]);
		// It isn't followed anywhere else.
		status = 307;
		expect((await member.call("POST", `${path}/${id}/test`)).status).toBe(409);
		expect(sent.every((request) => request.redirect === "manual")).toBe(true);
		status = 410;
		await (await connect()).propose();
		await vi.waitFor(async () => expect(await ids(member)).toEqual([]));
	});

	it("only sends to the push services of browsers", async () => {
		const { member, path, ids } = await start();
		for (const good of [
			"https://fcm.googleapis.com/fcm/send/a",
			"https://updates.push.services.mozilla.com/wpush/v2/a",
			"https://web.push.apple.com/a",
			"https://wns2-par02p.notify.windows.com/w/?token=a",
		]) {
			expect([good, isPushService(good)]).toEqual([good, true]);
		}
		for (const bad of [
			"http://fcm.googleapis.com/a",
			"https://fcm.googleapis.com:8443/a",
			"https://me:you@fcm.googleapis.com/a",
			"https://fcm.googleapis.com.example.com/a",
			"https://evilpush.apple.com.example.com/a",
			"https://xfcm.googleapis.com/a",
			"https://127.0.0.1/a",
			"https://example.com/?fcm.googleapis.com",
			"file:///etc/passwd",
			"",
		]) {
			const { input } = await newBrowser(bad);
			expect([bad, (await member.call("PUT", path, input)).status]).toEqual([bad, 400]);
		}
		const { input } = await newBrowser();
		const offCurve = { ...input, p256dh: `B${"A".repeat(86)}` };
		expect((await member.call("PUT", path, offCurve)).status).toBe(400);
		expect((await member.call("PUT", path, { ...input, auth: "short" })).status).toBe(400);
		expect(await ids(member)).toEqual([]);
		expect(sent).toHaveLength(0);
	});

	it("shows and changes only your own, and strangers get 404", async () => {
		const { owner, member, path, ids } = await start();
		const phone = await newBrowser();
		await member.call("PUT", path, phone.input);
		const [id] = await ids(member);
		expect(await ids(owner)).toEqual([]);
		expect((await owner.call("POST", `${path}/${id}/test`)).status).toBe(404);
		expect((await owner.call("DELETE", `${path}/${id}`)).status).toBe(404);
		const stranger = new Person();
		await stranger.signUp("Sam");
		expect((await stranger.call("GET", path)).status).toBe(404);
		expect((await stranger.call("PUT", path, phone.input)).status).toBe(404);
		expect((await stranger.call("DELETE", `${path}/${id}`)).status).toBe(404);
		expect(sent).toHaveLength(0);
		// Someone else who uses the same browser takes it over.
		expect((await owner.call("PUT", path, phone.input)).status).toBe(200);
		expect([await ids(owner), await ids(member)]).toEqual([[id], []]);
		expect((await owner.call("DELETE", `${path}/${id}`)).status).toBe(200);
		expect(await ids(owner)).toEqual([]);
	});

	it("takes ten browsers from one person", async () => {
		const { member, path } = await start();
		const last = await newBrowser();
		for (let i = 0; i < 9; i++) await member.call("PUT", path, (await newBrowser()).input);
		expect((await member.call("PUT", path, last.input)).status).toBe(200);
		expect((await member.call("PUT", path, (await newBrowser()).input)).status).toBe(409);
		// One that is known may still renew itself.
		expect((await member.call("PUT", path, last.input)).status).toBe(200);
	});

	it("stops when the person signs out, is suspended, or leaves the workspace", async () => {
		const { owner, member, memberId, workspace, path, ids, connect } = await start();
		const connector = await connect();
		const phone = await newBrowser();
		const count = () =>
			env.DB.prepare("SELECT count(*) AS n FROM alerts WHERE workspace_id = ?")
				.bind(workspace)
				.first<number>("n");
		await member.call("PUT", path, phone.input);
		await env.DB.prepare("UPDATE users SET suspended_at = 1 WHERE id = ?").bind(memberId).run();
		await connector.propose();
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(sent).toHaveLength(0);
		await env.DB.prepare("UPDATE users SET suspended_at = NULL WHERE id = ?").bind(memberId).run();
		expect(await ids(member)).toHaveLength(1);

		await owner.call("DELETE", `/workspaces/${workspace}/members/${memberId}`);
		expect(await count()).toBe(0);

		await owner.call("PUT", path, phone.input);
		expect(await count()).toBe(1);
		await owner.call("POST", "/auth/logout");
		expect(await count()).toBe(0);
	});
});
