import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

export function ThemeSelect() {
	const { theme, setTheme } = useTheme();
	// Pages built to HTML can't know the choice, so it shows once the page has come alive.
	const alive = useSyncExternalStore(
		() => () => {},
		() => true,
		() => false,
	);
	return (
		<NativeSelect
			aria-label="Theme"
			size="sm"
			value={alive ? theme : "system"}
			onChange={(event) => setTheme(event.target.value)}
		>
			<NativeSelectOption value="system">System theme</NativeSelectOption>
			<NativeSelectOption value="light">Light</NativeSelectOption>
			<NativeSelectOption value="dark">Dark</NativeSelectOption>
		</NativeSelect>
	);
}
