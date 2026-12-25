import type { TaskState } from "./board.ts";

/** A task that waits for a person. */
export type Need = {
	task: number;
	number: number;
	title: string;
	project: string;
	projectName: string;
	/** A command to allow, a question or a breakdown, or finished work to look at. */
	why: "yes" | "stuck" | "look";
	stuck: string | null;
	since: string;
};
/** A task on which a run or a trip through the checks ended, as it stands now. */
export type Happened = {
	task: number;
	number: number;
	title: string;
	project: string;
	projectName: string;
	state: TaskState;
	stuck: string | null;
	at: string;
	/** Runs that ended in this time, and what they cost. */
	tries: number;
	cost: number;
	/** The first line of what its agent said it did. */
	note: string | null;
};
export type Overview = {
	needs: Need[];
	happened: Happened[];
	/** There was more than fits. */
	more: boolean;
	projects: {
		id: string;
		name: string;
		agents: number;
		working: number;
		ready: number;
		/** In this time, as is `cost`. */
		landed: number;
		cost: number;
		idle: string | null;
	}[];
};
