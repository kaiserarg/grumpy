import { Component, type ReactNode, Suspense } from "react";
import { useLocation } from "react-router";
import { Button } from "@/components/ui/button";
import { PageLoadError } from "@/lib/page";
import { reportProblem } from "@/lib/problems";
import { Message } from "./Message";

class Boundary extends Component<{ place: string; children: ReactNode }, { error?: Error }> {
	override state: { error?: Error } = {};
	static getDerivedStateFromError(error: Error) {
		return { error };
	}
	override componentDidCatch(error: Error) {
		reportProblem(error);
	}
	override componentDidUpdate(before: { place: string }) {
		// Going to another page is a way out of a broken one.
		if (before.place !== this.props.place && this.state.error) this.setState({ error: undefined });
	}
	override render() {
		const { error } = this.state;
		if (!error) return this.props.children;
		const outdated = error instanceof PageLoadError;
		return (
			<div role="alert">
				<Message
					title={outdated ? "This page didn't load" : "Something went wrong"}
					action={
						<div className="flex flex-wrap gap-2">
							<Button onClick={() => location.reload()}>Reload</Button>
							<Button variant="outline" asChild>
								<a href="/">Go to the start page</a>
							</Button>
						</div>
					}
				>
					{outdated
						? "A new version may have come out while this tab was open. Reload to get it. If that doesn't help, check your connection."
						: "The page hit a problem it couldn't recover from. Reloading usually helps."}
				</Message>
			</div>
		);
	}
}

/** Shows `fallback` while a page downloads, and a way back if the page can't load or breaks. */
export function PageBoundary({
	fallback = null,
	children,
}: {
	fallback?: ReactNode;
	children: ReactNode;
}) {
	return (
		<Boundary place={useLocation().key}>
			<Suspense fallback={fallback}>{children}</Suspense>
		</Boundary>
	);
}
