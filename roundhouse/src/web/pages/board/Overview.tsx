import { Fragment, useEffect, useState } from "react";
import { Link } from "react-router";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Overview as Data, Happened, Need } from "../../../shared/overview.ts";
import { stateNames } from "../../../shared/task.ts";
import { api, read, useLive } from "../../lib/data.ts";
import { ago, money } from "../../lib/words.ts";
import { Choice, Empty, Lamp, Page, Problem, Section, type State } from "../../ui/index.tsx";

const ranges = [
	{ id: "1", label: "24 hours" },
	{ id: "7", label: "7 days" },
] as const;
type Days = (typeof ranges)[number]["id"];

/** Every project on one page: what needs a person, and what happened since they were here. */
export function Overview() {
	const [days, setDays] = useState<Days>("1");
	const mark = useLastVisit();
	const { data, error, refetch } = useLive(["board-overview", days], ["projects", "tasks", "approvals"], () =>
		read(api.overview.$get({ query: { days } })),
	);
	return (
		<Page
			wide
			title="All projects"
			tools={<Choice<Days> label="How far back" value={days} onChange={setDays} options={[...ranges]} />}
		>
			{error && <Problem error={error} retry={() => void refetch()} />}
			{data && !data.projects.length && (
				<Empty
					action={
						<Link to="/board" className="underline underline-offset-3">
							Go to the board
						</Link>
					}
				>
					What your agents did, and what waits for you, shows here once the board has a project.
				</Empty>
			)}
			{data && data.projects.length > 0 && (
				<>
					<Section title="Needs you">
						{data.needs.length ? (
							<Needs list={data.needs} />
						) : (
							<p className="text-muted-foreground">Nothing waits for you.</p>
						)}
					</Section>
					<Section title="What happened">
						{data.happened.length ? (
							<What data={data} mark={mark} />
						) : (
							<p className="text-muted-foreground">No agent finished anything in this time.</p>
						)}
					</Section>
					<Section title="Projects">
						<Projects list={data.projects} />
					</Section>
				</>
			)}
		</Page>
	);
}

const num = "text-right whitespace-nowrap";
const strong = "font-medium underline-offset-3 hover:underline";
const note = "line-clamp-2 wrap-anywhere max-w-prose text-muted-foreground text-xs/relaxed";
const reasons: Record<Need["why"], string> = {
	yes: "Needs a yes to a command",
	stuck: "Stuck",
	look: "Ready to look at",
};
const to = (one: { project: string; number: number }) => `/board/${one.project}/${one.number}`;

function Needs({ list }: { list: Need[] }) {
	return (
		<Table stacks>
			<TableHeader>
				<TableRow>
					<TableHead className="w-1/2">Task</TableHead>
					<TableHead>Project</TableHead>
					<TableHead>Why</TableHead>
					<TableHead className={num}>Since</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{list.map((need) => (
					<TableRow key={need.task}>
						<TableCell className="w-1/2">
							<Link to={to(need)}>
								<strong className={strong}>{need.title}</strong>
							</Link>
							{need.stuck && need.why === "stuck" && <p className={note}>{need.stuck}</p>}
						</TableCell>
						<TableCell>{need.projectName}</TableCell>
						<TableCell>
							<Lamp state="look">{reasons[need.why]}</Lamp>
						</TableCell>
						<TableCell className={num}>{ago(need.since)}</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

function standing({ state, stuck }: Happened, waits: boolean): [State, string] {
	if (state === "landed") return ["go", "Landed"];
	if (stuck) return ["look", "Stuck"];
	if (waits) return ["look", "Waits for you"];
	if (state === "working") return ["work", "Working again"];
	if (state === "ready") return ["idle", "Goes on later"];
	return state === "review" ? ["work", "Checking"] : ["idle", stateNames[state]];
}

function What({ data: { happened, more, needs }, mark }: { data: Data; mark: string | null }) {
	// The line stands between what is new and what was there the last time.
	const old = mark ? happened.findIndex((one) => one.at < mark) : -1;
	return (
		<>
			<Table stacks>
				<TableHeader>
					<TableRow>
						<TableHead className="w-1/2">Task</TableHead>
						<TableHead>Project</TableHead>
						<TableHead>Now</TableHead>
						<TableHead className={num}>Tries</TableHead>
						<TableHead className={num}>Dollars</TableHead>
						<TableHead className={num}>When</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{happened.map((one, index) => {
						const [lamp, word] = standing(
							one,
							needs.some((need) => need.task === one.task),
						);
						return (
							<Fragment key={one.task}>
								{index === old && (
									<TableRow className="bg-muted">
										<TableCell colSpan={6} className="py-1 pl-2! font-medium text-xs">
											{index === 0 ? "Nothing new since you were here" : "You were here"}, {ago(mark!)}
										</TableCell>
									</TableRow>
								)}
								<TableRow>
									<TableCell className="w-1/2">
										<Link to={to(one)}>
											<strong className={strong}>{one.title}</strong>
										</Link>
										{one.note && <p className={note}>{one.note}</p>}
									</TableCell>
									<TableCell>{one.projectName}</TableCell>
									<TableCell>
										<Lamp state={lamp}>{word}</Lamp>
									</TableCell>
									<TableCell className={num} data-name="Tries">
										{one.tries}
									</TableCell>
									<TableCell className={num} data-name="Dollars">
										{money(one.cost).replace("$", "")}
									</TableCell>
									<TableCell className={num}>{ago(one.at)}</TableCell>
								</TableRow>
							</Fragment>
						);
					})}
				</TableBody>
			</Table>
			{more && <p className="text-muted-foreground">Only the newest {happened.length} are shown.</p>}
		</>
	);
}

function Projects({ list }: { list: Data["projects"] }) {
	return (
		<Table stacks>
			<TableHeader>
				<TableRow>
					<TableHead className="w-1/2">Project</TableHead>
					<TableHead className={num}>Agents</TableHead>
					<TableHead className={num}>Working</TableHead>
					<TableHead className={num}>Ready</TableHead>
					<TableHead className={num}>Landed</TableHead>
					<TableHead className={num}>Dollars</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{list.map((one) => (
					<TableRow key={one.id}>
						<TableCell className="w-1/2">
							<Link to={`/board/${one.id}`}>
								<strong className={strong}>{one.name}</strong>
							</Link>
							{one.idle && <p className={note}>No agent is starting: {one.idle}</p>}
						</TableCell>
						<TableCell className={num} data-name="Agents">
							{one.agents || "Paused"}
						</TableCell>
						<TableCell className={num} data-name="Working">
							{one.working}
						</TableCell>
						<TableCell className={num} data-name="Ready">
							{one.ready}
						</TableCell>
						<TableCell className={num} data-name="Landed">
							{one.landed}
						</TableCell>
						<TableCell className={num} data-name="Dollars">
							{money(one.cost).replace("$", "")}
						</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

const visit = "roundhouse.overview";
const pause = 30 * 60_000;
/** When this browser last had the page open. Coming back within half an hour is the same visit. */
function useLastVisit(): string | null {
	const [mark] = useState(() => {
		const old = JSON.parse(localStorage.getItem(visit) ?? "{}") as { mark?: string; seen?: string };
		return (old.seen && Date.now() - Date.parse(old.seen) > pause ? old.seen : old.mark) ?? null;
	});
	useEffect(() => {
		const note = () => {
			// A tab left open overnight hasn't been looked at.
			if (document.visibilityState === "visible")
				localStorage.setItem(
					visit,
					JSON.stringify({ mark: mark ?? undefined, seen: new Date().toISOString() }),
				);
		};
		note();
		const timer = setInterval(note, 60_000);
		return () => clearInterval(timer);
	}, [mark]);
	return mark;
}
