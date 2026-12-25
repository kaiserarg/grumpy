import { RegExpMatcher, englishDataset, englishRecommendedTransformers, DataSet } from "obscenity";

export type FilterLevel = "strict" | "slurs";

/** Words that are never fine, even between friends. */
const slurs = new Set([
	"abo",
	"abeed",
	"africoon",
	"arabush",
	"boonga",
	"chingchong",
	"chink",
	"dyke",
	"fag",
	"kike",
	"negro",
	"nigger",
	"rape",
	"retard",
	"spastic",
	"tranny",
]);

/** Harmless words that the word list trips over. */
const fine = ["assort"];

const build = (keep: (word: string) => boolean): RegExpMatcher =>
	new RegExpMatcher({
		...new DataSet<{ originalWord: string }>()
			.addAll(englishDataset)
			.removePhrasesIf((p) => !keep(p.metadata?.originalWord ?? ""))
			.addPhrase((p) =>
				fine.reduce((all, w) => all.addWhitelistedTerm(w), p.setMetadata({ originalWord: "" })),
			)
			.build(),
		...englishRecommendedTransformers,
	});

const matchers: Partial<Record<FilterLevel, RegExpMatcher>> = {};

/** Joins letters that were spaced out to dodge the filter, like "b a d". */
const joinSpaced = (text: string): string =>
	text.replaceAll(
		/(?<![\p{L}\p{N}])[\p{L}\p{N}@$!](?:[\s.\-_*]+[\p{L}\p{N}@$!](?![\p{L}\p{N}])){2,}/gu,
		(m) => m.replaceAll(/[\s.\-_*]+/g, ""),
	);

export function isRude(text: string, level: FilterLevel): boolean {
	const matcher = (matchers[level] ??= build(
		level === "strict" ? () => true : (w) => slurs.has(w),
	));
	return matcher.hasMatch(text) || matcher.hasMatch(joinSpaced(text));
}

/** Removes control and direction characters and squeezes spaces. */
export const tidy = (value: string): string =>
	value
		.normalize("NFC")
		.replaceAll(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]+/gu, " ")
		.replaceAll(/\s+/g, " ")
		.replaceAll(/(\p{M}{3})\p{M}+/gu, "$1")
		.trim();
