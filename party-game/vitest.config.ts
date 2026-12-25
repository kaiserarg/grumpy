import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

// Game rules run in plain Node, which is quick. Rooms run in the Workers runtime.
export default defineConfig({
	test: {
		projects: [
			{
				test: {
					name: "game",
					include: ["test/*.test.ts"],
					environment: "node",
					// Some tests play a hundred whole matches, which is slow on small machines.
					testTimeout: 30_000,
				},
			},
			{
				plugins: [cloudflareTest({ config: true })],
				test: {
					name: "worker",
					include: ["test/worker/*.test.ts"],
					// The word filter ships as CommonJS, which the Workers runtime can't load unbundled.
					deps: { optimizer: { ssr: { enabled: true, include: ["obscenity"] } } },
				},
			},
		],
	},
});
