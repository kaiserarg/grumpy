import { expect, sound, test } from "./base.ts";

test("what each model costs and how it did here, and turning one off and on again", async ({ page }) => {
	await page.goto("/models");
	const row = (name: string) => page.getByRole("row", { name: new RegExp(name) });
	for (const name of ["In, $ per million", "Out, $ per million"])
		await expect(page.getByRole("columnheader", { name })).toBeVisible();
	const opus = row("Claude Opus 5.6");
	await expect(opus.getByRole("cell", { name: "4.00", exact: true })).toBeVisible();
	await expect(opus.getByRole("cell", { name: "20.00", exact: true })).toBeVisible();
	await expect(opus).toContainText("You liked 6 of the 7 you rated");
	// Only the one used last says so.
	await expect(opus).toContainText("Used last");
	await expect(page.getByText("Used last")).toHaveCount(1);
	// Each service stands above its models, with how it is.
	await expect(page.getByRole("rowheader", { name: /Anthropic/ })).toContainText("Working");
	await expect(page.getByRole("rowheader", { name: /Google/ })).toContainText("Key refused");
	await expect(page.getByRole("list", { name: "What is wrong" })).toContainText("Google");
	await expect(row("Model 117")).toHaveCount(0);

	const sonnet = page.getByRole("switch", { name: /Claude Sonnet 5.6/ });
	await sonnet.focus();
	await page.keyboard.press("Space");
	// It stays where it is, for whoever hit the wrong one, and is gone the next time.
	await expect(page.getByRole("rowheader", { name: /Anthropic/ })).toContainText("2 of 3 on");
	await expect(sonnet).not.toBeChecked();
	await expect(sonnet).toBeFocused();
	await page.reload();
	await expect(opus).toBeVisible();
	await expect(sonnet).toHaveCount(0);

	await page.getByRole("link", { name: "Anthropic" }).click();
	await row("Claude Sonnet 5.6").getByText("Claude Sonnet 5.6").click();
	await expect(sonnet).toBeChecked();
	await expect(page.getByRole("radio", { name: "On 3" })).toBeVisible();
});

test("a search also says what is there and off", async ({ page }) => {
	await page.goto("/models");
	await page.getByLabel("Search").fill("model 117");
	await page.getByRole("button", { name: "Show 1 that is off" }).click();
	await expect(page.getByRole("switch", { name: /Model 117/ })).not.toBeChecked();
});

for (const width of [1440, 390])
	test(`each part has its own address, ${width} wide`, async ({ page }) => {
		await page.setViewportSize({ width, height: 844 });
		await page.goto("/models");
		for (const [name, path, heading] of [
			["Services", "/models/services", "Cloud"],
			["On this machine", "/models/machine", "Model files"],
		] as const) {
			await page.getByRole("tab", { name }).click();
			await expect(page).toHaveURL(new RegExp(`${path}$`));
			await expect(page.getByRole("heading", { name: heading })).toBeVisible();
			await sound(page);
			await page.reload();
			await expect(page.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
		}
	});

test("a service says how it is and offers the one thing that helps", async ({ page }) => {
	await page.goto("/models/services");
	const google = page.getByRole("row", { name: /Google/ });
	await expect(google).toContainText("Key refused");
	await expect(google).toContainText("Stored");
	await google.getByRole("button", { name: "Replace key" }).click();
	const dialog = page.getByRole("dialog", { name: "Replace the key for Google" });
	await expect(dialog.getByLabel("Key", { exact: true })).toHaveValue("");
	await expect(dialog.getByRole("button", { name: "Replace key" })).toBeDisabled();
	await sound(page);
});

test("find one model among many and correct its price", async ({ page }) => {
	await page.goto("/models/openrouter");
	await expect(page.getByRole("button", { name: /^Show more/ })).toBeVisible();
	await page.getByLabel("Search").fill("model 117");
	await expect(page.getByRole("row")).toHaveCount(2);
	await page.getByRole("button", { name: "Edit Model 117" }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Input", { exact: true }).fill("lots");
	await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
	await dialog.getByLabel("Input", { exact: true }).fill("0.25");
	await sound(page);
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole("row").nth(1)).toContainText("0.25");
	await page.getByRole("button", { name: "Edit Model 117" }).click();
	await dialog.getByRole("button", { name: "Undo my changes" }).click();
	await expect(page.getByRole("row").nth(1)).toContainText("1.17");
	await page.getByLabel("Search").fill("nothing like it");
	await expect(page.getByText('No model matches "nothing like it".')).toBeVisible();
});

test.describe("when the hub says no", () => {
	test.use({ mayRefuse: true });
	test("add an address, then remove it", async ({ page }) => {
		await page.goto("/models/services");
		await page.getByRole("button", { name: "Add an address" }).click();
		const dialog = page.getByRole("dialog");
		await dialog.getByLabel("Name").fill("Test box");
		await dialog.getByLabel("Address").fill("https://me:secret@example.com");
		await dialog.getByRole("button", { name: "Add address" }).click();
		await expect(dialog.getByRole("alert")).toContainText("A key has its own field.");
		await sound(page);
		await dialog.getByLabel("Address").fill("https://models.example/v1");
		await dialog.getByRole("button", { name: "Add address" }).click();
		const row = page.getByRole("row", { name: /Test box/ });
		await expect(row).toContainText("Working");
		await row.getByRole("button", { name: "More for Test box" }).click();
		await page.getByRole("menuitem", { name: "Remove from the list" }).click();
		await expect(row).toHaveCount(0);
	});
});

test("on a phone the list has what the table has, and only the page scrolls", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/models");
	const opus = page.getByRole("row", { name: /Claude Opus 5.6/ });
	await expect(opus).toContainText("4.00");
	await expect(opus).toContainText("You liked 6 of the 7 you rated");
	await page.goto("/models/openrouter");
	await expect(page.getByRole("heading", { name: "OpenRouter" })).toBeVisible();
	await sound(page);
	expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0);
});

test("model files: what they need, how they run, and removing one", async ({ page }) => {
	await page.goto("/models/machine");
	const row = page.getByRole("row", { name: /Qwen3.1\.7B.*Q4_K_M/i }).last();
	await expect(row).toContainText("Fits");
	await expect(row).toContainText("Starts when used");
	await row.getByRole("button", { name: /^More for/ }).click();
	await page.getByRole("menuitem", { name: "How it runs" }).click();
	const dialog = page.getByRole("dialog");
	const context = dialog.getByLabel("How much it can read at once, in tokens");
	await context.fill("12");
	await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
	await context.fill("8,192");
	await sound(page);
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(dialog).toHaveCount(0);
	const failed = page.getByRole("row", { name: /gemma/i });
	await expect(failed).toContainText("Hugging Face stopped answering.");
	await failed.getByRole("button", { name: /^More for/ }).click();
	await page.getByRole("menuitem", { name: "Remove" }).click();
	const sure = page.getByRole("dialog", { name: /^Remove/ });
	await expect(sure).toContainText("frees 33.0 GB");
	await sure.getByRole("button", { name: "Cancel" }).click();
	await expect(failed).toBeVisible();
});

test("each file says which engine runs it, and a person chooses there", async ({ page }) => {
	const real = await (await page.request.get("/api/files")).json();
	const [first] = real.files.filter((file: { state: string }) => file.state === "ready");
	let run: object = { ...first.run, state: "failed", why: "It crashed (SIGSEGV).", build: null };
	const engines = await (await page.request.get("/api/engines")).json();
	const [engine] = engines.engines;
	const old = engine.builds.find((build: { label: string }) => build.label === "b9350");
	const next = engine.builds.find((build: { label: string }) => build.label === "b9398");
	await page.route("**/api/engines", (route) =>
		route.fulfill({
			json: { ...engines, engines: [{ ...engine, current: next.id, previous: old.id }] },
		}),
	);
	const models = await (await page.request.get("/api/models")).json();
	const ollama = models.providers.find((one: { local: boolean }) => one.local);
	models.providers.push({ ...ollama, id: "engine", name: "This machine", health: "ok" });
	const some = models.models.find((one: { local: boolean }) => one.local);
	models.models.push({ ...some, id: `engine/${first.id}`, provider: "engine", label: "Mine", enabled: true });
	await page.route("**/api/models", (route) => route.fulfill({ json: models }));
	const asked: unknown[] = [];
	await page.route("**/api/files", (route) =>
		route.fulfill({ json: { ...real, files: [{ ...first, run }] } }),
	);
	await page.route(`**/api/files/${first.id}`, (route) => {
		asked.push(route.request().postDataJSON());
		return route.fulfill({ json: {} });
	});
	await page.route("**/api/engines/*/back", (route) => {
		asked.push("back");
		return route.fulfill({ json: { ok: true } });
	});
	await page.goto("/models/machine");
	const row = page.locator("[data-slot=files] tbody tr");
	await expect(row).toContainText("Automatic (llama.cpp)");
	await expect(row).toContainText("It crashed (SIGSEGV).");
	await row.getByRole("button", { name: "Go back to b9350" }).click();
	await sound(page);
	await row.getByRole("button", { name: /Engine for/ }).click();
	await page.getByRole("option", { name: "llama.cpp b9350" }).click();
	await expect.poll(() => asked).toEqual(["back", { engine: engine.id, pinnedBuild: old.id }]);

	// The list of models and the table of files say the same about it.
	run = { ...first.run, state: "off" };
	await page.goto("/models");
	const mine = page.getByRole("row", { name: /Mine/ });
	await expect(mine).toContainText("Starts when used");
	await expect(mine).toContainText("llama.cpp b9398");
	await page.goto("/models/machine");
	await expect(row).toContainText("Starts when used");
});

test("find a model on Hugging Face and see what fits before downloading", async ({ page }) => {
	const fit = (verdict: string, note: string) => ({ verdict, note, need: {}, budget: 1, context: 8192 });
	await page.route("**/api/files/search?*", (route) =>
		route.fulfill({
			json: {
				repos: [
					{
						repo: "ggml-org/tiny-GGUF",
						downloads: 52_300,
						likes: 4,
						updated: "2026-12-01T00:00:00Z",
						gated: false,
					},
					{ repo: "someone/locked-GGUF", downloads: 10, likes: 0, updated: null, gated: true },
				],
			},
		}),
	);
	await page.route("**/api/files/repo?*", (route) =>
		route.fulfill({
			json: {
				files: [
					{
						file: "tiny-Q4_K_M.gguf",
						quant: "Q4_K_M",
						bytes: 1.1e9,
						parts: 1,
						fit: fit("fits", "Needs 1.6 GB of 12 GB."),
						have: null,
					},
					{
						file: "tiny-F16.gguf",
						quant: "F16",
						bytes: 9e10,
						parts: 2,
						fit: fit("big", "Needs 96 GB. This machine has 12 GB."),
						have: null,
					},
				],
			},
		}),
	);
	const asked: unknown[] = [];
	await page.route("**/api/files", (route) => {
		if (route.request().method() !== "POST") return route.fallback();
		asked.push(route.request().postDataJSON());
		return route.fulfill({ json: {} });
	});
	await page.goto("/models/machine");
	await page.getByRole("button", { name: "Get a model" }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Search").fill("tiny");
	await expect(dialog.getByRole("button", { name: "someone/locked-GGUF" })).toHaveCount(0);
	await dialog.getByRole("button", { name: "ggml-org/tiny-GGUF" }).click();
	await expect(dialog.getByRole("row", { name: /F16/ })).toContainText("Too big");
	await sound(page);
	await dialog.getByRole("button", { name: /^Download: Q4_K_M/ }).click();
	await expect(dialog).toHaveCount(0);
	expect(asked).toEqual([{ repo: "ggml-org/tiny-GGUF", file: "tiny-Q4_K_M.gguf" }]);
});

test("engines: what is new, a trial, using a build and going back", async ({ page }) => {
	await page.goto("/models/machine");
	const fresh = page.getByRole("row", { name: /b9398/ });
	await expect(page.getByText("14 new commits, up to b9412.")).toBeVisible();
	await page.getByRole("button", { name: "What is new" }).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("keep the prompt cache");
	await dialog.getByRole("button", { name: "Close" }).click();
	await fresh.getByRole("button", { name: "See the answers" }).click();
	await expect(dialog).toContainText("What is 17 times 3?");
	await sound(page);
	await dialog.getByRole("button", { name: "Close" }).click();
	await page.getByRole("button", { name: "Add an engine" }).click();
	await expect(dialog.getByRole("button", { name: "Add engine" })).toBeDisabled();
	await dialog.getByText("Building runs this project's code on my machine.").click();
	await expect(dialog.getByRole("button", { name: "Add engine" })).toBeEnabled();
	await sound(page);
	// A yes is for one engine. Another one asks again, and says what isn't known about it.
	await dialog.getByRole("radio", { name: /^ik_llama\.cpp/ }).press("Space");
	await expect(dialog.getByRole("button", { name: "Add engine" })).toBeDisabled();
	await expect(dialog).toContainText("The hub's makers haven't run ik_llama.cpp with the hub.");
	await sound(page);
	await dialog.getByRole("radio", { name: /^Another repository/ }).press("Space");
	await expect(dialog.getByRole("textbox", { name: "Git repository" })).toBeVisible();
	await sound(page);
	await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("adding an engine: what fits this machine can be chosen, and the rest says why not", async ({
	page,
}) => {
	const real = await (await page.request.get("/api/engines")).json();
	const asked: unknown[] = [];
	const recipes = real.recipes.map((recipe: { id: string }) => ({
		...recipe,
		fits:
			recipe.id === "splash"
				? { ok: false, note: "Needs an Apple silicon Mac" }
				: { ok: ["llama.cpp", "vllm"].includes(recipe.id), note: null },
	}));
	await page.route("**/api/engines", (route) => {
		if (route.request().method() !== "POST") return route.fulfill({ json: { ...real, recipes } });
		asked.push(route.request().postDataJSON());
		return route.fulfill({ status: 201, json: { id: "new" } });
	});
	await page.goto("/models/machine");
	await page.getByRole("button", { name: "Add an engine" }).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog.getByRole("radio")).toHaveCount(3);
	const others = dialog.getByRole("list", { name: "Not for this machine" });
	await expect(others.getByRole("listitem").filter({ hasText: "Splash" })).toContainText(
		"Needs an Apple silicon Mac",
	);
	await expect(dialog.getByRole("link", { name: "Ollama" })).toBeVisible();
	await dialog.getByRole("radio", { name: /^vLLM/ }).press("Space");
	await expect(dialog).toContainText("The hub's makers haven't run vLLM with the hub.");
	await dialog.getByText("Installing runs this project's code on my machine.").click();
	await sound(page);
	await dialog.getByRole("button", { name: "Add engine" }).click();
	await expect(dialog).toHaveCount(0);
	expect(asked).toEqual([
		{
			recipe: "vllm",
			repo: "https://github.com/vllm-project/vllm",
			follow: "tag:v#.#.#",
			autoBuild: false,
			autoPromote: false,
			runsItsCode: true,
		},
	]);
});

test("a build of the newest version that failed can be built again", async ({ page }) => {
	const real = await (await page.request.get("/api/engines")).json();
	const [engine] = real.engines;
	const failed = engine.builds.find((build: { state: string }) => build.state === "failed");
	const upstream = { ...engine.upstream, sha: failed.sha, label: failed.label };
	const machines = { [engine.recipe]: { ...real.machines[engine.recipe], canBuild: true, tools: [] } };
	await page.route("**/api/engines", (route) =>
		route.fulfill({ json: { ...real, machines, engines: [{ ...engine, upstream }] } }),
	);
	let asked = 0;
	await page.route("**/api/engines/*/build", (route) => {
		asked++;
		return route.fulfill({ status: 202, json: { id: failed.id } });
	});
	await page.goto("/models/machine");
	await page.getByRole("button", { name: `Build ${failed.label}`, exact: true }).click();
	await expect.poll(() => asked).toBe(1);
});

test("the first engine: one question, then it says how far it is and when it is ready", async ({ page }) => {
	const first = page.locator('[data-slot="first-engine"]');
	const asked: unknown[] = [];
	let state: "none" | "building" | "failed" | "ready" = "none";
	const real = await (await page.request.get("/api/engines")).json();
	const [engine] = real.engines;
	const build = { ...engine.builds[0], origin: "release", trial: null, error: null };
	await page.route("**/api/engines", async (route) => {
		if (route.request().method() === "POST") {
			asked.push(route.request().postDataJSON());
			return route.fulfill({ status: 201, json: { id: engine.id } });
		}
		const builds = {
			none: [],
			building: [{ ...build, state: "building", progress: 0.4 }],
			failed: [{ ...build, state: "failed", error: "The download answered 503." }],
			ready: [{ ...build, state: "ready" }],
		}[state];
		const now = { ...engine, canRelease: true, builds, current: state === "ready" ? build.id : null };
		const machines = { [engine.recipe]: { ...real.machines[engine.recipe], canRelease: true } };
		return route.fulfill({ json: { ...real, machines, engines: state === "none" ? [] : [now] } });
	});
	await page.route("**/api/engines/*/release", (route) => {
		state = "building";
		return route.fulfill({ status: 202, json: { id: build.id } });
	});
	await page.goto("/models/machine");
	await expect(first).toContainText("These need an engine to run on.");
	await first.getByRole("button", { name: "Get the engine" }).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("github.com/ggml-org/llama.cpp");
	await sound(page);
	await dialog.getByRole("button", { name: "Download and use it" }).click();
	await expect(dialog).toHaveCount(0);
	expect(asked).toEqual([{ recipe: "llama.cpp", autoBuild: false, autoPromote: false, runsItsCode: true }]);
	await page.goto("/models/machine");
	await expect(first).toContainText("Downloading llama.cpp");
	await expect(first).toContainText("40%");
	state = "failed";
	await page.goto("/models/machine");
	await expect(first).toContainText("The download answered 503.");
	// Its answer sets the state too, so it has to be in before the next one is set.
	const asking = page.waitForResponse("**/api/engines/*/release");
	await first.getByRole("button", { name: "Try again" }).click();
	await asking;
	state = "ready";
	await page.goto("/models/machine");
	await expect(page.getByRole("heading", { name: "Model files" })).toBeVisible();
	await expect(first).toHaveCount(0);
});
