import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { publicPages } from "./prerender.ts";
import { product } from "./src/shared/product.ts";

/** Puts the product's name from content.ts into index.html. */
const productInHtml: Plugin = {
	name: "product-in-html",
	transformIndexHtml: (html) => html.replace("%PRODUCT_NAME%", product.name),
};

/** `pnpm e2e` keeps its database and .dev.vars apart from the ones `pnpm dev` uses. */
const state = process.env.E2E_STATE;

export default defineConfig({
	plugins: [
		react(),
		tailwindcss(),
		cloudflare(state ? { persistState: { path: `${state}/db` }, inspectorPort: false } : {}),
		productInHtml,
		publicPages,
	],
	envDir: state,
	resolve: { alias: { "@": new URL("./src/web", import.meta.url).pathname } },
});
