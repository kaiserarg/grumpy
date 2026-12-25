// The whole shape of the memory. docs/design.md says why.

export type Id = string;
export type Kind = "fact" | "decision" | "rule" | "failed" | "question" | "howto";
export type Trust = "person" | "agent" | "outside";
/** Product agents decide what is true for the project. Coding agents read that, and write down what the code is like. */
export type Role = "product" | "coding";
export type By = {
	agent: string;
	model?: string;
	run?: string;
	task?: string;
	trust: Trust;
	/** Left out for a person, and for whoever wrote before there were roles. They may do both. */
	role?: Role;
};

/** What in the code a piece is about. `hash` covers the symbol, the lines or the file, with whitespace folded. */
export type Tie = {
	path: string;
	symbol?: string;
	lines?: [number, number];
	/** Only the signature of the symbol: what the claim says can't be made false by its body. */
	signature?: true;
	hash: string;
};
/** A tie as a caller gives it: the hash is worked out. "src/a.ts", "src/a.ts#name" and "src/a.ts:10-20" also work. */
export type TieInput = string | Omit<Tie, "hash">;

/** `repo` is the repository it was written in. Nothing when it is about the project as a whole. */
type Base = { id: Id; on: string; by: By; repo?: string };
export type Piece = Base & {
	t: "piece";
	kind: Kind;
	/** The project as a whole: true whatever branch or repository you are in. Left out: it is about code. */
	scope?: "project";
	claim: string;
	why?: string;
	/** The subject it answers, like "pricing.free-tier". There is one answer to a subject at a time. */
	slot?: string;
	value?: string;
	/** For a decision: what was turned down, and why. */
	against?: string[];
	/** Where it comes from: links, documents, people. */
	sources?: string[];
	ties: Tie[];
	/** Pieces it rests on. */
	from: Id[];
	/** Pieces it takes the place of. */
	replaces?: Id[];
	/** A command that exits 0 while the claim is true. */
	proof?: string;
	/** The commit it was learned on. */
	at: string;
};
export type Event =
	| Piece
	| (Base & { t: "confirm"; piece: Id; ties: Tie[]; at: string; how: "read" | "proof" | "person" })
	| (Base & { t: "refute"; piece: Id; reason: string; at: string })
	| (Base & { t: "withdraw"; piece?: Id; run?: string; reason: string })
	| (Base & { t: "landed"; from: string[]; to: string })
	| (Base & { t: "seen"; run: string; pieces: Id[]; at: string })
	/** A page for people. Written again, it is a new event with the same `page`. */
	| (Base & {
			t: "page";
			page: string;
			title: string;
			question?: string;
			body: string;
			/** The facts it names, as they stood when it was written. */
			cites: { id: Id; state: State }[];
	  })
	| (Base & { t: "unpage"; page: string });

export type State =
	"holds" | "check" | "shaken" | "replaced" | "refuted" | "undone" | "elsewhere" | "withdrawn";
/** A piece as it stands on one commit, and why. */
export type Standing = {
	piece: Piece;
	state: State;
	/** One plain sentence: "src/server.ts#port changed since a1b2c3d." */
	because?: string;
	/** For shaken: the premise that fell. For replaced: the newer piece. For check: the ties that differ. */
	cause?: {
		pieces?: Id[];
		ties?: Tie[];
		commit?: string;
		/** The repository it is about, when that isn't on this machine: its code may well be as it was. */
		away?: string;
	};
	/** Where code it is tied to went, when it isn't where the piece says: "src/b.ts#name". */
	now?: string[];
	/** Last time someone or something confirmed it on this commit's history. */
	confirmed?: { at: string; on: string; how: string };
};

/** Null where there is nothing to show: gone, never committed that way, or not text. `path` is where it is now. */
export type TiedCode = { tie: Tie; path: string; was: string | null; now: string | null };

export type RememberInput = {
	kind: Kind;
	/** Default: "code" in a repository, "project" without one. */
	scope?: "project" | "code";
	claim: string;
	why?: string;
	slot?: string;
	value?: string;
	against?: string[];
	sources?: string[];
	ties?: TieInput[];
	from?: Id[];
	replaces?: Id[];
	proof?: string;
	by: By;
};
export type Remembered =
	| { status: "kept"; piece: Piece; conflicts: Standing[] }
	/** It says what a piece that holds says already. */
	| { status: "known"; piece: Piece };

export type DecideInput = {
	subject: string;
	/** The answer, in one sentence. */
	answer: string;
	value?: string;
	why?: string;
	against?: string[];
	sources?: string[];
	from?: Id[];
	/** The answer it changes. Needed when there is one, so nobody overturns a decision they haven't read. */
	replaces?: Id[];
	by: By;
};
export type Decided =
	| {
			status: "decided";
			piece: Piece;
			/** What rested on the old answer, and has to be looked at again. */
			falls: Standing[];
			conflicts: Standing[];
	  }
	/** That is the answer already. */
	| { status: "known"; piece: Piece }
	/** The subject has another answer. Nothing was written. */
	| { status: "answered"; current: Standing };

export type Answer = {
	/** How it was found: the subject itself, all subjects below it, by words, or everything there is. */
	by: "subject" | "area" | "words" | "all";
	/** The answers. For a subject there is one, or none yet. */
	found: Standing[];
	/** Questions about them that nobody has answered. */
	questions: Standing[];
	/** Code that says something else than the decision. */
	differs: Standing[];
	/** What the answer to this subject was before, newest first. */
	before: Standing[];
	text: string;
};

export type RecallInput = {
	query?: string;
	/** Paths, or "path#symbol". */
	files?: string[];
	task?: string;
	/** Tokens. Default 1500. */
	budget?: number;
	/** Work out memory as of this commit instead of the working tree. */
	at?: string;
	/** Writes a `seen` event, so a later answer can be traced back and since() works. */
	run?: string;
	/** Also what doesn't apply here, for people looking into history. */
	all?: boolean;
};
export type Recalled = {
	pieces: (Standing & { score: number })[];
	tokens: number;
	text: string;
	left: number;
};
export type Change = { piece: Piece; now: State; before: State | null; because?: string };

export type Node = {
	id: string;
	type: "piece" | "file" | "symbol" | "commit" | "task";
	label: string;
	state?: State;
};
export type Edge = {
	from: string;
	to: string;
	type: "about" | "rests_on" | "replaces" | "learned_on" | "worked_on" | "changes_with";
};

/** The project's memory at one moment, for whoever draws it. */
export type Picture = { project: string; on: string; pieces: Standing[]; repos: Record<string, string> };

export type PageInput = {
	title: string;
	/** What it answers. */
	question?: string;
	/** Headings, paragraphs and lists. After each statement the ids of its facts, like [a1b2c3d4]. */
	body: string;
	/** The page it is a new version of. */
	page?: string;
	by: By;
};
export type ListedPage = {
	page: string;
	title: string;
	question?: string;
	on: string;
	by: By;
	versions: number;
	/** How many of its facts stand differently now. */
	changed: number;
};
export type PageFact = {
	id: Id;
	claim: string;
	/** How it stood when the page was written, and how it stands now. */
	state: State;
	now: State;
	because?: string;
	/** What took its place. */
	newer?: { id: Id; claim: string };
};
export type Page = ListedPage & {
	body: string;
	facts: PageFact[];
	/** Learned since, and about the same question. */
	fresh: { id: Id; claim: string }[];
};

export interface Crosstie {
	/** The name of the project. */
	readonly project: string;
	/** What someone who reads should know about how current this is, if anything. */
	readonly notice: string | null;
	/** Settles a subject. There is only ever one current answer. */
	decide(input: DecideInput): Promise<Decided>;
	/** What is true about a subject ("pricing.free-tier"), an area ("pricing"), some words, or everything. */
	ask(question?: string): Promise<Answer>;
	/** Everything as it stands, or stood at some moment. */
	picture(on?: string): Promise<Picture>;
	remember(input: RememberInput): Promise<Remembered>;
	recall(input: RecallInput): Promise<Recalled>;
	/** What changed for this run since it last looked. */
	since(run: string): Promise<{ changes: Change[]; text: string }>;
	/** Every piece as it stands at a commit, or in the working tree. */
	standing(at?: string): Promise<Standing[]>;
	show(id: Id, at?: string): Promise<(Standing & { history: Event[]; restsOnThis: Id[] }) | null>;
	/** The code it is tied to, as the piece saw it and as it is. */
	code(id: Id, at?: string): Promise<TiedCode[]>;
	confirm(id: Id, by: By, how?: "read" | "person"): Promise<Standing>;
	refute(id: Id, reason: string, by: By): Promise<Standing>;
	/** Takes back one piece, or everything a run wrote. */
	withdraw(what: { piece: Id } | { run: string }, reason: string, by: By): Promise<Id[]>;
	/** What that would take back, and what would be shaken by it. Writes nothing. */
	withdrawing(what: { piece: Id } | { run: string }): Promise<{ taken: Id[]; falls: Id[] }>;
	/** Runs the proofs of pieces in `check` (or the ones named). `exec` runs a command: the caller decides how safely. */
	prove(
		exec: Exec,
		ids?: Id[],
	): Promise<{ piece: Id; result: "confirmed" | "refuted" | "error"; output: string }[]>;
	/** After a squash or a rebase: these commits became that one. */
	landed(from: string[], to: string, by: By): Promise<void>;
	graph(input?: {
		at?: string;
		around?: string;
		depth?: number;
		limit?: number;
	}): Promise<{ nodes: Node[]; edges: Edge[] }>;
	/** Keeps a page for people. Refused when it names a fact that doesn't exist, or none. */
	savePage(input: PageInput): Promise<Page>;
	pages(): Promise<ListedPage[]>;
	page(id: string): Promise<Page | null>;
	/** False when there is no such page. */
	dropPage(id: string, by: By): Promise<boolean>;
	/** Tells when events were added, by this process or another. */
	watch(listener: () => void): () => void;
	close(): void;
}
export type Exec = (command: string, cwd: string) => Promise<{ code: number; output: string }>;
