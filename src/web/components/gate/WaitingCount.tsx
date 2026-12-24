import { SidebarMenuBadge } from "@/components/ui/sidebar";
import { useOperations } from "@/lib/operations";

/** How many operations wait for a person, in the menu on every page. */
export function WaitingCount() {
	const { data, more } = useOperations({ states: ["waiting"] });
	if (!data?.length) return null;
	return (
		<SidebarMenuBadge className="bg-signal text-signal-foreground peer-hover/menu-button:text-signal-foreground peer-data-active/menu-button:text-signal-foreground">
			{data.length}
			{more && "+"}
			<span className="sr-only"> waiting</span>
		</SidebarMenuBadge>
	);
}
