import { Outlet } from "react-router";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useMe } from "@/lib/me";
import { ErrorNote, Loading } from "./app";

/** Around every page that needs to know who is signed in. Waits until that is known. */
export function AppFrame() {
	const { loading, error } = useMe();
	if (loading) {
		return (
			<div className="px-4">
				<Loading />
			</div>
		);
	}
	if (error) {
		return (
			<main className="p-8">
				<ErrorNote>{error.message}</ErrorNote>
			</main>
		);
	}
	return (
		<TooltipProvider>
			<Outlet />
		</TooltipProvider>
	);
}
