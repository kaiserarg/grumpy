// Before anything is drawn, so that a dark page doesn't flash white. lib/theme.ts writes what this reads.
try {
	const theme = localStorage.getItem("theme");
	if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
} catch {
	// No storage: as the system has it.
}
