import type { WorkerName } from "../../shared/board.ts";
import type { Worker } from "../board/worker.ts";

/** Who can work on tasks. Each has its own file. */
export const workers: Partial<Record<WorkerName, Worker>> = {};
