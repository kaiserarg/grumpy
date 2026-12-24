import { type FormEvent, useId, useState } from "react";
import { ErrorNote, TextField } from "@/components/app";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@/components/ui/field";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useAction } from "@/lib/hooks";
import { KINDS } from "../../../../gate/operations";
import { MAX_ROWS, type Outcome, type Rule } from "../../../../gate/policy";
import { kindsOf, ruleNote, ruleSentence } from "../../../../gate/sentences";
import { ruleProblem } from "../../../../shared/rules";
import { showHidden } from "../ui";
import {
	ABOUT,
	type About,
	canLimitRows,
	type Draft,
	draftOf,
	firstKinds,
	isWide,
	newDraft,
	newRuleId,
	PLACES,
	ruleOf,
} from "./fields";
import { HourSelect } from "./HourSelect";

const OUTCOMES: Record<Outcome, string> = {
	never: "Never allowed",
	approve: "Waits for approval",
	run: "Runs without asking",
};

/** Makes a rule, or changes `rule`. What is inside a dialog. */
export function RuleForm({
	rule,
	onSave,
}: {
	rule?: Rule;
	onSave: (rule: Rule) => Promise<unknown>;
}) {
	const id = useId();
	const [ruleId] = useState(() => rule?.id ?? newRuleId());
	const [draft, setDraft] = useState<Draft>(() => (rule && draftOf(rule)) || newDraft());
	const change = (part: Partial<Draft>) => setDraft((old) => ({ ...old, ...part }));
	const { run, busy, error } = useAction(onSave);
	const [problem, setProblem] = useState<string>();

	const made = ruleOf(draft, ruleId);
	const missing = draft.about !== "all" && draft.kinds.length === 0;
	const note = missing ? undefined : ruleNote(made);
	const places = PLACES[draft.about];

	const submit = (event: FormEvent) => {
		event.preventDefault();
		const wrong = missing ? "Tick at least one thing" : ruleProblem(made);
		setProblem(wrong);
		if (!wrong) run(made);
	};
	return (
		<>
			<DialogHeader>
				<DialogTitle>{rule ? "Change rule" : "Add a rule"}</DialogTitle>
				<DialogDescription>
					When several rules fit, the strictest one counts. Their order doesn't matter.
				</DialogDescription>
			</DialogHeader>
			<form onSubmit={submit} className="min-w-0 space-y-6">
				<FieldGroup>
					<Field>
						<FieldLabel htmlFor={`${id}-about`}>About</FieldLabel>
						<NativeSelect
							id={`${id}-about`}
							className="w-full"
							value={draft.about}
							onChange={(e) => {
								const about = e.target.value as About;
								change({ about, kinds: firstKinds(about), places: "", maxRows: "" });
							}}
						>
							{(Object.keys(ABOUT) as About[]).map((about) => (
								<NativeSelectOption key={about} value={about}>
									{ABOUT[about]}
								</NativeSelectOption>
							))}
						</NativeSelect>
					</Field>
					{draft.about !== "all" && (
						<FieldSet>
							<FieldLegend variant="label">What an agent does</FieldLegend>
							<div className="grid gap-3 sm:grid-cols-2">
								{kindsOf(draft.about).map((kind) => (
									<Field key={kind} orientation="horizontal">
										<Checkbox
											id={`${id}-${kind}`}
											checked={draft.kinds.includes(kind)}
											onCheckedChange={(on) =>
												change({
													kinds: on
														? [...draft.kinds, kind]
														: draft.kinds.filter((each) => each !== kind),
												})
											}
										/>
										<FieldLabel htmlFor={`${id}-${kind}`} className="font-normal">
											{KINDS[kind].label}
										</FieldLabel>
									</Field>
								))}
							</div>
						</FieldSet>
					)}
					{places && (
						<Field>
							<FieldLabel htmlFor={`${id}-places`}>{places.label} (optional)</FieldLabel>
							<Textarea
								id={`${id}-places`}
								aria-describedby={`${id}-places-hint`}
								className="font-mono"
								rows={2}
								autoCapitalize="none"
								autoCorrect="off"
								spellCheck={false}
								value={draft.places}
								onChange={(e) => change({ places: e.target.value })}
							/>
							<FieldDescription id={`${id}-places-hint`}>{places.hint}</FieldDescription>
						</Field>
					)}
					<Field>
						<FieldLabel htmlFor={`${id}-outcome`}>What happens</FieldLabel>
						<NativeSelect
							id={`${id}-outcome`}
							className="w-full"
							value={draft.outcome}
							onChange={(e) => change({ outcome: e.target.value as Outcome })}
						>
							{(Object.keys(OUTCOMES) as Outcome[]).map((outcome) => (
								<NativeSelectOption key={outcome} value={outcome}>
									{OUTCOMES[outcome]}
								</NativeSelectOption>
							))}
						</NativeSelect>
					</Field>
					{canLimitRows(draft) && (
						<TextField
							label="Up to this many rows (optional)"
							name="maxRows"
							type="number"
							inputMode="numeric"
							min={1}
							max={MAX_ROWS}
							step={1}
							value={draft.maxRows}
							onChange={(e) => change({ maxRows: e.target.value })}
							hint={
								draft.outcome === "run"
									? "An hour, in each table. After that, changes wait for a person."
									: "For each change."
							}
						/>
					)}
					{draft.outcome === "approve" && (
						<Field orientation="horizontal">
							<FieldContent>
								<FieldLabel htmlFor={`${id}-critical`}>Only on the server itself</FieldLabel>
								<FieldDescription>
									A phone isn't enough. Someone types a command on the server.
								</FieldDescription>
							</FieldContent>
							<Switch
								id={`${id}-critical`}
								checked={draft.critical}
								onCheckedChange={(critical) => change({ critical })}
							/>
						</Field>
					)}
					<Field orientation="horizontal">
						<FieldContent>
							<FieldLabel htmlFor={`${id}-timed`}>Only at certain hours</FieldLabel>
							<FieldDescription>In UTC, every day.</FieldDescription>
						</FieldContent>
						<Switch
							id={`${id}-timed`}
							checked={draft.hours !== null}
							onCheckedChange={(on) => change({ hours: on ? { from: 22, to: 6 } : null })}
						/>
					</Field>
					{draft.hours && (
						<div className="grid grid-cols-2 gap-3">
							<HourSelect
								label="From"
								value={draft.hours.from}
								onChange={(from) => draft.hours && change({ hours: { ...draft.hours, from } })}
							/>
							<HourSelect
								label="Until"
								value={draft.hours.to}
								onChange={(to) => draft.hours && change({ hours: { ...draft.hours, to } })}
							/>
						</div>
					)}
				</FieldGroup>
				<div className="space-y-1 border-t pt-4 text-sm">
					<p className="text-muted-foreground">The rule reads</p>
					<p role="status" className="font-medium wrap-anywhere">
						{missing
							? "Nothing yet: tick at least one thing."
							: `${showHidden(ruleSentence(made))}.`}
					</p>
					{note && <p className="wrap-anywhere text-muted-foreground">{showHidden(note)}</p>}
				</div>
				{!missing && isWide(made) && (
					<Alert>
						<AlertDescription>
							This lets agents make these changes anywhere without asking you. Name the places it is
							for, or set a limit, if you can.
						</AlertDescription>
					</Alert>
				)}
				<ErrorNote>{problem ?? error}</ErrorNote>
				<Button type="submit" disabled={busy} className="w-full">
					{rule ? "Save rule" : "Add rule"}
				</Button>
			</form>
		</>
	);
}
