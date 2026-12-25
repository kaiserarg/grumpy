// The few pages for signing in. All that comes from someone else goes through `safe`.

export const safe = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const STYLE = `
	:root { color-scheme: light dark; --line: #e5e5e5; --quiet: #636363; --warn: #b45309;
		font: 15px/1.5 "Geist Variable", Geist, Inter, ui-sans-serif, system-ui, sans-serif; color: #0a0a0a; background: #fff; }
	@media (prefers-color-scheme: dark) { :root { --line: #2e2e2e; --quiet: #a3a3a3; --warn: #fbbf24; color: #fafafa; background: #0a0a0a; } }
	* { box-sizing: border-box; margin: 0; }
	main { max-width: 440px; margin: 12vh auto 48px; padding: 0 20px; display: grid; gap: 16px; }
	main.wide { max-width: 640px; margin-top: 48px; }
	h1 { font-size: 22px; line-height: 1.25; letter-spacing: -0.02em; font-weight: 600; text-wrap: balance; }
	h2 { font-size: 15px; font-weight: 600; margin-top: 16px; }
	p, li { overflow-wrap: anywhere; } .quiet { color: var(--quiet); } .warn { color: var(--warn); }
	form { display: grid; gap: 12px; } label { display: grid; gap: 6px; font-weight: 500; }
	input, button { font: inherit; color: inherit; height: 42px; padding: 0 12px; border: 1px solid var(--line); border-radius: 8px; background: transparent; }
	button { cursor: pointer; font-weight: 500; } button.main { background: CanvasText; color: Canvas; border-color: CanvasText; }
	:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
	.row { display: flex; gap: 8px; } .row > * { flex: 1; }
	ul { list-style: none; padding: 0; display: grid; gap: 8px; }
	li { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; }
	li form { flex: none; } li button { height: 34px; } small { display: block; color: var(--quiet); } a { color: inherit; }
	code { font: 13px ui-monospace, Menlo, monospace; }
`;
export const HEADERS = {
	"content-type": "text/html; charset=utf-8",
	"content-security-policy":
		"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
	"x-content-type-options": "nosniff",
	// With "no-referrer", browsers don't say either that a form comes from this very page.
	"referrer-policy": "same-origin",
	"cache-control": "no-store",
};
/** `body` is HTML. */
export const page = (title: string, body: string, wide = false) =>
	`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${safe(title)}</title><style>${STYLE}</style><main${wide ? ' class="wide"' : ""}><h1>${safe(title)}</h1>${body}</main></html>`;

/** The hidden name is for password managers, which keep a key under one. */
export const keyField = (wrong: boolean) => `
	<input type="text" name="username" value="crosstie" autocomplete="username" hidden>
	<label>Your key
		<input type="password" name="key" autocomplete="current-password" required autofocus${wrong ? ' aria-invalid="true" aria-describedby="wrong"' : ""}>
	</label>
	${wrong ? '<p id="wrong" class="warn" role="alert">That isn’t the right key.</p>' : ""}`;
