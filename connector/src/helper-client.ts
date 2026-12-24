import { connect } from "node:net";
import type { Output, Plan, ToServer } from "../../src/gate/messages.ts";
import type { Operation } from "../../src/gate/operations.ts";
import type { Signed } from "../../src/gate/sign.ts";
import { type Context, type Draft, Refusal } from "./executor.ts";
import type { AllowedContext } from "./dispatch.ts";
import type { Runner } from "./registry.ts";

/** What the connector asks the root helper, as one line of JSON. One question for each connection. */
export type HelperRequest = {
	action: "look" | "plan" | "run";
	/** The service's own signed message. The helper checks it again, and does nothing without it. */
	ask: unknown;
	/** The plan that is to run, or that a person approved. */
	plan: Plan | null;
	approval: unknown;
};
export type HelperResponse =
	| { ok: true; result: unknown }
	/** `refused`: it must not go ahead, and nothing was changed. */
	| { ok: false; refused: boolean; message: string };

/** Longer lines than this end the connection. A plan can hold a file twice, and JSON makes it longer. */
export const MAX_LINE = 8 * 1024 * 1024;

const GONE = "The helper stopped before it answered. The change may have happened: look before trying again";

/** Asks the helper once. */
function ask(socket: string, request: HelperRequest, signal: AbortSignal) {
	return new Promise<HelperResponse>((resolve, reject) => {
		let sent = false;
		let size = 0;
		const parts: Buffer[] = [];
		const connection = connect({ path: socket, signal });
		connection.on("connect", () => {
			sent = true;
			connection.write(`${JSON.stringify(request)}\n`);
		});
		connection.on("data", (part: Buffer) => {
			size += part.length;
			if (size > MAX_LINE) connection.destroy(new Error("The helper's answer is too long"));
			else parts.push(part);
		});
		connection.on("end", () => {
			try {
				resolve(JSON.parse(Buffer.concat(parts).toString("utf8")) as HelperResponse);
			} catch {
				reject(new Error(GONE));
			}
		});
		connection.on("error", (error) =>
			reject(
				sent
					? new Error(request.action === "run" ? GONE : `The helper didn't answer: ${error.message}`)
					: new Refusal("The helper isn't running on this server. Start it with: airlock helper"),
			),
		);
		connection.on("close", () => reject(new Error(GONE)));
	});
}

/** Passes operations on to the root helper, with the proof it needs to decide for itself. */
export function helperClient(socket: string): Runner<AllowedContext> {
	const call = async (
		action: HelperRequest["action"],
		context: Context & { ask: Signed<ToServer>; approval: unknown },
		plan: Plan | null,
	) => {
		const request = { action, ask: context.ask, plan, approval: context.approval ?? null };
		const response = await ask(socket, request, context.signal);
		if (response.ok) return response.result;
		throw response.refused ? new Refusal(response.message) : new Error(response.message);
	};
	return {
		look: (_: Operation, context) =>
			call("look", context, context.plan ?? null) as Promise<Output>,
		plan: (_: Operation, context) => call("plan", context, null) as Promise<Draft>,
		run: async (_: Operation, plan, context) => {
			await call("run", context, plan);
		},
	};
}
