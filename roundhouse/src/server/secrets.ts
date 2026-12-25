import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Seals keys before they go into the database. The master key is its own file that only this user can read. */
export class Secrets {
	#key: Buffer;

	constructor(path: string | null) {
		if (path && existsSync(path)) this.#key = readFileSync(path);
		else {
			this.#key = randomBytes(32);
			if (path) {
				mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
				writeFileSync(path, this.#key, { mode: 0o600, flag: "wx" });
			}
		}
		if (this.#key.length !== 32) throw new Error(`${path} is damaged: it should be 32 bytes.`);
	}
	/** `about` ties the sealed text to its row, so one can't be moved to another. */
	seal(text: string, about: string): string {
		const iv = randomBytes(12);
		const cipher = createCipheriv("aes-256-gcm", this.#key, iv).setAAD(Buffer.from(about));
		const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
		return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
	}
	open(sealed: string, about: string): string {
		const bytes = Buffer.from(sealed, "base64");
		const decipher = createDecipheriv("aes-256-gcm", this.#key, bytes.subarray(0, 12))
			.setAAD(Buffer.from(about))
			.setAuthTag(bytes.subarray(12, 28));
		return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
	}
}

export const token = () => randomBytes(24).toString("base64url");
export const hash = (text: string) => createHash("sha256").update(text).digest("hex");
