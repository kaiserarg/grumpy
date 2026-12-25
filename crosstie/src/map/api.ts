// What the pages ask for, on this machine and in the cloud. It only reads.

import type { Crosstie } from "../types.ts";

export type Projects = {
	all(): Promise<{ name: string; pieces: number }[]>;
	open(name: string): Promise<Crosstie | null>;
};

/** Null for what isn't answered here. */
export async function answerMap(
	path: string,
	asked: URLSearchParams,
	projects: Projects,
): Promise<{ status: number; body: unknown } | null> {
	const good = (body: unknown) => ({ status: 200, body });
	if (path === "/api/projects")
		return good((await projects.all()).map(({ name, pieces }) => ({ name, pieces })));
	if (!["/api/picture", "/api/pages", "/api/page"].includes(path)) return null;
	const memory = await projects.open(asked.get("project") ?? "");
	if (!memory) return { status: 404, body: { error: "There is no such project." } };
	if (path === "/api/picture") return good(await memory.picture(asked.get("on") ?? undefined));
	if (path === "/api/pages") return good(await memory.pages());
	return good(await memory.page(asked.get("page") ?? ""));
}
