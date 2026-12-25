import type { Kind, RunRequest } from "../../shared/llm.ts";

/** What kind of work this is, by rule. No model call, well under a millisecond. */
export function kindOf(request: RunRequest): Kind {
	return request.tools?.length ? "agent" : "quick";
}
