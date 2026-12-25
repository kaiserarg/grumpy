import type { Json } from "../../gate/canonical";
import { APPROVAL_TIME, type Approval } from "../../gate/messages";
import type { OperationRecord } from "../../gate/records";
import {
	exportPublic,
	hashOf,
	keyId,
	newKeyPair,
	type Signed,
	sign,
	toBase64,
} from "../../gate/sign";

/**
 * This browser's key for approving. Nobody can read the private half, not even this page: the browser
 * only signs with it. There is one for each workspace and person, because people share browsers.
 */
type Stored = { privateKey: CryptoKey; publicKey: string };
export type ThisDevice = { key: string; publicKey: string };

const STORE = "keys";
const place = (workspaceId: string, userId: string) => `${workspaceId}/${userId}`;

function finished<T>(request: IDBRequest<T>) {
	return new Promise<T>((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

async function store<T>(
	mode: IDBTransactionMode,
	work: (keys: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
	try {
		const opening = indexedDB.open("approval-device", 1);
		opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
		const db = await finished(opening);
		try {
			const transaction = db.transaction(STORE, mode);
			const saved = new Promise<void>((resolve, reject) => {
				transaction.oncomplete = () => resolve();
				transaction.onabort = () => reject(transaction.error);
			});
			const [result] = await Promise.all([finished(work(transaction.objectStore(STORE))), saved]);
			return result;
		} finally {
			db.close();
		}
	} catch {
		throw new Error(
			"This browser can't keep a key. Private windows and blocked site data are the usual reasons.",
		);
	}
}

const stored = (workspaceId: string, userId: string) =>
	store<Stored | undefined>("readonly", (keys) => keys.get(place(workspaceId, userId)));

/** This browser's key, or null when it has none. It may still have to be paired. */
export async function thisDevice(workspaceId: string, userId: string): Promise<ThisDevice | null> {
	const keys = await stored(workspaceId, userId);
	return keys ? { key: await keyId(keys.publicKey), publicKey: keys.publicKey } : null;
}

/**
 * Safari deletes what a site stored after seven days without a tap on it, and with that the key. A site
 * added to the Home Screen or the Dock is exempt, and has its own storage. All iPhone browsers are Safari
 * underneath. https://webkit.org/tracking-prevention/
 */
export function forgetful(): "iphone" | "mac" | null {
	const { userAgent, maxTouchPoints } = navigator;
	if (matchMedia("(display-mode: standalone)").matches) return null;
	// An iPad says that it is a Mac.
	const isMac = userAgent.includes("Macintosh");
	if (/iPhone|iPad|iPod/.test(userAgent) || (isMac && maxTouchPoints > 1)) return "iphone";
	return isMac && userAgent.includes("Safari/") && !/Chrom|Edg|Firefox/.test(userAgent)
		? "mac"
		: null;
}

/** Makes a new key, in place of any older one, and gives its public half to `register`. */
export async function pairDevice(
	workspaceId: string,
	userId: string,
	register: (publicKey: string) => Promise<unknown>,
): Promise<ThisDevice> {
	// Asks the browser not to clear the key when it needs room. Not all listen, and it works without.
	navigator.storage?.persist?.().catch(() => {});
	const pair = await newKeyPair(false);
	const publicKey = await exportPublic(pair.publicKey);
	const keys: Stored = { privateKey: pair.privateKey, publicKey };
	await store("readwrite", (all) => all.put(keys, place(workspaceId, userId)));
	try {
		await register(publicKey);
	} catch (error) {
		await forgetDevice(workspaceId, userId);
		throw error;
	}
	return { key: await keyId(publicKey), publicKey };
}

export const forgetDevice = (workspaceId: string, userId: string) =>
	store("readwrite", (all) => all.delete(place(workspaceId, userId)));

/**
 * Signs what is on the screen. Pass the very record that the page shows: the hash is worked out here
 * from its plan, and the service's word for it only has to be the same.
 */
export async function signApproval(
	workspaceId: string,
	userId: string,
	record: OperationRecord,
): Promise<Signed<Approval>> {
	const { plan } = record;
	if (record.state !== "waiting" || !plan) throw new Error("This isn't waiting for approval");
	if (plan.decision.critical) {
		throw new Error("This can only be approved with a command on the server");
	}
	const planHash = await hashOf(plan as unknown as Json);
	const isSame =
		planHash === record.planHash &&
		plan.operationId === record.id &&
		plan.serverId === record.serverId;
	if (!isSame) {
		throw new Error("What is shown here isn't what the server would do. Don't approve this");
	}
	const keys = await stored(workspaceId, userId);
	if (!keys) throw new Error("This browser isn't paired yet. Pair it under Approval devices");
	const issuedAt = Date.now();
	const approval: Approval = {
		v: 1,
		operationId: record.id,
		serverId: record.serverId,
		planHash,
		issuedAt,
		expiresAt: issuedAt + APPROVAL_TIME,
		nonce: toBase64(crypto.getRandomValues(new Uint8Array(24))),
	};
	return sign("approval", approval, keys);
}
