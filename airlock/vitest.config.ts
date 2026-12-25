import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		projects: [
			async () => ({
				plugins: [
					cloudflareTest({
						config: true,
						miniflare: {
							bindings: {
								ADMIN_EMAILS: "boss@example.com, second@example.com",
								TEST_MIGRATIONS: await readD1Migrations("./migrations"),
							},
						},
					}),
				],
				test: {
					name: "worker",
					include: ["test/worker/**/*.test.ts"],
					setupFiles: ["./test/worker/setup.ts"],
					// Hashing passwords is slow on a busy machine.
					testTimeout: 30_000,
				},
			}),
			// The connector and what it shares with the service, in plain Node. Nothing here needs Docker.
			{
				test: {
					name: "connector",
					include: ["{connector/test,test/web}/**/*.test.ts"],
					testTimeout: 30_000,
				},
			},
		],
	},
});
