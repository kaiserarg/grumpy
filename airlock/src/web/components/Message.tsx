import type { ReactNode } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { useTitle } from "@/lib/page";
import { Heading } from "./Heading";

/** A page that only says something, and offers a way on. */
export function Message({
	title,
	children,
	action,
}: {
	title: string;
	children: ReactNode;
	action: ReactNode;
}) {
	useTitle(title);
	return (
		<main className="mx-auto flex min-h-[70svh] max-w-md flex-col items-start justify-center gap-6 p-6">
			<div className="space-y-2">
				<Heading className="text-2xl font-semibold tracking-tight">{title}</Heading>
				<p className="text-muted-foreground">{children}</p>
			</div>
			{action}
		</main>
	);
}

export function NotFound() {
	return (
		<Message
			title="Page not found"
			action={
				<Button asChild>
					<Link to="/">Go to the start page</Link>
				</Button>
			}
		>
			The address may be mistyped, or the page may have moved.
		</Message>
	);
}

/** Where deleting an account ends, after a full load that forgets the account. */
export function Deleted() {
	return (
		<Message
			title="Your account is deleted"
			action={
				<Button asChild>
					<Link to="/">Go to the start page</Link>
				</Button>
			}
		>
			The workspaces that only you were in are gone too.
		</Message>
	);
}
