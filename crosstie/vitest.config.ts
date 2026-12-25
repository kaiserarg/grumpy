import { defineConfig } from "vitest/config";

// Tests run git dozens of times each. On a busy machine that takes longer than the usual 5 seconds.
export default defineConfig({
	test: { dir: "test", setupFiles: ["test/setup.ts"], testTimeout: 60_000, hookTimeout: 60_000 },
});
