// Light, dark, or as the system has it. Kept in this browser; public/theme.js reads it before the page is drawn.
export type Theme = "system" | "light" | "dark";

export function theme(): Theme {
	const now = document.documentElement.dataset.theme;
	return now === "light" || now === "dark" ? now : "system";
}

export function setTheme(next: Theme) {
	if (next === "system") delete document.documentElement.dataset.theme;
	else document.documentElement.dataset.theme = next;
	try {
		if (next === "system") localStorage.removeItem("theme");
		else localStorage.setItem("theme", next);
	} catch {
		// It holds until the page is loaded again.
	}
}
