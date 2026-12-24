import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "grumpy",
		compatibilityDate: "2026-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/worker/main.ts",
		observability: { enabled: true, traces: { enabled: true } },
		assets: {
			notFoundHandling: "single-page-application",
			runWorkerFirst: ["/api/*"],
		},
		triggers: [
			triggers.scheduled({ schedule: "*/10 * * * *" }),
			// The daily clean-up. src/worker/main.ts compares with this text.
			triggers.scheduled({ schedule: "17 4 * * *" }),
		],
		env: {
			// A made-up id, for local use only. Replace it here and in package.json's db:local
			// when the real database is created.
			DB: bindings.d1({ id: "00000000-0000-4000-8000-000000000001", name: "app" }),
			// Floods from one address. Wrong passwords have their own limits, in src/worker/limit.ts.
			AUTH_LIMIT: bindings.rateLimit({ namespace: "1001", simple: { limit: 30, period: 60 } }),
			// Changes by one signed-in person.
			WRITE_LIMIT: bindings.rateLimit({ namespace: "1003", simple: { limit: 120, period: 60 } }),
			// Emails one signed-in person can make the app send.
			MAIL_LIMIT: bindings.rateLimit({ namespace: "1002", simple: { limit: 5, period: 60 } }),
		},
	},
});
