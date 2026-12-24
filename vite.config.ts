import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** `pnpm e2e` keeps its database apart from the one `pnpm dev` uses. */
const state = process.env.E2E_STATE;

export default defineConfig({
	plugins: [
		react(),
		tailwindcss(),
		cloudflare(state ? { persistState: { path: `${state}/db` }, inspectorPort: false } : {}),
	],
	resolve: { alias: { "@": new URL("./src/web", import.meta.url).pathname } },
});
