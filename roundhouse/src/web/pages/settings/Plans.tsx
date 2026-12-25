import { useState } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { LogChoice, LogSource, LogState, Tool } from "../../../shared/logs.ts";
import { api, queries, read, useLive } from "../../lib/data.ts";
import { ago, count } from "../../lib/words.ts";
import { Button, Dialog, Lamp, Loading, Problem, Section, Switch, say } from "../../ui/index.tsx";

const names: Record<LogSource, string> = { "claude-code": "Claude Code", codex: "Codex" };

export default function Plans() {
	const { data, error, refetch } = useLive(["logs"], ["logs"], () => read(api.logs.$get()));
	const [forget, setForget] = useState<LogSource | null>(null);
	const [busy, setBusy] = useState(false);
	const [wrong, setWrong] = useState<unknown>(null);
	const run = async (work: () => Promise<unknown>) => {
		setBusy(true);
		setWrong(null);
		try {
			await work();
			await queries.invalidateQueries({ queryKey: ["logs"] });
			return true;
		} catch (problem) {
			setWrong(problem);
			return false;
		} finally {
			setBusy(false);
		}
	};
	const choose = (json: LogChoice) => run(() => read(api.logs.$patch({ json })));
	const asked = data?.filter((one) => one.found && one.on === null) ?? [];
	return (
		<Section
			title="Claude Code and Codex"
			note="Both can work on tasks from the board. The hub starts the program you installed, signed in as you. It never reads or keeps that sign-in."
		>
			{error ? (
				<Problem error={error} retry={() => void refetch()} />
			) : !data ? (
				<Loading />
			) : (
				<>
					<Programs tools={data} busy={busy} choose={choose} forget={setForget} />
					{asked.length > 0 && (
						<Ask
							asked={asked}
							busy={busy}
							answer={(on) => choose(Object.fromEntries(asked.map((one) => [one.source, on])))}
						/>
					)}
				</>
			)}
			{wrong !== null && !forget && <Problem error={wrong} />}
			{forget && (
				<Dialog
					open
					onClose={() => setForget(null)}
					title={`Forget what ${names[forget]} used`}
					actions={
						<>
							<Button onPress={() => setForget(null)}>Cancel</Button>
							<Button
								look="danger"
								isDisabled={busy}
								onPress={async () => {
									if (!(await run(() => read(api.logs[":source"].$delete({ param: { source: forget } })))))
										return;
									setForget(null);
									say(`What ${names[forget]} used is forgotten.`);
								}}
							>
								Forget
							</Button>
						</>
					}
				>
					<p>
						What was read from its logs goes from the Usage page, and the hub stops reading them. The logs
						themselves stay as they are.
					</p>
					{wrong !== null && <Problem error={wrong} />}
				</Dialog>
			)}
			<p className="mt-2 max-w-prose text-pretty text-muted-foreground text-xs/relaxed [&_a]:underline [&_a]:underline-offset-3">
				Their work counts against your own plan and its limits. Whether your plan allows this is between you
				and the provider:{" "}
				<a href="https://code.claude.com/docs/en/legal-and-compliance" target="_blank" rel="noreferrer">
					Anthropic’s terms for Claude Code
				</a>
				,{" "}
				<a href="https://openai.com/policies/terms-of-use/" target="_blank" rel="noreferrer">
					OpenAI’s terms of use
				</a>
				.
			</p>
		</Section>
	);
}

/** Asked once. Until there is an answer, nothing is read. */
function Ask(props: { asked: LogState[]; busy: boolean; answer: (on: boolean) => void }) {
	return (
		<section
			aria-labelledby="plans-ask"
			className="mt-2 grid gap-3 rounded-lg border border-attention/50 px-4 py-4"
		>
			<h3 id="plans-ask" className="font-semibold">
				Count what {props.asked.map((one) => names[one.source]).join(" and ")} used outside the hub?
			</h3>
			<p className="max-w-prose text-pretty">
				{props.asked.length > 1 ? "They keep" : "It keeps"} logs on this machine, in{" "}
				{props.asked.map((one, index) => (
					<span key={one.source}>
						{index > 0 && " and "}
						<code className="wrap-anywhere">{one.folder}</code>
					</span>
				))}
				. The hub can read them for the Usage page.
			</p>
			<dl className="grid max-w-prose grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 [&_dt]:text-muted-foreground">
				<dt>Kept</dt>
				<dd>Token counts, the model, the time, the project’s folder, and ids so nothing counts twice.</dd>
				<dt>Not kept</dt>
				<dd>What you or the model said, your files, your sign-in. Nothing leaves this machine.</dd>
			</dl>
			<div className="flex flex-wrap gap-2">
				<Button look="main" isDisabled={props.busy} onPress={() => props.answer(true)}>
					Count it
				</Button>
				<Button isDisabled={props.busy} onPress={() => props.answer(false)}>
					Don’t read them
				</Button>
			</div>
		</section>
	);
}

function Programs(props: {
	tools: Tool[];
	busy: boolean;
	choose: (choice: LogChoice) => void;
	forget: (source: LogSource) => void;
}) {
	return (
		<Table stacks>
			<TableHeader>
				<TableRow>
					<TableHead className="w-28">Program</TableHead>
					<TableHead>Work on tasks</TableHead>
					<TableHead>Use outside the hub</TableHead>
					<TableHead>
						<span className="sr-only">Change</span>
					</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{props.tools.map((tool) => (
					<TableRow key={tool.source}>
						<TableCell className="font-medium">{names[tool.source]}</TableCell>
						<TableCell
							data-name="Work on tasks:"
							className="max-md:flex max-md:w-full max-md:gap-2 max-md:before:shrink-0 md:max-w-56"
						>
							{tool.missing ? (
								<Lamp state="idle">{tool.missing.replaceAll("`", "")}</Lamp>
							) : (
								<Lamp state="go">Installed</Lamp>
							)}
						</TableCell>
						<TableCell
							data-name="Use outside the hub:"
							className="max-md:flex max-md:w-full max-md:gap-2 max-md:before:shrink-0 md:max-w-56"
						>
							<Logs log={tool} />
						</TableCell>
						<TableCell className="md:text-right">
							<div className="inline-flex items-center gap-3">
								{tool.on !== null && (
									<Switch
										on={tool.on}
										disabled={props.busy}
										onChange={(on) => props.choose({ [tool.source]: on })}
									>
										Count<span className="sr-only"> what {names[tool.source]} used</span>
									</Switch>
								)}
								{tool.requests > 0 && (
									<Button small look="bare" onPress={() => props.forget(tool.source)}>
										Forget<span className="sr-only"> what {names[tool.source]} used</span>
									</Button>
								)}
							</div>
						</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

function Logs({ log }: { log: LogState }) {
	if (log.on && log.problem) return <Lamp state="halt">{log.problem}</Lamp>;
	if (log.reading) {
		const part = log.reading.total ? Math.floor((log.reading.done / log.reading.total) * 100) : 0;
		return <Lamp state="work">Reading, {part}%</Lamp>;
	}
	const requests = `${count(log.requests)} ${log.requests === 1 ? "request" : "requests"}`;
	if (log.on)
		return log.found ? (
			<Lamp state="go">
				{requests}
				{log.readAt && `, read ${ago(log.readAt)}`}
			</Lamp>
		) : (
			<Lamp state="idle">No logs yet</Lamp>
		);
	if (log.requests) return <Lamp state="idle">{requests}, no longer read</Lamp>;
	return <Lamp state="idle">{log.found ? "Not read" : "No logs on this machine"}</Lamp>;
}
