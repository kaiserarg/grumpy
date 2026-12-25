// Extra llama-server arguments a person may set. Everything not listed is refused: many flags read or write files,
// open the network, or run commands (--tools, --log-file, --model-url, --slot-save-path, --rpc ...).
import { cacheTypeNames } from "./fit.ts";

const whole = (min: number, max: number) => (text: string) =>
	/^\d{1,9}$/.test(text) && Number(text) >= min && Number(text) <= max;
const decimal = (min: number, max: number) => (text: string) =>
	/^\d{1,6}(\.\d{1,6})?$/.test(text) && Number(text) >= min && Number(text) <= max;
const one =
	(...words: string[]) =>
	(text: string) =>
		words.includes(text);
const none = null;

const allowed: Record<string, ((text: string) => boolean) | null> = {
	"--threads": whole(1, 1024),
	"--threads-batch": whole(1, 1024),
	"--gpu-layers": (text) => text === "auto" || text === "all" || whole(0, 9999)(text),
	"--batch-size": whole(32, 65_536),
	"--ubatch-size": whole(32, 65_536),
	"--parallel": whole(1, 64),
	"--flash-attn": one("on", "off", "auto"),
	"--cache-type-k": one(...cacheTypeNames),
	"--cache-type-v": one(...cacheTypeNames),
	"--cache-ram": whole(0, 1_000_000),
	"--cache-reuse": whole(0, 65_536),
	"--split-mode": one("none", "layer", "row"),
	"--tensor-split": (text) => /^\d+(\.\d+)?(,\d+(\.\d+)?){0,15}$/.test(text),
	"--main-gpu": whole(0, 64),
	"--fit": one("on", "off"),
	"--n-cpu-moe": whole(0, 9999),
	"--cpu-moe": none,
	"--no-kv-offload": none,
	"--swa-full": none,
	"--no-repack": none,
	"--mlock": none,
	"--no-mmap": none,
	"--temp": decimal(0, 10),
	"--top-k": whole(0, 1_000_000),
	"--top-p": decimal(0, 1),
	"--min-p": decimal(0, 1),
	"--repeat-penalty": decimal(0, 10),
	"--presence-penalty": decimal(0, 10),
	"--frequency-penalty": decimal(0, 10),
	"--rope-freq-base": decimal(0, 999_999),
	"--rope-freq-scale": decimal(0, 1000),
	"--reasoning-budget": whole(0, 1_000_000),
};
const short: Record<string, string> = {
	"-t": "--threads",
	"-tb": "--threads-batch",
	"-ngl": "--gpu-layers",
	"--n-gpu-layers": "--gpu-layers",
	"-b": "--batch-size",
	"-ub": "--ubatch-size",
	"-np": "--parallel",
	"-fa": "--flash-attn",
	"-ctk": "--cache-type-k",
	"-ctv": "--cache-type-v",
	"-cram": "--cache-ram",
	"-sm": "--split-mode",
	"-ts": "--tensor-split",
	"-mg": "--main-gpu",
	"-cmoe": "--cpu-moe",
	"-ncmoe": "--n-cpu-moe",
	"-nkvo": "--no-kv-offload",
	"--temperature": "--temp",
};

/** The arguments with their long names, or what is wrong with them. Takes "--threads 4" and "--threads=4" too. */
export function checkArgs(given: string[]): { args: string[] } | { error: string } {
	const words = given.flatMap((text) => text.trim().split(/[\s=]+/)).filter(Boolean);
	const args: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const word = words[i]!;
		const flag = Object.hasOwn(short, word) ? short[word]! : word;
		if (flag === "-c" || flag === "--ctx-size") return { error: "Set the context in its own field." };
		if (!Object.hasOwn(allowed, flag)) {
			return {
				error: `${word.slice(0, 60)} can't be set here. Allowed: ${Object.keys(allowed).join(", ")}.`,
			};
		}
		if (args.includes(flag)) return { error: `${flag} is there twice.` };
		args.push(flag);
		const check = allowed[flag];
		if (!check) continue;
		const value = words[++i];
		if (value === undefined || !check(value)) {
			return { error: `${flag} can't be ${value === undefined ? "empty" : `"${value.slice(0, 40)}"`}.` };
		}
		args.push(value);
	}
	return { args };
}
