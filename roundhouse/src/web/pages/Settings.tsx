import { Page } from "../ui/index.tsx";
import Apps from "./settings/Apps.tsx";
import Plans from "./settings/Plans.tsx";

export default function Settings() {
	return (
		<Page title="Settings">
			<Apps />
			<Plans />
		</Page>
	);
}
