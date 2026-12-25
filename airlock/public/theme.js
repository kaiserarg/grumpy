// Loaded before the page is drawn, so a dark screen never flashes white. A file rather than an
// inline script, so the content security policy can stay strict. The choice is saved by next-themes.
(() => {
	let theme = "system";
	try {
		theme = localStorage.getItem("theme") ?? theme;
	} catch {}
	if (theme === "system") {
		theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
	}
	document.documentElement.classList.add(theme);
	document.documentElement.style.colorScheme = theme;
})();
