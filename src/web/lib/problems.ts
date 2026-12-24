import type { ProblemInput } from "../../shared/problems";
import { ApiError } from "./api";
import { PageLoadError } from "./page";

const sent = new Set<string>();

/**
 * Tells the business's admins that a page crashed. A refused request or a missing file is part of
 * normal life and has its own message on the page, so those don't count.
 */
export function reportProblem(error: unknown) {
	if (!import.meta.env.PROD || error instanceof ApiError || error instanceof PageLoadError) return;
	const { name, message, stack = "" } = error instanceof Error ? error : new Error(String(error));
	const problem: ProblemInput = {
		place: location.pathname,
		message: `${name}: ${message}`.slice(0, 1000),
		stack: stack.slice(0, 10_000),
	};
	// A page that breaks on every frame says so once, and one visit never sends more than a few.
	if (sent.has(problem.message) || sent.size >= 5) return;
	sent.add(problem.message);
	fetch("/api/problems", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(problem),
		keepalive: true,
	}).catch(() => {});
}

/** Reports what nothing else caught. Browser extensions also end up here, so only our own files count. */
export function watchForProblems() {
	const ours = (error: unknown) =>
		error instanceof Error && error.stack?.includes(`${location.origin}/assets/`);
	addEventListener("error", ({ error }) => ours(error) && reportProblem(error));
	addEventListener("unhandledrejection", ({ reason }) => ours(reason) && reportProblem(reason));
}
