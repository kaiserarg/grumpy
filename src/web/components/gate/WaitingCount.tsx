import { SidebarMenuBadge } from "@/components/ui/sidebar";
import { useOperations } from "@/lib/operations";
import { useTabCount } from "@/lib/page";

/** How many operations wait for a person, in the menu on every page and in the tab's name. */
export function WaitingCount() {
	const { data, more } = useOperations({ states: ["waiting"] });
	useTabCount(data?.length ?? 0);
	if (!data?.length) return null;
	return (
		<SidebarMenuBadge className="bg-signal text-signal-foreground peer-hover/menu-button:text-signal-foreground peer-data-active/menu-button:text-signal-foreground">
			{data.length}
			{more && "+"}
			<span className="sr-only"> waiting</span>
		</SidebarMenuBadge>
	);
}
