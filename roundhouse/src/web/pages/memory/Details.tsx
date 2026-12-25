import { cn } from "cn";
import { EllipsisIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { Code, Id, Piece, PieceDetail, Proof, Stands } from "../../../shared/memory.ts";
import { api, read, useLive } from "../../lib/data.ts";
import { ago } from "../../lib/words.ts";
import { Button, Dialog, IconButton, Lamp, Menu, Problem, say } from "../../ui/index.tsx";
import { Add, Refute, useAct, Withdraw } from "./Dialogs.tsx";
import { around, diff } from "./diff.ts";
import { Glyph } from "./Picture.tsx";
import { byWhom, kindWords, standOf, stateMeans, stateWords, tieName } from "./words.ts";

const link = "underline-offset-3 hover:underline";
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
	const navigate = useNavigate();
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
		<aside
			aria-label="The chosen piece"
			// Without room beside the picture it is under it.
			className="@4xl:h-auto h-[55%] @4xl:w-104 shrink-0 overflow-y-auto @4xl:border-t-0 border-t @4xl:border-l bg-background"
		>
			<div className="sticky top-0 z-10 flex items-center justify-between gap-2 bg-background py-2 pr-2 pl-4">
				<Glyph state={stand.state}>
					<span className="font-medium">{stateWords[stand.state]}</span>{" "}
					<span className="text-muted-foreground">{kindWords[piece.kind]}</span>
				</Glyph>
				<IconButton small label="Close" onPress={() => navigate(props.close)}>
					<XIcon />
				</IconButton>
			</div>
			<div className="grid grid-cols-[minmax(0,1fr)] gap-3 px-4 pb-5">
				<h2 className="font-semibold text-[0.9375rem]/snug">{piece.claim}</h2>
				<p className={cn("wrap-anywhere", stand.state === "holds" && "text-muted-foreground")}>
					{stand.because ??
						(piece.scope && stand.state === "holds"
							? "True for the whole project, as far as anyone knows."
							: stateMeans[stand.state])}
				</p>
				{piece.why && <p className="wrap-anywhere whitespace-pre-wrap">{piece.why}</p>}

				{at ? (
					<div>
						<Button small onPress={props.toNow}>
							Go to now to change it
						</Button>
					</div>
				) : (
					stand.state !== "withdrawn" && (
						<div className="flex flex-wrap items-center gap-2">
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
									<IconButton small label="More">
										<EllipsisIcon />
									</IconButton>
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

			<Around piece={piece} pieces={pieces} stands={stands} to={props.to} />
			{piece.ties.length > 0 && (
				<Part title="The code it is about">
					{detail.error && <Problem error={detail.error} retry={() => detail.refetch()} />}
					{detail.data
						? detail.data.code.map((code) => <Tied key={tieName(code.tie)} code={code} />)
						: piece.ties.map((tie) => (
								<code key={tieName(tie)} className="wrap-anywhere">
									{tieName(tie)}
								</code>
							))}
				</Part>
			)}
			<Part title="What happened to it">
				<ul className="grid gap-1.5">
					<li className="wrap-anywhere">
						Learned <span className="text-muted-foreground">{ago(piece.on)}</span>
					</li>
					{detail.data?.history.map((event) => (
						<li key={event.id} className="wrap-anywhere">
							{happened(event, props.to)} <span className="text-muted-foreground">{ago(event.on)}</span>
						</li>
					))}
				</ul>
			</Part>
			<Part title="Where it comes from">
				<dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 [&_dd]:wrap-anywhere [&_dt]:text-muted-foreground">
					<dt>Learned by</dt>
					<dd>
						{byWhom(piece)}
						{piece.by.model && <span className="text-muted-foreground"> with {piece.by.model}</span>}
					</dd>
					{piece.by.task && (
						<>
							<dt>Task</dt>
							<dd>{piece.by.task}</dd>
						</>
					)}
					<dt>{piece.scope ? "True for" : "On commit"}</dt>
					<dd>
						{piece.scope ? (
							"The whole project, on every branch"
						) : piece.at ? (
							<code>{piece.at.slice(0, 7)}</code>
						) : (
							"Before the first one"
						)}
					</dd>
					{piece.slot && (
						<>
							<dt>{piece.value ? "Value" : "Subject"}</dt>
							<dd>
								<code>{piece.value ? `${piece.slot} = ${piece.value}` : piece.slot}</code>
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
	if (event.t !== "piece") return null;
	return (
		<>
			Replaced by{" "}
			<Link className={link} to={to(event.id)}>
				{event.claim}
			</Link>
		</>
	);
}

function Part({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="grid grid-cols-[minmax(0,1fr)] gap-2 border-t px-4 py-4">
			<h3 className="font-semibold">{title}</h3>
			{children}
		</section>
	);
}

/** Its reasons, and what falls with it. */
function Around(props: {
	piece: Piece;
	pieces: Map<Id, Piece>;
	stands: Stands | undefined;
	to: (id: Id) => string;
}) {
	const { piece, pieces, stands, to } = props;
	const premises = piece.from.flatMap((id) => pieces.get(id) ?? []);
	const above = [...pieces.values()].filter((one) => one.from.includes(piece.id));
	const list = (title: string, some: Piece[]) =>
		some.length > 0 && (
			<Part title={title}>
				<ul className="grid gap-2">
					{some.map((one) => {
						const { state } = standOf(stands, one.id);
						return (
							<li key={one.id}>
								<Glyph state={state}>
									{state !== "holds" && <span className="font-medium">{stateWords[state]} </span>}
									<Link to={to(one.id)} className={cn(link, "wrap-anywhere")}>
										{one.claim}
									</Link>
								</Glyph>
							</li>
						);
					})}
				</ul>
			</Part>
		);
	return (
		<>
			{list("What it rests on", premises)}
			{list("What rests on it", above)}
		</>
	);
}

const row = "block w-max min-w-full px-3";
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
		<figure className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
			<figcaption className="wrap-anywhere flex flex-wrap gap-x-3">
				<code>{tieName(tie)}</code>
				{path !== tie.path && (
					<span>
						now in <code>{path}</code>
					</span>
				)}
				<span className="text-muted-foreground">{word}</span>
			</figcaption>
			<pre
				// biome-ignore lint/a11y/noNoninteractiveTabindex: long lines scroll, by keyboard too
				tabIndex={0}
				className="max-h-80 overflow-auto rounded-lg border py-2 text-xs/relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring"
			>
				{lines.slice(0, 60).map((line, i) =>
					line === null ? (
						<span key={i} className={cn(row, "text-muted-foreground")}>
							…
						</span>
					) : (
						<span
							key={i}
							className={cn(row, line.sign === "+" && "bg-done/12", line.sign === "-" && "bg-failed/12")}
						>
							{line.sign} {line.text}
							{"\n"}
						</span>
					),
				)}
				{lines.length > 60 && (
					<span className={cn(row, "text-muted-foreground")}>{lines.length - 60} more lines</span>
				)}
			</pre>
		</figure>
	);
}

const command =
	"wrap-anywhere max-h-80 overflow-y-auto whitespace-pre-wrap rounded-lg border bg-muted px-3 py-2 text-xs/relaxed";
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
			<pre className={command}>{props.piece.proof}</pre>
			{proof && (
				<>
					<Lamp state={proof.result === "confirmed" ? "go" : "halt"}>
						{proof.result === "confirmed"
							? "It ended with 0, so the piece holds"
							: proof.result === "refuted"
								? "It failed, so the piece is marked as false"
								: "It couldn't run, so nothing changed"}
					</Lamp>
					{proof.output && <pre className={command}>{proof.output}</pre>}
				</>
			)}
			{error !== null && <Problem error={error} />}
		</Dialog>
	);
}
