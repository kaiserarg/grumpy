import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";
import { encode } from "uqr";
import { ErrorNote, Loading, TextField } from "@/components/app";
import { Confirm } from "@/components/Confirm";
import { Alerts } from "@/components/gate/Alerts";
import { CommandBlock } from "@/components/gate/ui/CommandBlock";
import { Fingerprint } from "@/components/gate/ui/Fingerprint";
import { SettingsPage, SettingsSection } from "@/components/SettingsLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { forgetDevice, forgetful, pairDevice, type ThisDevice, thisDevice } from "@/lib/device";
import { fields, useAction, useApi } from "@/lib/hooks";
import { useMe, useWorkspace } from "@/lib/me";
import { operationPath } from "@/lib/operations";
import type { Device, Server } from "../../../gate/records";
import { acceptCommand, removeCommand } from "../../../shared/devices";

/** The key in this browser: undefined while it is looked up, null when there is none. */
function useThisDevice(workspaceId: string, userId: string) {
	const [here, setHere] = useState<ThisDevice | null>();
	const [error, setError] = useState<string>();
	const reload = useCallback(
		() =>
			thisDevice(workspaceId, userId).then(setHere, (problem: Error) => setError(problem.message)),
		[workspaceId, userId],
	);
	useEffect(() => {
		reload();
	}, [reload]);
	return { here, error, reload };
}

/** Where people pair the phones and browsers that approve, and see which servers trust them. */
export function Devices() {
	const workspace = useWorkspace();
	const userId = useMe().me?.user.id ?? "";
	const path = `/workspaces/${workspace.id}/gate/devices`;
	const list = useApi<{ devices: Device[] }>(path);
	const servers = useApi<{ servers: Server[] }>(`/workspaces/${workspace.id}/gate/servers`);
	const browser = useThisDevice(workspace.id, userId);
	const [removing, setRemoving] = useState<Device>();
	/** What someone was about to approve when they were sent here to pair. */
	const waiting = useSearchParams()[0].get("approval");

	const devices = list.data?.devices;
	const enrolled = servers.data?.servers.filter((server) => server.about);
	const paired = devices?.find((device) => device.mine && device.key === browser.here?.key);
	const error = browser.error ?? list.error?.message;
	const reload = () => Promise.all([list.reload(), browser.reload()]);

	const isMissing = devices?.some((device) =>
		enrolled?.some((server) => !server.about?.devices.includes(device.key)),
	);
	const { reload: reloadServers, error: serversError } = servers;
	// Whoever runs the command on the server sees here that it worked.
	useEffect(() => {
		if (!isMissing && !serversError) return;
		const timer = setInterval(() => {
			if (document.visibilityState === "visible") reloadServers();
		}, 5000);
		return () => clearInterval(timer);
	}, [isMissing, serversError, reloadServers]);

	const remove = async (device: Device) => {
		await api("DELETE", `${path}/${device.id}`);
		if (device.id === paired?.id) await forgetDevice(workspace.id, userId);
		await reload();
		toast.success("Device removed");
	};

	return (
		<SettingsPage
			title="Approval devices"
			description="A change that waits for a person needs a signature from a device that the server trusts. The key for it is made on the device and can't be copied off it."
		>
			<SettingsSection
				title="This browser"
				description="Pair it to approve from here. One pairing is for you, in this workspace."
			>
				<ErrorNote>{error}</ErrorNote>
				{!error && (!devices || browser.here === undefined) && <Loading />}
				{devices &&
					browser.here !== undefined &&
					(paired ? (
						<>
							<p>
								Paired as <span className="font-medium wrap-anywhere">{paired.name}</span>.
							</p>
							<KeepNote />
							{waiting && (
								<Button asChild variant="outline">
									<Link to={operationPath(workspace.id, waiting)}>Back to the approval</Link>
								</Button>
							)}
						</>
					) : (
						<PairForm
							onPair={async (name) => {
								await pairDevice(workspace.id, userId, (publicKey) =>
									api("POST", path, { name, publicKey }),
								);
								await reload();
								toast.success("Paired. Now let your servers trust it");
							}}
						/>
					))}
			</SettingsSection>

			<Alerts workspaceId={workspace.id} />

			<PhoneSection />

			<SettingsSection
				title="Paired devices"
				description="Pairing alone isn't enough. Whoever runs a server decides there which devices it trusts."
			>
				{servers.error && <ErrorNote>{servers.error.message}</ErrorNote>}
				{!devices && !list.error && <Loading />}
				{devices?.length === 0 && (
					<p className="text-muted-foreground">
						No devices yet. Until one is paired and trusted, changes that wait can only be approved
						on the server itself.
					</p>
				)}
				{devices && devices.length > 0 && (
					<ul aria-label="Paired devices" className="divide-y border-y">
						{devices.map((device) => (
							<DeviceRow
								key={device.id}
								// The browser knows its own key best.
								device={device.id === paired?.id ? { ...device, ...browser.here } : device}
								isHere={device.id === paired?.id}
								servers={enrolled}
								onRemove={
									device.mine || workspace.role !== "member" ? () => setRemoving(device) : undefined
								}
							/>
						))}
					</ul>
				)}
			</SettingsSection>

			{devices && enrolled && <Strangers devices={devices} servers={enrolled} />}

			{removing && (
				<Confirm
					title={`Remove ${removing.name}?`}
					description={<RemoveNote device={removing} servers={enrolled ?? []} />}
					action="Remove"
					onConfirm={() => remove(removing)}
					onClose={() => setRemoving(undefined)}
				/>
			)}
		</SettingsPage>
	);
}

function PairForm({ onPair }: { onPair: (name: string) => Promise<void> }) {
	const { run, busy, error } = useAction(onPair);
	return (
		<form onSubmit={(e) => run(fields(e).name ?? "")} className="max-w-sm space-y-4">
			<p>Not paired yet.</p>
			<KeepNote />
			<TextField label="Name" name="name" defaultValue={guessName()} maxLength={80} required />
			<ErrorNote>{error}</ErrorNote>
			<Button type="submit" disabled={busy}>
				Pair this browser
			</Button>
		</form>
	);
}

const KEEP = {
	iphone: "tap Share, then Add to Home Screen. Open it from there, and pair it there",
	mac: "choose Add to Dock in Safari's File menu. Open it from there, and pair it there",
};

/** Better known now than when something urgent waits and the key is gone. */
function KeepNote() {
	const [kind] = useState(forgetful);
	if (!kind) return null;
	return (
		<p className="text-muted-foreground">
			Safari deletes the key when you don't use this site for seven days. To keep it, {KEEP[kind]}.
		</p>
	);
}

function guessName() {
	const agent = navigator.userAgent;
	const known = [
		["iPhone", "iPhone"],
		["iPad", "iPad"],
		["Android", "Android phone"],
		["Mac", "Mac"],
		["Windows", "Windows computer"],
		["Linux", "Linux computer"],
	] as const;
	return known.find(([word]) => agent.includes(word))?.[1] ?? "My browser";
}

/** Not on a phone, which is already where the code would lead. */
function PhoneSection() {
	const link = `${location.origin}${location.pathname}`;
	return (
		<div className="max-md:hidden">
			<SettingsSection
				title="Pair a phone"
				description="The code is only a link to this page. It holds no secret, and opening it approves nothing."
			>
				<ol className="list-decimal space-y-1 pl-4">
					<li>Scan this with your phone's camera and sign in.</li>
					<li>On the phone, press Pair this browser.</li>
					<li>Come back here for the command that makes a server trust it.</li>
				</ol>
				<QrCode text={link} />
			</SettingsSection>
		</div>
	);
}

/** Black on white in the dark theme too, because many phones can't read it the other way round. */
function QrCode({ text }: { text: string }) {
	const { size, path } = useMemo(() => {
		const { data, size } = encode(text, { border: 2 });
		const cells = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : "")));
		return { size, path: cells.join("") };
	}, [text]);
	return (
		<svg
			role="img"
			aria-label="QR code with the address of this page"
			viewBox={`0 0 ${size} ${size}`}
			shapeRendering="crispEdges"
			className="size-40 rounded-lg border bg-white"
		>
			<path d={path} fill="black" />
		</svg>
	);
}

function DeviceRow({
	device,
	isHere,
	servers,
	onRemove,
}: {
	device: Device;
	isHere: boolean;
	/** Those that have connected, or undefined while they aren't known. */
	servers?: Server[];
	onRemove?: () => void;
}) {
	const trusting = servers?.filter((server) => server.about?.devices.includes(device.key)) ?? [];
	const missing = servers?.filter((server) => !trusting.includes(server)) ?? [];
	return (
		<li className="space-y-3 py-4">
			<div className="flex items-start justify-between gap-3">
				<div className="min-w-0">
					<p className="flex flex-wrap items-center gap-2 font-medium">
						<span className="min-w-0 wrap-anywhere">{device.name}</span>
						{isHere && <Badge variant="secondary">This browser</Badge>}
					</p>
					<p className="wrap-anywhere text-muted-foreground">
						{device.mine ? "Yours" : device.person}
					</p>
				</div>
				{onRemove && (
					<Button variant="outline" size="sm" onClick={onRemove}>
						Remove<span className="sr-only"> {device.name}</span>
					</Button>
				)}
			</div>
			<div>
				<p className="text-muted-foreground">Fingerprint</p>
				<Fingerprint value={device.key} />
			</div>
			{servers?.length === 0 && (
				<p className="text-muted-foreground">No server has connected yet.</p>
			)}
			{trusting.length > 0 && <p className="wrap-anywhere">Trusted by {names(trusting)}.</p>}
			{missing.length > 0 && (
				<div className="space-y-2">
					<p className="wrap-anywhere">Not trusted yet by {names(missing)}. Run this there:</p>
					<CommandBlock command={acceptCommand(device)} label={`To trust ${device.name}`} />
					<p className="text-muted-foreground">
						It shows a fingerprint and asks. Say yes only if the device itself shows the same one on
						this page.
					</p>
				</div>
			)}
		</li>
	);
}

const names = (servers: Server[]) =>
	new Intl.ListFormat("en").format(servers.map(({ name }) => name));

function RemoveNote({ device, servers }: { device: Device; servers: Server[] }) {
	const trusting = servers.filter((server) => server.about?.devices.includes(device.key));
	if (!trusting.length) return "It can't approve anything here any more.";
	return `It can't approve anything here any more. ${names(trusting)} will still trust its key until you remove it there too. The command is on this page afterwards.`;
}

/** Keys that a server trusts and that belong to no device here, such as one that was removed. */
function Strangers({ devices, servers }: { devices: Device[]; servers: Server[] }) {
	const known = new Set(devices.map(({ key }) => key));
	const keys = new Set(
		servers.flatMap(({ about }) => about?.devices ?? []).filter((key) => !known.has(key)),
	);
	if (!keys.size) return null;
	return (
		<SettingsSection
			title="Trusted, but not paired here"
			description="Servers still trust these keys, though no paired device has them. Unless you know why, remove them."
		>
			<ul aria-label="Keys without a device" className="divide-y border-y">
				{[...keys].map((key) => (
					<li key={key} className="space-y-2 py-4">
						<Fingerprint value={key} />
						<p className="wrap-anywhere">
							Trusted by {names(servers.filter(({ about }) => about?.devices.includes(key)))}. To
							end that, run this there:
						</p>
						<CommandBlock command={removeCommand(key)} label="To stop trusting it" />
					</li>
				))}
			</ul>
		</SettingsSection>
	);
}
