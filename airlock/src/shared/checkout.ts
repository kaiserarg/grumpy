import { z } from "zod";
import { FREE, PLANS } from "./plans";

// Apart from plans.ts, so the pages that show plans don't download the checker.
export const checkoutInput = z.object({
	plan: z.enum(PLANS.map((plan) => plan.id)).refine((id) => id !== FREE.id, "Pick a paid plan"),
	interval: z.enum(["month", "year"]),
});
