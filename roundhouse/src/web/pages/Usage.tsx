import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { ChevronDownIcon, ChevronRightIcon, EllipsisIcon } from "lucide-react";
import { Fragment, type ReactNode, useCallback, useState } from "react";
import { useSearchParams } from "react-router";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type Kind, kindNames } from "../../shared/llm.ts";
import { amountOf, type QuotaState, type Suggestion } from "../../shared/quota.ts";
import type { By, Filter, Measure, Range, Request, Spent, Totals, UsageAnswer } from "../../shared/usage.ts";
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
	Loading,
	Menu,
	Page,
	Problem,
	Section,
	Select,
	type State,
	say,
} from "../ui/index.tsx";
import { colorsOf, rest, Swatch, UsageChart } from "./UsageChart.tsx";
import { type Draft, LimitDialog } from "./UsageLimit.tsx";

const num = "text-right whitespace-nowrap";
const muted = "text-muted-foreground";
const shareOf = (quota: QuotaState) => (quota.used + quota.held) / quota.amount;
const runsOut = (quota: QuotaState) => (quota.forecast.known ? quota.forecast.runsOutAt : null);

/** What a part of the page comes down to, in a sentence, with what explains it underneath. */
function Answer({ title, children }: { title: ReactNode; children: ReactNode }) {
	return (
		<div className="grid min-w-0 gap-1">
			<h2 className="text-balance font-semibold text-xl/snug">{title}</h2>
			{children}
		</div>
	);
}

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
	const color = !quota.enabled
		? "bg-muted-foreground/50"
		: used >= 1
			? "bg-failed"
			: runsOut(quota)
				? "bg-attention"
				: "bg-foreground";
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
		<TableRow className="relative *:align-top">
			<TableCell className="max-md:pr-10! md:w-1/4">
				<strong className="wrap-anywhere font-medium">{quota.label}</strong>
				<p className="wrap-anywhere text-muted-foreground text-xs/relaxed">
					{quota.about}
					{quota.hard ? "" : ", only warns"}
				</p>
			</TableCell>
			<TableCell className="max-md:w-full">
				<div
					className="relative mt-1.5 h-1.5 overflow-hidden rounded-full bg-foreground/10"
					role="meter"
					aria-label={`${quota.label}, used`}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={Math.round(used * 100)}
				>
					{ahead > used && (
						<div
							className={cn("absolute inset-y-0 left-0 opacity-30", color)}
							style={{ width: `${ahead * 100}%` }}
						/>
					)}
					<div
						className={cn("absolute inset-y-0 left-0 rounded-full", color)}
						style={{ width: `${used * 100}%` }}
					/>
				</div>
				<p className="mt-2 text-muted-foreground text-xs/relaxed">
					{quota.enabled ? quota.words : <Lamp state="idle">Off</Lamp>}
				</p>
			</TableCell>
			<TableCell className={cn(num, "md:pl-6")}>
				<strong className="font-medium">{amountOf(quota.unit, quota.left)}</strong>
				<span className="block text-muted-foreground text-xs/relaxed max-md:inline max-md:before:content-['_']">
					of {amountOf(quota.unit, quota.amount)}
				</span>
			</TableCell>
			<TableCell className={num} data-name="Resets">
				{quota.window.end ? due(quota.window.end) : <span className={muted}>bit by bit</span>}
			</TableCell>
			<TableCell className="w-9 text-right max-md:absolute max-md:top-3 max-md:right-0">
				<Menu
					button={
						<IconButton label={`Change ${quota.label}`} small className="-my-1 pointer-coarse:-my-2.5">
							<EllipsisIcon />
						</IconButton>
					}
					items={[
						...(quota.reported ? [] : [{ id: "change", label: "Change", onAction: onChange }]),
						quota.enabled
							? { id: "off", label: "Turn off", onAction: () => void turn(false) }
							: { id: "on", label: "Turn on", onAction: () => void turn(true) },
						...(quota.reported ? [] : [{ id: "remove", label: "Remove", danger: true, onAction: remove }]),
					]}
				/>
			</TableCell>
		</TableRow>
	);
}

function LimitTable({ limits, onChange }: { limits: QuotaState[]; onChange: (quota: QuotaState) => void }) {
	return (
		<Table stacks>
			<TableHeader>
				<TableRow>
					<TableHead>Limit</TableHead>
					<TableHead>Used, and where it is heading</TableHead>
					<TableHead className={num}>Left</TableHead>
					<TableHead className={num}>Resets</TableHead>
					<TableHead>
						<span className="sr-only">Change</span>
					</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{limits.map((quota) => (
					<LimitRow key={quota.id} quota={quota} onChange={() => onChange(quota)} />
				))}
			</TableBody>
		</Table>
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
	if (!found.data) return <Loading>Reading your limits.</Loading>;
	const mine = found.data.quotas
		.filter((quota) => !quota.reported)
		.toSorted((a, b) => +b.enabled - +a.enabled || b.pressure - a.pressure || shareOf(b) - shareOf(a));
	const reported = found.data.quotas.filter((quota) => quota.reported);
	const best = answer(found.data.quotas.filter((quota) => quota.span !== "minute"));
	const add = (
		<Menu
			button={
				<Button look={best ? undefined : "main"}>
					Add a limit <ChevronDownIcon aria-hidden />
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
		<section className="grid grid-cols-[minmax(0,1fr)] gap-5" aria-label="What is left">
			<div className="flex flex-wrap items-start justify-between gap-x-12 gap-y-5">
				<div className="min-w-0 max-w-[68ch] flex-1 basis-80">
					<Answer title={best ? <Lamp state={best.state}>{best.title}</Lamp> : "No limits yet"}>
						<p className={cn("wrap-anywhere", muted)}>
							{best?.more ??
								"Set one, and the hub paces itself to stay under it. A budget also stops anything that costs money once it is spent."}
						</p>
					</Answer>
				</div>
				<div className="w-full sm:w-64">
					<ModePicker />
				</div>
			</div>
			{mine.length > 0 && <LimitTable limits={mine} onChange={(quota) => setDraft({ quota })} />}
			<div className="flex flex-wrap items-center gap-2">
				{add}
				{reported.length > 0 && (
					<Button look="bare" aria-expanded={theirs} onPress={() => setTheirs(!theirs)}>
						{theirs ? <ChevronDownIcon aria-hidden /> : <ChevronRightIcon aria-hidden />}
						{reported.length === 1 ? "1 limit" : `${reported.length} limits`} that providers told us about
					</Button>
				)}
			</div>
			{theirs && reported.length > 0 && <LimitTable limits={reported} onChange={() => {}} />}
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
	day: "24 hours",
	week: "7 days",
	month: "30 days",
	year: "12 months",
};
const bys = [
	{ id: "model", label: "By model" },
	{ id: "project", label: "By project" },
	{ id: "kind", label: "By kind of work" },
	{ id: "provider", label: "By provider" },
	{ id: "who", label: "By who asked" },
] satisfies { id: By; label: string }[];
const heads: Record<By, string> = {
	model: "Model",
	project: "Project",
	kind: "Kind of work",
	provider: "Provider",
	who: "Asked by",
};
const measures = [
	{ id: "paid", label: "Dollars paid" },
	{ id: "covered", label: "Would have cost", note: "Covered by a plan, at API prices" },
	{ id: "tokens", label: "Tokens" },
	{ id: "requests", label: "Requests" },
] satisfies { id: Measure; label: string; note?: string }[];

type View = { range: Range; by: By; measure: Measure };
/** What is looked at is in the address, so a view can be kept and gone back to. */
function useView(): [View, (change: Partial<View>) => void] {
	const [params, setParams] = useSearchParams();
	const one = <K extends string>(name: string, options: { id: K }[], usual: K) =>
		options.find(({ id }) => id === params.get(name))?.id ?? usual;
	const view: View = {
		range: one("range", ranges, "month"),
		by: one("by", bys, "model"),
		measure: one("measure", measures, "paid"),
	};
	const change = (to: Partial<View>) =>
		setParams((now) => ({ ...Object.fromEntries(now), ...to }), { replace: true });
	return [view, change];
}

const sumOf = (totals: Totals, measure: Measure) =>
	measure === "tokens" ? totals.input + totals.output + totals.cached : totals[measure];
const said = (measure: Measure, n: number) =>
	measure === "tokens" ? `${short(n)} tokens` : measure === "requests" ? requestsOf(n) : money(n);
const requestsOf = (n: number) => `${count(n)} ${Math.round(n) === 1 ? "request" : "requests"}`;

function headline(totals: Totals, { measure, range }: View): string {
	const n = sumOf(totals, measure);
	const time = `in the last ${spoken[range]}`;
	if (measure === "paid") return n ? `${money(n)} paid ${time}` : `Nothing paid ${time}`;
	if (measure === "covered") return `${money(n)} covered by a plan ${time}`;
	return `${said(measure, n)} ${time}`;
}
function compared(totals: Totals, before: Totals | null, { measure, range }: View): string {
	const [now, old] = [sumOf(totals, measure), before && sumOf(before, measure)];
	const time = `the ${spoken[range]} before`;
	if (old === null) return `There is no record of all of ${time}, so nothing to compare it with yet.`;
	if (!old) return `Nothing in ${time}.`;
	const change = Math.round((now / old - 1) * 100);
	const was = `${time}, when it was ${said(measure, old)}`;
	if (!change) return `The same as in ${was}.`;
	if (change >= 200) return `${(now / old).toFixed(1)} times as much as in ${was}.`;
	return `${Math.abs(change)}% ${change > 0 ? "more" : "less"} than in ${was}.`;
}

function OverTime({ view, onView }: { view: View; onView: (change: Partial<View>) => void }) {
	const { range, by, measure } = view;
	const [table, setTable] = useState(false);
	const found = useLive(["usage", "over-time", range, by, measure], ["usage"], async () => ({
		...(await read(api.usage["over-time"].$get({ query: view }))),
		view,
	}));
	// While another cut is being read, the one before stays, a little faded.
	const [last, setLast] = useState(found.data);
	if (found.data && found.data !== last) setLast(found.data);
	const data = found.data ?? last;
	const zone = useLive(["quotas"], ["quotas", "usage", "settings"], () => read(api.quotas.$get())).data
		?.timeZone;
	if (found.error) return <Problem error={found.error} retry={found.refetch} />;
	if (!data || !zone) return <Loading>Adding up what was used.</Loading>;
	const { totals } = data;
	const stale = !found.data && "opacity-60";
	const facts = [
		measure !== "requests" && requestsOf(totals.requests),
		totals.failed > 0 && `${count(totals.failed)} failed`,
		`${short(totals.input)} tokens in, ${short(totals.output)} out, ${short(totals.cached)} read from cache`,
		totals.covered > 0 &&
			measure !== "covered" &&
			`a plan covered what would have cost ${money(totals.covered)}`,
		totals.unpriced > 0 && `${requestsOf(totals.unpriced)} at a price not known, so not in the dollars`,
	].filter(Boolean);
	return (
		<>
			<section aria-label="Use over time" className="grid grid-cols-[minmax(0,1fr)] gap-5">
				<div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
					<div className={cn("min-w-0 max-w-[68ch] flex-1 basis-80", stale)}>
						<Answer title={headline(totals, data.view)}>
							{(totals.requests > 0 || !!data.before?.requests) && (
								<p>{compared(totals, data.before, data.view)}</p>
							)}
							{totals.requests + totals.failed > 0 && <p className={muted}>{facts.join(" · ")}</p>}
						</Answer>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<Select
							label="Measured in"
							hideLabel
							className="w-auto"
							options={measures.filter(({ id }) => id !== "covered" || totals.covered || measure === id)}
							value={measure}
							onChange={(to) => onView({ measure: to })}
						/>
						<Select
							label="Split"
							hideLabel
							className="w-auto"
							options={bys}
							value={by}
							onChange={(to) => onView({ by: to })}
						/>
						{data.total > 0 && (
							<Button onPress={() => setTable(!table)}>{table ? "Show chart" : "Show table"}</Button>
						)}
					</div>
				</div>
				<div className={cn(stale)}>
					{data.total > 0 ? (
						<UsageChart data={data} {...data.view} zone={zone} table={table} />
					) : (
						<Empty>
							{totals.requests > 0
								? "Tokens and requests show the use that was free or covered by a plan."
								: "Whatever you ask in Chat, on the Board or from another app shows here."}
						</Empty>
					)}
				</div>
			</section>
			{data.spent.length > 0 && <Spending data={data} view={data.view} className={cn(stale)} />}
		</>
	);
}

const few = 8;
/** What it was spent on: every group with all of its numbers. The chart puts the small ones together. */
function Spending({ data, view, className }: { data: UsageAnswer; view: View; className: string }) {
	const [all, setAll] = useState(false);
	const { by, measure } = view;
	const colors = colorsOf(by, data.groups);
	// What has none of what is measured isn't in the chart, so it has no color either.
	const colorOf = (row: Spent) =>
		row[measure] > 0
			? (colors[data.groups.findIndex((group) => group.key === row.key)] ?? rest)
			: "transparent";
	const covered = data.totals.covered > 0;
	const rows = all ? data.spent : data.spent.slice(0, few);
	return (
		<Section
			title={`Where it went, ${bys.find((one) => one.id === by)!.label.toLowerCase()}`}
			className={className}
		>
			<Table stacks data-slot="usage-spent">
				<TableHeader>
					<TableRow>
						<TableHead className="w-2/5">{heads[by]}</TableHead>
						<TableHead>Share</TableHead>
						<TableHead className={num}>Paid</TableHead>
						{covered && <TableHead className={num}>Covered by a plan</TableHead>}
						<TableHead className={num}>Tokens</TableHead>
						<TableHead className={num}>Requests</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{rows.map((row) => {
						const share = data.total ? row[measure] / data.total : 0;
						return (
							<TableRow key={row.key} className="*:align-middle">
								<TableCell className="w-2/5 py-2">
									<span className="flex items-center gap-2">
										<Swatch color={colorOf(row)} />
										<span className="wrap-anywhere min-w-0 font-medium">{row.name}</span>
									</span>
								</TableCell>
								<TableCell className="py-2" data-name="Share">
									<span className="inline-flex items-center gap-2">
										<span aria-hidden className="h-1.5 w-24 rounded-full bg-foreground/10 max-md:hidden">
											<span
												className="block h-full rounded-full bg-foreground/60"
												style={{ width: `${share * 100}%` }}
											/>
										</span>
										{share > 0 && share < 0.005 ? "<1" : Math.round(share * 100)}%
									</span>
								</TableCell>
								<TableCell className={cn(num, "py-2")} data-name="Paid">
									{row.unpriced && !row.paid ? (
										<span className={muted}>unknown</span>
									) : (
										moneyOf({ cost: row.paid, unpriced: row.unpriced > 0 })
									)}
								</TableCell>
								{covered && (
									<TableCell className={cn(num, "py-2", !row.covered && "max-md:hidden")} data-name="Covered">
										{money(row.covered)}
									</TableCell>
								)}
								<TableCell className={cn(num, "py-2")} data-name="Tokens">
									{short(row.tokens)}
								</TableCell>
								<TableCell className={cn(num, "py-2")} data-name="Requests">
									{count(row.requests)}
								</TableCell>
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
			{data.spent.length > few && (
				<div>
					<Button small onPress={() => setAll(!all)}>
						{all ? "Show fewer" : `Show all ${data.spent.length}`}
					</Button>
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
	const id = `request-${row.id}`;
	const Arrow = open ? ChevronDownIcon : ChevronRightIcon;
	return (
		<Fragment>
			<TableRow data-slot="request" className={cn("*:align-middle", open && "border-b-0")}>
				<TableCell className="py-1.5">
					<Button
						look="bare"
						small
						aria-expanded={open}
						aria-controls={id}
						onPress={() => setOpen(!open)}
						className="-ml-1.5 h-auto min-h-7 max-w-full justify-start whitespace-normal px-1.5 text-left text-sm aria-expanded:bg-transparent"
					>
						<Arrow aria-hidden className="text-muted-foreground" />
						<span className="line-clamp-2 wrap-anywhere">{row.modelName ?? row.model}</span>
					</Button>
				</TableCell>
				{/* One line a request. The whole of it is in its title. */}
				<TableCell className="w-[30%] max-w-0 truncate py-1.5 max-md:hidden" title={row.who}>
					{row.who}
				</TableCell>
				<TableCell className="whitespace-nowrap py-1.5 max-lg:hidden">
					{row.kind ? (kindNames[row.kind as Kind] ?? row.kind) : ""}
				</TableCell>
				<TableCell className={cn(num, "py-1.5 max-md:hidden")}>{short(row.input + row.cached)}</TableCell>
				<TableCell className={cn(num, "py-1.5 max-md:hidden")}>{short(row.output)}</TableCell>
				<TableCell className={cn(num, "py-1.5")}>
					{row.unpriced ? (
						<span className={muted}>{moneyOf(row)}</span>
					) : row.paid || !row.cost ? (
						money(row.cost)
					) : (
						<span className={muted}>
							<span className="sr-only">Covered by a plan, would have cost </span>({money(row.cost)})
						</span>
					)}
				</TableCell>
				<TableCell className={cn(num, "py-1.5 max-md:hidden")}>
					{row.totalMs === null ? "" : duration(row.totalMs)}
				</TableCell>
				<TableCell className="py-1.5 md:pl-5">
					<Lamp state={state}>{word}</Lamp>
				</TableCell>
				<TableCell className={cn(num, "py-1.5 text-muted-foreground max-md:ml-auto")}>
					<time dateTime={row.at} title={new Date(row.at).toLocaleString()}>
						{ago(row.at)}
					</time>
				</TableCell>
			</TableRow>
			{open && (
				<TableRow id={id}>
					<TableCell colSpan={9} className="pt-0 pb-4">
						<div className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-lg bg-muted px-4 py-3.5">
							{row.error && <p className="wrap-anywhere">{row.error}</p>}
							<DecisionOf ledger={row.id} />
							<p className="wrap-anywhere text-muted-foreground text-xs/relaxed">
								{[
									row.who,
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
						</div>
					</TableCell>
				</TableRow>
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
			note="The newest first, however far back the chart goes"
			tools={
				<div className="flex flex-wrap items-center gap-2 max-sm:grid max-sm:w-full max-sm:grid-cols-2">
					<Select
						label="Model"
						hideLabel
						className="sm:w-auto sm:max-w-56"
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
						className="sm:w-auto"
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
						className="sm:w-auto"
						options={[
							{ id: any, label: "Any result" },
							...Object.entries(states).map(([id, [, label]]) => ({ id, label })),
						]}
						value={filter.status ?? any}
						onChange={set("status")}
					/>
					<a
						className={cn(buttonVariants({ variant: "outline" }), "pointer-coarse:min-h-10")}
						href={`/api/usage/export.csv?${new URLSearchParams(query)}`}
						download
					>
						Export as CSV
					</a>
				</div>
			}
		>
			{found.error && <Problem error={found.error} retry={found.refetch} />}
			{found.isPending && <Loading>Reading the requests.</Loading>}
			{found.data &&
				(rows.length ? (
					<Table stacks data-slot="usage-ledger" className={cn(found.isPlaceholderData && "opacity-60")}>
						<TableHeader>
							<TableRow>
								<TableHead>Model</TableHead>
								<TableHead className="max-md:hidden">Asked by</TableHead>
								<TableHead className="max-lg:hidden">Kind of work</TableHead>
								<TableHead className={cn(num, "max-md:hidden")}>Tokens in</TableHead>
								<TableHead className={cn(num, "max-md:hidden")}>Out</TableHead>
								<TableHead className={num}>Cost</TableHead>
								<TableHead className={cn(num, "max-md:hidden")}>Took</TableHead>
								<TableHead className="md:pl-5">Result</TableHead>
								<TableHead className={num}>When</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{rows.map((row) => (
								<RequestRow key={row.id} row={row} />
							))}
						</TableBody>
					</Table>
				) : (
					<Empty action={filtered && <Button onPress={() => setFilter({})}>Show every request</Button>}>
						{filtered
							? "No request fits these filters."
							: "Every request, what it cost and why it went where it did, is listed here."}
					</Empty>
				))}
			{rows.some((row) => !row.paid && row.cost > 0) && (
				<p className={cn("text-xs/relaxed", muted)}>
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
	const [view, setView] = useView();
	return (
		<Page
			wide
			title="Usage"
			tools={
				<Choice
					label="How long"
					options={ranges}
					value={view.range}
					onChange={(range) => setView({ range })}
				/>
			}
		>
			<Limits />
			<OverTime view={view} onView={setView} />
			<Ledger />
		</Page>
	);
}
