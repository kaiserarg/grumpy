import { expect, sound, test } from "./base.ts";

const pages = ["chat", "board", "memory", "models", "usage", "settings"];

for (const colorScheme of ["light", "dark"] as const) {
	for (const width of [1440, 390]) {
		for (const path of pages) {
			test(`${path}, ${width} wide, ${colorScheme}`, async ({ page }) => {
				await page.emulateMedia({ colorScheme });
				await page.setViewportSize({ width, height: 900 });
				await page.goto(`/${path}`);
				await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
				await sound(page);
			});
		}
	}
}
