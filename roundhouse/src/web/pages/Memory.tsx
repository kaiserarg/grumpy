import { useQueries, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type { Id, Line, ListedProject, Piece, Stands } from "../../shared/memory.ts";
import { api, read, useLive } from "../lib/data.ts";
import { Bar, Button, Choice, Empty, Field, Loading, Problem, Select, say } from "../ui/index.tsx";
import { Details } from "./memory/Details.tsx";
import { Add, Withdraw } from "./memory/Dialogs.tsx";
import { Glyph, Picture } from "./memory/Picture.tsx";
import { Timetable } from "./memory/Timetable.tsx";
import { type Stop, Track, Where } from "./memory/Track.tsx";
import {
	type Change,
	changesBetween,
	changeWord,
	fits,
	plural,
	standOf,
	stateMeans,
	states,
	stepWords,
} from "./memory/words.ts";
import { Views } from "./views/Views.tsx";

const views = [
	{ id: "picture", label: "Picture" },
	{ id: "list", label: "List" },
	{ id: "views", label: "Views" },
] as const;
type View = (typeof views)[number]["id"];
const link = "underline underline-offset-3";

function Frame(props: { name?: string; chooser?: ReactNode; tools?: ReactNode; children: ReactNode }) {
	return (
		<main className="flex h-full flex-col">
			<title>{`${props.name ? `${props.name} · ` : ""}Memory · Roundhouse`}</title>
			<Bar title="Memory" tools={props.tools}>
				{props.chooser}
			</Bar>
			{props.children}
		</main>
	);
}
/** Words in place of the picture. */
const Said = ({ children }: { children: ReactNode }) => (
	<div className="mx-auto w-full max-w-5xl px-4 pt-6 md:px-8">{children}</div>
);

export default function Memory() {
	const [projectId, pieceId, viewId] = (useParams()["*"] ?? "").split("/");
	const navigate = useNavigate();
	const projects = useLive(["memory", "projects"], ["projects"], () => read(api.memory.$get()));
	if (!projects.data) {
		return (
			<Frame>
				<Said>
					{projects.error ? <Problem error={projects.error} retry={() => projects.refetch()} /> : <Loading />}
				</Said>
			</Frame>
		);
	}
	if (projects.data.length === 0) {
		return (
			<Frame>
				<Said>
					<Empty
						action={
							<Link className={link} to="/board">
								Go to the board
							</Link>
						}
					>
						What agents learn about a project goes here, tied to the code it is about. Add a project on the
						board first.
					</Empty>
				</Said>
			</Frame>
		);
	}
	const project = projectId
		? projects.data.find((one) => one.id === projectId)
		: (projects.data.find((one) => one.known) ?? projects.data.find((one) => one.here) ?? projects.data[0]!);
	if (!project) {
		return (
			<Frame>
				<Said>
					<Empty
						action={
							<Link className={link} to="/memory">
								See the others
							</Link>
						}
					>
						That project isn't here any more.
					</Empty>
				</Said>
			</Frame>
		);
	}
	if (!project.here) {
		return (
			<Frame name={project.name} chooser={<Projects chosen={project} all={projects.data} />}>
				<Said>
					<Empty action={<Button onPress={() => projects.refetch()}>Look again</Button>}>
						The folder of {project.name} isn't at <code>{project.path}</code> any more. Its memory is kept in
						that repository, so it shows here again once the folder is back.
					</Empty>
				</Said>
			</Frame>
		);
	}
	if (pieceId === "views")
		return (
			<Frame
				name={project.name}
				chooser={<Projects chosen={project} all={projects.data} />}
				tools={
					<Choice<View>
						label="Show as"
						options={[...views]}
						value="views"
						onChange={(view) => navigate(`/memory/${project.id}${view === "list" ? "?view=list" : ""}`)}
					/>
				}
			>
				<Views key={project.id} project={project} viewId={viewId || undefined} />
			</Frame>
		);
	return <Known key={project.id} project={project} projects={projects.data} pieceId={pieceId || undefined} />;
}

function Projects({ chosen, all }: { chosen: ListedProject; all: ListedProject[] }) {
	const navigate = useNavigate();
	return (
		<Select
			label="Project"
			hideLabel
			className="w-52 max-md:min-w-0 max-md:flex-1"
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
	const view: View = search.get("view") === "list" ? "list" : "picture";
	const [text, setText] = useState("");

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
	const place = wanted ? ids.findIndex((id) => id?.startsWith(wanted)) : -1;
	const at = place >= 0 ? place : Math.max(0, ids.length - 1);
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
	const setView = (next: View) => {
		if (next === "views") return navigate(`/memory/${project.id}/views`);
		const now = new URLSearchParams(search);
		if (next === "list") now.set("view", next);
		else now.delete("view");
		setSearch(now, { replace: true });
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
	const found = useMemo(
		() =>
			text.trim() && shown
				? new Set(shown.filter((piece) => fits(piece, text.trim())).map(({ id }) => id))
				: null,
		[shown, text],
	);
	const byId = useMemo(() => new Map((all ?? []).map((piece) => [piece.id, piece])), [all]);
	const chosen = pieceId ? byId.get(pieceId) : undefined;
	const [taking, setTaking] = useState(false);
	const problem = pieces.error ?? line.error ?? (now.error && !now.data ? now.error : null);

	const [room, width] = useWidth();
	const full = all && all.length > 0 && shown && (stands || now.isError);

	return (
		<Frame
			name={project.name}
			chooser={
				<>
					<Projects chosen={project} all={props.projects} />
					{line.data && line.data.branches.length > 1 && (
						<Select
							label="Branch"
							hideLabel
							className="w-40 max-md:min-w-0 max-md:flex-1"
							value={line.data.branch}
							onChange={(branch) => {
								const next = new URLSearchParams();
								if (branch !== line.data.current) next.set("branch", branch);
								if (view === "list") next.set("view", view);
								navigate(`/memory/${project.id}${next.size > 0 ? `?${next}` : ""}`);
							}}
							options={line.data.branches.map((branch) => ({
								id: branch,
								label: branch,
								note: branch === line.data.current ? "The folder is on it" : undefined,
							}))}
						/>
					)}
				</>
			}
			tools={
				<div className="flex items-center gap-2 max-md:w-full">
					{all && all.length > 0 && (
						<>
							<Field
								label="Search"
								hideLabel
								placeholder="Search"
								className="w-44 max-md:w-auto max-md:min-w-0 max-md:flex-1"
								value={text}
								onChange={setText}
							/>
							<Choice<View> label="Show as" options={[...views]} value={view} onChange={setView} />
						</>
					)}
					<Button look="main" className="max-md:ml-auto" onPress={() => setAdding(true)}>
						Add a piece
					</Button>
				</div>
			}
		>
			{problem && (
				<div className="px-4 pt-3">
					<Problem
						error={problem}
						retry={() => {
							void pieces.refetch();
							void line.refetch();
							void now.refetch();
						}}
					/>
				</div>
			)}
			{all && all.length === 0 && (
				<Said>
					<Empty>
						Nothing is known about {project.name} yet. Agents write down what they learn while they work on
						the board, and you can add what you know yourself.
					</Empty>
				</Said>
			)}
			{/* Pieces without where they stand would all say "not here" for a moment. */}
			{!full && !problem && all?.length !== 0 && (
				<Said>
					<Loading>Asking git what holds on this commit.</Loading>
				</Said>
			)}
			{full && (
				<>
					{run && (
						<div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
							<span className="mr-1">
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
					<div className="@container min-h-0 flex-1" ref={room}>
						<div className="flex h-full @4xl:flex-row flex-col">
							<div className="flex min-h-0 min-w-0 flex-1 flex-col">
								{stands && (
									<Legend pieces={shown} stands={stands} found={view === "picture" ? found : null} />
								)}
								{pieceId && !chosen && !pieces.isFetching && (
									<p className="px-4 py-2 text-muted-foreground md:px-5">
										That piece isn't in this project's memory.
									</p>
								)}
								<div className="@container relative min-h-0 flex-1 overflow-auto">
									{view === "list" ? (
										<Timetable
											pieces={shown}
											stands={stands}
											text={text.trim()}
											chosen={chosen?.id}
											to={to}
										/>
									) : (
										stands &&
										width > 0 && (
											<Picture
												pieces={shown}
												stands={stands}
												// Its gutters, and a scroll bar.
												width={width - (width < 768 ? 32 : 56)}
												changed={changed}
												found={found}
												chosen={chosen?.id}
												choose={(id) => navigate(id === chosen?.id ? home : to(id))}
											/>
										)
									)}
								</div>
								{stops.length > 0 && (
									<div
										// On a phone the room goes to the piece.
										className={cn("border-t px-3 pt-1.5 pb-2.5", chosen && "@max-4xl:hidden")}
									>
										<Track stops={stops} at={at} go={go} />
										<div className="mt-1 grid gap-x-8 gap-y-1.5 px-2 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:px-9">
											<Where stop={stops[at]!} />
											<Changes
												changes={changes}
												first={at === 0}
												now={commit === null}
												pieces={byId}
												room={narrow ? 2 : 4}
												to={to}
											/>
										</div>
									</div>
								)}
							</div>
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
		</Frame>
	);
}

/** What the commit on show did to what is known. Always as high, so that the picture above keeps its room. */
function Changes(props: {
	changes: Change[] | undefined;
	first: boolean;
	now: boolean;
	pieces: Map<Id, Piece>;
	/** How many there is room for. */
	room: number;
	to: (id: Id) => string;
}) {
	const { changes, pieces, room } = props;
	const known = (changes ?? []).filter(({ id }) => pieces.has(id));
	const some = known.length > room ? known.slice(0, room - 1) : known;
	const quiet = "text-muted-foreground md:col-span-2";
	return (
		<ul
			className="grid h-10 content-start gap-x-6 text-xs/5 md:grid-cols-2"
			aria-label="What this commit changed"
		>
			{some.map((change) => (
				<li key={change.id} className="flex min-w-0 gap-2">
					<Glyph state={change.now} className="shrink-0">
						<span className="font-medium">{changeWord(change)}</span>
					</Glyph>
					<Link to={props.to(change.id)} className="truncate underline-offset-3 hover:underline">
						{pieces.get(change.id)!.claim}
					</Link>
				</li>
			))}
			{known.length > some.length && (
				<li className="text-muted-foreground">
					And {known.length - some.length} more, ringed in the picture
				</li>
			)}
			{known.length === 0 && (props.first || changes) && (
				<li className={quiet}>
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

/** What the marks mean, and how many there are of each. */
function Legend({ pieces, stands, found }: { pieces: Piece[]; stands: Stands; found: Set<Id> | null }) {
	const count = (state: (typeof states)[number]) =>
		pieces.filter((piece) => standOf(stands, piece.id).state === state).length;
	return (
		<div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b px-4 py-2 text-muted-foreground text-xs/5 md:px-5">
			<ul data-slot="legend" className="flex flex-wrap gap-x-4 gap-y-0.5" aria-label="How the pieces stand">
				{states
					.map((state) => ({ state, n: count(state) }))
					.filter(({ state, n }) => n > 0 || state === "holds" || state === "check")
					.map(({ state, n }) => (
						<li key={state} title={stateMeans[state]} className="flex">
							<Glyph state={state} className="gap-1 [&>svg]:w-3">
								<strong className="font-medium text-foreground">{n}</strong> {plural[state]}
							</Glyph>
						</li>
					))}
			</ul>
			<p className="ml-auto" role="status">
				{found && `${found.size} found`}
			</p>
		</div>
	);
}

/** How wide something is, once it is there. */
function useWidth(): [(element: HTMLElement | null) => void, number] {
	const [width, setWidth] = useState(0);
	const watch = useRef<ResizeObserver>(undefined);
	const ref = useCallback((element: HTMLElement | null) => {
		watch.current?.disconnect();
		if (!element) return;
		const measure = () => setWidth(element.clientWidth);
		measure();
		watch.current = new ResizeObserver(measure);
		watch.current.observe(element);
	}, []);
	return [ref, width];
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
