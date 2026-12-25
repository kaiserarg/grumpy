import { useMemo, useState } from "react";
import { Link } from "react-router";
import type { Kind, Piece, Stands, State } from "../../../shared/memory.ts";
import { ago } from "../../lib/words.ts";
import { Button, Field, Select } from "../../ui/index.tsx";
import { Glyph } from "./Picture.tsx";
import { applies, byWhom, kindWords, standOf, states, stateWords, tieName } from "./words.ts";

type Which = "here" | "all" | State;
const SOME = 100;

/** Every piece in a list, what needs a look first. */
export function Timetable(props: {
	pieces: Piece[];
	stands: Stands | undefined;
	chosen: string | undefined;
	to: (id: string) => string;
}) {
	const { pieces, stands } = props;
	const [text, setText] = useState("");
	const [which, setWhich] = useState<Which>("here");
	const [kind, setKind] = useState<Kind | "any">("any");
	const [all, setAll] = useState(false);

	const found = useMemo(() => {
		const words = text.toLowerCase().split(/\s+/).filter(Boolean);
		return pieces
			.map((piece) => ({ piece, stand: standOf(stands, piece.id) }))
			.filter(({ piece, stand }) => {
				if (which === "here" ? !applies(stand.state) : which !== "all" && stand.state !== which) return false;
				if (kind !== "any" && piece.kind !== kind) return false;
				const said = [
					piece.claim,
					piece.why,
					piece.slot,
					piece.value,
					byWhom(piece),
					...piece.ties.map(tieName),
				]
					.join(" ")
					.toLowerCase();
				return words.every((word) => said.includes(word));
			})
			.sort(
				(a, b) =>
					states.indexOf(a.stand.state) - states.indexOf(b.stand.state) || (a.piece.on < b.piece.on ? 1 : -1),
			);
	}, [pieces, stands, text, which, kind]);
	const count = (test: (state: State) => boolean) =>
		pieces.filter((piece) => test(standOf(stands, piece.id).state)).length;

	return (
		<>
			<div className="memory-find">
				<Field label="Search" value={text} onChange={setText} />
				<Select
					label="State"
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
					value={kind}
					onChange={setKind}
					options={[
						{ id: "any", label: "Any" },
						...(Object.keys(kindWords) as Kind[]).map((id) => ({ id, label: kindWords[id] })),
					]}
				/>
			</div>
			{found.length === 0 ? (
				<p className="quiet">Nothing fits that.</p>
			) : (
				<div className="table-wrap">
					<table className="table memory-table">
						<thead>
							<tr>
								<th>State</th>
								<th>What is known</th>
								<th className="about">About</th>
								<th className="who">Learned by</th>
								<th className="num">When</th>
							</tr>
						</thead>
						<tbody>
							{found.slice(0, all ? undefined : SOME).map(({ piece, stand }) => (
								<tr key={piece.id} className={piece.id === props.chosen ? "chosen" : ""}>
									<td>
										<Glyph state={stand.state}>{stateWords[stand.state]}</Glyph>
									</td>
									<td>
										<Link to={props.to(piece.id)}>{piece.claim}</Link>
										{stand.because && <small>{stand.because}</small>}
									</td>
									<td className="about">
										{piece.ties.slice(0, 2).map((tie) => (
											<code key={tieName(tie)} title={tieName(tie)}>
												{tieName({ ...tie, path: tie.path.slice(tie.path.lastIndexOf("/") + 1) })}
											</code>
										))}
										{piece.ties.length > 2 && <small>and {piece.ties.length - 2} more</small>}
									</td>
									<td className="dense who">{byWhom(piece)}</td>
									<td className="num">{ago(piece.on)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			{!all && found.length > SOME && (
				<div>
					<Button onPress={() => setAll(true)}>Show all {found.length}</Button>
				</div>
			)}
		</>
	);
}
