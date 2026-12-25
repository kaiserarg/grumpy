import { setTimeout as wait } from "node:timers/promises";
import type { Plan } from "../../src/gate/messages.ts";
import { hashOf } from "../../src/gate/sign.ts";
import { dockerAt, type InspectedContainer, type ListedContainer } from "./docker.ts";
import { type Change, type Context, type Draft, Refusal } from "./executor.ts";
import type { Executors } from "./registry.ts";
import { hideInArguments, hideInPart } from "./secrets.ts";

const dockerOf = (context: Context) => dockerAt(context.settings.dockerSocket, context.signal);

/**
 * The container with exactly this name. Docker also accepts ids and the start of one, but rules name
 * containers, so an id would get around them.
 */
async function find(name: string, context: Context) {
	const found = await dockerOf(context).inspect(name);
	if (!found) throw new Refusal(`There is no container called ${name}`);
	const real = found.Name.replace(/^\//, "");
	if (real !== name) throw new Refusal(`Use the container's name, ${real}, and not its id`);
	return found;
}

type State = "running" | "stopped";
/** One that keeps crashing counts as running, because Docker keeps starting it. */
function stateOf(container: InspectedContainer): State | null {
	const { Running, Paused, Dead, Status } = container.State;
	if (Paused || Dead || Status === "removing") return null;
	return Running ? "running" : "stopped";
}

/** What a plan is bound to: this very container, not another one that got its name since. */
const hashIn = (container: InspectedContainer, state: State) =>
	hashOf({ id: container.Id, name: container.Name, image: container.Image, state });

type Action = "start" | "stop" | "restart";
const NEEDS: Record<Action, State> = { start: "stopped", stop: "running", restart: "running" };
const LEADS_TO: Record<Action, State> = { start: "running", stop: "stopped", restart: "running" };

function losesMemory({ HostConfig, Mounts }: InspectedContainer) {
	return (
		Object.keys(HostConfig?.Tmpfs ?? {}).length > 0 ||
		(Mounts ?? []).some((mount) => mount.Type === "tmpfs")
	);
}

async function draft(action: Action, name: string, container: InspectedContainer): Promise<Draft> {
	const from = stateOf(container);
	if (!from)
		throw new Refusal(`${name} is ${container.State.Status}, which has to be solved on the server`);
	if (from !== NEEDS[action]) {
		throw new Refusal(
			action === "restart"
				? `${name} is stopped. Ask to start it instead`
				: `${name} is already ${from}, so there is nothing to ${action}`,
		);
	}
	if (action === "stop" && container.HostConfig?.AutoRemove)
		throw new Refusal(
			`${name} was made to be deleted when it stops, so stopping it can't be undone`,
		);
	const to = LEADS_TO[action];
	const verb = { start: "Start", stop: "Stop", restart: "Restart" }[action];
	const warnings = [
		action !== "start" && losesMemory(container)
			? "What it keeps in memory only (tmpfs) will be lost."
			: "",
		action === "restart" ? "A restart can't be undone." : "",
	].filter(Boolean);
	return {
		summary: [`${verb} the container ${name}`, ...warnings].join(". "),
		preview: {
			type: "container",
			name,
			image: container.Config.Image ?? container.Image,
			from,
			to: action === "restart" ? "restarted" : to,
		},
		before: await hashIn(container, from),
		after: await hashIn(container, to),
		rows: null,
		undoable: action !== "restart",
	};
}

/** Acts on the id that was checked, so a name that moves to another container can't redirect it. */
async function act(action: Action, name: string, id: string, context: Context) {
	const docker = dockerOf(context);
	const acted = await docker[action](id).catch((error) => {
		// Docker goes on by itself, and some containers take minutes to stop.
		if (!context.signal.aborted) throw error;
		throw new Error(
			`Docker didn't finish in time to ${action} ${name}, and may still do it. Look before trying again`,
		);
	});
	if (!acted) {
		throw new Error(
			`${name} was already ${LEADS_TO[action]} when Docker got to it. Nothing changed`,
		);
	}
	if (action === "stop") return;
	// Docker is content once the program began. Most that can't run end at once.
	await wait(500);
	const now = await docker.inspect(id);
	if (!now?.State.Running) {
		throw new Error(
			`${name} was started, but ended right away with exit code ${now?.State.ExitCode ?? "unknown"}. Its logs may say why`,
		);
	}
}

type Saved = { id: string; name: string; action: "start" | "stop" };
const OPPOSITE = { start: "stop", stop: "start" } as const;

async function forUndo(saved: unknown, context: Context) {
	const { id, name, action } = saved as Saved;
	const container = await find(name, context);
	if (container.Id !== id)
		throw new Refusal(`${name} is another container now, made since that change`);
	if (stateOf(container) !== LEADS_TO[action])
		throw new Refusal(`${name} is no longer ${LEADS_TO[action]}, so somebody changed it since`);
	return { name, container, action: OPPOSITE[action] };
}

async function checkPlan(plan: Plan, name: string, now: Draft) {
	if (plan.before === null || now.before !== plan.before)
		throw new Refusal(`${name} changed since this was planned. Ask again`);
}

/** Fits `Change` of all three kinds, which differ only in their name. */
type Named = { container: string };
type ContainerChange = Pick<Change<"container.stop">, "planUndo" | "runUndo"> & {
	plan: (operation: Named, context: Context) => Promise<Draft>;
	run: (operation: Named, plan: Plan, context: Context) => Promise<void>;
};

function change(action: Action): ContainerChange {
	return {
		plan: async ({ container: name }, context) => draft(action, name, await find(name, context)),
		run: async ({ container: name }, plan, context) => {
			const container = await find(name, context);
			await checkPlan(plan, name, await draft(action, name, container));
			if (action !== "restart") {
				const saved: Saved = { id: container.Id, name, action };
				await context.restorePoints.save(context.operationId, `container.${action}`, saved);
			}
			await act(action, name, container.Id, context);
		},
		planUndo: async (saved, context) => {
			const { name, container, action } = await forUndo(saved, context);
			return draft(action, name, container);
		},
		runUndo: async (saved, plan, context) => {
			const { name, container, action } = await forUndo(saved, context);
			await checkPlan(plan, name, await draft(action, name, container));
			await act(action, name, container.Id, context);
		},
	};
}

const MAX_LISTED = 500;
const PROJECT = "com.docker.compose.project";

export function listed(containers: ListedContainer[]) {
	// A container has more names when others link to it. Its own has no folder in it.
	const nameOf = ({ Names }: ListedContainer) =>
		(Names ?? []).map((name) => name.replace(/^\//, "")).find((name) => !name.includes("/")) ?? "";
	const ports = (container: ListedContainer) =>
		(container.Ports ?? [])
			.map(({ IP, PublicPort, PrivatePort, Type }) =>
				PublicPort
					? `${IP?.includes(":") ? `[${IP}]` : IP}:${PublicPort}->${PrivatePort}/${Type}`
					: `${PrivatePort}/${Type}`,
			)
			.join(", ");
	return containers
		.map((container) => [
			nameOf(container),
			container.Image ?? "",
			container.State ?? "",
			container.Status ?? "",
			ports(container),
			container.Labels?.[PROJECT] ?? null,
		])
		.sort((a, b) => ((a[0] ?? "") < (b[0] ?? "") ? -1 : 1));
}

/**
 * Picked field by field, so something new in Docker can't leak. Of the environment only the names, because
 * no pattern recognizes every secret. Labels and arguments keep their values, except those that look secret.
 */
export function described(container: InspectedContainer) {
	const { State: state, Config: config, HostConfig: host, NetworkSettings: network } = container;
	let hidden = 0;
	const cleaned = (list: string[]) => {
		const result = hideInArguments(list);
		hidden += result.hidden;
		return result.list;
	};
	const time = (value?: string) => (value && !value.startsWith("0001-") ? value : undefined);
	const facts = {
		name: container.Name.replace(/^\//, ""),
		id: container.Id.slice(0, 12),
		image: config.Image,
		imageId: container.Image,
		created: container.Created,
		state: state.Status,
		health: state.Health?.Status,
		startedAt: time(state.StartedAt),
		finishedAt: state.Running ? undefined : time(state.FinishedAt),
		exitCode: state.Running ? undefined : state.ExitCode,
		outOfMemory: state.OOMKilled || undefined,
		error: state.Error || undefined,
		restarts: container.RestartCount,
		restartPolicy: host?.RestartPolicy?.Name || undefined,
		deletedWhenStopped: host?.AutoRemove || undefined,
		command: cleaned([container.Path ?? "", ...(container.Args ?? [])]),
		healthCommand: config.Healthcheck?.Test ? cleaned(config.Healthcheck.Test.slice(1)) : undefined,
		user: config.User || undefined,
		folder: config.WorkingDir || undefined,
		environmentNames: (config.Env ?? []).map((entry) => entry.split("=", 1)[0]).sort(),
		labels: Object.entries(config.Labels ?? {}).map(
			([name, value]) => cleaned(["", `${name}=${value}`])[1],
		),
		mounts: (container.Mounts ?? []).map(
			({ Type, Name, Source, Destination, RW }) =>
				`${Type} ${Name ?? Source} on ${Destination}${RW ? "" : " (read only)"}`,
		),
		ports: Object.entries(network?.Ports ?? {}).map(([port, on]) =>
			on?.length ? `${port} on ${on.map((at) => `${at.HostIp}:${at.HostPort}`).join(", ")}` : port,
		),
		networks: Object.keys(network?.Networks ?? {}),
		memoryLimitMb: host?.Memory ? Math.round(host.Memory / 1024 / 1024) : undefined,
		cpuLimit: host?.NanoCpus ? host.NanoCpus / 1e9 : undefined,
	};
	return { text: JSON.stringify(facts, null, 2), hidden };
}

const MAX_LOG = 256 * 1024;
/** Read but not shown, so a secret that starts just before the cut is still recognized. */
const AROUND = 16 * 1024;
const COLORS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;:?]{0,40}[@-~]`, "g");
// Everything below a space except tabs and line ends, which a terminal would obey.
const CONTROLS = new RegExp(
	`[${String.fromCharCode(0)}-${String.fromCharCode(8)}${String.fromCharCode(11)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`,
	"g",
);
const readable = (bytes: Buffer) =>
	bytes.toString("utf8").replace(COLORS, "").replace(/\r\n/g, "\n").replace(CONTROLS, "");

export function readableLog(bytes: Buffer, cut: boolean) {
	const split = Math.max(0, bytes.length - MAX_LOG);
	if (!split) {
		// Even whole, the first line may be the rest of one.
		const text = readable(bytes);
		return { ...hideInPart(text, 0, text.length), truncated: cut };
	}
	// Cut between two lines, unless one line fills it all.
	const line = bytes.indexOf(10, split) + 1;
	const from = line > 0 && line < bytes.length ? line : split;
	const before = readable(bytes.subarray(0, from));
	const text = before + readable(bytes.subarray(from));
	return { ...hideInPart(text, before.length, text.length), truncated: true };
}

export const containerExecutors = {
	"container.list": async (_operation, context) => {
		const rows = listed(await dockerOf(context).list());
		return {
			type: "rows",
			columns: ["name", "image", "state", "status", "ports", "project"],
			rows: rows.slice(0, MAX_LISTED),
			truncated: rows.length > MAX_LISTED,
			hidden: 0,
		};
	},
	"container.inspect": async ({ container }, context) => ({
		type: "text",
		...described(await find(container, context)),
		truncated: false,
	}),
	"container.logs": async ({ container, lines }, context) => {
		const found = await find(container, context);
		const { bytes, cut } = await dockerOf(context).logs(found, lines, MAX_LOG + AROUND);
		return { type: "text", ...readableLog(bytes, cut) };
	},
	"container.start": change("start"),
	"container.stop": change("stop"),
	"container.restart": change("restart"),
} satisfies Executors;
