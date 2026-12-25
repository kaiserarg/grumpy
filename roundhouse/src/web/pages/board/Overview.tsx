import { Fragment, useEffect, useState } from "react";
import { Link } from "react-router";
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
			title="All projects"
			tools={<Choice<Days> label="How far back" value={days} onChange={setDays} options={[...ranges]} />}
		>
			{error && <Problem error={error} retry={() => void refetch()} />}
			{data && !data.projects.length && (
				<Empty action={<Link to="/board">Go to the board</Link>}>
					What your agents did, and what waits for you, shows here once the board has a project.
				</Empty>
			)}
			{data && data.projects.length > 0 && (
				<>
					<Section title="Needs you">
						{data.needs.length ? (
							<Needs list={data.needs} />
						) : (
							<p className="quiet">Nothing waits for you.</p>
						)}
					</Section>
					<Section title="What happened">
						{data.happened.length ? (
							<What data={data} mark={mark} />
						) : (
							<p className="quiet">No agent finished anything in this time.</p>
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

const reasons: Record<Need["why"], string> = {
	yes: "Needs a yes to a command",
	stuck: "Stuck",
	look: "Ready to look at",
};
const to = (one: { project: string; number: number }) => `/board/${one.project}/${one.number}`;

function Needs({ list }: { list: Need[] }) {
	return (
		<div className="table-wrap">
			<table className="table overview-table">
				<thead>
					<tr>
						<th className="what">Task</th>
						<th>Project</th>
						<th>Why</th>
						<th className="num">Since</th>
					</tr>
				</thead>
				<tbody>
					{list.map((need) => (
						<tr key={need.task}>
							<td className="what">
								<Link to={to(need)}>
									<strong>{need.title}</strong>
								</Link>
								{need.stuck && need.why === "stuck" && <p className="note">{need.stuck}</p>}
							</td>
							<td>{need.projectName}</td>
							<td>
								<Lamp state="look">{reasons[need.why]}</Lamp>
							</td>
							<td className="num">{ago(need.since)}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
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
		<div className="table-wrap">
			<table className="table overview-table">
				<thead>
					<tr>
						<th className="what">Task</th>
						<th>Project</th>
						<th>Now</th>
						<th className="num">Tries</th>
						<th className="num">Dollars</th>
						<th className="num">When</th>
					</tr>
				</thead>
				<tbody>
					{happened.map((one, index) => {
						const [lamp, word] = standing(
							one,
							needs.some((need) => need.task === one.task),
						);
						return (
							<Fragment key={one.task}>
								{index === old && (
									<tr className="mark">
										<td colSpan={6}>
											{index === 0 ? "Nothing new since you were here" : "You were here"}, {ago(mark!)}
										</td>
									</tr>
								)}
								<tr>
									<td className="what">
										<Link to={to(one)}>
											<strong>{one.title}</strong>
										</Link>
										{one.note && <p className="note">{one.note}</p>}
									</td>
									<td>{one.projectName}</td>
									<td>
										<Lamp state={lamp}>{word}</Lamp>
									</td>
									<td className="num" data-name="Tries">
										{one.tries}
									</td>
									<td className="num" data-name="Dollars">
										{money(one.cost).replace("$", "")}
									</td>
									<td className="num">{ago(one.at)}</td>
								</tr>
							</Fragment>
						);
					})}
				</tbody>
			</table>
			{more && <p className="quiet">Only the newest {happened.length} are shown.</p>}
		</div>
	);
}

function Projects({ list }: { list: Data["projects"] }) {
	return (
		<div className="table-wrap">
			<table className="table overview-table">
				<thead>
					<tr>
						<th className="what">Project</th>
						<th className="num">Agents</th>
						<th className="num">Working</th>
						<th className="num">Ready</th>
						<th className="num">Landed</th>
						<th className="num">Dollars</th>
					</tr>
				</thead>
				<tbody>
					{list.map((one) => (
						<tr key={one.id}>
							<td className="what">
								<Link to={`/board/${one.id}`}>
									<strong>{one.name}</strong>
								</Link>
								{one.idle && <p className="note">No agent is starting: {one.idle}</p>}
							</td>
							<td className="num" data-name="Agents">
								{one.agents || "Paused"}
							</td>
							<td className="num" data-name="Working">
								{one.working}
							</td>
							<td className="num" data-name="Ready">
								{one.ready}
							</td>
							<td className="num" data-name="Landed">
								{one.landed}
							</td>
							<td className="num" data-name="Dollars">
								{money(one.cost).replace("$", "")}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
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
