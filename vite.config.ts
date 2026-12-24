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

/** What a phone needs to put the app on its Home Screen, where Safari doesn't delete the approval key. */
const manifest = JSON.stringify({
	name: product.name,
	short_name: product.name,
	start_url: "/",
	display: "standalone",
	background_color: "#171717",
	theme_color: "#171717",
	icons: [
		{ src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
		{ src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
	],
});
const homeScreen: Plugin = {
	name: "home-screen",
	applyToEnvironment: ({ name }) => name === "client",
	generateBundle() {
		this.emitFile({ type: "asset", fileName: "manifest.webmanifest", source: manifest });
	},
	configureServer: ({ middlewares }) => {
		middlewares.use("/manifest.webmanifest", (_, response) => {
			response.setHeader("content-type", "application/manifest+json").end(manifest);
		});
	},
};

/** `pnpm e2e` keeps its database and .dev.vars apart from the ones `pnpm dev` uses. */
const state = process.env.E2E_STATE;

export default defineConfig({
	plugins: [
		react(),
		tailwindcss(),
		cloudflare(state ? { persistState: { path: `${state}/db` }, inspectorPort: false } : {}),
		productInHtml,
		homeScreen,
		publicPages,
	],
	envDir: state,
	resolve: { alias: { "@": new URL("./src/web", import.meta.url).pathname } },
});
