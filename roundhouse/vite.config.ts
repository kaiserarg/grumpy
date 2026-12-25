import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const port = Number(process.env.PORT ?? 4100);
const server = `http://127.0.0.1:${port + 1000}`;

export default defineConfig({
	root: "src/web",
	plugins: [react()],
	build: { outDir: "../../dist", emptyOutDir: true, assetsInlineLimit: 0 },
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
