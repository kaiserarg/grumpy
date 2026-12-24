import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { ErrorNote, Loading, Page } from "@/components/app";
import { gapsIn, hasUnseen, PlanView, Risk } from "@/components/gate/plan";
import { Asked } from "@/components/gate/plan/Asked";
import { Exact } from "@/components/gate/plan/Exact";
import { UndoButton } from "@/components/gate/UndoButton";
import { CommandBlock, Fingerprint, ServerDot, StateBadge, TimeLeft } from "@/components/gate/ui";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";
import { signApproval, type ThisDevice, thisDevice } from "@/lib/device";
import { useAction, useApi } from "@/lib/hooks";
import { useMe, useWorkspace } from "@/lib/me";
import { operationPath, showChange, useOnline, useOperation } from "@/lib/operations";
import { KINDS } from "../../../gate/operations";
import type { Device, OperationRecord, Server } from "../../../gate/records";
import { WAITING_TIME } from "../../../gate/records";
import { acceptCommand } from "../../../shared/devices";

/** One operation: everything it will do, and the decision. Opening it never decides anything. */
export function Approval() {
	const { operationId = "" } = useParams();
	return <Operation key={operationId} id={operationId} />;
}

function Operation({ id }: { id: string }) {
	const workspace = useWorkspace();
	const { data, error } = useOperation(id);
	const summary = data?.plan?.summary ?? data?.summary;
	return (
		<Page
			title={data?.state === "waiting" ? "Approval" : "Operation"}
			tabTitle={summary ?? "Approval"}
			actions={
				<Button asChild variant="outline" size="sm">
					<Link to={`/w/${workspace.id}/approvals`}>All approvals</Link>
				</Button>
			}
		>
			<ErrorNote>{error?.message}</ErrorNote>
			{!data && !error && <Loading />}
			{data && <Detail latest={data} />}
		</Page>
	);
}

const when = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

function Detail({ latest }: { latest: OperationRecord }) {
	const workspace = useWorkspace();
	// What the person reads stays as it is under their eyes. A new version only comes in when they ask.
	const [read, setRead] = useState(latest);
	const replaced = !!read.planHash && !!latest.planHash && read.planHash !== latest.planHash;
	const shown =
		replaced || (read.plan && !latest.plan)
			? { ...latest, plan: read.plan, planHash: read.planHash }
			: latest;
	useEffect(() => {
		if (!replaced && latest.plan) setRead(latest);
	}, [replaced, latest]);
	const { plan, state, serverName, askedBy, createdAt } = shown;
	return (
		<article className="mx-auto max-w-3xl space-y-6">
			<header className="space-y-3">
				<p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
					<StateBadge state={state} />
					{state === "waiting" && (
						<span>
							<TimeLeft until={createdAt + WAITING_TIME} /> left
						</span>
					)}
				</p>
				<h2 className="text-xl font-semibold tracking-tight md:text-2xl">
					<Exact>{plan?.summary ?? shown.summary}</Exact>
				</h2>
				<dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-1.5 text-sm">
					<dt className="text-muted-foreground">Server</dt>
					<dd className="flex min-w-0 flex-wrap items-center gap-x-3">
						<Exact className="font-medium">{serverName}</Exact>
						<Presence serverId={shown.serverId} />
					</dd>
					<dt className="text-muted-foreground">Asked by</dt>
					<dd>
						<Exact className="font-medium">{askedBy}</Exact>
						<span className="block text-muted-foreground">{when.format(createdAt)}</span>
					</dd>
					{plan && (
						<>
							<dt className="text-muted-foreground">
								{state === "waiting" ? "Why it waits" : "Rule"}
							</dt>
							<dd>
								<Exact>{plan.decision.reason}</Exact>{" "}
								<Link className="underline underline-offset-4" to={`/w/${workspace.id}/rules`}>
									See the rules
								</Link>
							</dd>
						</>
					)}
					{shown.undoes && (
						<>
							<dt className="text-muted-foreground">Undoes</dt>
							<dd>
								<Link
									className="underline underline-offset-4"
									to={operationPath(workspace.id, shown.undoes)}
								>
									The change it takes back
								</Link>
							</dd>
						</>
					)}
				</dl>
			</header>
			<Outcome record={shown} />
			{replaced && (
				<Alert>
					<AlertTitle>This changed since you opened it</AlertTitle>
					<AlertDescription>
						<p>You are looking at the earlier version, which can't be approved any more.</p>
						<Button variant="outline" onClick={() => setRead(latest)}>
							Show the new version
						</Button>
					</AlertDescription>
				</Alert>
			)}
			<WhatHappens key={shown.planHash} record={shown} replaced={replaced} />
		</article>
	);
}

function Presence({ serverId }: { serverId: string }) {
	const online = useOnline();
	return online ? <ServerDot online={online.includes(serverId)} /> : null;
}

/** The service deletes what a change contains after this long. */
const PREVIEW_TIME = 24 * 60 * 60 * 1000;

function WhatHappens({ record, replaced }: { record: OperationRecord; replaced: boolean }) {
	const { plan, state, operation } = record;
	const [folded, setFolded] = useState(true);
	const title = useId();
	// Refused before it was planned, there never was more to show.
	const isErased =
		KINDS[operation.kind].changes &&
		state !== "sent" &&
		Date.now() - record.createdAt > PREVIEW_TIME;
	if (!plan) {
		return (
			<section aria-labelledby={title} className="space-y-3">
				<h3 id={title} className="font-semibold">
					What was asked
				</h3>
				<Asked operation={operation} />
				{isErased && (
					<p className="text-sm text-muted-foreground">
						The content isn't here. It is deleted after 24 hours, and stays on the server only.
					</p>
				)}
			</section>
		);
	}
	const isLook = plan.preview.type === "look";
	return (
		<>
			{(state === "waiting" || state === "approved") && !isLook && <Risk plan={plan} />}
			<section aria-labelledby={title} className="space-y-3">
				<h3 id={title} className="font-semibold">
					{isLook ? "What was asked" : state === "done" ? "What changed" : "What would change"}
				</h3>
				<PlanView plan={plan} onFolded={setFolded} />
			</section>
			{state === "waiting" && !replaced && <Decision record={record} folded={folded} />}
		</>
	);
}

/** Long enough that the second tap of a double tap on the list can't land on Approve. */
const SETTLE = 700;

function Decision({ record, folded }: { record: OperationRecord; folded: boolean }) {
	const workspace = useWorkspace();
	const { me } = useMe();
	const base = `/workspaces/${workspace.id}/gate`;
	const plan = record.plan as NonNullable<OperationRecord["plan"]>;
	const gate = useWayToApprove(record);
	const [confirmed, setConfirmed] = useState(false);
	const [settled, setSettled] = useState(false);
	const [expired, setExpired] = useState(false);
	const box = useId();
	useEffect(() => {
		const timer = setTimeout(() => setSettled(true), SETTLE);
		return () => clearTimeout(timer);
	}, []);
	const decide = useAction(async (approve: boolean) => {
		const path = `${base}/operations/${encodeURIComponent(record.id)}`;
		const { operation } = approve
			? await api<{ operation: OperationRecord }>("POST", `${path}/approve`, {
					approval: await signApproval(workspace.id, me?.user.id ?? "", record),
				})
			: await api<{ operation: OperationRecord }>("POST", `${path}/deny`);
		showChange(workspace.id, operation);
		// How it goes on stands above the plan, and can be many rows up from here.
		window.scrollTo(0, 0);
	});
	const isPartial = folded || gapsIn(plan).length > 0;
	const isUnseen = hasUnseen([plan.preview, plan.operation, plan.summary]);
	const doubts = [
		isPartial && "I haven't seen all of what will change",
		isUnseen && "it contains characters that can't be seen",
	].filter(Boolean);
	return (
		<section aria-label="Your decision" className="space-y-4 border-t pt-5">
			{expired ? (
				<p className="text-sm">
					<strong className="font-semibold">Too late to approve.</strong> Nothing was changed. The
					agent can ask again.
				</p>
			) : (
				gate.block
			)}
			{gate.open && !expired && doubts.length > 0 && (
				<div className="flex items-start gap-3 rounded-md border border-foreground/30 p-3">
					<Checkbox
						id={box}
						className="mt-0.5"
						checked={confirmed}
						onCheckedChange={(checked) => setConfirmed(checked === true)}
					/>
					<Label htmlFor={box} className="block text-sm leading-snug font-normal">
						I know that {doubts.join(", and that ")}. Let me approve it anyway.
						{folded && (
							<span className="mt-1 block text-muted-foreground">
								Or show the rest above, with the button at its end.
							</span>
						)}
					</Label>
				</div>
			)}
			<ErrorNote>{decide.error}</ErrorNote>
			<div className="flex flex-col gap-3 md:flex-row">
				{gate.open && !expired && (
					<Button
						className="h-12 text-base md:h-10 md:min-w-40 md:text-sm"
						disabled={!settled || decide.busy || (doubts.length > 0 && !confirmed)}
						onClick={() => decide.run(true)}
					>
						Approve
					</Button>
				)}
				<Button
					variant="outline"
					className="h-12 text-base md:h-10 md:min-w-40 md:text-sm"
					disabled={!settled || decide.busy}
					onClick={() => decide.run(false)}
				>
					Deny
				</Button>
			</div>
			<span className="sr-only">
				<TimeLeft until={record.createdAt + WAITING_TIME} onEnd={() => setExpired(true)} />
			</span>
		</section>
	);
}

/** It is pasted into a root shell, so an id with anything but plain characters never gets there. */
const approveCommand = (id: string) =>
	`sudo airlock approve ${/^\w[\w-]*$/.test(id) ? id : "INVALID"}`;

/** Whether this person can approve this here and now, and if not, what is missing. */
function useWayToApprove({ id, serverId, serverName, plan }: OperationRecord): {
	open: boolean;
	block: ReactNode;
} {
	const workspace = useWorkspace();
	const { me } = useMe();
	const userId = me?.user.id ?? "";
	const base = `/workspaces/${workspace.id}/gate`;
	const servers = useApi<{ servers: Server[] }>(`${base}/servers`);
	const devices = useApi<{ devices: Device[] }>(`${base}/devices`);
	const online = useOnline();
	const [own, setOwn] = useState<ThisDevice | null>();
	const [trouble, setTrouble] = useState<string>();
	const pairing = `/w/${workspace.id}/settings/devices?approval=${encodeURIComponent(id)}`;

	const server = servers.data?.servers.find((one) => one.id === serverId);
	const isOnline = online ? online.includes(serverId) : server?.online;
	const device = devices.data?.devices.find((one) => one.key === own?.key && one.mine);
	const isTrusted = own && server?.about?.devices.includes(own.key);
	const critical = plan?.decision.critical;
	const loading = !servers.data || !devices.data || own === undefined;
	const open =
		!critical && !loading && !!device && !!isTrusted && !!isOnline && !server?.about?.paused;

	const again = useRef(() => {});
	again.current = () => {
		servers.reload();
		devices.reload();
	};
	useEffect(() => {
		thisDevice(workspace.id, userId).then(setOwn, (error: Error) => setTrouble(error.message));
	}, [workspace.id, userId]);
	// Whoever is told what to do on the server shouldn't have to load the page again afterwards.
	useEffect(() => {
		if (open || critical) return;
		const timer = setInterval(() => {
			if (document.visibilityState === "visible") again.current();
		}, 5000);
		return () => clearInterval(timer);
	}, [open, critical]);

	const no = (title: string, children: ReactNode) => ({
		open: false,
		block: (
			<div className="space-y-3 rounded-md border p-4 text-sm">
				<h3 className="font-semibold">{title}</h3>
				{children}
			</div>
		),
	});
	if (critical) {
		return no(
			"Approve this on the server itself",
			<>
				<p>
					A rule marks this as critical, so a phone or browser isn't enough. Sign in to{" "}
					<Exact className="font-medium">{serverName}</Exact> and run this. It shows the change
					again and asks you there.
				</p>
				<CommandBlock label="On the server" command={approveCommand(id)} />
			</>,
		);
	}
	const failed = trouble ?? servers.error?.message ?? devices.error?.message;
	if (failed) return { open: false, block: <ErrorNote>{failed}</ErrorNote> };
	if (loading) return { open: false, block: <Loading /> };
	if (!server) return no("This server was removed", <p>So this can't run any more.</p>);
	if (!device) {
		return no(
			"This browser can't approve yet",
			<>
				<p>
					Approving takes a key that only this browser holds. Pair it once, and accept it on your
					server.
				</p>
				<Button asChild variant="outline">
					<Link to={pairing}>Pair this browser</Link>
				</Button>
			</>,
		);
	}
	if (!isOnline) {
		return no(
			"The server is offline",
			<p>
				It has to be connected to run this. You can approve as soon as it is back. If it stays away,
				look on the server with <code className="font-mono">airlock status</code>.
			</p>,
		);
	}
	if (server.about?.paused) {
		return no(
			"The server is paused",
			<>
				<p>Someone paused it on the server, so nothing runs. To go on, run this there.</p>
				<CommandBlock label="On the server" command="sudo airlock resume" />
			</>,
		);
	}
	if (!isTrusted) {
		return no(
			"The server doesn't trust this browser yet",
			<>
				<p>
					Only someone on <Exact className="font-medium">{serverName}</Exact> can change that. Run
					this there, and this page goes on by itself.
				</p>
				<CommandBlock label="On the server" command={acceptCommand(device)} />
				<p>
					It asks whether this browser shows the same key: <Fingerprint value={device.key} />
				</p>
			</>,
		);
	}
	return { open, block: null };
}

/** How it ended, or how far it is. */
function Outcome({ record }: { record: OperationRecord }) {
	const { state, answer, decidedBy, undoneBy, serverName } = record;
	const workspace = useWorkspace();
	const by = decidedBy && (
		<>
			{" "}
			by <Exact>{decidedBy}</Exact>
		</>
	);
	const text: Partial<Record<typeof state, ReactNode>> = {
		sent: (
			<>
				<strong>Sent to the server.</strong> <Exact>{serverName}</Exact> is working out what would
				change. Nothing has happened yet.
			</>
		),
		approved: (
			<>
				<strong>Approved{by}.</strong> The server checks everything again, saves a restore point if
				it can be undone, and runs it.
			</>
		),
		done: (
			<>
				<strong>Done.</strong>{" "}
				{decidedBy ? <>Approved{by}.</> : "A rule let it run without asking."}
			</>
		),
		denied: (
			<>
				<strong>Denied{by}.</strong> Nothing was changed.
			</>
		),
		expired: (
			<>
				<strong>Expired.</strong> Nobody decided in time, so nothing was changed. The agent can ask
				again.
			</>
		),
		refused: (
			<>
				<strong>Refused by the rules.</strong> Nothing was changed.
			</>
		),
		failed: (
			<>
				<strong>It didn't work.</strong>
			</>
		),
	};
	const reason =
		answer?.state === "refused"
			? answer.decision.reason
			: answer?.state === "failed"
				? answer.message
				: null;
	return (
		<div role="status" className="empty:hidden">
			{text[state] && (
				<div className="space-y-3 rounded-md border p-4 text-sm">
					<p>{text[state]}</p>
					{reason && (
						<p className="whitespace-pre-wrap">
							<Exact keep={"\n"}>{reason}</Exact>
						</p>
					)}
					{undoneBy ? (
						<p>
							<Link
								className="underline underline-offset-4"
								to={operationPath(workspace.id, undoneBy)}
							>
								It was undone
							</Link>
						</p>
					) : (
						<UndoButton operation={record} className="h-10" />
					)}
				</div>
			)}
		</div>
	);
}
