import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/worker/main.ts" with { type: "cf-worker" };

// Settings the app runs without. They are declared only for `pnpm dev`, which reads them from
// .dev.vars, and `pnpm e2e`: a deploy refuses to go out while a declared one is missing. A deployed Worker
// gets whatever was set with `npx cf workers secrets update`, declared or not.
const optional = {
	/** Who may open /admin: email addresses with commas between them. */
	ADMIN_EMAILS: bindings.secret(),
	/** Billing. The README says how to get these, and `Settings` in http.ts what they do. */
	STRIPE_SECRET_KEY: bindings.secret(),
	STRIPE_WEBHOOK_SECRET: bindings.secret(),
	STRIPE_ALLOW_LIVE: bindings.secret(),
	STRIPE_API_URL: bindings.secret(),
};

export default defineConfig(({ mode }) => ({
	worker: {
		name: "grumpy",
		compatibilityDate: "2026-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint,
		observability: { enabled: true, traces: { enabled: true } },
		assets: {
			notFoundHandling: "single-page-application",
			// "/" is the landing page or the app, depending on the session: src/worker/front.ts.
			runWorkerFirst: ["/api/*", "/", "/mcp"],
		},
		triggers: [
			triggers.scheduled({ schedule: "*/10 * * * *" }),
			// The daily clean-up. src/worker/main.ts compares with this text.
			triggers.scheduled({ schedule: "17 4 * * *" }),
		],
		// The game's two classes are still live. The README says what to do before the first deploy.
		exports: { Gate: exports.durableObject({ storage: "sqlite" }) },
		env: {
			GATE: bindings.durableObject({ worker: "self", exportName: "Gate" }),
			ASSETS: bindings.assets(),
			// A made-up id, for local use only. Replace it here and in package.json's db:local
			// when the real database is created.
			DB: bindings.d1({ id: "00000000-0000-4000-8000-000000000001", name: "app" }),
			// Asking for links by email, from one address.
			AUTH_LIMIT: bindings.rateLimit({ namespace: "1001", simple: { limit: 10, period: 60 } }),
			// Signing in and up, from one address, which may be a whole office. Wrong passwords have
			// their own limits, in src/worker/limit.ts.
			SIGN_IN_LIMIT: bindings.rateLimit({ namespace: "1004", simple: { limit: 60, period: 60 } }),
			// Changes by one signed-in person.
			WRITE_LIMIT: bindings.rateLimit({ namespace: "1003", simple: { limit: 120, period: 60 } }),
			// Calls by one agent's token.
			AGENT_LIMIT: bindings.rateLimit({ namespace: "1020", simple: { limit: 120, period: 60 } }),
			...(mode !== "production" ? optional : ({} as Partial<typeof optional>)),
			// Emails one signed-in person can make the app send.
			MAIL_LIMIT: bindings.rateLimit({ namespace: "1002", simple: { limit: 5, period: 60 } }),
			// Downloads of everything a person or workspace has.
			EXPORT_LIMIT: bindings.rateLimit({ namespace: "1019", simple: { limit: 3, period: 60 } }),
		},
	},
}));
