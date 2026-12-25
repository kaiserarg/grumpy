import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { signOut } from "@/lib/api";
import { Message } from "./Message";

/** Shown for a workspace that the person isn't in, or not any more. */
export function NoAccess({ email }: { email: string }) {
	return (
		<Message
			title="You can't open this workspace"
			action={
				<div className="flex flex-wrap gap-2">
					<Button asChild>
						<Link to="/">Go to your workspaces</Link>
					</Button>
					<Button
						variant="outline"
						onClick={() => signOut(`/login?${new URLSearchParams({ next: location.pathname })}`)}
					>
						Use another account
					</Button>
				</div>
			}
		>
			You're signed in as <span className="break-all">{email}</span>. The workspace may have been
			deleted, or that account isn't a member of it.
		</Message>
	);
}
