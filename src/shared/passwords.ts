/** Words that people often make a password from, by adding digits, signs or a capital. */
const COMMON = new Set(
	`password passwort passw motdepasse contrasena senha parola mypassword newpassword
	iloveyou loveyou ilovejesus welcome welcomeback letmein changeme change default secret topsecret
	admin administrator adminadmin superuser sysadmin login guest testing testtest test trustno
	football baseball basketball softball volleyball soccer liverpool arsenal chelsea barcelona
	princess sunshine superman batman spiderman pokemon starwars dragon monkey shadow master
	michael jennifer jessica charlie butterfly chocolate cheese computer internet samsung google
	facebook linkedin whatsapp minecraft blink whatever nothing something forever freedom
	summer winter spring autumn january february september october november december
	monday tuesday wednesday thursday friday saturday sunday abc abcd qwerty azerty`.split(/\s+/),
);

/** Rows and zigzags that fingers run along. */
const RUNS = [
	"01234567890",
	"abcdefghijklmnopqrstuvwxyz",
	"qwertyuiop",
	"asdfghjkl",
	"zxcvbnm",
	"azertyuiop",
	"qsdfghjklm",
	"qwertzuiop",
	"1q2w3e4r5t6y7u8i9o0p",
	"1qaz2wsx3edc4rfv5tgb6yhn7ujm",
].flatMap((run) => [run, [...run].reverse().join("")]);

const LOOKALIKES: Record<string, string> = {
	"0": "o",
	"1": "i",
	"3": "e",
	"4": "a",
	"5": "s",
	"7": "t",
	"@": "a",
	$: "s",
	"!": "i",
};

const lettersOf = (text: string) =>
	[...text]
		.map((char) => LOOKALIKES[char] ?? char)
		.join("")
		.replace(/[^\p{L}]/gu, "");

/** "Passw0rd-2024!" is "password": without what is around it, signs in it, and repeats of it. */
function wordIn(password: string) {
	const word = lettersOf(password.toLowerCase().replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ""));
	const repeat = (word + word).indexOf(word, 1);
	return word.slice(0, repeat);
}

const isRun = (password: string) => {
	const chars = password.toLowerCase();
	let breaks = 0;
	for (let i = 1; i < chars.length; i++) {
		const pair = chars.slice(i - 1, i + 1);
		if (pair[0] !== pair[1] && !RUNS.some((run) => run.includes(pair))) breaks++;
	}
	return breaks <= chars.length / 5;
};

const HINT = "Try three or four words that have nothing to do with each other.";

/** Why a password is easy to guess, in words for the person who chose it, or null when it isn't. */
export function weakness(password: string, email?: string): string | null {
	if (/^[\d\s./-]+$/.test(password)) return `Only digits are easy to guess. ${HINT}`;
	if (new Set(password.toLowerCase()).size < 5 || isRun(password)) {
		return `Repeated or neighboring keys are easy to guess. ${HINT}`;
	}
	const word = wordIn(password);
	if (COMMON.has(word)) return `Many people use a password like this one. ${HINT}`;
	if (email) {
		const [name = "", domain = ""] = email.toLowerCase().split("@");
		const own = [name, email.toLowerCase(), domain, domain.split(".")[0] ?? ""];
		if (word && own.some((text) => text && word === wordIn(text))) {
			return `That's too close to your email address. ${HINT}`;
		}
	}
	return null;
}
