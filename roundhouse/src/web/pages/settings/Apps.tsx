import { cn } from "cn";
import { CopyIcon, EllipsisIcon } from "lucide-react";
import { useState } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { App } from "../../../shared/apps.ts";
import type { Mode } from "../../../shared/llm.ts";
import type { Span } from "../../../shared/quota.ts";
import { api, queries, read, useLive } from "../../lib/data.ts";
import { ago, money } from "../../lib/words.ts";
import { modeOptions } from "../../Mode.tsx";
import {
	Button,
	Dialog,
	Empty,
	Field,
	IconButton,
	Lamp,
	Loading,
	Menu,
	Problem,
	Section,
	Select,
	say,
} from "../../ui/index.tsx";
import { tools } from "./connect.ts";
import { Rows, SwitchRow } from "./Row.tsx";

const modes: { id: Mode | "hub"; label: string; note?: string }[] = [
	{ id: "hub", label: "Same as the hub" },
	...modeOptions,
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
		<div className="grid grid-cols-[minmax(0,1fr)] gap-9">
			<Section title="Other apps" tools={data?.length ? add : undefined}>
				<p className="-mt-2 max-w-prose text-pretty text-muted-foreground">
					Any program that can talk to OpenAI or Anthropic can use the hub instead. Its requests are routed,
					counted and limited like your own.
				</p>
				{error ? (
					<Problem error={error} retry={() => void refetch()} />
				) : !data ? (
					<Loading />
				) : data.length ? (
					<List apps={data} open={setOpen} />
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
				<Code code={made?.key ?? ""} label="the key" wrap />
				<p>
					This is the only time it is shown. Until you leave this page, it is also filled in under “Connect an
					app”.
				</p>
			</Dialog>
		</div>
	);
}

function List({ apps, open }: { apps: App[]; open: (open: Open) => void }) {
	return (
		<Table stacks>
			<TableHeader>
				<TableRow>
					<TableHead>App</TableHead>
					<TableHead>Key ends in</TableHead>
					<TableHead>Mode</TableHead>
					<TableHead>Limit</TableHead>
					<TableHead>Last used</TableHead>
					<TableHead>
						<span className="sr-only">Change</span>
					</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{apps.map((app) => (
					<TableRow key={app.id} className="relative">
						<TableCell className="wrap-anywhere font-medium max-md:pr-12!">{app.name}</TableCell>
						<TableCell data-name="Key ends in">
							{app.hint ? <code>{app.hint}</code> : <Lamp state="look">Needs a new key</Lamp>}
						</TableCell>
						<TableCell data-name="Mode">
							{app.private ? "This machine only" : modes.find((one) => one.id === (app.mode ?? "hub"))!.label}
						</TableCell>
						<TableCell data-name="Limit">
							{app.limit
								? `${money(app.limit.used)} of ${money(app.limit.amount)} ${each(app.limit.span)}`
								: "None"}
						</TableCell>
						<TableCell data-name="Last used">{app.usedAt ? ago(app.usedAt) : "Never"}</TableCell>
						<TableCell className="text-right align-middle max-md:absolute max-md:top-2 max-md:right-0 md:py-1.5">
							<Menu
								button={
									<IconButton small label={`Change ${app.name}`}>
										<EllipsisIcon />
									</IconButton>
								}
								items={[
									{ id: "edit", label: "Change", onAction: () => open({ is: "edit", app }) },
									{ id: "renew", label: "Make a new key", onAction: () => open({ is: "renew", app }) },
									{
										id: "remove",
										label: "Remove",
										danger: true,
										onAction: () => open({ is: "remove", app }),
									},
								]}
							/>
						</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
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
				className="grid gap-4"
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
				<div className="grid grid-cols-2 items-start gap-3">
					<Field
						label="Limit in dollars"
						value={amount}
						onChange={setAmount}
						placeholder="None"
						inputMode="decimal"
						wrong={wrong ? "The limit has to be a number above zero, or empty." : undefined}
					/>
					<Select label="Per" options={spans} value={span} onChange={setSpan} />
				</div>
				<Rows className="border-t [&>:first-child]:pt-4 [&>:last-child]:pb-0">
					<SwitchRow
						name="Only models on this machine"
						about="Nothing this app sends leaves the machine, whichever model it asks for."
						on={here}
						onChange={setHere}
					/>
					<SwitchRow
						name="The board and project memory"
						about="It can read all tasks and what agents learned, add ideas to the board, and add to or correct the memory. It can’t start, approve or land anything."
						on={projects}
						onChange={setProjects}
					/>
				</Rows>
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
		<Section
			title="Connect an app"
			tools={
				<Select
					label="Program"
					hideLabel
					className="w-60 max-sm:w-full"
					options={tools.map(({ id, label }) => ({ id, label }))}
					value={id}
					onChange={setId}
				/>
			}
		>
			<ol aria-label="Steps" className="grid grid-cols-[minmax(0,1fr)] gap-5">
				<Step number={1}>
					{made ? (
						<>The key for {made.name} is filled in below, until you leave this page.</>
					) : (
						"Add an app above. Its key is then filled in below. A key you have already goes where it says YOUR_KEY."
					)}
				</Step>
				{steps.map((step, index) => (
					<Step key={step.say} number={index + 2}>
						{step.say}
						<Code code={step.code} label={step.say} />
					</Step>
				))}
			</ol>
			<div className="grid max-w-prose gap-1.5 text-pretty text-muted-foreground text-xs/relaxed">
				{tool.note && <p>{tool.note}</p>}
				<p>
					Instead of “auto”, a model can be “auto:best”, “auto:thrifty” or “auto:local”, or the name of any
					model on the Models page.
				</p>
			</div>
		</Section>
	);
}

const Step = ({ number, children }: { number: number; children: React.ReactNode }) => (
	<li className="grid grid-cols-[1.25rem_minmax(0,1fr)]">
		<span aria-hidden className="text-muted-foreground">
			{number}
		</span>
		<div className="grid grid-cols-[minmax(0,1fr)] gap-2 wrap-anywhere">{children}</div>
	</li>
);

function Code({ code, label, wrap }: { code: string; label: string; wrap?: boolean }) {
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(code);
			say("Copied.");
		} catch {
			say("The browser didn’t allow copying. Select the text instead.");
		}
	};
	return (
		<div className="flex items-start rounded-lg border bg-muted/50">
			{/* Reached by keyboard, because it scrolls. */}
			<pre
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to take the focus
				tabIndex={0}
				className={cn(
					"min-w-0 flex-1 overflow-x-auto rounded-lg px-3 py-2.5 font-mono text-[13px]/relaxed outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
					wrap && "wrap-anywhere whitespace-pre-wrap",
				)}
			>
				{code}
			</pre>
			<IconButton small label={`Copy: ${label}`} onPress={copy} className="m-1.5 pointer-coarse:m-0.5">
				<CopyIcon />
			</IconButton>
		</div>
	);
}
