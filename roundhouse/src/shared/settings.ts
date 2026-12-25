import { z } from "zod";

/** What happens to keys and passwords in what goes to a cloud model. */
export const SecretsMode = z.enum(["replace", "warn", "off"]);
export type SecretsMode = z.infer<typeof SecretsMode>;

/** What one run of an agent may use before it has to stop. */
export const AgentLimits = z.object({
	steps: z.number().int().min(5).max(2000),
	minutes: z.number().int().min(1).max(1440),
	/** Null, here and below: no limit of its own. Quotas still count. */
	tokens: z.number().int().min(10_000).max(1_000_000_000).nullable(),
	dollars: z.number().min(0.1).max(1000).nullable(),
});
export type AgentLimits = z.infer<typeof AgentLimits>;
export const agentLimits: AgentLimits = { steps: 150, minutes: 60, tokens: 3_000_000, dollars: 5 };

export const SettingsChange = z
	.object({
		welcomed: z.literal(true),
		secrets: SecretsMode,
		agents: AgentLimits,
	})
	.partial()
	.strict();
export type SettingsChange = z.infer<typeof SettingsChange>;

export type ProjectSecrets = { id: string; name: string; secrets: SecretsMode | null };
export type Settings = {
	/** False until the first page was read or skipped. */
	welcomed: boolean;
	secrets: SecretsMode;
	/** Null: like everything else. */
	projects: ProjectSecrets[];
	agents: AgentLimits;
	/** Where to get a key, by provider. */
	keyPages: Record<string, string>;
	sandbox: { kind: "bwrap" | "seatbelt" | "none"; why?: string };
};

export type Backup = { name: string; at: string; bytes: number };
export type DataState = {
	folder: string;
	bytes: number;
	requests: number;
	/** The oldest row of the ledger. */
	since: string | null;
	conversations: number;
	backups: Backup[];
	/** A backup that takes the place of the database at the next start. */
	restoring: string | null;
};
