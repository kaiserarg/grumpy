import { Copy, DotsThree } from "@phosphor-icons/react";
import { useState } from "react";
import type { App } from "../../../shared/apps.ts";
import type { Mode } from "../../../shared/llm.ts";
import type { Span } from "../../../shared/quota.ts";
import { api, queries, read, useLive } from "../../lib/data.ts";
import { ago, money } from "../../lib/words.ts";
import {
	Button,
	Dialog,
	Empty,
	Field,
	IconButton,
	Menu,
	Problem,
	Section,
	Select,
	Switch,
	say,
} from "../../ui/index.tsx";
import { tools } from "./connect.ts";
import "./apps.css";

const modes: { id: Mode | "hub"; label: string; note?: string }[] = [
	{ id: "hub", label: "Same as the hub" },
	{ id: "auto", label: "Auto" },
	{ id: "best", label: "Best" },
	{ id: "thrifty", label: "Thrifty" },
	{ id: "local", label: "Local only" },
	{ id: "off", label: "Off" },
];
const spans: { id: Span; label: string }[] = [
	{ id: "day", label: "a day" },
	{ id: "week", label: "a week" },
	{ id: "month", label: "a month" },
	{ id: "5h", label: "every 5 hours" },
	{ id: "minute", label: "a minute" },
];
const each = (span: Span) => spans.find((one) => one.id === span)!.label;

type Made = { name: string; key: string };
type Open = { is: "edit"; app: App | null } | { is: "remove" | "renew"; app: App } | null;

export default function Apps() {
	const { data, error, refetch } = useLive(["apps"], ["apps", "quotas", "usage"], () =>
		read(api.apps.$get()),
	);
	const [open, setOpen] = useState<Open>(null);
	const [made, setMade] = useState<Made | null>(null);
	const [shown, setShown] = useState(false);
	const close = () => setOpen(null);
	const show = (next: Made) => {
		setMade(next);
		setOpen(null);
		setShown(true);
	};
	const add = (
		<Button look={data?.length ? undefined : "main"} onPress={() => setOpen({ is: "edit", app: null })}>
			Add app
		</Button>
	);
	return (
		<>
			<Section title="Other apps" tools={data?.length ? add : undefined}>
				<p className="apps-about">
					Any program that can talk to OpenAI or Anthropic can use the hub instead. Its requests are routed,
					counted and limited like your own.
				</p>
				{error ? (
					<Problem error={error} retry={() => void refetch()} />
				) : !data ? (
					<p className="quiet">Loading</p>
				) : data.length ? (
					<Table apps={data} open={setOpen} />
				) : (
					<Empty action={add}>
						Nothing else uses the hub yet. Each app gets a key of its own, with its own mode and limit.
					</Empty>
				)}
			</Section>
			<Connect made={made} />
			{open?.is === "edit" && <Edit app={open.app} onClose={close} onMade={show} />}
			{open?.is === "renew" && (
				<Sure
					title={`New key for ${open.app.name}`}
					action="Make a new key"
					onClose={close}
					work={async () => {
						const { key } = await read(api.apps[":id"].key.$post({ param: { id: open.app.id } }));
						show({ name: open.app.name, key });
					}}
				>
					The old key stops working at once. Put the new one into {open.app.name}, or it can’t reach the hub.
				</Sure>
			)}
			{open?.is === "remove" && (
				<Sure
					title={`Remove ${open.app.name}`}
					action="Remove"
					danger
					onClose={close}
					work={async () => {
						await read(api.apps[":id"].$delete({ param: { id: open.app.id } }));
						if (made?.name === open.app.name) setMade(null);
						close();
						say(`${open.app.name} is removed.`);
					}}
				>
					Its key stops working at once. What it used stays on the Usage page.
				</Sure>
			)}
			<Dialog
				open={shown}
				onClose={() => setShown(false)}
				title={`Key for ${made?.name ?? ""}`}
				actions={
					<Button look="main" onPress={() => setShown(false)}>
						Done
					</Button>
				}
			>
				<Code code={made?.key ?? ""} label="the key" />
				<p>
					This is the only time it is shown. Until you leave this page, it is also filled in under “Connect an
					app”.
				</p>
			</Dialog>
		</>
	);
}

function Table({ apps, open }: { apps: App[]; open: (open: Open) => void }) {
	return (
		<table className="table apps-table">
			<thead>
				<tr>
					<th>App</th>
					<th>Key ends in</th>
					<th>Mode</th>
					<th>Limit</th>
					<th>Last used</th>
					<th>
						<span className="sr">Change</span>
					</th>
				</tr>
			</thead>
			<tbody>
				{apps.map((app) => (
					<tr key={app.id}>
						<td className="apps-name">
							<strong>{app.name}</strong>
						</td>
						<td data-label="Key ends in">{app.hint ? <code>{app.hint}</code> : "needs a new key"}</td>
						<td data-label="Mode">
							{app.private ? "This machine only" : modes.find((one) => one.id === (app.mode ?? "hub"))!.label}
						</td>
						<td data-label="Limit">
							{app.limit
								? `${money(app.limit.used)} of ${money(app.limit.amount)} ${each(app.limit.span)}`
								: "None"}
						</td>
						<td data-label="Last used">{app.usedAt ? ago(app.usedAt) : "Never"}</td>
						<td className="apps-menu">
							<Menu
								button={
									<IconButton label={`Change ${app.name}`}>
										<DotsThree size={18} weight="bold" />
									</IconButton>
								}
								items={[
									{ id: "edit", label: "Change", onAction: () => open({ is: "edit", app }) },
									{ id: "renew", label: "Make a new key", onAction: () => open({ is: "renew", app }) },
									{ id: "remove", label: "Remove", onAction: () => open({ is: "remove", app }) },
								]}
							/>
						</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

/** Runs something once at a time, and keeps what went wrong. */
function useWork() {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>(null);
	const run = async (work: () => Promise<unknown>) => {
		setBusy(true);
		setError(null);
		try {
			await work();
			void queries.invalidateQueries({ queryKey: ["apps"] });
		} catch (problem) {
			setError(problem);
		}
		setBusy(false);
	};
	return { busy, error, run };
}

function Sure(props: {
	title: string;
	action: string;
	danger?: boolean;
	onClose: () => void;
	work: () => Promise<void>;
	children: React.ReactNode;
}) {
	const { busy, error, run } = useWork();
	return (
		<Dialog
			open
			onClose={props.onClose}
			title={props.title}
			actions={
				<>
					<Button onPress={props.onClose}>Cancel</Button>
					<Button look={props.danger ? "danger" : "main"} isDisabled={busy} onPress={() => run(props.work)}>
						{props.action}
					</Button>
				</>
			}
		>
			<p>{props.children}</p>
			{error !== null && <Problem error={error} />}
		</Dialog>
	);
}

function Edit({
	app,
	onClose,
	onMade,
}: {
	app: App | null;
	onClose: () => void;
	onMade: (made: Made) => void;
}) {
	const [name, setName] = useState(app?.name ?? "");
	const [mode, setMode] = useState<Mode | "hub">(app?.mode ?? "hub");
	const [here, setHere] = useState(app?.private ?? false);
	const [projects, setProjects] = useState(app?.projects ?? false);
	const [amount, setAmount] = useState(app?.limit ? String(app.limit.amount) : "");
	const [span, setSpan] = useState<Span>(app?.limit?.span ?? "day");
	const { busy, error, run } = useWork();
	const dollars = Number(amount.trim().replace(/^\$/, ""));
	const wrong = !!amount.trim() && !(dollars > 0);
	const save = () =>
		run(async () => {
			const json = {
				name,
				mode: mode === "hub" ? null : mode,
				private: here,
				projects,
				limit: amount.trim() ? { amount: dollars, span } : null,
			};
			if (app) {
				await read(api.apps[":id"].$patch({ param: { id: app.id }, json }));
				onClose();
				say(`${name.trim()} is changed.`);
			} else {
				const { key } = await read(api.apps.$post({ json }));
				onMade({ name: name.trim(), key });
			}
		});
	const ready = !!name.trim() && !wrong && !busy;
	return (
		<Dialog
			open
			onClose={onClose}
			title={app ? `Change ${app.name}` : "Add app"}
			actions={
				<>
					<Button onPress={onClose}>Cancel</Button>
					<Button look="main" type="submit" form="apps-form" isDisabled={!ready}>
						{app ? "Save" : "Make its key"}
					</Button>
				</>
			}
		>
			<form
				id="apps-form"
				className="apps-form"
				onSubmit={(event) => {
					event.preventDefault();
					if (ready) void save();
				}}
			>
				<Field
					label="Name"
					value={name}
					onChange={setName}
					placeholder="Claude Code"
					autoFocus
					maxLength={60}
				/>
				<Select label="Mode" options={modes} value={mode} onChange={setMode} />
				<div className="apps-limit">
					<Field
						label="Limit in dollars"
						value={amount}
						onChange={setAmount}
						placeholder="None"
						inputMode="decimal"
						isInvalid={wrong}
					/>
					<Select label="Per" options={spans} value={span} onChange={setSpan} />
				</div>
				{wrong && <p className="apps-wrong">The limit has to be a number above zero, or empty.</p>}
				<Switch on={here} onChange={setHere}>
					Only models on this machine
				</Switch>
				<p className="quiet">
					With that on, nothing this app sends leaves the machine, whichever model it asks for.
				</p>
				<Switch on={projects} onChange={setProjects}>
					The board and project memory
				</Switch>
				<p className="quiet">
					With that on, it can read all tasks and what agents learned, add ideas to the board, and add to or
					correct the memory. It can’t start, approve or land anything.
				</p>
			</form>
			{error !== null && <Problem error={error} />}
		</Dialog>
	);
}

function Connect({ made }: { made: Made | null }) {
	const [id, setId] = useState(tools[0]!.id);
	const tool = tools.find((one) => one.id === id)!;
	const steps = tool.steps(window.location.origin, made?.key ?? "YOUR_KEY");
	return (
		<Section title="Connect an app">
			<div className="apps-connect">
				<Select
					label="App"
					options={tools.map(({ id, label }) => ({ id, label }))}
					value={id}
					onChange={setId}
				/>
				<p className="quiet">
					{made
						? `The key for ${made.name} is filled in.`
						: "Put the app’s key where it says YOUR_KEY. A key you make now is filled in for you."}
				</p>
			</div>
			<ol className="apps-steps">
				{steps.map((step) => (
					<li key={step.say}>
						<p>{step.say}</p>
						<Code code={step.code} label={step.say} />
					</li>
				))}
			</ol>
			{tool.note && <p className="apps-about quiet">{tool.note}</p>}
			<p className="apps-about quiet">
				Instead of “auto”, a model can be “auto:best”, “auto:thrifty” or “auto:local”, or the name of any
				model on the Models page.
			</p>
		</Section>
	);
}

function Code({ code, label }: { code: string; label: string }) {
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(code);
			say("Copied.");
		} catch {
			say("The browser didn’t allow copying. Select the text instead.");
		}
	};
	return (
		<div className="apps-code">
			{/* Reached by keyboard, because it scrolls. */}
			{/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to take the focus */}
			<pre tabIndex={0}>{code}</pre>
			<IconButton label={`Copy: ${label}`} onPress={copy}>
				<Copy size={18} />
			</IconButton>
		</div>
	);
}
