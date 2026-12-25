// What a request is told apart by. scripts/kinds.ts learns from examples how much each mark says, and writes kinds.json.

/** Marks that a person would name as the reason. They finish the sentence "Read as code, from ...". */
export const signs: Record<string, RegExp> = {
	"a code block": /```|~~~/,
	"an error message":
		/Traceback \(most recent|^\s*at .+:\d+:\d+\)?$|\b\w*(?:Error|Exception)(?:\[\w+\])?: |\berror\[\w+\]|\bERR!|\b(?:fatal|panic): /m,
	"a database query": /\b(?:SELECT|select)\b[^.?]+\b(?:FROM|from)\b/,
	"a line of code":
		/^\s*(?:def|import|from|const|let|var|function|fn|func|class|#include)\s.+[:;{()=]|=>\s*[{(\w]|\w\([^)\n]*\)\s*[;{.:]|[\w\])]\s*(?:===?|!==?|\+=|&&|\|\|)\s*[\w('"]|\{\s*[\w-]+:\s*[^}]+;\s*\}/m,
	"a command":
		/(?:^|[\s`:])(?:curl|sudo|npm|pnpm|yarn|pip|git|docker|kubectl|brew|cargo) (?:-|\w+ -|install|run|build|add)/m,
	"a file of code":
		/(?:^|[\s/`'"(])[\w-]+(?:\.[\w-]+)*\.(?:tsx?|jsx?|mjs|py|rs|go|java|kt|rb|php|css|html|sql|sh|ya?ml|toml|json|spec|lock)\b/,
	"a name from code": /\b[a-z]+[A-Z]\w+\b|\b[a-z]+_[a-z_]+\b|\w\(\)/,
	"a calculation": /\b\w\s?[\^=+*/]\s?\w\b.*[=^]|\d+\s?%|[∑∫√≤≥]/,
	"text after a colon": /^.{4,120}?:\s+\S.{6,}$/s,
	"quoted text": /["“'‘][^"”'’]{12,}["”'’]/,
	"a list": /(?:[^,;\n]{1,30}[,;] ){2,}[^,;\n]{1,30}$|^\s*(?:[-*]|\d+[.)])\s/m,
	"a question mark": /\?/,
	"a question at the end": /\?\s*$/,
	"two questions or more": /\?[^?]*\?/,
	numbers: /\d+\D+\d+\D+\d+/,
	"words from programming":
		/\b(?:script|regex(?:p|es)?|regular expressions?|unit tests?|docker\w*|(?:left|inner|outer) join|sql|css|html|xml|flexbox|jsx|tailwind|components?|endpoints?|middleware|github|gitlab|makefile|cli|stack ?trace|segfault|linked list|macro|(?:browser|chrome) extension|openapi|kubernetes|k8s|terraform|nginx|systemd|async|await|callbacks?|websockets?|parser|dataframes?|backend|frontend|localhost|cors|webhook|oauth|jwt|lambda|cron|bash|powershell|zsh|vim|vs ?code|git|rebase|repo|branch|commits?|npm|pip|yaml|toml|recursive|iterator|enum|struct|boolean|variable|array|hashmap|dict|tuple|compiler?|typecheck|lint\w*|refactor|deploy\w*|debug\w*|api|http|localstorage|dom)\b/i,
	"a programming language":
		/\b(?:python|typescript|javascript|java|js|ts|rust|golang|kotlin|swift|ruby|php|perl|scala|haskell|elixir|lua|dart|react|vue|svelte|angular|next\.?js|express|django|rails|flask|fastapi|spring|laravel|flutter|node|jest|vitest|pytest|pandas|numpy|postgres\w*|mysql|sqlite|redis|mongo\w*|arduino)\b|\bc(?:\+\+|#)|\bin (?:go|c|r)\b/i,
	"a request to build or fix something":
		/^(?:please |can you |could you |help me )?(?:write|add|fix|build|create|make|convert|change|implement|refactor|port|optimi[sz]e|set up|generate|rename|move|extract|use|bump)\b/i,
	"a request to work something out":
		/\b(?:prove|proof|proven|derive|derivation|rigorous(?:ly)?|show that|solve|integrate|probability|expected (?:value|number)|how many ways|work out|estimate|minimi[sz]e|maximi[sz]e|optimal|optimi[sz]e|calculate|step[- ]by[- ]step|explain (?:why|how|your)|show (?:your|the) (?:steps|reasoning|working))\b/i,
	"a request to weigh or judge":
		/\b(?:trade-?offs?|pros and cons|for and against|should (?:i|we|a|the)|which .{1,40}\b(?:better|first|kill|choose)|decide|compare|versus|vs|weigh|assess|evaluate|analy[sz]e|critique|argue|argument|steelman|justify|recommend one|better to|best way to (?:invest|approach|structure)|is it (?:ethical|moral|right|worth)|convince|discuss|implications?|consequences?|strategy|risks?|assumptions?|judge?ment)\b/i,
	"a question about causes":
		/\b(?:root cause|race condition|likely (?:causes?|reasons?|explanations?)|possible (?:causes?|reasons?)|what (?:could|would|might|can) (?:explain|cause|happen|go wrong)|hypothes[ei]s|diagnose|narrow (?:it )?down|failure modes?|why (?:would|might|does|did|do) .{25,}|how is that possible|edge cases|threat model|where would you look)\b/i,
	"a request to design or plan":
		/\b(?:design|architect|plan|schedule|migrat\w+|roll ?out|allocate|budget|shard|scale)\b/i,
	"a request to pick something out":
		/\b(?:extract|classify|categori[sz]e|return only|only the|just the|parse th(?:is|ese)|sentiment|(?:pull|pick|get|take) (?:out )?(?:the|all|every)|(?:pull|pick|get) .{1,40} out|label|tag|(?:find|list) (?:all|every|the)|group|sort|rank|order these|put these|split|count|detect|identify|match each|map (?:these|each)|remove duplicates|key facts|name the|bullet (?:list|points) of)\b/i,
	"a question about a given text":
		/\b(?:(?:in|from|of|on) (?:this|the following|these|the text|here)\b|mentioned|listed|named|(?:does|is) (?:this|the following|the message|the text)\b|which of these|in here|based on)/i,
	"the name of a data format":
		/\b(?:as|to|into|in|a|make) (?:an? )?(?:json|csv|yaml|table|markdown table|key-value)\b|^(?:json|csv)\b/i,
	"a kind of text to write":
		/\b(?:e-?mail|letter|poem|haiku|limerick|villanelle|sonnet|essay|story|speech|toast|blog|tagline|slogan|bio|biography|captions?|reply|apology|press release|release notes|announcement|announcing|newsletter|about page|description|text (?:to|message)|tweet|post|lyrics|song|screenplay|script for|invitation|eulogy|obituary|resume|cv|monologue|dialogue|scene|paragraph|sentence|vows|greeting|card|note to|thank[- ]you|job ad|profile|minutes|agenda|summary|brief|complaint|instructions|headline|subject lines?|titles?|names for|wording|message)\b/i,
	"a request to change how a text reads":
		/\b(?:proofread|rephrase|reword|rewrite|re-?write|paraphrase|translate|grammar|punctuation|spelling|typos?|summari[sz]e|tl;?dr|plain english|in the (?:style|voice) of|draft|compose|polish|shorten|shorter|longer|expand|tone|warmer|friendl(?:y|ier)|formal|informal|polite(?:ly|r)?|professional|concise|clearer|clean up|sounds? (?:more|less|better|professional)|funnier|word (?:a|an|this)|phrase)\b/i,
	"a greeting, a thanks or a yes":
		/^(?:ok(?:ay)?|yes|yep|no|nope|thanks?|thank you|thx|great|perfect|cool|nice|got it|hi|hey|hello|good (?:morning|evening|night)|never ?mind|nvm|sounds good|that'?s)\b/i,
	"a question to look something up":
		/^(?:(?:what|who|when|where|which|is|are|was|does|do|can|how (?:many|much|long|old|far|tall|big|do (?:i|you)))\b|what'?s\b|whats\b|(?:the )?difference between|define|name|convert \d|recommend|suggest)/i,
};
const names = Object.keys(signs);

/** Endings hardly matter, and one number is like another. */
const stem = (word: string) => {
	if (/^\d/.test(word)) return "0";
	return word.length > 4 ? word.replace(/(?:ies|es|s)$/, "").replace(/(?:ing|ed)$/, "") : word;
};
const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+(?:'\p{L}+)?/gu) ?? [];
/** "Make this shorter: ..." The part before the colon asks; what follows can have words about anything. */
export const asked = (text: string) => /^(.{4,120}?):\s/s.exec(text)?.[1] ?? text;

/** The marks of a text. The first letter says of what sort: Sign, Word, Text it is about, Pair, Beginning, siZe. */
export function marks(text: string): string[] {
	const found = new Set<string>();
	for (const name of names) if (signs[name]!.test(text)) found.add(`S${name}`);
	const words = wordsOf(text).slice(0, 400).map(stem);
	const asking = wordsOf(asked(text)).length;
	for (const [at, word] of words.entries()) {
		found.add(`${at < asking ? "W" : "T"}${word}`);
		if (at && at < asking) found.add(`P${words[at - 1]} ${word}`);
	}
	found.add(`B${words[0] ?? ""}`);
	if (words.length > 1) found.add(`B${words[0]} ${words[1]}`);
	for (const most of [3, 6, 10, 16, 25, 45]) if (words.length > most) found.add(`Z${most}`);
	return [...found];
}
