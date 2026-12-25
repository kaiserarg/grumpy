import { useState } from "react";
import type { LogChoice, LogSource, LogState, Tool } from "../../../shared/logs.ts";
import { api, queries, read, useLive } from "../../lib/data.ts";
import { ago, count } from "../../lib/words.ts";
import { Button, Dialog, Lamp, Problem, Section, Switch, say } from "../../ui/index.tsx";
import "./plans.css";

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
		<Section title="Claude Code and Codex">
			<div className="plans-about">
				<p>
					Both can work on tasks from the board. The hub starts the program you installed, signed in as you.
					It never reads or keeps that sign-in.
				</p>
				<p>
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
			</div>
			{error ? (
				<Problem error={error} retry={() => void refetch()} />
			) : !data ? (
				<p className="quiet">Loading</p>
			) : (
				<>
					<Table tools={data} busy={busy} choose={choose} forget={setForget} />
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
		</Section>
	);
}

/** Asked once. Until there is an answer, nothing is read. */
function Ask(props: { asked: LogState[]; busy: boolean; answer: (on: boolean) => void }) {
	return (
		<section className="plans-ask" aria-labelledby="plans-ask">
			<h3 id="plans-ask">
				Count what {props.asked.map((one) => names[one.source]).join(" and ")} used outside the hub?
			</h3>
			<p>
				{props.asked.length > 1 ? "They keep" : "It keeps"} logs on this machine, in{" "}
				{props.asked.map((one, index) => (
					<span key={one.source}>
						{index > 0 && " and "}
						<code>{one.folder}</code>
					</span>
				))}
				. The hub can read them for the Usage page.
			</p>
			<dl>
				<dt>Kept</dt>
				<dd>Token counts, the model, the time, the project’s folder, and ids so nothing counts twice.</dd>
				<dt>Not kept</dt>
				<dd>What you or the model said, your files, your sign-in. Nothing leaves this machine.</dd>
			</dl>
			<div className="plans-answer">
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

function Table(props: {
	tools: Tool[];
	busy: boolean;
	choose: (choice: LogChoice) => void;
	forget: (source: LogSource) => void;
}) {
	return (
		<table className="table plans-table">
			<thead>
				<tr>
					<th>Program</th>
					<th>Work on tasks</th>
					<th>Use outside the hub</th>
					<th>
						<span className="sr">Change</span>
					</th>
				</tr>
			</thead>
			<tbody>
				{props.tools.map((tool) => (
					<tr key={tool.source}>
						<td>
							<strong>{names[tool.source]}</strong>
						</td>
						<td data-label="Work on tasks">
							{tool.missing ? (
								<Lamp state="idle">{tool.missing.replaceAll("`", "")}</Lamp>
							) : (
								<Lamp state="go">Installed</Lamp>
							)}
						</td>
						<td data-label="Use outside the hub">
							<Logs log={tool} />
						</td>
						<td>
							<div className="plans-change">
								{tool.on !== null && (
									<Switch
										on={tool.on}
										disabled={props.busy}
										onChange={(on) => props.choose({ [tool.source]: on })}
									>
										Count<span className="sr"> what {names[tool.source]} used</span>
									</Switch>
								)}
								{tool.requests > 0 && (
									<Button small onPress={() => props.forget(tool.source)}>
										Forget<span className="sr"> what {names[tool.source]} used</span>
									</Button>
								)}
							</div>
						</td>
					</tr>
				))}
			</tbody>
		</table>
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
