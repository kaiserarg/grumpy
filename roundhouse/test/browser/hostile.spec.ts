import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, sound, test } from "./base.ts";

test("a repository whose settings start programs says so before it is added", async ({ page }) => {
	const path = mkdtempSync(join(tmpdir(), "rh-filter-"));
	const git = (...args: string[]) =>
		execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd: path });
	try {
		git("init", "-q", "-b", "main");
		git("commit", "-q", "--allow-empty", "-m", "Start");
		git("config", "filter.keys.clean", `/opt/tools/${"long-".repeat(20)}clean --file %f`);
		await page.goto("/board");
		await page.locator("[data-slot=bar] [data-slot=select-trigger]").click();
		await page.getByRole("option", { name: "Add a project" }).click();
		await page.getByRole("combobox", { name: "Folder" }).fill(path);
		// The suggestions for nothing typed go away once those for this path are there: it is the only one.
		await expect(page.getByRole("option")).toHaveCount(0);
		await page.getByRole("button", { name: "Continue" }).click();
		await expect(page.getByText("filter.keys.clean")).toBeVisible();
		await sound(page);
		if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
		await page.getByRole("button", { name: "Let them run, and add it" }).click();
		await expect(page).toHaveURL(/\/board\/.+/);
	} finally {
		rmSync(path, { recursive: true, force: true });
	}
});
