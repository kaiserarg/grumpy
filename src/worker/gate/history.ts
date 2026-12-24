import { FREE } from "../../shared/plans";
import { planOf } from "../billing";

/** For how many days a workspace's history is kept. */
export async function historyDaysOf(db: D1Database, workspaceId: string) {
	const plan = await planOf(db, workspaceId);
	return plan.id === FREE.id ? 7 : 365;
}
