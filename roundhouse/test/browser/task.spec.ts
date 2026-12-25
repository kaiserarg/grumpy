import { expect, sound, test } from "./base.ts";

const at = (number: number, view?: string) => `/board/downloads/${number}${view ? `?view=${view}` : ""}`;

for (const [size, scheme] of [
	[1440, "light"],
	[1440, "dark"],
	[390, "light"],
	[390, "dark"],
] as const) {
	test(`tasks in every state at ${size}, ${scheme}`, async ({ page }) => {
		test.slow();
		await page.setViewportSize({ width: size, height: 900 });
		await page.emulateMedia({ colorScheme: scheme });
		for (const path of [
			at(2),
			at(3, "changes"),
			at(3, "checks"),
			at(4),
			at(5),
			at(6, "changes"),
			at(6, "checks"),
		]) {
			await page.goto(path);
			await expect(page.getByRole("tabpanel")).not.toBeEmpty();
			await expect(page.locator("[aria-busy]")).toHaveCount(0);
			await sound(page);
		}
	});
}

test.describe(() => {
	test.use({ mayRefuse: true });
	test("a task that isn't there", async ({ page }) => {
		await page.goto(at(99));
		await expect(page.getByText("There is no such task.")).toBeVisible();
		await sound(page);
		await page.getByRole("link", { name: "Back to the board" }).click();
		await expect(page).toHaveURL(/\/board$/);
	});
});

test("answer an agent that asks to run a command", async ({ page }) => {
	await page.goto(at(2));
	const ask = page.getByRole("region", { name: "Waits for you" });
	await expect(ask).toContainText("Agent 1 wants to run a command");
	await expect(ask).toContainText("pnpm add -D fake-timers");
	await expect(ask).toContainText("The test for the time left has to move the clock.");
	const [sent] = await Promise.all([
		page.waitForRequest((request) => request.url().endsWith("/api/approvals/ask-1")),
		ask.getByRole("button", { name: "Once" }).click(),
	]);
	expect(sent.postDataJSON()).toEqual({ answer: "yes" });
	await expect(ask).toHaveCount(0);
});

test("what an agent did: folded, with the failure open", async ({ page }) => {
	await page.goto(at(2));
	const log = page.getByRole("log");
	await expect(log.getByText("ReferenceError: paused is not defined")).toBeVisible();
	await expect(log).toContainText("Failed (1)");
	await expect(log.getByText("Read src/queue.ts")).toBeHidden();
	await log.getByText("Looked at 3 things").click();
	await expect(log.getByText("Read src/queue.ts")).toBeVisible();
	await expect(log.getByText("The queue holds the state")).toBeHidden();
	await log.getByText("Thought about it").click();
	await expect(log.getByText("The queue holds the state")).toBeVisible();
});

test("a model has its name, also when the names come after the steps", async ({ page }) => {
	let answer = () => {};
	const asked = new Promise<void>((resolve) => {
		answer = resolve;
	});
	await page.route("**/api/models", async (route) => {
		await asked;
		await route.continue();
	});
	await page.goto(at(2));
	const log = page.getByRole("log");
	await expect(log).toContainText("anthropic/claude-opus-5-6");
	answer();
	await expect(log).toContainText("Claude Opus 5.6");
	await expect(log).not.toContainText("anthropic/");
});

test("a run is watched as it goes", async ({ page }) => {
	// In place of the hub's stream, one the test can send on.
	await page.addInitScript(() => {
		window.EventSource = class {
			constructor() {
				(window as unknown as { stream: unknown }).stream = this;
			}
		} as unknown as typeof EventSource;
	});
	await page.setViewportSize({ width: 1280, height: 1100 }); // the question above it takes room
	await page.goto(at(2));
	const log = page.getByRole("log");
	await expect(log).toContainText("Will do");
	const tell = (id: number, step: object, run = "run-2") =>
		page.evaluate(
			(event) =>
				(
					window as unknown as { stream: { onmessage: (message: { data: string }) => void } }
				).stream.onmessage({ data: JSON.stringify(event) }),
			{ topic: "runs", id: run, data: { id, run, task: 2, at: new Date().toISOString(), step } },
		);
	await tell(0, { type: "delta", of: "said", text: "Now the " });
	await tell(0, { type: "delta", of: "said", text: "button." });
	await expect(log.getByText("Now the button.")).toBeVisible();
	await tell(900_001, { type: "said", text: "Now the button." });
	await tell(900_002, { type: "tool", id: "live", kind: "command", title: "pnpm test" });
	await tell(0, { type: "delta", of: "live", text: "3 passed" });
	await tell(900_003, { type: "said", text: "From someone else's run" }, "run-4");
	await expect(log.getByText("3 passed")).toBeVisible();
	await expect(log).toContainText("Running");
	await expect(log.getByText("Now the button.")).toHaveCount(1);
	await expect(log.getByText("someone else")).toHaveCount(0);
	// It stays at the end while things come in, until someone scrolls up to read.
	const fromEnd = () => log.evaluate((pane) => pane.scrollHeight - pane.scrollTop - pane.clientHeight);
	for (let index = 0; index < 20; index++)
		await tell(900_010 + index, { type: "said", text: `Line ${index}` });
	await expect(log.getByText("Line 19")).toBeInViewport();
	expect(await fromEnd()).toBeLessThan(4);
	await log.evaluate((pane) => pane.scrollTo(0, 0));
	await expect(page.getByRole("button", { name: "Latest" })).toBeVisible();
	await tell(900_050, { type: "said", text: "One more" });
	await expect(log.getByText("One more")).toHaveCount(1);
	expect(await log.evaluate((pane) => pane.scrollTop)).toBe(0);
	await page.getByRole("button", { name: "Latest" }).click();
	await expect(log.getByText("One more")).toBeInViewport();
});

test("a run of five thousand steps opens at its end", async ({ page }) => {
	await page.goto(at(1, "run"));
	const log = page.getByRole("log");
	await expect(log).toContainText("Finished");
	await expect(log.getByText("Downloads go on after a break.")).toBeInViewport();
	expect(await log.locator("> *").count()).toBeLessThan(300);
	await log.getByRole("button", { name: /earlier steps/ }).press("Enter");
	await expect.poll(() => log.locator("> *").count()).toBeGreaterThan(1000);
});

test("comment on a line, send the work back, and find an older try", async ({ page }) => {
	await page.goto(at(3));
	const review = page.getByRole("region", { name: "Waits for you" });
	await expect(review).toContainText("Ready for your review");
	// Reviewing starts at the changes. The long file is folded.
	await expect(page.getByRole("tab", { name: "Changes" })).toHaveAttribute("aria-selected", "true");
	const long = page.getByRole("region", { name: "src/tables.ts" });
	await expect(long.getByText("[12, 84]")).toHaveCount(0);
	await long.getByRole("button", { name: /src\/tables.ts/, expanded: false }).click();
	await expect(long.getByText("[12, 84]")).toBeVisible();
	await expect(page.getByText("was docs/usage.md")).toBeVisible();

	const file = page.getByRole("region", { name: "src/resume.ts" });
	await expect(file.locator("mark").first()).toBeVisible();
	await file.getByRole("button", { name: "6", exact: true }).last().click();
	await page.keyboard.type("Use the block size from the header.");
	await file.getByRole("button", { name: "Add comment" }).click();
	await expect(file.locator("[data-slot=remark]")).toHaveText("Use the block size from the header.");
	await page.getByRole("radio", { name: "Side by side" }).press("Space");
	await expect(file.locator("[data-slot=remark]")).toHaveCount(1);
	// By keyboard, for the whole file. A reload loses nothing.
	await file.getByRole("button", { name: "Comment on src/resume.ts" }).press("Enter");
	await page.keyboard.type("Say what a block is.");
	await file.getByRole("button", { name: "Add comment" }).press("Enter");
	await page.reload();
	await expect(file.locator("[data-slot=remark]")).toHaveCount(2);

	await expect(review).toContainText("2 comments to send back with the work.");
	await page.getByRole("button", { name: "Send back with 2 comments" }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("What should change").fill("Nearly there.");
	await sound(page);
	const [sent] = await Promise.all([
		page.waitForRequest((request) => request.url().endsWith("/back")),
		dialog.getByRole("button", { name: "Send back" }).click(),
	]);
	const { note } = sent.postDataJSON() as { note: string };
	expect(note).toMatch(/^Nearly there\.\n\nsrc\/resume\.ts, line 6: `.+`\nUse the block size/);
	expect(note).toContain("src/resume.ts: Say what a block is.");
	await expect(review).toHaveCount(0);
	await expect(page.locator("[data-slot=remark]")).toHaveCount(0);

	await page.getByRole("tab", { name: "What it did" }).click();
	await expect(page.getByRole("log")).toContainText("The rounding was the wrong way.");
	await page.getByRole("button", { name: /Try 2, Agent 2/ }).click();
	await page.getByRole("option", { name: /Try 1, Agent 2/ }).click();
	await expect(page.getByRole("log")).toContainText("it looks at whole blocks only");
	await page.getByRole("tab", { name: "Checks" }).click();
	await page.getByRole("button", { name: /Passed/ }).click();
	await page.getByRole("option", { name: /Failed/ }).click();
	await expect(page.getByText("AssertionError: expected 1572864 to be 1048576")).toBeInViewport();
});

test("land it", async ({ page }) => {
	await page.goto(at(7));
	await page.getByRole("button", { name: "Land it" }).click();
	await expect(page.getByText("In line to land.")).toBeVisible();
	await expect(page.getByRole("button", { name: "Land it" })).toHaveCount(0);
	await expect(page.getByRole("listitem").filter({ hasText: "Checks" }).first()).toContainText("In line");
});

test("answer one that is stuck, and give it to another worker", async ({ page }) => {
	await page.goto(at(4));
	const stuck = page.getByRole("region", { name: "Waits for you" });
	await expect(stuck).toContainText("Which one counts");
	await stuck.getByLabel("Your answer").fill("The one in src.");
	await stuck.getByRole("button", { name: "Answer and go on" }).click();
	await expect(stuck).toHaveCount(0);

	const side = page.getByRole("complementary", { name: "About the task" });
	await side.getByRole("button", { name: "Change" }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("button", { name: /Worker/ }).click();
	await page.getByRole("option", { name: /^Codex/ }).click();
	await expect(dialog.getByRole("button", { name: /Model/ })).toHaveCount(0);
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(dialog).toHaveCount(0);
	await expect(side).toContainText("Codex");
});

test("say what done means, what it waits for, and leave a word for the next agent", async ({ page }) => {
	await page.goto(at(5));
	await page.getByRole("button", { name: "Edit" }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("What done means").fill("Up to five downloads show.");
	await dialog.getByRole("button", { name: /Don't wait for #2/ }).click();
	await dialog.getByRole("button", { name: /Waits for/ }).click();
	await page.getByRole("option", { name: /^#6/ }).click();
	await sound(page);
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(dialog).toHaveCount(0);
	const side = page.getByRole("complementary", { name: "About the task" });
	await expect(side).toContainText("Up to five downloads show.");
	await expect(side.getByRole("link", { name: /^#6/ })).toBeVisible();
	await expect(side.getByRole("link", { name: /^#2/ })).toHaveCount(0);
	await page.getByLabel("Write to the next agent").fill("macOS first.");
	await page.keyboard.press("ControlOrMeta+Enter");
	await expect(page.getByText("Kept for the next agent.")).toBeVisible();
	await expect(page.getByLabel("Write to the next agent")).toHaveValue("");
});
