import { cn } from "cn";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Kind, Piece, Stands, State } from "../../../shared/memory.ts";
import { ago } from "../../lib/words.ts";
import { Button, Select } from "../../ui/index.tsx";
import { Glyph } from "./Picture.tsx";
import { applies, byWhom, fits, kindWords, standOf, states, stateWords, tieName } from "./words.ts";

type Which = "here" | "all" | State;
const SOME = 100;

/** Every piece in a list, what needs a look first. */
export function Timetable(props: {
	pieces: Piece[];
	stands: Stands | undefined;
	/** What is searched for. */
	text: string;
	chosen: string | undefined;
	to: (id: string) => string;
}) {
	const { pieces, stands, text } = props;
	const [which, setWhich] = useState<Which>("here");
	const [kind, setKind] = useState<Kind | "any">("any");
	const [all, setAll] = useState(false);

	const found = useMemo(
		() =>
			pieces
				.map((piece) => ({ piece, stand: standOf(stands, piece.id) }))
				.filter(({ piece, stand }) => {
					if (which === "here" ? !applies(stand.state) : which !== "all" && stand.state !== which)
						return false;
					return (kind === "any" || piece.kind === kind) && fits(piece, text);
				})
				.sort(
					(a, b) =>
						states.indexOf(a.stand.state) - states.indexOf(b.stand.state) ||
						(a.piece.on < b.piece.on ? 1 : -1),
				),
		[pieces, stands, text, which, kind],
	);
	const count = (test: (state: State) => boolean) =>
		pieces.filter((piece) => test(standOf(stands, piece.id).state)).length;

	return (
		<div className="grid grid-cols-[minmax(0,1fr)] gap-2 px-4 pt-3 pb-10 md:px-5">
			<div className="flex gap-2">
				<Select
					label="State"
					hideLabel
					className="w-60 max-sm:min-w-0 max-sm:flex-1"
					value={which}
					onChange={setWhich}
					options={[
						{ id: "here", label: `What applies here (${count(applies)})` },
						...states.map((state) => ({
							id: state,
							label: `${stateWords[state]} (${count((one) => one === state)})`,
						})),
						{ id: "all", label: `Everything (${pieces.length})` },
					]}
				/>
				<Select
					label="Kind"
					hideLabel
					className="w-36"
					value={kind}
					onChange={setKind}
					options={[
						{ id: "any", label: "Any kind" },
						...(Object.keys(kindWords) as Kind[]).map((id) => ({ id, label: kindWords[id] })),
					]}
				/>
			</div>
			{found.length === 0 ? (
				<p className="py-4 text-muted-foreground">Nothing fits that.</p>
			) : (
				<Table stacks>
					<TableHeader>
						<TableRow>
							<TableHead>State</TableHead>
							<TableHead>What is known</TableHead>
							<TableHead className="@max-3xl:hidden">About</TableHead>
							<TableHead className="@max-5xl:hidden">Learned by</TableHead>
							<TableHead className="text-right">When</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{found.slice(0, all ? undefined : SOME).map(({ piece, stand }) => (
							<TableRow
								key={piece.id}
								className={cn("[&>td]:align-top", piece.id === props.chosen && "bg-accent")}
							>
								<TableCell className="whitespace-nowrap md:w-28">
									<Glyph state={stand.state}>{stateWords[stand.state]}</Glyph>
								</TableCell>
								<TableCell className="max-md:w-full">
									<Link
										to={props.to(piece.id)}
										className="font-medium underline-offset-3 hover:underline"
										aria-current={piece.id === props.chosen || undefined}
									>
										{piece.claim}
									</Link>
									{stand.because && (
										<p className="wrap-anywhere text-muted-foreground text-xs/relaxed">{stand.because}</p>
									)}
								</TableCell>
								<TableCell className="@max-3xl:hidden w-1/4 text-xs/relaxed">
									{piece.ties.slice(0, 2).map((tie) => (
										<code key={tieName(tie)} title={tieName(tie)} className="wrap-anywhere block text-xs">
											{tieName({ ...tie, path: tie.path.slice(tie.path.lastIndexOf("/") + 1) })}
										</code>
									))}
									{piece.ties.length > 2 && (
										<span className="text-muted-foreground">and {piece.ties.length - 2} more</span>
									)}
								</TableCell>
								<TableCell className="@max-5xl:hidden whitespace-nowrap text-muted-foreground">
									{byWhom(piece)}
								</TableCell>
								<TableCell className="whitespace-nowrap text-right text-muted-foreground">
									{ago(piece.on)}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			)}
			{!all && found.length > SOME && (
				<div>
					<Button onPress={() => setAll(true)}>Show all {found.length}</Button>
				</div>
			)}
		</div>
	);
}
