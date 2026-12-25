import { defineConfig } from "vitest/config";

/** Tests against the throwaway containers in testbed/. Run with `pnpm test:docker`. */
export default defineConfig({
	test: { include: ["connector/test/**/*.docker.ts"], testTimeout: 60_000, fileParallelism: false },
});
