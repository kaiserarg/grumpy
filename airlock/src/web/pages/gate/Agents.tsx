import { useState } from "react";
import { toast } from "sonner";
import { ErrorNote, Loading, TextField } from "@/components/app";
import { Confirm } from "@/components/Confirm";
import { AgentSnippets } from "@/components/gate/AgentSnippets";
import { CommandBlock } from "@/components/gate/ui";
import { SettingsPage } from "@/components/SettingsLayout";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { api } from "@/lib/api";
import { fields, useAction, useApi } from "@/lib/hooks";
import { useWorkspace } from "@/lib/me";
import type { AgentToken, Server } from "../../../gate/records";

type Made = { agent: AgentToken; token: string };

export function Agents() {
	const workspace = useWorkspace();
	const gate = `/workspaces/${workspace.id}/gate`;
	const agents = useApi<{ agents: AgentToken[] }>(`${gate}/agents`);
	const servers = useApi<{ servers: Server[] }>(`${gate}/servers`);
	const [adding, setAdding] = useState(false);
	const [made, setMade] = useState<Made>();
	const [revoking, setRevoking] = useState<AgentToken>();
	const isAdmin = workspace.role !== "member";
	const list = agents.data?.agents;
	const revoke = async (agent: AgentToken) => {
		await api("DELETE", `${gate}/agents/${agent.id}`);
		if (made?.agent.id === agent.id) setMade(undefined);
		await agents.reload();
		toast.success(`${agent.name} can't connect any more`);
	};
	return (
		<SettingsPage
			title="Agents"
			description="Each agent connects with its own token. It can look and ask, but never approve."
			actions={
				isAdmin && (
					<Button id="add-agent" onClick={() => setAdding(true)}>
						Add an agent
					</Button>
				)
			}
		>
			{made && <Connect key={made.agent.id} made={made} onDone={() => setMade(undefined)} />}
			<ErrorNote>{agents.error?.message}</ErrorNote>
			{!agents.data && !agents.error && <Loading />}
			{list?.length === 0 && (
				<p className="border-t pt-4 text-sm text-muted-foreground">
					No agents yet.{" "}
					{isAdmin
						? "Add one to get a token for Claude Code, Codex or Cursor."
						: "An admin can add one."}
				</p>
			)}
			{list && list.length > 0 && (
				<ul aria-label="Agents" className="divide-y border-y">
					{list.map((agent) => (
						<li key={agent.id} className="flex items-center gap-3 py-3 text-sm">
							<div className="min-w-0 flex-1">
								<p className="font-medium wrap-break-word">{agent.name}</p>
								<p className="wrap-break-word text-muted-foreground">
									{reach(agent, servers.data?.servers)}. {lastUsed(agent)}. Made by{" "}
									{agent.createdBy}, {day(agent.createdAt)}.
								</p>
							</div>
							{isAdmin && (
								<Button
									variant="outline"
									size="sm"
									aria-label={`Revoke ${agent.name}`}
									onClick={() => setRevoking(agent)}
								>
									Revoke
								</Button>
							)}
						</li>
					))}
				</ul>
			)}
			<p className="text-sm text-pretty text-muted-foreground">
				This only controls what goes through here. An agent that also has an SSH key, a database
				password or a cloud key can go around it, so take those away from it.
			</p>
			<Dialog open={adding} onOpenChange={setAdding}>
				<DialogContent
					className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
					onCloseAutoFocus={(event) => {
						event.preventDefault();
						document.getElementById(made ? "connect-agent" : "add-agent")?.focus();
					}}
				>
					<AgentForm
						servers={servers.data?.servers}
						problem={servers.error?.message}
						onSubmit={async (input) => {
							setMade(await api<Made>("POST", `${gate}/agents`, input));
							setAdding(false);
							await agents.reload();
						}}
					/>
				</DialogContent>
			</Dialog>
			{revoking && (
				<Confirm
					title={`Revoke ${revoking.name}?`}
					description="Its token stops working at once, and what it still has waiting ends. To connect it again, make a new token."
					action="Revoke"
					returnTo="add-agent"
					onConfirm={() => revoke(revoking)}
					onClose={() => setRevoking(undefined)}
				/>
			)}
		</SettingsPage>
	);
}

/** Stays on the page until the person is done with it, because the token can't be shown again. */
function Connect({ made, onDone }: { made: Made; onDone: () => void }) {
	return (
		<section aria-labelledby="connect-agent" className="space-y-4 rounded-md border p-4 text-sm">
			<div className="space-y-1">
				<h3
					id="connect-agent"
					tabIndex={-1}
					className="font-medium wrap-break-word outline-none"
				>{`Connect ${made.agent.name}`}</h3>
				<p className="text-muted-foreground">
					Copy the token now. It isn't shown again, and whoever has it can ask for things as this
					agent.
				</p>
			</div>
			<CommandBlock label="Token" command={made.token} />
			<AgentSnippets token={made.token} />
			<p className="text-muted-foreground">
				To try it, tell the agent: “List the servers you can use.”
			</p>
			<Button variant="outline" onClick={onDone}>
				I've copied it
			</Button>
		</section>
	);
}

function AgentForm({
	servers,
	problem,
	onSubmit,
}: {
	servers: Server[] | undefined;
	problem: string | undefined;
	onSubmit: (input: { name: string; serverIds: string[] | null }) => Promise<void>;
}) {
	const [all, setAll] = useState(true);
	const [chosen, setChosen] = useState<string[]>([]);
	const { run, busy, error } = useAction(async ({ name = "" }: Record<string, string>) => {
		if (!all && chosen.length === 0) throw new Error("Choose at least one server");
		await onSubmit({ name, serverIds: all ? null : chosen });
	});
	const toggle = (id: string, on: boolean) =>
		setChosen((before) => (on ? [...before, id] : before.filter((other) => other !== id)));
	return (
		<>
			<DialogHeader>
				<DialogTitle>Add an agent</DialogTitle>
				<DialogDescription>
					You get a token to paste into it. Give each agent its own, so you can tell them apart and
					revoke one.
				</DialogDescription>
			</DialogHeader>
			<form onSubmit={(e) => run(fields(e))} className="space-y-5">
				<TextField
					label="Name"
					name="name"
					placeholder="Claude Code on my laptop"
					autoComplete="off"
					maxLength={80}
					required
				/>
				<FieldSet>
					<FieldLegend variant="label">Servers it may use</FieldLegend>
					<RadioGroup
						value={all ? "all" : "some"}
						onValueChange={(value) => setAll(value === "all")}
					>
						<Field orientation="horizontal">
							<RadioGroupItem value="all" id="all-servers" />
							<FieldContent>
								<FieldLabel htmlFor="all-servers">All of them</FieldLabel>
								<FieldDescription>Also the ones you add later.</FieldDescription>
							</FieldContent>
						</Field>
						<Field orientation="horizontal">
							<RadioGroupItem value="some" id="some-servers" disabled={!servers?.length} />
							<FieldContent>
								<FieldLabel htmlFor="some-servers">Only some</FieldLabel>
								{servers?.length === 0 && (
									<FieldDescription>There are no servers to choose from yet.</FieldDescription>
								)}
							</FieldContent>
						</Field>
					</RadioGroup>
					{!all &&
						servers?.map(({ id, name }) => (
							<Field key={id} orientation="horizontal" className="pl-7">
								<Checkbox
									id={`server-${id}`}
									checked={chosen.includes(id)}
									onCheckedChange={(on) => toggle(id, on === true)}
								/>
								<FieldLabel htmlFor={`server-${id}`} className="min-w-0 wrap-anywhere">
									{name}
								</FieldLabel>
							</Field>
						))}
				</FieldSet>
				<ErrorNote>{error ?? problem}</ErrorNote>
				<Button type="submit" disabled={busy} className="w-full">
					Make a token
				</Button>
			</form>
		</>
	);
}

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });

/** Written at most once an hour, so it can't be more exact than that. */
function lastUsed({ lastUsedAt }: AgentToken) {
	if (!lastUsedAt) return "Never used";
	return Date.now() - lastUsedAt < 2 * 60 * 60 * 1000
		? "Used in the last two hours"
		: `Last used ${day(lastUsedAt)}`;
}

function reach({ serverIds }: AgentToken, servers: Server[] | undefined) {
	if (!serverIds) return "All servers";
	const names = serverIds.flatMap((id) => servers?.find((server) => server.id === id)?.name ?? []);
	if (names.length > 0) return names.join(", ");
	if (!servers) return serverIds.length === 1 ? "One server" : `${serverIds.length} servers`;
	return "None of the servers left";
}
