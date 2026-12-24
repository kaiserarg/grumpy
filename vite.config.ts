import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { product } from "./src/web/content.ts";

/** Puts the product's name and description from content.ts into index.html. */
const productInHtml: Plugin = {
	name: "product-in-html",
	transformIndexHtml: (html) =>
		html
			.replace("%PRODUCT_NAME%", product.name)
			.replace("%PRODUCT_DESCRIPTION%", product.description),
};

export default defineConfig({
	plugins: [react(), tailwindcss(), cloudflare(), productInHtml],
	resolve: { alias: { "@": new URL("./src/web", import.meta.url).pathname } },
});
