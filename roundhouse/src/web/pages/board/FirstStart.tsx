import type { Project } from "../../../shared/board.ts";
import { workerNames } from "../../../shared/task.ts";
import { Button, Dialog } from "../../ui/index.tsx";
import { useApprovals } from "../task/data.ts";

/** What starting agents means, said once per project, before the first of them runs. */
export function FirstStart(props: {
	agents: number | null;
	project: Project;
	ready: number;
	onClose: () => void;
	onStart: (agents: number) => void;
}) {
	const { project, ready } = props;
	const sandbox = useApprovals().data?.sandbox;
	const agents = props.agents ?? 1;
	const who = agents === 1 ? "One agent" : `Up to ${agents} agents`;
	const tasks =
		ready === 0 ? "tasks as you add them" : ready === 1 ? "the task in Ready" : `the ${ready} tasks in Ready`;
	return (
		<Dialog
			open={props.agents !== null}
			onClose={props.onClose}
			title={agents === 1 ? "Start an agent" : `Start ${agents} agents`}
			actions={
				<>
					<Button onPress={props.onClose}>Not now</Button>
					<Button look="main" onPress={() => props.onStart(agents)}>
						{agents === 1 ? "Start it" : "Start them"}
					</Button>
				</>
			}
		>
			<p>
				{who} will work on {tasks} in {project.name}
				{agents > 1 && ", one task each"}. Set this back to 0 to stop.
			</p>
			<dl className="grid gap-x-6 gap-y-3 border-t pt-4 sm:grid-cols-[max-content_minmax(0,1fr)] [&>dd]:text-muted-foreground [&>dt]:font-medium max-sm:[&>dt:not(:first-child)]:mt-1">
				<dt>What it costs</dt>
				<dd>
					{project.worker === "hub"
						? project.model === "auto"
							? "The models it uses, chosen for each step. Local ones cost nothing. A limit on the Usage page stops it when it is reached."
							: `What ${project.model} charges. A limit on the Usage page stops it when it is reached.`
						: `Use from your own ${workerNames[project.worker]} plan.`}
				</dd>
				<dt>Where it works</dt>
				<dd>In folders and branches of its own. Your files stay as they are, and nothing is pushed.</dd>
				{project.worker === "hub" && sandbox && (
					<>
						<dt>Its commands</dt>
						<dd>
							{sandbox.kind === "none"
								? `Each new one waits for your yes, because this machine has no sandbox. Setup and checks don't wait. ${sandbox.why ?? ""}`
								: `Run in a sandbox. They can change only its own folder${project.network ? "" : ", and have no network"}.`}
						</dd>
					</>
				)}
				{project.worker === "claude-code" && (
					<>
						<dt>Its commands</dt>
						<dd>
							Follow your own Claude Code settings, outside the hub's sandbox. The checks are allowed. Hooks,
							tool servers and settings that are in the project itself are left out.
						</dd>
					</>
				)}
				<dt>Before it lands</dt>
				<dd>
					{project.checks ? (
						<>
							<code>{project.checks}</code> has to pass
						</>
					) : (
						"Nothing is checked, because this project has no checks yet"
					)}
					{project.review ? ", and you look at it." : ". It lands without you."}
				</dd>
			</dl>
		</Dialog>
	);
}
