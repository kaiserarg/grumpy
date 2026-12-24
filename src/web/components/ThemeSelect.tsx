import { useTheme } from "next-themes";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

export function ThemeSelect() {
	const { theme, setTheme } = useTheme();
	return (
		<NativeSelect
			aria-label="Theme"
			size="sm"
			value={theme}
			onChange={(event) => setTheme(event.target.value)}
		>
			<NativeSelectOption value="system">System theme</NativeSelectOption>
			<NativeSelectOption value="light">Light</NativeSelectOption>
			<NativeSelectOption value="dark">Dark</NativeSelectOption>
		</NativeSelect>
	);
}
