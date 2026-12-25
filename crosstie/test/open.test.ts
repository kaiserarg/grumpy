import { expect, test } from "vitest";
import { open } from "../src/index.ts";

test("opening a folder that isn't in git fails", async () => {
	await expect(open("/")).rejects.toThrow();
});
