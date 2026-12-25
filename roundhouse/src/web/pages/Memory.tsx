import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type { Id, Line, ListedProject, Piece, Stands } from "../../shared/memory.ts";
import { api, read, useLive } from "../lib/data.ts";
import { Button, Empty, Page, Problem, Section, Select, say } from "../ui/index.tsx";
import { Details } from "./memory/Details.tsx";
import { Add, Withdraw } from "./memory/Dialogs.tsx";
import { Glyph, Picture } from "./memory/Picture.tsx";
import { Timetable } from "./memory/Timetable.tsx";
import { type Stop, Track } from "./memory/Track.tsx";
import {
	type Change,
	changesBetween,
	changeWord,
	plural,
	standOf,
	stateMeans,
	states,
	stepWords,
} from "./memory/words.ts";
import "./Memory.css";

export default function Memory() {
	const [projectId, pieceId] = (useParams()["*"] ?? "").split("/");
	const projects = useLive(["memory", "projects"], ["projects"], () => read(api.memory.$get()));
	if (projects.error) {
		return (
			<Page title="Memory">
				<Problem error={projects.error} retry={() => projects.refetch()} />
			</Page>
		);
	}
	if (!projects.data) return <Page title="Memory">{null}</Page>;
	if (projects.data.length === 0) {
		return (
			<Page title="Memory">
				<Empty
					action={
						<Link className="button main" to="/board">
							Go to the board
						</Link>
					}
				>
					What agents learn about a project goes here, tied to the code it is about. Add a project on the
					board first.
				</Empty>
			</Page>
		);
	}
	const project = projectId
		? projects.data.find((one) => one.id === projectId)
		: (projects.data.find((one) => one.known) ?? projects.data.find((one) => one.here) ?? projects.data[0]!);
	if (!project) {
		return (
			<Page title="Memory">
				<Empty
					action={
						<Link className="button" to="/memory">
							See the others
						</Link>
					}
				>
					That project isn't here any more.
				</Empty>
			</Page>
		);
	}
	if (!project.here) {
		return (
			<Page title="Memory" tools={<Projects chosen={project} all={projects.data} />}>
				<Empty action={<Button onPress={() => projects.refetch()}>Look again</Button>}>
					The folder of {project.name} isn't at <code>{project.path}</code> any more. Its memory is kept in
					that repository, so it shows here again once the folder is back.
				</Empty>
			</Page>
		);
	}
	return <Known key={project.id} project={project} projects={projects.data} pieceId={pieceId || undefined} />;
}

function Projects({ chosen, all }: { chosen: ListedProject; all: ListedProject[] }) {
	const navigate = useNavigate();
	return (
		<Select
			label="Project"
			hideLabel
			value={chosen.id}
			onChange={(id) => navigate(`/memory/${id}`)}
			options={all.map(({ id, name, path, here, known }) => ({
				id,
				label: name,
				note: here && !known ? `Nothing known yet. ${path}` : path,
			}))}
		/>
	);
}

const standsKey = (project: string, at: string | null) => ["memory", project, "stands", at ?? "now"];
const readStands = (project: string, at: string | null) =>
	read(
		api.memory[":project"].stands.$get({ param: { project }, query: at ? { at } : {} }),
	) as Promise<Stands>;

function Known(props: { project: ListedProject; projects: ListedProject[]; pieceId: string | undefined }) {
	const { project, pieceId } = props;
	const navigate = useNavigate();
	const client = useQueryClient();
	const [search, setSearch] = useSearchParams();
	const [adding, setAdding] = useState(false);
	const asked = search.get("branch");
	const run = search.get("run");

	const pieces = useLive(
		["memory", project.id, "pieces"],
		["memory"],
		() => read(api.memory[":project"].pieces.$get({ param: { project: project.id } })) as Promise<Piece[]>,
	);
	const line = useLive(
		["memory", project.id, "line", asked],
		["memory", "landings"],
		() =>
			read(
				api.memory[":project"].line.$get({
					param: { project: project.id },
					query: asked ? { branch: asked } : {},
				}),
			) as Promise<Line>,
	);
	const narrow = useNarrow();
	const commits = useMemo(() => line.data?.commits.slice(narrow ? -24 : 0) ?? [], [line.data, narrow]);
	/** The folder itself is the last stop, on the branch it is on. */
	const withNow = !line.data || line.data.branch === line.data.current;
	const ids = useMemo(
		() => [...commits.map((commit) => commit.id as string | null), ...(withNow ? [null] : [])],
		[commits, withNow],
	);
	// The address follows a moment after a step, so the place on the line is kept here: quick steps must all count.
	const address = search.get("at");
	const [wanted, setWanted] = useState(address);
	const written = useRef<{ at: string | null } | null>(null);
	useEffect(() => {
		if (written.current === null) setWanted(address);
		else if (written.current.at === address) written.current = null;
	}, [address]);
	const found = wanted ? ids.findIndex((id) => id?.startsWith(wanted)) : -1;
	const at = found >= 0 ? found : Math.max(0, ids.length - 1);
	const commit = ids[at] ?? null;

	const now = useLive(standsKey(project.id, commit), ["memory"], () => readStands(project.id, commit));
	// What each stop did shows on the line, so read them all, the newest first and a few at a time.
	const [ready, setReady] = useState(4);
	const film = useQueries({
		queries: ids.map((id, i) => ({
			queryKey: standsKey(project.id, id),
			queryFn: () => readStands(project.id, id),
			enabled: now.data !== undefined && ids.length - i <= ready,
			staleTime: Number.POSITIVE_INFINITY,
		})),
	});
	const loaded = film.filter((one) => one.data !== undefined || one.isError).length;
	useEffect(() => {
		if (loaded >= ready && ready < ids.length) setReady(ready + 4);
	}, [loaded, ready, ids.length]);

	// While the next one loads, the last one stays: the picture must not blink.
	const [kept, setKept] = useState<Stands>();
	useEffect(() => {
		if (now.data) setKept(now.data);
	}, [now.data]);
	const stands = now.data ?? kept;
	const before = at > 0 ? film[at - 1]?.data : undefined;
	const changes = useMemo(
		() => (before && now.data ? changesBetween(before, now.data) : undefined),
		[before, now.data],
	);
	const changed = useMemo(
		() => new Map((changes ?? []).map((change) => [change.id, changeWord(change)])),
		[changes],
	);
	const stops = ids.map((id, i): Stop => {
		const [was, is] = [i > 0 ? film[i - 1]?.data : undefined, film[i]?.data];
		const steps = was && is ? changesBetween(was, is) : [];
		const did = stepWords(steps);
		const doubt = steps.some(
			(step) => step.now === "check" || step.now === "shaken" || step.now === "undone",
		);
		if (id === null)
			return { commit: null, subject: "Now, with what isn't committed yet", on: null, did, doubt };
		return { commit: id, subject: commits[i]!.subject, on: commits[i]!.on, did, doubt };
	});

	const go = (to: number) => {
		const next = new URLSearchParams(search);
		const id = ids[to];
		const place = to === ids.length - 1 || !id ? null : id.slice(0, 12);
		if (place === null) next.delete("at");
		else next.set("at", place);
		if (place !== wanted) written.current = place === address ? null : { at: place };
		setWanted(place);
		setSearch(next, { replace: true });
	};
	const query = search.size > 0 ? `?${search}` : "";
	const to = (id: Id) => `/memory/${project.id}/${id}${query}`;
	const home = `/memory/${project.id}${query}`;
	/** What is on the screen first, then the rest of the line. */
	const changedNow = async () => {
		const from = Date.now();
		await Promise.all([pieces.refetch(), now.refetch()]);
		void client.invalidateQueries({
			queryKey: ["memory", project.id],
			predicate: ({ state }) => state.dataUpdatedAt < from,
		});
	};

	const all = pieces.data;
	const shown = useMemo(() => (run ? all?.filter((piece) => piece.by.run === run) : all), [all, run]);
	const byId = useMemo(() => new Map((all ?? []).map((piece) => [piece.id, piece])), [all]);
	const chosen = pieceId ? byId.get(pieceId) : undefined;
	const [taking, setTaking] = useState(false);
	const problem = pieces.error ?? line.error ?? (now.error && !now.data ? now.error : null);

	return (
		<Page
			title="Memory"
			tools={
				<>
					<Projects chosen={project} all={props.projects} />
					{line.data && line.data.branches.length > 1 && (
						<Select
							label="Branch"
							hideLabel
							value={line.data.branch}
							onChange={(branch) =>
								navigate(
									`/memory/${project.id}${branch === line.data.current ? "" : `?${new URLSearchParams({ branch })}`}`,
								)
							}
							options={line.data.branches.map((branch) => ({
								id: branch,
								label: branch,
								note: branch === line.data.current ? "The folder is on it" : undefined,
							}))}
						/>
					)}
					<Button look="main" onPress={() => setAdding(true)}>
						Add a piece
					</Button>
				</>
			}
		>
			{problem && (
				<Problem
					error={problem}
					retry={() => {
						void pieces.refetch();
						void line.refetch();
						void now.refetch();
					}}
				/>
			)}
			{all && all.length === 0 && (
				<Empty>
					Nothing is known about {project.name} yet. Agents write down what they learn while they work on the
					board, and you can add what you know yourself.
				</Empty>
			)}
			{/* Pieces without where they stand would all say "not here" for a moment. */}
			{all && all.length > 0 && shown && (stands || now.isError) && (
				<>
					<p className="memory-lead">
						What has been learned here, beside the code it is about. When that code changes, a piece asks to
						be checked, and what rests on it is shaken.
					</p>
					{run && (
						<div className="memory-run">
							<span>
								Only what run <code>{run.slice(0, 12)}</code> learned
							</span>
							<Button small onPress={() => navigate(`/memory/${project.id}`)}>
								Show everything
							</Button>
							<Button small look="danger" onPress={() => setTaking(true)}>
								Take it all back
							</Button>
						</div>
					)}
					{stops.length > 0 && (
						<div className="memory-when">
							<Track stops={stops} at={at} go={go} />
							<Changes changes={changes} first={at === 0} now={commit === null} pieces={byId} to={to} />
						</div>
					)}
					<div className="memory-view">
						{stands ? (
							<>
								<Legend pieces={shown} stands={stands} />
								<Picture
									pieces={shown}
									stands={stands}
									changed={changed}
									chosen={chosen?.id}
									choose={(id) => navigate(id === chosen?.id ? home : to(id))}
								/>
							</>
						) : (
							!now.error && <p className="quiet">Asking git what holds on this commit.</p>
						)}
						{pieceId && !chosen && !pieces.isFetching && (
							<p className="quiet">That piece isn't in this project's memory.</p>
						)}
						<Section title="Find a piece">
							<Timetable pieces={shown} stands={stands} chosen={chosen?.id} to={to} />
						</Section>
						{chosen && (
							<Details
								key={chosen.id}
								project={project.id}
								path={project.path}
								piece={chosen}
								pieces={byId}
								stands={stands}
								at={commit}
								to={to}
								close={home}
								toNow={() => navigate(`/memory/${project.id}/${chosen.id}`)}
								changed={changedNow}
								show={(id) => navigate(to(id))}
							/>
						)}
					</div>
				</>
			)}
			{adding && (
				<Add
					project={project.id}
					onClose={() => setAdding(false)}
					done={async (id, text) => {
						await changedNow();
						setAdding(false);
						say(text);
						navigate(`/memory/${project.id}/${id}`);
					}}
				/>
			)}
			{taking && run && (
				<Withdraw
					project={project.id}
					what={{ run }}
					pieces={byId}
					onClose={() => setTaking(false)}
					done={() => {
						setTaking(false);
						void changedNow();
						say("Taken back.");
					}}
				/>
			)}
		</Page>
	);
}

/** What the commit on show did to what is known. Always as high, so that the picture under it stays where it is. */
function Changes(props: {
	changes: Change[] | undefined;
	first: boolean;
	now: boolean;
	pieces: Map<Id, Piece>;
	to: (id: Id) => string;
}) {
	const { changes, pieces } = props;
	const known = (changes ?? []).filter(({ id }) => pieces.has(id));
	const some = known.length > 4 ? known.slice(0, 3) : known;
	return (
		<ul className="memory-changes" aria-label="What this commit changed">
			{some.map((change) => (
				<li key={change.id}>
					<Glyph state={change.now}>
						<strong>{changeWord(change)}</strong>
					</Glyph>
					<Link to={props.to(change.id)}>{pieces.get(change.id)!.claim}</Link>
				</li>
			))}
			{known.length > some.length && (
				<li className="quiet">And {known.length - some.length} more, ringed in the picture</li>
			)}
			{known.length === 0 && (props.first || changes) && (
				<li className="quiet">
					{props.first
						? "The first commit on this line. Move on to see what each one changed."
						: props.now
							? "Nothing is different since the last commit. Move back along the line to see how it came to this."
							: "This commit changed nothing that is known."}
				</li>
			)}
		</ul>
	);
}

/** What the lamps mean, and how many there are of each. */
function Legend({ pieces, stands }: { pieces: Piece[]; stands: Stands | undefined }) {
	const count = (state: (typeof states)[number]) =>
		pieces.filter((piece) => standOf(stands, piece.id).state === state).length;
	return (
		<ul className="memory-legend">
			{states
				.map((state) => ({ state, n: count(state) }))
				.filter(({ state, n }) => n > 0 || state === "holds" || state === "check")
				.map(({ state, n }) => (
					<li key={state} title={stateMeans[state]}>
						<Glyph state={state}>
							<strong>{n}</strong> {plural[state]}
						</Glyph>
					</li>
				))}
		</ul>
	);
}

function useNarrow() {
	const [narrow, setNarrow] = useState(() => matchMedia("(max-width: 700px)").matches);
	useEffect(() => {
		const media = matchMedia("(max-width: 700px)");
		const listen = () => setNarrow(media.matches);
		media.addEventListener("change", listen);
		return () => media.removeEventListener("change", listen);
	}, []);
	return narrow;
}
