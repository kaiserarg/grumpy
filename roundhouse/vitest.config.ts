import { defineConfig } from "vitest/config";

// Timeouts are for tests that hang. When several checks share the machine, a sound one can take ten times as long.
export default defineConfig({
	test: { include: ["test/server/**/*.test.ts"], testTimeout: 60_000, setupFiles: ["test/server/setup.ts"] },
});
