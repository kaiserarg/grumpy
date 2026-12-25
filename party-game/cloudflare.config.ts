import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/worker/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
	worker: {
		// Working title. The address is <name>.<account subdomain>.workers.dev.
		name: "grumpy",
		compatibilityDate: "2026-12-17",
		entrypoint,
		assets: { notFoundHandling: "single-page-application", runWorkerFirst: ["/api/*"] },
		exports: {
			Room: exports.durableObject({ storage: "sqlite" }),
			Directory: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			/** Multiplies every timer. `cf dev --mode fast` runs a match in a few minutes. */
			SPEED: bindings.text(mode === "fast" ? "0.2" : "1"),
			CREATE_LIMIT: bindings.rateLimit({
				namespace: "1001",
				simple: { limit: mode === "production" ? 10 : 1000, period: 60 },
			}),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
}));
