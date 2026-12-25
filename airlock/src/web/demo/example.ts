import type { Plan } from "../../gate/messages";

const before = `[http]
port = 8080
workers = 4
timeout_seconds = 5
log_level = "info"
`;
const after = before.replace("timeout_seconds = 5", "timeout_seconds = 30");

/** The change shown on the landing page. Made up, and shown by the same component as a real one. */
export const examplePlan: Plan = {
	v: 1,
	operationId: "example",
	serverId: "example",
	operation: { kind: "file.write", path: "/srv/shop/config.toml", content: after },
	policyHash: "simulated",
	decision: {
		outcome: "approve",
		critical: false,
		reason: "Changes wait for a person",
		ruleId: null,
	},
	summary: "Write /srv/shop/config.toml",
	preview: { type: "file", path: "/srv/shop/config.toml", before, after, mode: "0644" },
	before: "simulated",
	after: "simulated",
	rows: null,
	undoable: true,
	createdAt: 0,
};
