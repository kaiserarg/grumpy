import { useMe } from "@/lib/me";
import { NotFound } from "./Message";
import { Shell } from "./Shell";

/** Around /admin. Everyone but the business's admins sees the not-found page; the API checks too. */
export function AdminShell() {
	return useMe().me?.admin ? <Shell /> : <NotFound />;
}
