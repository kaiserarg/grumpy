import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "grumpy",
		compatibilityDate: "2026-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/worker/index.ts",
		observability: { enabled: true, traces: { enabled: true } },
		assets: {
			notFoundHandling: "single-page-application",
			runWorkerFirst: ["/api/*"],
		},
		env: {
			// A made-up id, for local use only. Replace it here and in package.json's db:local
			// when the real database is created.
			DB: bindings.d1({ id: "00000000-0000-4000-8000-000000000001", name: "app" }),
			AUTH_LIMIT: bindings.rateLimit({ namespace: "1001", simple: { limit: 10, period: 60 } }),
			// Emails one signed-in person can make the app send.
			MAIL_LIMIT: bindings.rateLimit({ namespace: "1002", simple: { limit: 5, period: 60 } }),
			// Downloads of everything a person or workspace has.
			EXPORT_LIMIT: bindings.rateLimit({ namespace: "1019", simple: { limit: 3, period: 60 } }),
		},
	},
});
