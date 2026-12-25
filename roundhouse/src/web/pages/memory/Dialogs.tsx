import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import type { Id, Kind, Piece } from "../../../shared/memory.ts";
import { api, read } from "../../lib/data.ts";
import { Button, Dialog, Field, Problem, Select } from "../../ui/index.tsx";
import { kindWords } from "./words.ts";

/** Runs something once at a time, and keeps what went wrong to show it. */
export function useAct() {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>(null);
	const act = async (work: () => Promise<unknown>) => {
		setBusy(true);
		setError(null);
		try {
			await work();
		} catch (problem) {
			setError(problem);
		} finally {
			setBusy(false);
		}
	};
	return { busy, error, act };
}

export function Refute(props: { project: string; piece: Piece; onClose: () => void; done: () => void }) {
	const [reason, setReason] = useState("");
	const { busy, error, act } = useAct();
	const send = () =>
		act(async () => {
			await read(
				api.memory[":project"].pieces[":piece"].refute.$post({
					param: { project: props.project, piece: props.piece.id },
					json: { reason },
				}),
			);
			props.done();
		});
	return (
		<Dialog
			open
			onClose={props.onClose}
			title="This isn't true"
			actions={
				<>
					<Button onPress={props.onClose}>Cancel</Button>
					<Button look="main" isDisabled={busy || !reason.trim()} onPress={send}>
						Mark as false
					</Button>
				</>
			}
		>
			<p className="wrap-anywhere">{props.piece.claim}</p>
			<Field
				label="What did you find?"
				help="Agents read this, so they don't come to the same wrong conclusion again."
				value={reason}
				onChange={setReason}
				rows={3}
				autoFocus
			/>
			{error !== null && <Problem error={error} />}
		</Dialog>
	);
}

/** Takes back a piece or all that a run wrote, after showing what goes with it. */
export function Withdraw(props: {
	project: string;
	what: { piece: Id } | { run: string };
	pieces: Map<Id, Piece>;
	onClose: () => void;
	done: () => void;
}) {
	const { project, what } = props;
	const [reason, setReason] = useState("");
	const { busy, error, act } = useAct();
	const falls = useQuery({
		queryKey: ["memory", project, "falls", what],
		queryFn: () => read(api.memory[":project"].falls.$get({ param: { project }, query: what })),
		staleTime: 0,
	});
	const send = () =>
		act(async () => {
			await read(api.memory[":project"].withdraw.$post({ param: { project }, json: { ...what, reason } }));
			props.done();
		});
	const list = (title: string, ids: Id[]) =>
		ids.length > 0 && (
			<div>
				<h3 className="font-medium">{title}</h3>
				<ul className="mt-1.5 grid max-h-56 list-disc gap-1.5 overflow-y-auto pl-4.5">
					{ids.map((id) => (
						<li key={id} className="wrap-anywhere">
							{props.pieces.get(id)?.claim ?? id}
						</li>
					))}
				</ul>
			</div>
		);
	return (
		<Dialog
			open
			onClose={props.onClose}
			title={"run" in what ? "Take back everything from this run" : "Take this back"}
			actions={
				<>
					<Button onPress={props.onClose}>Cancel</Button>
					<Button
						look="danger"
						isDisabled={busy || !reason.trim() || !falls.data || falls.data.taken.length === 0}
						onPress={send}
					>
						{falls.data && falls.data.taken.length > 1 ? `Take back ${falls.data.taken.length}` : "Take back"}
					</Button>
				</>
			}
		>
			{falls.error && <Problem error={falls.error} retry={() => falls.refetch()} />}
			{falls.isPending && <p className="text-muted-foreground">Looking for what rests on it.</p>}
			{falls.data && (
				<>
					{list("Goes, on every branch", falls.data.taken)}
					{list("Rests on that, and will be shaken", falls.data.falls)}
					{falls.data.taken.length > 0 && falls.data.falls.length === 0 && (
						<p className="text-muted-foreground">Nothing else rests on it.</p>
					)}
				</>
			)}
			<Field label="Why?" value={reason} onChange={setReason} help="Kept with it in the history." />
			{error !== null && <Problem error={error} />}
		</Dialog>
	);
}

/** Something a person knows. With `replaces`, it takes the place of that piece. */
export function Add(props: {
	project: string;
	replaces?: Piece;
	onClose: () => void;
	done: (id: Id, note: string) => unknown;
}) {
	const old = props.replaces;
	const [claim, setClaim] = useState(old?.claim ?? "");
	const [why, setWhy] = useState(old?.why ?? "");
	const [kind, setKind] = useState<Kind>(old?.kind ?? "fact");
	const [ties, setTies] = useState(
		(old?.ties ?? [])
			.map(({ path, symbol, lines }) =>
				symbol ? `${path}#${symbol}` : lines ? `${path}:${lines.join("-")}` : path,
			)
			.join("\n"),
	);
	const [proof, setProof] = useState(old?.proof ?? "");
	const { busy, error, act } = useAct();
	const send = () =>
		act(async () => {
			const kept = await read(
				api.memory[":project"].pieces.$post({
					param: { project: props.project },
					json: {
						kind,
						claim,
						why: why || undefined,
						proof: proof || undefined,
						ties: ties
							.split("\n")
							.map((line) => line.trim())
							.filter(Boolean),
						replaces: old ? [old.id] : [],
					},
				}),
			);
			const { conflicts, known, id } = kept;
			await props.done(
				id,
				known
					? "That is known already. Here it is."
					: conflicts.length > 0
						? `Kept. It may contradict ${conflicts.length === 1 ? "another piece" : `${conflicts.length} others`}.`
						: "Kept. Agents see it from now on.",
			);
		});
	const label = (text: string, more: string): ReactNode => (
		<>
			{text} <code>{more}</code>
		</>
	);
	return (
		<Dialog
			open
			onClose={props.onClose}
			title={old ? "Replace it" : "Add a piece"}
			actions={
				<>
					<Button onPress={props.onClose}>Cancel</Button>
					<Button look="main" isDisabled={busy || !claim.trim()} onPress={send}>
						{old ? "Replace" : "Add"}
					</Button>
				</>
			}
		>
			<Field
				label="What is true?"
				help={
					claim.length > 200
						? `${240 - claim.length} characters left`
						: "One sentence that makes sense on its own."
				}
				value={claim}
				onChange={setClaim}
				maxLength={240}
				rows={2}
				autoFocus
			/>
			<Select
				label="Kind"
				value={kind}
				onChange={setKind}
				options={(Object.keys(kindWords) as Kind[]).map((id) => ({ id, label: kindWords[id] }))}
			/>
			<Field label="Why, or the detail (optional)" value={why} onChange={setWhy} rows={3} maxLength={2000} />
			<Field
				label="What in the code is it about?"
				help={label("One a line. When that code changes, the piece asks to be checked.", "src/app.ts#port")}
				value={ties}
				onChange={setTies}
				rows={2}
				mono
			/>
			<Field
				label="A command that proves it (optional)"
				help="It ends with 0 while this is true."
				value={proof}
				onChange={setProof}
				maxLength={2000}
				mono
			/>
			{error !== null && <Problem error={error} />}
		</Dialog>
	);
}
