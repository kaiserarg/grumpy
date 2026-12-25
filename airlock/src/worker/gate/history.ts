import { planOf } from "../billing";

/** For how many days a workspace's history is kept. */
export async function historyDaysOf(db: D1Database, workspaceId: string) {
	return (await planOf(db, workspaceId)).historyDays;
}
