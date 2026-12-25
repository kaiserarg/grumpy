import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// Each test file has a database of its own, and none of them is that of whoever runs the tests.
const home = mkdtempSync(join(tmpdir(), "crosstie-home-"));
process.env.CROSSTIE_HOME = home;
afterAll(() => rmSync(home, { recursive: true, force: true }));
