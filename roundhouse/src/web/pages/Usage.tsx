import { CaretDown, CaretRight, DotsThree } from "@phosphor-icons/react";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Fragment, useCallback, useState } from "react";
import { type Kind, kindNames } from "../../shared/llm.ts";
import { amountOf, type QuotaState, type Suggestion } from "../../shared/quota.ts";
import type { By, Filter, Measure, Range, Request } from "../../shared/usage.ts";
import { DecisionOf } from "../lib/Decision.tsx";
import { api, read, useEvents, useLive } from "../lib/data.ts";
import { ago, count, due, duration, money, moneyOf, short } from "../lib/words.ts";
import { ModePicker } from "../Mode.tsx";
import {
	Button,
	Choice,
	Empty,
	IconButton,
	Lamp,
	Menu,
	Page,
	Problem,
	Section,
	Select,
	type State,
	say,
} from "../ui/index.tsx";
import { UsageChart } from "./UsageChart.tsx";
import { type Draft, LimitDialog } from "./UsageLimit.tsx";
import "./Usage.css";

const shareOf = (quota: QuotaState) => (quota.used + quota.held) / quota.amount;
const runsOut = (quota: QuotaState) => (quota.forecast.known ? quota.forecast.runsOutAt : null);

/** The one thing to know: what is left, and whether it will last. */
function answer(limits: QuotaState[]): { title: string; more: string; state: State } | null {
	const on = limits.filter((quota) => quota.enabled);
	if (!on.length) return null;
	const [worst] = on.toSorted((a, b) => b.pressure - a.pressure || shareOf(b) - shareOf(a));
	if (!worst) return null;
	const name = worst.named ? `“${worst.label}”` : `The ${worst.label} for ${worst.about}`;
	if (shareOf(worst) >= 1) return { title: `${name} is used up`, more: worst.words, state: "halt" };
	const out = runsOut(worst);
	if (out) {
		const { end } = worst.window;
		// Its row below has the rest.
		const early = end && duration(new Date(end).getTime() - new Date(out).getTime());
		return {
			title: `${name} runs out ${due(out)}`,
			more: early ? `At this rate, ${early} before it resets.` : "At this rate.",
			state: "look",
		};
	}
	if (on.every((quota) => !quota.forecast.known))
		return { title: "Too early to tell if it will last", more: worst.words, state: "idle" };
	return {
		title: "Nothing runs out before it resets",
		more: `Closest: ${name}. ${worst.words}`,
		state: "go",
	};
}

function LimitRow({ quota, onChange }: { quota: QuotaState; onChange: () => void }) {
	const used = Math.min(1, shareOf(quota));
	const ahead = quota.forecast.known ? Math.min(1, quota.forecast.expected / quota.amount) : used;
	const state = !quota.enabled ? "" : used >= 1 ? "halt" : runsOut(quota) ? "look" : "";
	const act = (work: Promise<unknown>, done: string, undo?: () => void) =>
		work.then(
			() => say(done, undo && { label: "Undo", run: undo }),
			(error: Error) => say(error.message),
		);
	const param = { id: quota.id };
	const turn = (enabled: boolean) =>
		act(
			read(api.quotas[":id"].$patch({ param, json: { enabled } })),
			enabled ? "Limit turned on." : "Limit turned off.",
		);
	const remove = () => {
		const { label, named, scope, unit, amount, span, hard, enabled, resetsAt } = quota;
		const again = { label: named ? label : "", scope, unit, amount, span, hard, enabled, resetsAt };
		act(read(api.quotas[":id"].$delete({ param })), "Limit removed.", () => {
			act(read(api.quotas.$post({ json: again })), "Limit put back.");
		});
	};
	return (
		<tr className={quota.enabled ? "" : "off"}>
			<th scope="row">
				<strong>{quota.label}</strong>
				<span className="quiet">
					{quota.about}
					{quota.hard ? "" : ", only warns"}
				</span>
			</th>
			<td className="use">
				<div
					className={`meter ${state}`}
					role="meter"
					aria-label={`${quota.label}, used`}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={Math.round(used * 100)}
				>
					<div className="bar">
						<div className="used" style={{ width: `${used * 100}%` }} />
						{ahead > used && (
							<div className="ahead" style={{ left: `${used * 100}%`, width: `${(ahead - used) * 100}%` }} />
						)}
					</div>
				</div>
				<span className="quiet">{quota.words}</span>
			</td>
			<td className="num left">
				<strong>{amountOf(quota.unit, quota.left)}</strong>
				<span className="quiet">of {amountOf(quota.unit, quota.amount)}</span>
			</td>
			<td className="num reset">
				{quota.window.end ? due(quota.window.end) : <span className="quiet">bit by bit</span>}
			</td>
			<td className="num">
				<Menu
					button={
						<IconButton label={`Change ${quota.label}`} small>
							<DotsThree size={18} weight="bold" />
						</IconButton>
					}
					items={[
						...(quota.reported ? [] : [{ id: "change", label: "Change", onAction: onChange }]),
						quota.enabled
							? { id: "off", label: "Turn off", onAction: () => void turn(false) }
							: { id: "on", label: "Turn on", onAction: () => void turn(true) },
						...(quota.reported ? [] : [{ id: "remove", label: "Remove", onAction: remove }]),
					]}
				/>
			</td>
		</tr>
	);
}

function LimitTable({ limits, onChange }: { limits: QuotaState[]; onChange: (quota: QuotaState) => void }) {
	return (
		<table className="table usage-limits">
			<thead>
				<tr>
					<th scope="col">Limit</th>
					<th scope="col">Used, and where it is heading</th>
					<th scope="col" className="num">
						Left
					</th>
					<th scope="col" className="num">
						Resets
					</th>
					<th scope="col">
						<span className="sr">Change</span>
					</th>
				</tr>
			</thead>
			<tbody>
				{limits.map((quota) => (
					<LimitRow key={quota.id} quota={quota} onChange={() => onChange(quota)} />
				))}
			</tbody>
		</table>
	);
}

function Limits() {
	const found = useLive(["quotas"], ["quotas", "usage", "settings"], () => read(api.quotas.$get()));
	const plans = useQuery({
		queryKey: ["quotas", "suggest"],
		queryFn: async () => {
			const ask = (plan: string) => read(api.quotas.suggest.$get({ query: { plan } }));
			return (await Promise.all(["api", "claude", "chatgpt"].map(ask))).flat() as Suggestion[];
		},
	});
	const [draft, setDraft] = useState<Draft | null>(null);
	const [theirs, setTheirs] = useState(false);
	if (found.error) return <Problem error={found.error} retry={found.refetch} />;
	if (!found.data) return <p className="quiet">Reading your limits.</p>;
	const mine = found.data.quotas.filter((quota) => !quota.reported);
	const reported = found.data.quotas.filter((quota) => quota.reported);
	const best = answer(found.data.quotas.filter((quota) => quota.span !== "minute"));
	const add = (
		<Menu
			button={
				<Button look={best ? undefined : "main"}>
					Add a limit <CaretDown size={14} aria-hidden />
				</Button>
			}
			items={[
				...(plans.data ?? []).map((one) => ({
					id: one.label,
					label: one.label === "Budget" ? "Monthly budget" : one.label,
					note: one.scope.type === "source" ? "For your own plan" : "Stops what costs money when it is spent",
					onAction: () => setDraft(one),
				})),
				{ id: "own", label: "Something else", onAction: () => setDraft({}) },
			]}
		/>
	);
	return (
		<section className="section usage-answer" aria-label="What is left">
			<div className="head">
				<div>
					<h2>{best ? <Lamp state={best.state}>{best.title}</Lamp> : "No limits yet"}</h2>
					<p className="quiet">
						{best?.more ??
							"Set one, and the hub paces itself to stay under it. A budget also stops anything that costs money once it is spent."}
					</p>
				</div>
				{add}
			</div>
			{mine.length > 0 && <LimitTable limits={mine} onChange={(quota) => setDraft({ quota })} />}
			{reported.length > 0 && (
				<div className="usage-theirs">
					<Button look="bare" small aria-expanded={theirs} onPress={() => setTheirs(!theirs)}>
						{theirs ? <CaretDown size={14} aria-hidden /> : <CaretRight size={14} aria-hidden />}
						{reported.length === 1 ? "1 limit" : `${reported.length} limits`} that providers told us about
					</Button>
					{theirs && <LimitTable limits={reported} onChange={() => {}} />}
				</div>
			)}
			{draft && <LimitDialog draft={draft} onClose={() => setDraft(null)} />}
		</section>
	);
}

const ranges = [
	{ id: "day", label: "Day" },
	{ id: "week", label: "Week" },
	{ id: "month", label: "Month" },
	{ id: "year", label: "Year" },
] satisfies { id: Range; label: string }[];
const spoken: Record<Range, string> = {
	day: "the last 24 hours",
	week: "the last 7 days",
	month: "the last 30 days",
	year: "the last 12 months",
};
const bys = [
	{ id: "model", label: "By model" },
	{ id: "provider", label: "By provider" },
	{ id: "project", label: "By project" },
	{ id: "who", label: "By who asked" },
] satisfies { id: By; label: string }[];

function OverTime() {
	const [range, setRange] = useState<Range>("month");
	const [by, setBy] = useState<By>("model");
	const [measure, setMeasure] = useState<Measure>("paid");
	const [table, setTable] = useState(false);
	const key = ["usage", "over-time", range, by, measure];
	const found = useLive(key, ["usage"], async () => ({
		...(await read(api.usage["over-time"].$get({ query: { range, by, measure } }))),
		asked: { range, by, measure },
	}));
	// While another cut is being read, the one before stays, a little faded.
	const [last, setLast] = useState(found.data);
	if (found.data && found.data !== last) setLast(found.data);
	const data = found.data ?? last;
	const zone = useLive(["quotas"], ["quotas", "usage", "settings"], () => read(api.quotas.$get())).data
		?.timeZone;
	const sums = data?.totals;
	const measures: { id: Measure; label: string; note?: string }[] = [
		{ id: "paid", label: "Dollars paid" },
		...(sums?.covered || measure === "covered"
			? [{ id: "covered" as const, label: "Would have cost", note: "Covered by a plan, at API prices" }]
			: []),
		{ id: "tokens", label: "Tokens" },
		{ id: "requests", label: "Requests" },
	];
	return (
		<Section
			title="Use over time"
			tools={
				<div className="usage-cut">
					<Choice label="How long" options={ranges} value={range} onChange={setRange} />
					<Select label="Measured in" hideLabel options={measures} value={measure} onChange={setMeasure} />
					<Select label="Split" hideLabel options={bys} value={by} onChange={setBy} />
					<Button onPress={() => setTable(!table)} aria-pressed={table}>
						{table ? "Show chart" : "Show table"}
					</Button>
				</div>
			}
		>
			{found.error && <Problem error={found.error} retry={found.refetch} />}
			{sums && (
				<dl className="usage-sums">
					<div>
						<dt>Paid</dt>
						<dd>{money(sums.paid)}</dd>
					</div>
					{sums.unpriced > 0 && (
						<div>
							<dt>Price not known</dt>
							<dd>
								{count(sums.unpriced)}{" "}
								<small>{sums.unpriced === 1 ? "request" : "requests"}, not in the dollars</small>
							</dd>
						</div>
					)}
					{sums.covered > 0 && (
						<div>
							<dt>Covered by a plan, would have cost</dt>
							<dd>{money(sums.covered)}</dd>
						</div>
					)}
					<div>
						<dt>Tokens in and out</dt>
						<dd>
							{short(sums.input)} <small>in</small> {short(sums.output)} <small>out</small>
						</dd>
					</div>
					<div>
						<dt>Read from cache</dt>
						<dd>{short(sums.cached)}</dd>
					</div>
					<div>
						<dt>Requests</dt>
						<dd>
							{count(sums.requests)} {sums.failed > 0 && <small>and {count(sums.failed)} that failed</small>}
						</dd>
					</div>
				</dl>
			)}
			{data && zone && (
				<div className={found.data ? "" : "usage-old"}>
					{data.total > 0 ? (
						<UsageChart data={data} {...data.asked} zone={zone} table={table} />
					) : (
						<Empty>
							{data.asked.measure === "paid" && (sums?.requests ?? 0) > 0
								? `Nothing was paid for in ${spoken[data.asked.range]}. Tokens and requests show the use that was free or covered.`
								: `Nothing was used in ${spoken[data.asked.range]}. Whatever you ask in Chat, on the Board or from another app shows here.`}
						</Empty>
					)}
				</div>
			)}
		</Section>
	);
}

const states: Record<Request["status"], [State, string]> = {
	ok: ["go", "Answered"],
	error: ["halt", "Failed"],
	stopped: ["idle", "Stopped"],
};
const froms = { hub: "Roundhouse", "claude-code": "Claude Code", codex: "Codex" };

function RequestRow({ row }: { row: Request }) {
	const [open, setOpen] = useState(false);
	const [state, word] = states[row.status];
	const name = row.modelName ?? row.model;
	const id = `request-${row.id}`;
	return (
		<Fragment>
			<tr>
				<td className="when">
					<time dateTime={row.at} title={new Date(row.at).toLocaleString()}>
						{ago(row.at)}
					</time>
				</td>
				<td className="model">
					<Button look="bare" small aria-expanded={open} aria-controls={id} onPress={() => setOpen(!open)}>
						{open ? <CaretDown size={13} aria-hidden /> : <CaretRight size={13} aria-hidden />}
						<strong>{name}</strong>
					</Button>
				</td>
				<td className="who" title={row.who}>
					{row.who}
				</td>
				<td className="kind">{row.kind ? (kindNames[row.kind as Kind] ?? row.kind) : ""}</td>
				<td className="num tokens">{short(row.input + row.cached)}</td>
				<td className="num tokens">{short(row.output)}</td>
				<td className="num cost">
					{row.unpriced ? (
						<span className="quiet">{moneyOf(row)}</span>
					) : row.paid || !row.cost ? (
						money(row.cost)
					) : (
						<span className="quiet">
							<span className="sr">Covered by a plan, would have cost </span>({money(row.cost)})
						</span>
					)}
				</td>
				<td className="num time">{row.totalMs === null ? "" : duration(row.totalMs)}</td>
				<td className="state">
					<Lamp state={state}>{word}</Lamp>
				</td>
			</tr>
			{open && (
				<tr className="detail" id={id}>
					<td colSpan={9}>
						{row.error && <p>{row.error}</p>}
						<p className="quiet">
							{[
								new Date(row.at).toLocaleString("en-US", {
									dateStyle: "medium",
									timeStyle: "medium",
									hourCycle: "h23",
								}),
								`${count(row.input)} tokens in`,
								row.cached > 0 && `${count(row.cached)} read from cache`,
								`${count(row.output)} out`,
								row.firstMs !== null && `first word after ${duration(row.firstMs)}`,
								!row.paid && row.cost > 0 && `covered by a plan, would have cost ${money(row.cost)}`,
								row.unpriced && "the price wasn't known, so the dollars leave it out",
							]
								.filter(Boolean)
								.join(" · ")}
						</p>
						<DecisionOf ledger={row.id} />
					</td>
				</tr>
			)}
		</Fragment>
	);
}

const any = "any";
function Ledger() {
	const [filter, setFilter] = useState<Filter>({});
	const query = Object.fromEntries(Object.entries(filter).filter(([, value]) => value)) as Record<
		string,
		string
	>;
	const found = useInfiniteQuery({
		queryKey: ["usage", "requests", query],
		queryFn: ({ pageParam }) =>
			read(api.usage.requests.$get({ query: pageParam ? { ...query, before: pageParam } : query })),
		initialPageParam: "",
		getNextPageParam: (page) => page.next,
		placeholderData: keepPreviousData,
	});
	const scopes = useLive(["quotas", "scopes"], ["providers", "models", "projects", "apps"], () =>
		read(api.quotas.scopes.$get()),
	);
	const { refetch } = found;
	useEvents(
		useCallback((event) => void (event.topic === "usage" && refetch({ cancelRefetch: false })), [refetch]),
	);
	const rows = found.data?.pages.flatMap((page) => page.rows) ?? [];
	const set = (name: keyof Filter) => (value: string) =>
		setFilter((now) => ({ ...now, [name]: value === any ? undefined : value }));
	const filtered = Object.keys(query).length > 0;
	return (
		<Section
			title="Requests"
			tools={
				<div className="usage-cut">
					<Select
						label="Model"
						hideLabel
						options={[
							{ id: any, label: "Every model" },
							...(scopes.data?.model ?? []).map(({ id, name }) => ({ id, label: name })),
						]}
						value={filter.model ?? any}
						onChange={set("model")}
					/>
					<Select
						label="Asked through"
						hideLabel
						options={[
							{ id: any, label: "From anywhere" },
							...Object.entries(froms).map(([id, label]) => ({ id, label })),
						]}
						value={filter.source ?? any}
						onChange={set("source")}
					/>
					<Select
						label="Result"
						hideLabel
						options={[
							{ id: any, label: "Any result" },
							...Object.entries(states).map(([id, [, label]]) => ({ id, label })),
						]}
						value={filter.status ?? any}
						onChange={set("status")}
					/>
					<a className="button" href={`/api/usage/export.csv?${new URLSearchParams(query)}`} download>
						Export as CSV
					</a>
				</div>
			}
		>
			{found.error && <Problem error={found.error} retry={found.refetch} />}
			{found.data &&
				(rows.length ? (
					<table className={`table usage-ledger ${found.isPlaceholderData ? "usage-old" : ""}`}>
						<thead>
							<tr>
								<th scope="col">When</th>
								<th scope="col">Model</th>
								<th scope="col" className="who">
									Asked by
								</th>
								<th scope="col" className="kind">
									Kind of work
								</th>
								<th scope="col" className="num tokens">
									Tokens in
								</th>
								<th scope="col" className="num tokens">
									Out
								</th>
								<th scope="col" className="num">
									Cost
								</th>
								<th scope="col" className="num time">
									Took
								</th>
								<th scope="col" className="state">
									Result
								</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((row) => (
								<RequestRow key={row.id} row={row} />
							))}
						</tbody>
					</table>
				) : (
					<Empty action={filtered && <Button onPress={() => setFilter({})}>Show every request</Button>}>
						{filtered
							? "No request fits these filters."
							: "Every request, what it cost and why it went where it did, is listed here."}
					</Empty>
				))}
			{rows.some((row) => !row.paid && row.cost > 0) && (
				<p className="quiet">
					A cost in brackets was covered by a plan: it is what the API would have charged.
				</p>
			)}
			{found.hasNextPage && (
				<div>
					<Button onPress={() => void found.fetchNextPage()} isDisabled={found.isFetchingNextPage}>
						Show earlier ones
					</Button>
				</div>
			)}
		</Section>
	);
}

export default function Usage() {
	return (
		<Page title="Usage">
			<div className="usage-mode">
				<ModePicker />
			</div>
			<Limits />
			<OverTime />
			<Ledger />
		</Page>
	);
}
