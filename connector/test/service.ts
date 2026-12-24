import type { Json } from "../../src/gate/canonical.ts";
import type { Approval, Plan, ToServer } from "../../src/gate/messages.ts";
import type { Operation } from "../../src/gate/operations.ts";
import { type Policy, policySchema } from "../../src/gate/policy.ts";
import {
	exportPublic,
	hashOf,
	keyId,
	newKeyPair,
	type Purpose,
	type Signed,
	sign,
} from "../../src/gate/sign.ts";
import { Dispatch, type DispatchOptions } from "../src/dispatch.ts";
import { Journal } from "../src/journal.ts";
import { type Runner, runnerFor } from "../src/registry.ts";
import { fakeExecutors, testContext } from "./fakes.ts";

export const rules = (...list: object[]): Policy =>
	policySchema.parse({
		version: 1,
		rules: list.map((rule, index) => ({ id: `rule${index}`, ...rule })),
	});

export async function newKeys() {
	const pair = await newKeyPair(false);
	return { privateKey: pair.privateKey, publicKey: await exportPublic(pair.publicKey) };
}
export type TestKeys = Awaited<ReturnType<typeof newKeys>>;

/** A phone's approval of a plan. `changes` makes it a wrong one. */
export async function approvalOf(
	plan: Plan,
	phone: TestKeys,
	now: number,
	changes: Partial<Approval> = {},
	purpose: Purpose = "approval",
): Promise<Signed<Approval>> {
	const body: Approval = {
		v: 1,
		operationId: plan.operationId,
		serverId: plan.serverId,
		planHash: await hashOf(plan as unknown as Json),
		issuedAt: now,
		expiresAt: now + 5 * 60 * 1000,
		nonce: crypto.randomUUID(),
		...changes,
	};
	return sign(purpose, body, phone);
}

/** A connector's core with files in memory and an accepted phone. `restart` starts it again on the same disk. */
export async function testDispatch(given: Partial<DispatchOptions> = {}) {
	const { files, executors, log } = fakeExecutors(new Map([["/srv/a", "old"]]));
	const { settings, context } = await testContext();
	const phone = await newKeys();
	settings.devices = [
		{ key: await keyId(phone.publicKey), publicKey: phone.publicKey, name: "Phone" },
	];
	const time = { now: 1_790_000_000_000 };
	const state = {
		policy: rules(),
		service: rules(),
		problem: null as string | null,
		paused: false,
		/** Hashes of plans approved with a command. */
		local: new Set<string>(),
	};
	const sent: { operationId: string; answerId: string; answer: import("../../src/gate/messages.ts").Answer }[] =
		[];
	const lines: string[] = [];
	const runner: Runner = runnerFor(executors);
	const start = async () =>
		Dispatch.open({
			settings: async () => settings,
			policy: async () => ({ policy: state.policy, problem: state.problem }),
			paused: async () => state.paused,
			localApproval: async (_id, planHash) => state.local.has(planHash),
			journal: await Journal.open(`${settings.stateFolder}/journal`, time.now),
			restorePoints: context.restorePoints,
			local: runner,
			helper: runner,
			now: () => time.now,
			onAnswer: (answer) => sent.push(answer),
			log: (line) => lines.push(line),
			...given,
		});
	const self = {
		dispatch: await start(),
		files,
		log,
		lines,
		phone,
		sent,
		settings,
		state,
		time,
		restart: async () => {
			self.dispatch = await start();
		},
		last: () => sent.at(-1)?.answer,
		send: (content: object) =>
			self.dispatch.receive({
				body: { v: 1, serverId: "server1", id: "m", seq: 1, issuedAt: 0, expiresAt: 0, ...content },
				key: "",
				signature: "",
			} as unknown as Signed<ToServer>),
		ask: async (operationId: string, operation: Operation) => {
			await self.send({
				type: "ask",
				operationId,
				operation,
				policy: state.service,
				askedBy: "Agent",
			});
			return self.last();
		},
		/** The plan the last answer waits with. */
		plan: () => {
			const answer = self.last();
			if (answer?.state !== "waiting") throw new Error(`Not waiting: ${JSON.stringify(answer)}`);
			return answer.plan;
		},
		approve: async (plan: Plan, changes: Partial<Approval> = {}, by = phone) => {
			await self.approved(plan.operationId, await approvalOf(plan, by, time.now, changes));
			return self.last();
		},
		approved: (operationId: string, approval: Signed<Approval>) =>
			self.send({ type: "approved", operationId, approval }),
	};
	return self;
}
