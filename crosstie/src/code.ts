// A repository of the project, and what is needed to look at its code.

import { existsSync } from "node:fs";
import { Git } from "./git.ts";
import { codeOf } from "./look.ts";
import { openStanding, type Standings } from "./standing.ts";
import { openTies, TieError, type Ties } from "./ties.ts";
import type { Piece, Tie, TiedCode } from "./types.ts";

export class Code {
	readonly id: string;
	readonly git: Git;
	readonly ties: Ties;
	readonly standing: Standings;
	constructor(id: string, git: Git) {
		this.id = id;
		this.git = git;
		this.ties = openTies(git);
		this.standing = openStanding(git, this.ties);
	}
	/** Null when it isn't on this machine. */
	static async find(id: string, path: string): Promise<Code | null> {
		if (!path || !existsSync(path)) return null;
		return Git.open(path).then(
			(git) => new Code(id, git),
			() => null,
		);
	}
	async head(): Promise<string> {
		return (await this.git.info("HEAD^{commit}"))?.oid ?? "";
	}
	/** The piece's ties as the code is now, without the ones that are gone. */
	async again(piece: Piece): Promise<Tie[]> {
		const ties: Tie[] = [];
		for (const { hash: _hash, ...tie } of piece.ties) {
			try {
				ties.push(await this.ties.tie(tie));
			} catch (error) {
				// That part of the code is no longer there to be about.
				if (!(error instanceof TieError)) throw error;
			}
		}
		return ties;
	}
	look(piece: Piece, at?: string): Promise<TiedCode[]> {
		return codeOf(this.git, this.ties, piece, at);
	}
	close() {
		this.standing.close();
		this.ties.close();
		this.git.close();
	}
}
