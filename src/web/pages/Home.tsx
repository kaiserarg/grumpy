import { Link } from "react-router";
import { Page } from "@/components/app";
import { Button } from "@/components/ui/button";
import { useApi } from "@/lib/hooks";
import { useWorkspace } from "@/lib/me";
import type { Member } from "../../shared/schemas";

/** Stands in until the product has a first screen of its own. */
export function Home() {
	const workspace = useWorkspace();
	const { data } = useApi<{ members: Member[] }>(`/workspaces/${workspace.id}/members`);
	const isAlone = data?.members.length === 1;
	return (
		<Page title="Home">
			<div className="max-w-md py-8 md:py-16">
				<h2 className="text-2xl font-semibold tracking-tight text-balance wrap-anywhere">
					Welcome to {workspace.name}
				</h2>
				{isAlone && (
					<>
						<p className="mt-3 text-muted-foreground">
							It's just you here so far. Invite the people you work with, and decide what each of
							them can change.
						</p>
						<Button className="mt-6" asChild>
							<Link to={`/w/${workspace.id}/settings/members`}>Invite people</Link>
						</Button>
					</>
				)}
			</div>
		</Page>
	);
}
