import { Page } from "@/components/app";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";

export function Home() {
	return (
		<Page title="Home">
			<Empty>
				<EmptyHeader>
					<EmptyTitle>Nothing here yet</EmptyTitle>
					<EmptyDescription>The app's first screen goes here.</EmptyDescription>
				</EmptyHeader>
			</Empty>
		</Page>
	);
}
