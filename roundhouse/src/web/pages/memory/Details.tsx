import { DotsThree, X } from "@phosphor-icons/react";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import type { Code, Id, Piece, PieceDetail, Proof, Stands } from "../../../shared/memory.ts";
import { api, read, useLive } from "../../lib/data.ts";
import { ago } from "../../lib/words.ts";
import { Button, Dialog, Lamp, Menu, Problem, say } from "../../ui/index.tsx";
import { Add, Refute, useAct, Withdraw } from "./Dialogs.tsx";
import { around, diff } from "./diff.ts";
import { Glyph } from "./Picture.tsx";
import { byWhom, kindWords, standOf, stateMeans, stateWords, tieName } from "./words.ts";

type Open = "refute" | "replace" | "prove" | { piece: Id } | { run: string } | null;

/** One piece: what it says, the code it is about, what it rests on, and what happened to it. */
export function Details(props: {
	project: string;
	path: string;
	piece: Piece;
	pieces: Map<Id, Piece>;
	stands: Stands | undefined;
	/** The commit on show, or null for the folder as it is now. */
	at: string | null;
	to: (id: Id) => string;
	close: string;
	toNow: () => void;
	changed: () => Promise<unknown>;
	show: (id: Id) => void;
}) {
	const { project, piece, pieces, stands, at } = props;
	const [open, setOpen] = useState<Open>(null);
	const { busy, error, act } = useAct();
	const stand = standOf(stands, piece.id);
	const detail = useLive(
		["memory", project, "piece", piece.id, at],
		["memory"],
		() =>
			read(
				api.memory[":project"].pieces[":piece"].$get({
					param: { project, piece: piece.id },
					query: at ? { at } : {},
				}),
			) as Promise<PieceDetail>,
	);
	const done = (text: string) => async () => {
		setOpen(null);
		say(text);
		await Promise.all([detail.refetch(), props.changed()]);
	};
	const { run } = piece.by;

	return (
		<aside className="memory-details" aria-label="The chosen piece">
			<div className="top">
				<Glyph state={stand.state}>{stateWords[stand.state]}</Glyph>
				<Link to={props.close} className="button bare small icon" aria-label="Close">
					<X size={16} aria-hidden />
				</Link>
			</div>
			<div className="what">
				<h2>{piece.claim}</h2>
				<p className={stand.state === "holds" ? "quiet" : ""}>{stand.because ?? stateMeans[stand.state]}</p>
				{piece.why && <p className="why">{piece.why}</p>}

				{at ? (
					<div className="acts">
						<Button small onPress={props.toNow}>
							Go to now to change it
						</Button>
					</div>
				) : (
					stand.state !== "withdrawn" && (
						<div className="acts">
							{stand.state !== "holds" && stand.state !== "replaced" && stand.state !== "elsewhere" && (
								<Button
									small
									look="main"
									isDisabled={busy}
									onPress={() =>
										act(async () => {
											await read(
												api.memory[":project"].pieces[":piece"].confirm.$post({
													param: { project, piece: piece.id },
												}),
											);
											await done("Confirmed, with the code as it is now.")();
										})
									}
								>
									Still true
								</Button>
							)}
							{stand.state !== "refuted" && (
								<Button small onPress={() => setOpen("refute")}>
									Not true
								</Button>
							)}
							<Button small onPress={() => setOpen("replace")}>
								Replace
							</Button>
							{piece.proof && piece.by.trust !== "outside" && (
								<Button small onPress={() => setOpen("prove")}>
									Run its proof
								</Button>
							)}
							<Menu
								button={
									<Button small look="bare" className="icon" aria-label="More">
										<DotsThree size={18} weight="bold" aria-hidden />
									</Button>
								}
								items={[
									{
										id: "one",
										label: "Take it back",
										note: "Strikes it from the record, on every branch.",
										onAction: () => setOpen({ piece: piece.id }),
									},
									...(run
										? [
												{
													id: "run",
													label: "Take back everything from this run",
													note: `All that ${piece.by.agent} wrote in run ${run.slice(0, 12)}.`,
													onAction: () => setOpen({ run }),
												},
											]
										: []),
								]}
							/>
						</div>
					)
				)}
				{error !== null && <Problem error={error} />}
			</div>

			<div className="ties">
				<Chain piece={piece} pieces={pieces} stands={stands} to={props.to} />
				<Part title="What happened to it">
					<ul className="stops">
						<li className="done">
							Learned <span className="quiet">{ago(piece.on)}</span>
						</li>
						{detail.data?.history.map((event) => (
							<li
								key={event.id}
								className={event.t === "confirm" ? "done" : event.t === "piece" ? "" : "bad"}
							>
								{happened(event, props.to)} <span className="quiet">{ago(event.on)}</span>
							</li>
						))}
					</ul>
				</Part>
			</div>
			<div className="code">
				{piece.ties.length > 0 && (
					<Part title="The code it is about">
						{detail.error && <Problem error={detail.error} retry={() => detail.refetch()} />}
						{detail.data
							? detail.data.code.map((code) => <Tied key={tieName(code.tie)} code={code} />)
							: piece.ties.map((tie) => (
									<code key={tieName(tie)} className="path">
										{tieName(tie)}
									</code>
								))}
					</Part>
				)}
				<Part title="Where it comes from">
					<dl>
						<dt>Kind</dt>
						<dd>{kindWords[piece.kind]}</dd>
						<dt>Learned by</dt>
						<dd>
							{byWhom(piece)}
							{piece.by.model && <span className="quiet"> with {piece.by.model}</span>}
						</dd>
						{piece.by.task && (
							<>
								<dt>Task</dt>
								<dd>{piece.by.task}</dd>
							</>
						)}
						<dt>On commit</dt>
						<dd>{piece.at ? <code>{piece.at.slice(0, 7)}</code> : "Before the first one"}</dd>
						{piece.slot && (
							<>
								<dt>Value</dt>
								<dd>
									<code>
										{piece.slot} = {piece.value}
									</code>
								</dd>
							</>
						)}
						{piece.proof && (
							<>
								<dt>Proof</dt>
								<dd>
									<code>{piece.proof}</code>
								</dd>
							</>
						)}
						{detail.data && detail.data.seen > 0 && (
							<>
								<dt>Shown to</dt>
								<dd>
									{detail.data.seen} {detail.data.seen === 1 ? "run" : "runs"}
								</dd>
							</>
						)}
					</dl>
				</Part>
			</div>

			{open === "refute" && (
				<Refute
					project={project}
					piece={piece}
					onClose={() => setOpen(null)}
					done={done("Marked as false.")}
				/>
			)}
			{open === "replace" && (
				<Add
					project={project}
					replaces={piece}
					onClose={() => setOpen(null)}
					done={async (id, text) => {
						await props.changed();
						setOpen(null);
						say(text);
						props.show(id);
					}}
				/>
			)}
			{open === "prove" && (
				<Prove
					project={project}
					path={props.path}
					piece={piece}
					onClose={() => setOpen(null)}
					ran={() => void props.changed()}
				/>
			)}
			{open !== null && typeof open === "object" && (
				<Withdraw
					project={project}
					what={open}
					pieces={pieces}
					onClose={() => setOpen(null)}
					done={done("Taken back.")}
				/>
			)}
		</aside>
	);
}

function happened(event: PieceDetail["history"][number], to: (id: Id) => string): ReactNode {
	const who = event.by.trust === "person" ? "you" : event.by.agent;
	if (event.t === "confirm") {
		return event.how === "proof" ? "Confirmed by its proof" : `Confirmed by ${who}`;
	}
	if (event.t === "refute") return `Found to be false by ${who}: ${event.reason}`;
	if (event.t === "withdraw") return `Taken back by ${who}${event.reason ? `: ${event.reason}` : ""}`;
	return (
		<>
			Replaced by <Link to={to(event.id)}>{event.claim}</Link>
		</>
	);
}

function Part({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="part">
			<h3>{title}</h3>
			{children}
		</section>
	);
}

/** The premises above it and what rests on it below, as stops on a line. */
function Chain(props: {
	piece: Piece;
	pieces: Map<Id, Piece>;
	stands: Stands | undefined;
	to: (id: Id) => string;
}) {
	const { piece, pieces, stands, to } = props;
	const premises = piece.from.flatMap((id) => pieces.get(id) ?? []);
	const above = [...pieces.values()].filter((one) => one.from.includes(piece.id));
	if (premises.length + above.length === 0) return null;
	const stop = (one: Piece) => {
		const { state } = standOf(stands, one.id);
		return (
			<li key={one.id} className={state === "holds" ? "done" : state === "refuted" ? "bad" : ""}>
				<Link to={to(one.id)}>{one.claim}</Link>
				{state !== "holds" && (
					<div>
						<Glyph state={state}>{stateWords[state]}</Glyph>
					</div>
				)}
			</li>
		);
	};
	return (
		<Part title={premises.length === 0 ? "What rests on it" : "What it rests on"}>
			<ul className="stops">
				{premises.map(stop)}
				<li className="now">
					<strong>This piece</strong>
					{premises.length > 0 && above.length > 0 && <div className="quiet">And what rests on it:</div>}
				</li>
				{above.map(stop)}
			</ul>
		</Part>
	);
}

/** The tied code as it was, and what changed. */
function Tied({ code }: { code: Code }) {
	const { was, now, path, tie } = code;
	const lines =
		was !== null && now !== null
			? was === now
				? now.split("\n").map((text) => ({ sign: " " as const, text }))
				: around(diff(was, now))
			: (was ?? now ?? "").split("\n").map((text) => ({ sign: " " as const, text }));
	const word =
		now === null
			? "Gone. As it was:"
			: was === null
				? "Changed. It was never committed as it was, so this is how it is now:"
				: was === now
					? "The same as then"
					: "Changed since";
	return (
		<figure className="memory-code">
			<figcaption>
				<code>{tieName(tie)}</code>
				{path !== tie.path && (
					<span>
						now in <code>{path}</code>
					</span>
				)}
				<span className="quiet">{word}</span>
			</figcaption>
			{/* biome-ignore lint/a11y/noNoninteractiveTabindex: long lines scroll, by keyboard too */}
			<pre tabIndex={0}>
				{lines.slice(0, 60).map((line, i) =>
					line === null ? (
						<span key={i} className="skip">
							…
						</span>
					) : (
						<span key={i} className={line.sign === "+" ? "added" : line.sign === "-" ? "removed" : ""}>
							{line.sign} {line.text}
							{"\n"}
						</span>
					),
				)}
				{lines.length > 60 && <span className="skip">{lines.length - 60} more lines</span>}
			</pre>
		</figure>
	);
}

function Prove(props: { project: string; path: string; piece: Piece; onClose: () => void; ran: () => void }) {
	const [proof, setProof] = useState<Proof | null>(null);
	const { busy, error, act } = useAct();
	const run = () =>
		act(async () => {
			setProof(
				(await read(
					api.memory[":project"].pieces[":piece"].prove.$post({
						param: { project: props.project, piece: props.piece.id },
					}),
				)) as Proof,
			);
			props.ran();
		});
	return (
		<Dialog
			open
			onClose={props.onClose}
			title="Run its proof"
			actions={
				proof ? (
					<Button look="main" onPress={props.onClose}>
						Close
					</Button>
				) : (
					<>
						<Button onPress={props.onClose}>Cancel</Button>
						<Button look="main" isDisabled={busy} onPress={run}>
							{busy ? "Running" : "Run it"}
						</Button>
					</>
				)
			}
		>
			<p>
				This runs in <code>{props.path}</code>. Read it first: {byWhom(props.piece)} wrote it.
			</p>
			<pre className="memory-command">{props.piece.proof}</pre>
			{proof && (
				<>
					<Lamp state={proof.result === "confirmed" ? "go" : "halt"}>
						{proof.result === "confirmed"
							? "It ended with 0, so the piece holds"
							: proof.result === "refuted"
								? "It failed, so the piece is marked as false"
								: "It couldn't run, so nothing changed"}
					</Lamp>
					{proof.output && <pre className="memory-command">{proof.output}</pre>}
				</>
			)}
			{error !== null && <Problem error={error} />}
		</Dialog>
	);
}
