import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const port = Number(process.env.PORT ?? 4100);
const server = `http://127.0.0.1:${port + 1000}`;

export default defineConfig({
	root: "src/web",
	plugins: [react(), tailwindcss()],
	resolve: { alias: { "@": fileURLToPath(new URL("src/web", import.meta.url)) } },
	build: {
		outDir: "../../dist",
		emptyOutDir: true,
		assetsInlineLimit: 0,
		rolldownOptions: {
			output: {
				// What we don't write ourselves, apart: it stays in the browser's cache when a page changes.
				codeSplitting: {
					groups: [
						{ name: "react", test: /node_modules\/(react|react-dom|react-router|scheduler)\//, priority: 2 },
						{
							name: "aria",
							test: /node_modules\/(react-aria|react-stately|react-aria-components|@internationalized|@react-aria|@react-stately)\//,
							priority: 2,
							minShareCount: 2, // what only the board needs, such as dragging, stays with the board
						},
					],
				},
			},
		},
	},
	server: {
		port,
		strictPort: true,
		host: "127.0.0.1",
		// changeOrigin stays off: the hub compares Origin with Host.
		proxy: {
			"/api": { target: server },
			"/v1": { target: server },
			"/mcp": { target: server },
			"/in": { target: server },
		},
	},
});
