import content from "../sets/nyc-apartment/content.json" with { type: "json" };

const { cat } = content.lost_pets;
const features = [cat.base, cat.ears, cat.tail, cat.markings, cat.face, cat.wearing];
const names = ["base", "ears", "tail", "markings", "face", "wearing"];

export const describePet = (pet: Array<number>): string =>
	features
		.map((list, i) =>
			names[i] === "wearing" ? `wearing ${list[pet[i]]}` : `${list[pet[i]]} ${names[i]}`,
		)
		.join(", ");

/** Stand-in pet: every option looks different, so Lost Cat can be played before the art is in. */
export function Pet({
	pet,
	species,
	size = 170,
}: {
	pet: Array<number>;
	species: string;
	size?: number;
}) {
	const [base, ears, tail, marks, face, wearing] = pet as [
		number,
		number,
		number,
		number,
		number,
		number,
	];
	const [rx, ry] = [
		[44, 34],
		[62, 22],
		[46, 30],
		[26, 20],
		[66, 44],
	][base];
	const line = { stroke: "#222", strokeWidth: 3, fill: "none" } as const;
	const ear = (x: number, kind: number) =>
		kind === 0 ? (
			<path d={`M${x - 9} 44 l9 -22 l9 22 z`} fill="#bbb" {...{ stroke: "#222", strokeWidth: 3 }} />
		) : kind === 1 ? (
			<path
				d={`M${x - 9} 44 l5 -20 l5 8 l4 -8 l4 20 z`}
				fill="#fff"
				stroke="#222"
				strokeWidth={3}
			/>
		) : kind === 2 ? (
			<path d={`M${x - 9} 44 l9 -12 l12 10 z`} fill="#777" stroke="#222" strokeWidth={3} />
		) : (
			<path d={`M${x - 14} 46 l14 -42 l14 42 z`} fill="#bbb" stroke="#222" strokeWidth={3} />
		);
	return (
		<svg
			viewBox="0 0 200 200"
			width={size}
			height={size}
			role="img"
			aria-label={`${species}: ${describePet(pet)}`}
		>
			<g {...line}>
				{tail === 0 && <path d="M150 140 q50 -20 36 -90" />}
				{tail === 1 && <path d="M150 140 l16 -8" strokeWidth={9} />}
				{tail === 2 && <path d="M150 145 q30 0 24 -26 q-10 -24 14 -28 q18 6 4 22" />}
				{tail === 3 && <path d="M150 140 q50 -20 36 -90" strokeWidth={9} strokeDasharray="9 7" />}
				{tail === 4 && <path d="M150 140 q50 -20 36 -90 M150 145 q50 10 46 -50" />}
			</g>
			<ellipse
				cx="100"
				cy="140"
				rx={rx}
				ry={ry}
				fill="#ccc"
				stroke="#222"
				strokeWidth={3}
				strokeDasharray={base === 2 ? "3 4" : undefined}
			/>
			{ear(78, ears === 4 || ears === 2 ? ears : 0)}
			{ears !== 3 && ear(122, ears)}
			<circle cx="100" cy="68" r="34" fill="#ddd" stroke="#222" strokeWidth={3} />
			{marks === 0 && <path d="M80 122 v36 M100 118 v44 M120 122 v36" {...line} />}
			{marks === 1 && <circle cx="100" cy="140" r="14" fill="#444" />}
			{marks === 2 && (
				<path
					d="M76 170 v18 M124 170 v18"
					stroke="#fff"
					strokeWidth={12}
					style={{ filter: "drop-shadow(0 0 1px #000)" }}
				/>
			)}
			{marks === 3 && <path d="M100 154 l-14 -14 a7 7 0 0 1 14 -8 a7 7 0 0 1 14 8 z" fill="#444" />}
			{marks === 4 && <path d={`M100 ${140 - ry} a${rx} ${ry} 0 0 1 0 ${ry * 2} z`} fill="#444" />}
			{face === 1 ? (
				<g>
					<circle cx="94" cy="64" r="4" />
					<circle cx="106" cy="64" r="4" />
				</g>
			) : face === 4 ? (
				<path d="M80 66 h14 M106 66 h14 M80 72 h12 M108 72 h12" {...line} />
			) : (
				<g>
					<circle cx="86" cy="64" r="4" />
					<circle cx="114" cy="64" r="4" />
				</g>
			)}
			{face === 0 && <path d="M78 52 h18" stroke="#222" strokeWidth={6} />}
			{face === 2 && (
				<path d="M80 82 q10 -10 20 0 q10 -10 20 0" stroke="#222" strokeWidth={6} fill="none" />
			)}
			{face === 3 ? (
				<path d="M86 86 h28 M92 86 v-7 M108 86 v-7" {...line} />
			) : (
				<path d="M94 88 q6 5 12 0" {...line} />
			)}
			{wearing === 0 && <path d="M100 106 l-18 -9 v18 z M100 106 l18 -9 v18 z" fill="#222" />}
			{wearing === 1 && (
				<path d="M86 36 h28 M91 36 v-18 h18 v18 z" fill="#222" stroke="#222" strokeWidth={4} />
			)}
			{wearing === 2 && <path d="M118 168 v22 h22 v-9 h-10 v-13 z" fill="#222" />}
			{wearing === 3 && (
				<g {...line}>
					<circle cx="86" cy="64" r="11" />
					<circle cx="114" cy="64" r="11" />
					<path d="M97 64 h6" />
				</g>
			)}
			{species !== "cat" && (
				<text x="100" y="198" textAnchor="middle" fontSize="14">
					{species}
				</text>
			)}
		</svg>
	);
}
