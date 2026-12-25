// Adding or changing a limit. The dialog says in one sentence what will happen.
import { type FormEvent, useId, useState } from "react";
import { Link } from "react-router";
import { Label } from "@/components/ui/label";
import {
	amountOf,
	type NewQuota,
	type QuotaState,
	type Span,
	type Suggestion,
	spanNames,
	type Unit,
} from "../../shared/quota.ts";
import { api, read, useLive } from "../lib/data.ts";
import { Button, Choice, Dialog, Field, Problem, Select, say } from "../ui/index.tsx";

export type Draft = Partial<Suggestion> & { quota?: QuotaState };
type On = NewQuota["scope"]["type"] | "claude-code" | "codex";

const things: { id: On; label: string }[] = [
	{ id: "all", label: "Everything" },
	{ id: "provider", label: "One provider" },
	{ id: "model", label: "One model" },
	{ id: "project", label: "One project" },
	{ id: "app", label: "One app" },
	{ id: "claude-code", label: "Claude Code on your plan" },
	{ id: "codex", label: "Codex on your plan" },
];
const units: { id: Unit; label: string }[] = [
	{ id: "dollars", label: "Dollars" },
	{ id: "tokens", label: "Tokens" },
	{ id: "requests", label: "Requests" },
];
const spans = (["5h", "day", "week", "month"] as const).map((id) => ({
	id: id as Span,
	label: spanNames[id].replace(/^./, (first) => first.toUpperCase()),
}));

/** A moment as a datetime field wants it: on this machine's clock, without a zone. */
const toField = (at: string | null | undefined) => {
	if (!at) return "";
	const date = new Date(at);
	return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

export function LimitDialog({ draft, onClose }: { draft: Draft; onClose: () => void }) {
	const { quota } = draft;
	const from = quota ?? draft;
	const form = useId();
	const [on, setOn] = useState<On>(
		from.scope?.type === "source" ? from.scope.id : (from.scope?.type ?? "all"),
	);
	const [which, setWhich] = useState<string | null>(from.scope && "id" in from.scope ? from.scope.id : null);
	const [unit, setUnit] = useState<Unit>(from.unit ?? "dollars");
	const [span, setSpan] = useState<Span>(from.span ?? "month");
	const [text, setText] = useState(quota ? String(quota.amount) : "");
	const [resets, setResets] = useState(toField(from.resetsAt));
	const [hard, setHard] = useState(from.hard ?? true);
	const [label, setLabel] = useState(quota ? (quota.named ? quota.label : "") : (draft.label ?? ""));
	const [error, setError] = useState<Error | null>(null);
	const [busy, setBusy] = useState(false);
	const scopes = useLive(["quotas", "scopes"], ["providers", "models", "projects", "apps"], () =>
		read(api.quotas.scopes.$get()),
	);

	const logs = useLive(["logs"], ["logs"], () => read(api.logs.$get())).data;
	const unread = logs && !logs.find((log) => log.source === on)?.on;
	const plan = on === "claude-code" || on === "codex";
	const pick = on === "all" || plan ? null : on === "source" ? null : on;
	const choices = pick ? (scopes.data?.[pick] ?? []).map(({ id, name }) => ({ id, label: name })) : [];
	const amount = Number(text.replaceAll(/[,\s$]/g, ""));
	const valid = text.trim() !== "" && Number.isFinite(amount) && amount > 0;
	const about = plan
		? things.find((thing) => thing.id === on)!.label.replace(" on your plan", "")
		: pick
			? choices.find((choice) => choice.id === which)?.label
			: "everything";
	const ready = valid && about !== undefined;
	const moment = resets ? new Date(resets) : null;

	const sentence = () => {
		if (!ready) return pick && !which ? "Choose what it is for, and an amount." : "Fill in an amount.";
		const much = `${amountOf(unit, amount)}${unit === "dollars" && plan ? " at API prices" : ""}`;
		const when = span === "5h" ? "in any 5 hours" : `in a ${spanNames[span]}`;
		const then = plan
			? hard
				? `tasks on the board stop using ${about}. ${about} itself goes on when you run it`
				: "you get a warning"
			: hard
				? `${on === "all" ? "requests" : `requests ${on === "app" || on === "project" ? "from" : "to"} ${about}`} stop${unit === "dollars" ? ", except to models that cost nothing" : ""}`
				: "you get a warning, and requests go on";
		const again =
			span === "5h"
				? "Use counts for 5 hours."
				: moment
					? `It starts again every ${spanNames[span]} from ${moment.toLocaleString("en-US", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}.`
					: `It starts again ${{ minute: "", day: "at midnight", week: "every Monday", month: "on the 1st" }[span]}.`;
		return `When ${plan ? about : "you"} ${plan ? "has" : "have"} used ${much} ${when}, ${then}. ${again}`;
	};

	const save = async (event: FormEvent) => {
		event.preventDefault();
		if (!ready || busy) return;
		setBusy(true);
		const scope = (
			plan ? { type: "source", id: on } : pick ? { type: pick, id: which! } : { type: "all" }
		) as NewQuota["scope"];
		const resetsAt = span !== "5h" && moment ? moment.toISOString() : null;
		const json = { label, scope, unit, amount, span, hard, enabled: from.enabled ?? true, resetsAt };
		try {
			await (quota
				? read(api.quotas[":id"].$patch({ param: { id: quota.id }, json }))
				: read(api.quotas.$post({ json })));
			say(quota ? "Limit changed." : "Limit added.");
			onClose();
		} catch (problem) {
			setError(problem as Error);
			setBusy(false);
		}
	};
	return (
		<Dialog
			open
			wide
			onClose={onClose}
			title={quota ? "Change limit" : "Add a limit"}
			actions={
				<>
					<Button onPress={onClose}>Cancel</Button>
					<Button look="main" type="submit" form={form} isDisabled={!ready || busy}>
						{quota ? "Save changes" : "Add limit"}
					</Button>
				</>
			}
		>
			<form id={form} className="grid gap-x-5 gap-y-4 sm:grid-cols-2" onSubmit={save}>
				{draft.why && <p className="col-span-full text-muted-foreground">{draft.why}</p>}
				<Select
					label="Limit"
					options={things}
					value={on}
					onChange={(next) => {
						setOn(next);
						setWhich(null);
					}}
				/>
				{pick ? (
					<Select
						label={`Which ${pick}`}
						options={choices}
						value={which}
						onChange={setWhich}
						placeholder={scopes.data && !choices.length ? `No ${pick}s yet` : "Choose one"}
					/>
				) : (
					<span className="max-sm:hidden" />
				)}
				<Field
					label={`Amount, in ${unit}`}
					value={text}
					onChange={setText}
					inputMode="decimal"
					autoFocus
					help={draft.most ? `The most so far: ${amountOf(unit, draft.most)}.` : undefined}
				/>
				<div className="grid content-start justify-items-start gap-1.5">
					<Label elementType="span">Counted in</Label>
					<Choice label="Counted in" options={units} value={unit} onChange={setUnit} />
				</div>
				<div className="grid content-start justify-items-start gap-1.5">
					<Label elementType="span">Over</Label>
					<Choice label="Over" options={spans} value={span} onChange={setSpan} />
				</div>
				<div className="grid content-start justify-items-start gap-1.5">
					<Label elementType="span">When it is reached</Label>
					<Choice
						label="When it is reached"
						options={[
							{ id: "stop", label: "Stop" },
							{ id: "warn", label: "Only warn" },
						]}
						value={hard ? "stop" : "warn"}
						onChange={(next) => setHard(next === "stop")}
					/>
				</div>
				{span !== "5h" && (
					<Field
						label="It resets at (optional)"
						type="datetime-local"
						value={resets}
						onChange={setResets}
						help="Any reset, past or coming. Leave it empty to follow the calendar."
					/>
				)}
				<Field label="Name (optional)" value={label} onChange={setLabel} maxLength={80} />
				<p className="col-span-full rounded-lg bg-muted px-3 py-2.5" aria-live="polite">
					{sentence()}
				</p>
				{plan && unread && (
					<p className="col-span-full">
						{about}'s use isn't counted yet, because the hub doesn't read its logs.{" "}
						<Link to="/settings" className="underline underline-offset-3">
							Turn that on in Settings
						</Link>
						.
					</p>
				)}
				{error && (
					<div className="col-span-full">
						<Problem error={error} />
					</div>
				)}
			</form>
		</Dialog>
	);
}
