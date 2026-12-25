import { z } from "zod";
import type { TaskState } from "./board.ts";

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Give a time, such as 02:30.");

export const RepeatEdit = z
	.object({
		title: z.string().trim().min(1, "Say what the task is.").max(200),
		doneWhen: z.string().max(20_000),
		/** 1 is Monday: "12345" on weekdays. */
		days: z.string().regex(/^(?!.*(.).*\1)[1-7]{1,7}$/, "Choose at least one day."),
		/** On the person's clock. */
		at: clock,
		enabled: z.boolean(),
	})
	.partial()
	.strict();
export type RepeatEdit = z.infer<typeof RepeatEdit>;
export const NewRepeat = RepeatEdit.required({ title: true, days: true, at: true });
export type NewRepeat = z.infer<typeof NewRepeat>;

export type Repeat = {
	id: number;
	project: string;
	title: string;
	doneWhen: string;
	days: string;
	at: string;
	enabled: boolean;
	nextAt: string;
	/** The task it made last, unless that was deleted. */
	last: { number: number; state: TaskState } | null;
};
