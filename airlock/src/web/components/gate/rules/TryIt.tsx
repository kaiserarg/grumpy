import { useId, useState } from "react";
import { TextField } from "@/components/app";
import { Field, FieldLabel } from "@/components/ui/field";
import {
	NativeSelect,
	NativeSelectOptGroup,
	NativeSelectOption,
} from "@/components/ui/native-select";
import { evaluate, join } from "../../../../gate/evaluate";
import { KINDS, type Kind } from "../../../../gate/operations";
import { type Decision, type Facts, MAX_ROWS, type Policy } from "../../../../gate/policy";
import type { Server } from "../../../../gate/records";
import { kindsOf, ruleSentence, SUBJECTS } from "../../../../gate/sentences";
import {
	type Example,
	exampleFacts,
	exampleOperation,
	touchesRows,
} from "../../../../shared/compare";
import { showHidden } from "../ui";
import { ABOUT } from "./fields";
import { hourText } from "./HourSelect";

const TABLE = /^[^/*]+\/[^/.*]+\.[^/.*]+$/;

const SAYS = {
	run: "Runs without asking",
	approve: "Waits for approval",
	never: "Is refused",
};

/** Tells what the rules would do with an example, with the same code that the servers decide with. */
export function TryIt({ policy, servers }: { policy: Policy; servers: Server[] }) {
	const id = useId();
	const [example, setExample] = useState<Example>({
		kind: "database.update",
		path: "/srv/app/config.json",
		container: "web",
		table: "shop/public.orders",
		rows: 37,
	});
	const known = servers.filter(({ about }) => about);
	const [serverId, setServerId] = useState("");
	const server = known.find((each) => each.id === serverId);
	const change = (part: Partial<Example>) => setExample((old) => ({ ...old, ...part }));
	const { kind } = example;
	const isFile = kind.startsWith("file.");
	const isDatabase = kind.startsWith("database.");
	const isContainer = kind.startsWith("container.") && kind !== "container.list";

	const incomplete =
		(isFile && !example.path?.startsWith("/") && "Write a full path, starting with /.") ||
		(isDatabase &&
			!TABLE.test(example.table ?? "") &&
			"Write the table as database/schema.table, without *.") ||
		(isContainer && !example.container && "Write a container's name.") ||
		(touchesRows(kind) && !((example.rows ?? 0) >= 1) && "Write a number of rows.");

	const operation = exampleOperation(example);
	const facts = exampleFacts(example);
	const rules = server?.policy ?? policy;
	const decide = (given: Facts) =>
		server?.about
			? join(server.about.policy, rules, operation, given)
			: evaluate(rules, operation, given);
	const decision = decide(facts);
	/** Whether a limit on rows would be used up by what ran just before. */
	const isLimited =
		decision.outcome === "run" && decide({ ...facts, rowsLately: MAX_ROWS }).outcome !== "run";
	return (
		<div className="space-y-5">
			<div className="grid gap-4 sm:grid-cols-2">
				<Field>
					<FieldLabel htmlFor={`${id}-kind`}>An agent asks to</FieldLabel>
					<NativeSelect
						id={`${id}-kind`}
						className="w-full"
						value={kind}
						onChange={(e) => change({ kind: e.target.value as Kind })}
					>
						{SUBJECTS.map((subject) => (
							<NativeSelectOptGroup key={subject} label={ABOUT[subject]}>
								{kindsOf(subject).map((each) => (
									<NativeSelectOption key={each} value={each}>
										{KINDS[each].label}
									</NativeSelectOption>
								))}
							</NativeSelectOptGroup>
						))}
					</NativeSelect>
				</Field>
				{isFile && (
					<TextField
						label="Path"
						name="path"
						className="font-mono"
						autoCapitalize="none"
						spellCheck={false}
						value={example.path}
						onChange={(e) => change({ path: e.target.value })}
					/>
				)}
				{isDatabase && (
					<TextField
						label="Table"
						name="table"
						className="font-mono"
						autoCapitalize="none"
						spellCheck={false}
						value={example.table}
						onChange={(e) => change({ table: e.target.value })}
					/>
				)}
				{isContainer && (
					<TextField
						label="Container"
						name="container"
						className="font-mono"
						autoCapitalize="none"
						spellCheck={false}
						value={example.container}
						onChange={(e) => change({ container: e.target.value })}
					/>
				)}
				{touchesRows(kind) && (
					<TextField
						label="Rows"
						name="rows"
						type="number"
						inputMode="numeric"
						min={1}
						value={example.rows ?? ""}
						onChange={(e) =>
							change({ rows: e.target.value === "" ? undefined : Number(e.target.value) })
						}
					/>
				)}
				<Field>
					<FieldLabel htmlFor={`${id}-hour`}>When</FieldLabel>
					<NativeSelect
						id={`${id}-hour`}
						className="w-full"
						value={example.hour ?? ""}
						onChange={(e) =>
							change({ hour: e.target.value === "" ? undefined : Number(e.target.value) })
						}
					>
						<NativeSelectOption value="">Now</NativeSelectOption>
						{Array.from({ length: 24 }, (_, hour) => (
							<NativeSelectOption key={hourText(hour)} value={hour}>
								{hourText(hour)} UTC
							</NativeSelectOption>
						))}
					</NativeSelect>
				</Field>
				{known.length > 0 && (
					<Field>
						<FieldLabel htmlFor={`${id}-server`}>Where</FieldLabel>
						<NativeSelect
							id={`${id}-server`}
							className="w-full"
							value={server ? serverId : ""}
							onChange={(e) => setServerId(e.target.value)}
						>
							<NativeSelectOption value="">Only the rules on this page</NativeSelectOption>
							{known.map((each) => (
								<NativeSelectOption key={each.id} value={each.id}>
									{each.name}, with its own file
								</NativeSelectOption>
							))}
						</NativeSelect>
					</Field>
				)}
			</div>
			<div role="status" className="space-y-1 rounded-md border p-4 text-sm">
				{incomplete ? (
					<p className="text-muted-foreground">{incomplete}</p>
				) : (
					<>
						<p className="text-base font-semibold">
							{SAYS[decision.outcome]}
							{decision.critical && ", on the server itself"}
						</p>
						<p className="wrap-anywhere text-muted-foreground">
							{showHidden(why(decision, rules, server))}
						</p>
						{isLimited && (
							<p className="text-muted-foreground">
								If nothing else ran without asking on this table in the last hour.
							</p>
						)}
						{touchesRows(kind) && decision.outcome === "run" && (
							<p className="text-muted-foreground">
								If agents changed few enough rows there in the last hour. Otherwise it waits.
							</p>
						)}
						{!server && decision.outcome !== "never" && (
							<p className="text-muted-foreground">A server's own file can still be stricter.</p>
						)}
					</>
				)}
			</div>
		</div>
	);
}

/** The reason in words, instead of the id of a rule. */
function why(decision: Decision, rules: Policy, server: Server | undefined) {
	const here = rules.rules.find(({ id }) => id === decision.ruleId);
	const rule = here ?? server?.about?.policy.rules.find(({ id }) => id === decision.ruleId);
	if (!rule) return `${decision.reason}.`;
	return `${rule !== here ? `A rule in the file on ${server?.name}` : "Because of the rule"}: ${ruleSentence(rule)}.`;
}
