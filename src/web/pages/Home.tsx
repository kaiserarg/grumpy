import { Check } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { Link } from "react-router";
import { ErrorNote, Loading, Page } from "@/components/app";
import { OperationRow } from "@/components/gate/OperationRow";
import { Mono, ServerDot } from "@/components/gate/ui";
import { Button } from "@/components/ui/button";
import { useApi } from "@/lib/hooks";
import { useWorkspace } from "@/lib/me";
import { useOnline, useOperations } from "@/lib/operations";
import { cn, quietLink } from "@/lib/utils";
import type { AgentToken, Device, OperationState, Server } from "../../gate/records";

/** Everything but what waits, which has its own place at the top. */
const SETTLED: OperationState[] = [
	"sent",
	"approved",
	"done",
	"refused",
	"denied",
	"expired",
	"failed",
];

/** What waits for you, whether the servers are there, and what happened last. */
export function Home() {
	const { id } = useWorkspace();
	const servers = useApi<{ servers: Server[] }>(`/workspaces/${id}/gate/servers`);
	const agents = useApi<{ agents: AgentToken[] }>(`/workspaces/${id}/gate/agents`);
	const devices = useApi<{ devices: Device[] }>(`/workspaces/${id}/gate/devices`);
	const online = useOnline();
	const waiting = useOperations({ states: ["waiting"] });
	const recent = useOperations({ states: SETTLED });

	// A server that connects, or an agent's first question, can finish a step of the setup.
	const changed = `${online?.join()} ${recent.data?.[0]?.id} ${waiting.data?.[0]?.id}`;
	useEffect(() => {
		if (!changed) return;
		servers.reload();
		agents.reload();
		devices.reload();
	}, [changed, servers.reload, agents.reload, devices.reload]);

	const setup =
		servers.data && agents.data && devices.data
			? steps(servers.data.servers, agents.data.agents, devices.data.devices)
			: undefined;
	const isNew = setup?.some(({ done }) => !done);
	const failed = servers.error ?? agents.error ?? devices.error;
	return (
		<Page title="Home">
			<Waiting {...waiting} />
			{isNew && setup && <Setup steps={setup} />}
			<div className="grid gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
				<Section title="Last operations" link={{ to: "history", label: "All history" }}>
					{recent.error ? (
						<ErrorNote>{recent.error.message}</ErrorNote>
					) : !recent.data ? (
						<Loading />
					) : recent.data.length ? (
						<ul className="divide-y">
							{recent.data.slice(0, 8).map((operation) => (
								<OperationRow key={operation.id} operation={operation} />
							))}
						</ul>
					) : (
						<Quiet>Nothing has run yet. Everything an agent asks for shows up here.</Quiet>
					)}
				</Section>
				<Section title="Servers" link={{ to: "servers", label: "All servers" }}>
					{failed && <ErrorNote>{failed.message}</ErrorNote>}
					{!servers.data ? (
						!failed && <Loading />
					) : servers.data.servers.length ? (
						<ul className="divide-y">
							{servers.data.servers.map((server) => (
								<ServerLine
									key={server.id}
									server={server}
									online={online?.includes(server.id) ?? server.online}
								/>
							))}
						</ul>
					) : (
						<Quiet>No servers yet.</Quiet>
					)}
				</Section>
			</div>
		</Page>
	);
}

/** Only there when something waits, so that it stands out. */
function Waiting({ data, error, more }: ReturnType<typeof useOperations>) {
	if (error) return <ErrorNote>{error.message}</ErrorNote>;
	if (!data?.length) return null;
	const count = `${data.length}${more ? "+" : ""}`;
	return (
		<section aria-label="Waiting for you" className="border-l-2 border-signal pl-4">
			<Heading
				title={`${count} waiting for approval`}
				link={{ to: "approvals", label: "All approvals" }}
			/>
			<ul className="divide-y">
				{data.slice(0, 5).map((operation) => (
					<OperationRow key={operation.id} operation={operation} />
				))}
			</ul>
		</section>
	);
}

type Target = { to: string; label: string };

function Section({ title, link, children }: { title: string; link: Target; children: ReactNode }) {
	return (
		<section aria-label={title} className="min-w-0">
			<Heading title={title} link={link} />
			{children}
		</section>
	);
}

function Heading({ title, link }: { title: string; link: Target }) {
	const workspace = useWorkspace();
	return (
		<div className="flex items-baseline justify-between gap-4 border-b pb-2">
			<h2 className="text-sm font-medium">{title}</h2>
			<Link
				to={`/w/${workspace.id}/${link.to}`}
				className={cn("shrink-0 text-sm text-muted-foreground", quietLink)}
			>
				{link.label}
			</Link>
		</div>
	);
}

const Quiet = ({ children }: { children: ReactNode }) => (
	<p className="py-4 text-sm text-muted-foreground">{children}</p>
);

const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

function ServerLine({ server, online }: { server: Server; online: boolean }) {
	const workspace = useWorkspace();
	const { id, name, enrolledAt, lastSeenAt, about } = server;
	return (
		<li className="flex items-start justify-between gap-4 py-3 text-sm">
			<div className="min-w-0">
				<Link
					to={`/w/${workspace.id}/servers/${id}`}
					className="underline-offset-4 wrap-anywhere hover:underline"
				>
					<Mono>{name}</Mono>
				</Link>
				{!enrolledAt ? (
					<p className="text-muted-foreground">Not connected yet</p>
				) : online ? (
					about?.paused && <p className="text-muted-foreground">Paused on the server</p>
				) : (
					lastSeenAt && <p className="text-muted-foreground">Last seen {date.format(lastSeenAt)}</p>
				)}
			</div>
			{enrolledAt && <ServerDot online={online} />}
		</li>
	);
}

type Step = { title: string; done: boolean; text: string; action: Target; admin: boolean };

/** The three things a workspace needs, as they really are now. */
function steps(servers: Server[], agents: AgentToken[], devices: Device[]): Step[] {
	const enrolled = servers.some(({ enrolledAt }) => enrolledAt);
	const pending = servers[0];
	const used = agents.some(({ lastUsedAt }) => lastUsedAt);
	const mine = devices.filter((device) => device.mine);
	const trusted = mine.some(({ key }) => servers.some(({ about }) => about?.devices.includes(key)));
	return [
		{
			title: "Connect a server",
			done: enrolled,
			text: pending
				? "Run the command on your server. It is ready when it shows as online."
				: "A small program on your server decides what may run there.",
			action: pending
				? { to: `servers/${pending.id}`, label: "Finish connecting" }
				: { to: "servers", label: "Add a server" },
			admin: true,
		},
		{
			title: "Connect an agent",
			done: used,
			text: agents.length
				? "The agent hasn't used its token yet. Add it to Claude Code, Codex or Cursor, and ask it something."
				: "Give Claude Code, Codex or Cursor a token of its own.",
			action: { to: "settings/agents", label: agents.length ? "See agents" : "Add an agent" },
			admin: true,
		},
		{
			title: "Pair your phone",
			done: trusted,
			text: mine.length
				? "Paired, but no server trusts it yet. Run the command it shows on your server."
				: "Changes wait until you approve them on a device your server trusts.",
			action: {
				to: "settings/devices",
				label: mine.length ? "Finish pairing" : "Pair a device",
			},
			admin: false,
		},
	];
}

function Setup({ steps }: { steps: Step[] }) {
	const { id, role } = useWorkspace();
	const next = steps.findIndex(({ done }) => !done);
	return (
		<section aria-label="Setup" className="rounded-lg border">
			<div className="border-b px-4 py-3">
				<h2 className="font-medium">Set up this workspace</h2>
				<p className="text-sm text-muted-foreground tabular-nums">
					{steps.filter(({ done }) => done).length} of {steps.length} done
				</p>
			</div>
			<ol className="divide-y">
				{steps.map(({ title, done, text, action, admin }, at) => (
					<li key={title} className="flex items-start gap-4 px-4 py-3 sm:items-center">
						<span
							aria-hidden
							className={cn(
								"grid size-6 shrink-0 place-items-center rounded-full border text-xs tabular-nums",
								done && "border-foreground bg-foreground text-background",
							)}
						>
							{done ? <Check className="size-3.5" /> : at + 1}
						</span>
						<div className="flex min-w-0 flex-1 flex-col items-start gap-3 text-sm sm:flex-row sm:items-center sm:justify-between">
							<div className="min-w-0">
								<h3 className="font-medium">
									{title}
									{done && <span className="sr-only"> (done)</span>}
								</h3>
								{!done && <p className="text-muted-foreground">{text}</p>}
							</div>
							{!done &&
								(admin && role === "member" ? (
									<p className="text-sm text-muted-foreground">An admin does this</p>
								) : (
									<Button size="sm" variant={at === next ? "default" : "outline"} asChild>
										<Link to={`/w/${id}/${action.to}`}>{action.label}</Link>
									</Button>
								))}
						</div>
					</li>
				))}
			</ol>
		</section>
	);
}
