import type { Operation } from "../../gate/operations";
import type { Policy } from "../../gate/policy";
import type { OperationRecord } from "../../gate/records";

/** What agents need of their workspace's Gate, without the types that calls between objects add. */
export type Door = {
	ask(ask: {
		server: { id: string; name: string };
		operation: Operation;
		policy: Policy;
		asker: { id: string; name: string };
	}): Promise<{ ok: true; record: OperationRecord } | { ok: false; error: string }>;
	/** `take` hands over a look's output, which is then deleted. `settled` also waits for the person. */
	wait(
		operationId: string,
		ms: number,
		options: { askerId: string; take: boolean; settled: boolean },
	): Promise<OperationRecord | null>;
	online(): Promise<string[]>;
	/** Ends what a revoked token still has open. */
	dropAsker(askerId: string): Promise<void>;
};

export const doorOf = (env: Env, workspaceId: string) =>
	env.GATE.getByName(workspaceId) as unknown as Door;
