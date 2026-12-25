import type { WorkerName } from "../../shared/board.ts";
import type { Worker } from "../board/worker.ts";
import { claudeCode } from "./claude-code.ts";
import { codex } from "./codex.ts";
import { hubWorker } from "./loop.ts";

/** Who can work on tasks. Each has its own file. */
export const workers: Partial<Record<WorkerName, Worker>> = {
	hub: hubWorker,
	"claude-code": claudeCode,
	codex,
};
