/** No vowels, so codes can't spell much, and no letters that look alike. */
const letters = "BCDFGHJKMNPRSTWXYZ";
/** Still rude without vowels. */
const rude = new Set([
	"FCKR",
	"FCKS",
	"FCKD",
	"SHTS",
	"SHTT",
	"CNTS",
	"DCKS",
	"BTCH",
	"NGGR",
	"NGRS",
	"FGTS",
	"KKKK",
	"TWTS",
	"WNKR",
	"CCKS",
]);

export function newCode(): string {
	for (;;) {
		let code = "";
		while (code.length < 4) {
			const n = crypto.getRandomValues(new Uint8Array(1))[0];
			// Skip the uneven tail so every letter is equally likely.
			if (n < 256 - (256 % letters.length)) {
				code += letters[n % letters.length];
			}
		}
		if (!rude.has(code) && !code.includes("KKK")) {
			return code;
		}
	}
}

/** Tidies a typed code. Null when it can't be one. */
export function readCode(value: string): string | null {
	const code = value.toUpperCase();
	return code.length === 4 && [...code].every((c) => letters.includes(c)) ? code : null;
}
