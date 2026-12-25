export type Topic =
	| "models"
	| "providers"
	| "conversations"
	| "answers" // an answer being written; data: Grown in shared/chat.ts
	| "usage"
	| "logs" // reading what Claude Code and Codex keep
	| "quotas"
	| "routing" // data: { chosen, kind } of a request that was just routed
	| "engines"
	| "builds" // data may be { line } of build output
	| "files" // downloads; data: { got, bytes }
	| "projects"
	| "tasks"
	| "runs" // data: the new run event
	| "approvals"
	| "landings"
	| "memory"
	| "views" // a page from the memory grew, was saved or was deleted
	| "apps"
	| "settings"
	| "notices";
export type LiveEvent = { topic: Topic; id?: string; data?: unknown };
