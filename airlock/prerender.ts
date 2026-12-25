import { build, type Plugin } from "vite";

type Pages = typeof import("./src/web/prerender.tsx");
const OUT = new URL("./node_modules/.cache/prerender/", import.meta.url).pathname;

const attribute = (text: string) =>
	text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);

/** What search engines and link previews read. */
function head({ product }: Pages, { path, title, description }: Pages["PUBLIC_PAGES"][number]) {
	const name = title ? `${title} · ${product.name}` : product.name;
	const url = product.url && new URL(path, product.url).href;
	return [
		`<title>${attribute(name)}</title>`,
		`<meta name="description" content="${attribute(description)}" />`,
		`<meta property="og:type" content="website" />`,
		`<meta property="og:site_name" content="${attribute(product.name)}" />`,
		`<meta property="og:title" content="${attribute(title ?? product.name)}" />`,
		`<meta property="og:description" content="${attribute(description)}" />`,
		`<meta name="twitter:card" content="summary" />`,
		...(url
			? [
					`<meta property="og:url" content="${attribute(url)}" />`,
					`<link rel="canonical" href="${attribute(url)}" />`,
				]
			: []),
	].join("\n\t\t");
}

const PRIVATE = ["/api/", "/w/", "/account", "/admin", "/join/", "/reset/", "/confirm/"];

/**
 * Makes the pages listed in src/web/public.tsx into HTML files next to index.html, which stays
 * the empty start of the app for every other address. "/" becomes landing.html: src/worker/front.ts
 * chooses between the two.
 */
export const publicPages: Plugin = {
	name: "public-pages",
	apply: "build",
	enforce: "post",
	applyToEnvironment: ({ name }) => name === "client",
	async generateBundle(_, bundle) {
		const index = bundle["index.html"];
		if (index?.type !== "asset") throw new Error("The build has no index.html");
		const template = String(index.source);
		await build({
			configFile: false,
			logLevel: "error",
			resolve: { alias: { "@": new URL("./src/web", import.meta.url).pathname } },
			build: { ssr: "src/web/prerender.tsx", outDir: OUT, emptyOutDir: true, copyPublicDir: false },
		});
		const pages: Pages = await import(`${OUT}prerender.js?${Date.now()}`);
		for (const page of pages.PUBLIC_PAGES) {
			const root = `<div id="root">${await pages.render(page.path)}</div>`;
			const html = template
				.replace(/<!-- The build[\s\S]*?<!-- \/replaced -->/, () => head(pages, page))
				.replace('<div id="root"></div>', () => root);
			if (!html.includes("<h1")) throw new Error(`${page.path} came out empty`);
			this.emitFile({
				type: "asset",
				fileName: `${page.path.slice(1) || "landing"}.html`,
				source: html,
			});
		}
		const { url } = pages.product;
		const robots = ["User-agent: *", ...PRIVATE.map((path) => `Disallow: ${path}`)];
		if (url) {
			robots.push(`Sitemap: ${new URL("/sitemap.xml", url)}`);
			const places = pages.PUBLIC_PAGES.map(
				({ path }) => `<url><loc>${new URL(path, url)}</loc></url>`,
			);
			this.emitFile({
				type: "asset",
				fileName: "sitemap.xml",
				source: `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${places.join("")}</urlset>`,
			});
		}
		this.emitFile({ type: "asset", fileName: "robots.txt", source: `${robots.join("\n")}\n` });
	},
};
