import { SettingsPage } from "@/components/SettingsLayout";
import { useMe } from "@/lib/me";

export function Profile() {
	const { me } = useMe();
	return (
		<SettingsPage title="Profile">
			<p className="text-sm">
				{me?.user.name} · {me?.user.email}
			</p>
		</SettingsPage>
	);
}
