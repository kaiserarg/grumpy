import { useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { ErrorNote, Loading, Page, TextField } from "@/components/app";
import { Confirm } from "@/components/Confirm";
import { OtherAccess } from "@/components/gate/OtherAccess";
import { POLICY_FILE, RuleList } from "@/components/gate/rules/RuleList";
import { type Code, SetUpServer } from "@/components/gate/SetUpServer";
import { CommandBlock, Fingerprint, Mono, ServerDot, showHidden } from "@/components/gate/ui";
import { SettingsSection } from "@/components/SettingsLayout";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { fields, useAction, useApi } from "@/lib/hooks";
import { useWorkspace } from "@/lib/me";
import { useServers } from "@/lib/servers";
import type { ServerInfo } from "../../../gate/messages";
import type { Policy } from "../../../gate/policy";
import type { Device, Server as ServerRecord } from "../../../gate/records";
import type { PolicyAnswer } from "../../../shared/rules";

/** One server: setting it up, and afterwards what it is, what it allows, and whom it trusts. */
export function Server() {
	const { serverId } = useParams();
	const workspace = useWorkspace();
	const { state } = useLocation();
	const [waiting, setWaiting] = useState(true);
	const { servers, error, reload } = useServers({ waiting });
	const server = servers?.find(({ id }) => id === serverId);
	// It has said something about itself, so it has been connected at least once.
	const ready = Boolean(server?.enrolledAt && server.about);
	if (server && waiting === ready) setWaiting(!ready);
	const isAdmin = workspace.role !== "member";
	const first = (state as Code | null)?.code ? (state as Code) : null;
	return (
		<Page
			title={server?.name ?? "Server"}
			tabTitle={server ? `${server.name} · Servers` : "Server"}
			actions={server?.enrolledAt && <ServerDot online={server.online} />}
		>
			<Link
				to={`/w/${workspace.id}/servers`}
				className="inline-block text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
			>
				All servers
			</Link>
			<ErrorNote>{error?.message}</ErrorNote>
			{!servers && !error && <Loading />}
			{servers && !server && (
				<p className="text-sm">This server isn't here any more. Someone may have removed it.</p>
			)}
			{server && !ready && <SetUpServer key={server.id} server={server} first={first} />}
			{server && (
				<div className="@container space-y-2">
					<h2 className="sr-only">Details</h2>
					{ready && server.about && (
						<Connected
							server={server}
							about={server.about}
							justNow={first !== null}
							reload={reload}
						/>
					)}
					{isAdmin && <Name key={server.name} server={server} reload={reload} />}
					{isAdmin && <Remove server={server} />}
				</div>
			)}
		</Page>
	);
}

const time = (at: number) =>
	new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function Connected({
	server,
	about,
	justNow,
	reload,
}: {
	server: ServerRecord;
	about: ServerInfo;
	justNow: boolean;
	reload: () => Promise<void>;
}) {
	const workspace = useWorkspace();
	const facts: [string, string][] = [
		["Host name", about.hostname],
		["Connector", about.version],
		["Connected since", server.enrolledAt ? time(server.enrolledAt) : ""],
		...(!server.online && server.lastSeenAt
			? [["Last seen", time(server.lastSeenAt)] as [string, string]]
			: []),
	];
	return (
		<>
			<div className="space-y-4 pb-4 empty:hidden">
				{justNow && server.online && (
					<Alert>
						<AlertTitle>Connected</AlertTitle>
						<AlertDescription>
							<p>
								Next,{" "}
								<Link to={`/w/${workspace.id}/settings/devices`}>
									pair the phone you approve with
								</Link>
								, and <Link to={`/w/${workspace.id}/settings/agents`}>give an agent a token</Link>.
								Then take away the agent's other ways in, further down.
							</p>
						</AlertDescription>
					</Alert>
				)}
				{!server.inPlan && (
					<Alert>
						<AlertTitle>Over the plan's limit</AlertTitle>
						<AlertDescription>
							<p>
								Agents can't ask for anything here until the workspace has a{" "}
								<Link to={`/w/${workspace.id}/settings/billing`}>plan with more servers</Link>, or
								another server is removed. You can still undo.
							</p>
						</AlertDescription>
					</Alert>
				)}
				{about.paused && (
					<Alert>
						<AlertTitle>Paused on the server</AlertTitle>
						<AlertDescription>
							Nothing runs, not even what you approved, until someone runs{" "}
							<Mono>sudo airlock resume</Mono> there.
						</AlertDescription>
					</Alert>
				)}
				{!server.online && (
					<Alert>
						<AlertTitle>Offline</AlertTitle>
						<AlertDescription>
							What agents ask for is kept until it is back. To see why it stopped, run{" "}
							<Mono>sudo systemctl status airlock airlock-helper</Mono> on the server.
						</AlertDescription>
					</Alert>
				)}
			</div>
			<SettingsSection title="About">
				<dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
					{facts.map(([name, value]) => (
						<div key={name} className="contents">
							<dt className="text-muted-foreground">{name}</dt>
							<dd className="min-w-0 wrap-anywhere">{showHidden(value)}</dd>
						</div>
					))}
				</dl>
			</SettingsSection>
			<SettingsSection
				title="Databases"
				description="By the names in the server's own settings. Addresses and passwords never leave it."
			>
				{about.databases.length === 0 ? (
					<p className="text-muted-foreground">
						None set up. They are added on the server, in <Mono>/etc/airlock/connector.json</Mono>.
					</p>
				) : (
					<ul aria-label="Databases" className="space-y-1">
						{about.databases.map((name) => (
							<li key={name}>
								<Mono>{name}</Mono>
							</li>
						))}
					</ul>
				)}
			</SettingsSection>
			<SettingsSection
				title="The server's own rules"
				description="Only changed on the server. The app can be stricter than these, and never looser."
			>
				{about.policy.rules.length === 0 ? (
					<p>
						It has none, so looking runs, and every change waits for approval, also where a rule in
						the app says otherwise.
					</p>
				) : (
					<RuleList label="The server's own rules" policy={about.policy} />
				)}
				<p className="text-muted-foreground">
					They are in <Mono>{POLICY_FILE}</Mono>. After changing it, check it with{" "}
					<Mono>sudo airlock policy check</Mono>.
				</p>
			</SettingsSection>
			<AppRules server={server} reload={reload} />
			<Trusted keys={about.devices} />
			<SettingsSection
				title="Close the other ways in"
				description="Do this before you count on the approvals."
			>
				<OtherAccess />
			</SettingsSection>
		</>
	);
}

/** The app's rules for this server: the workspace's, or its own. */
function AppRules({ server, reload }: { server: ServerRecord; reload: () => Promise<void> }) {
	const workspace = useWorkspace();
	const isAdmin = workspace.role !== "member";
	const shared = useApi<PolicyAnswer>(`/workspaces/${workspace.id}/gate/policy`);
	const [adding, setAdding] = useState(false);
	const [leaving, setLeaving] = useState(false);
	const save = async (policy: Policy | null) => {
		await api("PATCH", `/workspaces/${workspace.id}/gate/servers/${server.id}`, { policy });
		await reload();
	};
	const start = useAction(async () => {
		if (shared.data) await save(shared.data.policy);
	});
	const count = shared.data?.policy.rules.length;
	return (
		<SettingsSection
			title="Rules in this app"
			description="They count together with the server's own. The stricter one wins."
		>
			{server.policy ? (
				<>
					{server.policy.rules.length === 0 && (
						<p>No rules for this server: looking runs, and changes wait for approval.</p>
					)}
					<RuleList
						label="Rules for this server"
						policy={server.policy}
						servers={[server]}
						onSave={isAdmin ? save : undefined}
						adding={adding}
						onAdded={() => setAdding(false)}
						addButton="add-server-rule"
					/>
					{isAdmin && (
						<div className="flex flex-wrap gap-2">
							<Button id="add-server-rule" size="sm" onClick={() => setAdding(true)}>
								Add rule
							</Button>
							<Button size="sm" variant="outline" onClick={() => setLeaving(true)}>
								Use the workspace's rules
							</Button>
						</div>
					)}
				</>
			) : (
				<>
					<p>
						It follows{" "}
						<Link to={`/w/${workspace.id}/rules`} className="underline underline-offset-4">
							the workspace's rules
						</Link>
						{count === 0 && ", of which there are none yet"}
						{count !== undefined && count > 0 && `, ${count} at the moment`}.
					</p>
					<ErrorNote>{start.error}</ErrorNote>
					{isAdmin && (
						<Button
							size="sm"
							variant="outline"
							disabled={start.busy || !shared.data}
							onClick={() => start.run()}
						>
							Give this server rules of its own
						</Button>
					)}
				</>
			)}
			{leaving && (
				<Confirm
					title="Use the workspace's rules?"
					description="The rules that this server has of its own in the app are deleted. The file on the server stays as it is."
					action="Use the workspace's rules"
					onConfirm={() => save(null)}
					onClose={() => setLeaving(false)}
				/>
			)}
		</SettingsSection>
	);
}

/** The phones that the server itself trusts. Those the app doesn't know stand out. */
function Trusted({ keys }: { keys: string[] }) {
	const workspace = useWorkspace();
	const { data, error } = useApi<{ devices: Device[] }>(`/workspaces/${workspace.id}/gate/devices`);
	return (
		<SettingsSection
			title="Trusted devices"
			description="Who can approve here. Devices are accepted and removed on the server, so nobody can add one through the app."
		>
			<ErrorNote>{error?.message}</ErrorNote>
			{keys.length === 0 && <p>None yet, so changes can only be approved on the server itself.</p>}
			{keys.length > 0 && !data && !error && <Loading />}
			{keys.length > 0 && data && (
				<ul aria-label="Trusted devices" className="divide-y border-y">
					{keys.map((key) => {
						const device = data.devices.find((each) => each.key === key);
						return (
							<li key={key} className="space-y-2 py-3">
								<p className="font-medium wrap-anywhere">
									{device ? `${device.name}, ${device.person}` : "Not in this workspace any more"}
								</p>
								<Fingerprint value={showHidden(key)} className="text-muted-foreground" />
								{!device && /^[0-9a-f]+$/.test(key) && (
									<>
										<p className="text-muted-foreground">
											The app no longer passes on its approvals. Remove it on the server too:
										</p>
										<CommandBlock
											label="On the server"
											command={`sudo airlock devices remove ${key}`}
										/>
									</>
								)}
							</li>
						);
					})}
				</ul>
			)}
			<p>
				<Link to={`/w/${workspace.id}/settings/devices`} className="underline underline-offset-4">
					Pair a device
				</Link>
			</p>
		</SettingsSection>
	);
}

function Name({ server, reload }: { server: ServerRecord; reload: () => Promise<void> }) {
	const workspace = useWorkspace();
	const { run, busy, error } = useAction(async ({ name }: Record<string, string>) => {
		await api("PATCH", `/workspaces/${workspace.id}/gate/servers/${server.id}`, { name });
		await reload();
		toast.success("Saved");
	});
	return (
		<SettingsSection title="Name" description="What people and agents call it.">
			<form onSubmit={(e) => run(fields(e))} className="max-w-sm space-y-4">
				<TextField label="Server name" name="name" defaultValue={server.name} required />
				<ErrorNote>{error}</ErrorNote>
				<Button type="submit" variant="outline" disabled={busy}>
					Rename
				</Button>
			</form>
		</SettingsSection>
	);
}

function Remove({ server }: { server: ServerRecord }) {
	const workspace = useWorkspace();
	const navigate = useNavigate();
	const [asking, setAsking] = useState(false);
	return (
		<SettingsSection
			title="Remove server"
			description="Agents can't reach it through this workspace any more."
		>
			{server.enrolledAt && (
				<p>
					This doesn't delete anything on the server. To take the connector off it too, run{" "}
					<Mono>sudo /opt/airlock/connector/install/uninstall.sh</Mono> there. Restore points stay.
				</p>
			)}
			<Button variant="destructive" onClick={() => setAsking(true)}>
				Remove server…
			</Button>
			{asking && (
				<Confirm
					title={`Remove ${server.name}?`}
					description="Its history here goes with it, and what waits for approval is dropped. To use it again, you set it up from the start."
					action="Remove server"
					onConfirm={async () => {
						await api("DELETE", `/workspaces/${workspace.id}/gate/servers/${server.id}`);
						toast.success(`${server.name} was removed`);
						navigate(`/w/${workspace.id}/servers`, { replace: true });
					}}
					onClose={() => setAsking(false)}
				/>
			)}
		</SettingsSection>
	);
}
