import type { Kind, Message, RunRequest } from "../../shared/llm.ts";

/** Above this many tokens in the last message, reading is the work, whatever is asked about it. */
const longMessage = 6_000;
/** Pasted text plus a short instruction. Rules look at both ends, where the instruction is. */
const ends = 1_500;

const chars = (message: Message) =>
	message.content.reduce((sum, part) => {
		if (part.type === "text" || part.type === "thinking") return sum + part.text.length;
		if (part.type === "tool_result") return sum + part.content.length;
		if (part.type === "tool_call") return sum + JSON.stringify(part.args ?? "").length;
		return sum;
	}, 0);
const pictures = (message: Message) => message.content.filter((part) => part.type === "image").length;

/**
 * Tokens a request will take in, roughly and on the high side: 3.5 characters each, though English is nearer 4,
 * and one per character for scripts such as Chinese. Pictures count 1,600.
 */
export function estimate(request: Pick<RunRequest, "messages" | "tools" | "format">): number {
	let total = 0;
	for (const message of request.messages) {
		total += chars(message) / 3.5 + pictures(message) * 1_600 + 4;
		for (const part of message.content)
			if (part.type === "text" && part.text.length)
				total += (part.text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g)?.length ?? 0) * 0.7;
	}
	if (request.tools?.length) total += JSON.stringify(request.tools).length / 3.5;
	if (request.format) total += JSON.stringify(request.format).length / 3.5;
	return Math.ceil(total);
}

type Cue = [kind: "writing" | "code" | "hard" | "extract", points: number, sign: RegExp];

/**
 * Signs of each kind of work. A request gets a sign's points once, however often it matches; the kind with the most
 * wins, and a tie goes to the one listed first in `order`. Signs are about the request, not what is pasted under it.
 */
const cues: Cue[] = [
	// Code: what it looks like, then what it is about.
	[
		"code",
		4,
		/```|Traceback \(most recent|^\s*at .+:\d+:\d+\)?$|\b\w*(?:Error|Exception)(?:\[\w+\])?: |\berror\[\w+\]|\bERR!/m,
	],
	[
		"code",
		4,
		/\bSELECT\b[^.?]+\bFROM\b|^\s*(?:def|import|from|const|let|var|function|fn|func|#include)\s.+[:;{()=]|=>\s*[{(\w]|\w\([^)\n]*\)\s*[;{.]|\{\s*[\w-]+:\s*[^}]+;\s*\}|\b(?:curl|sudo|npm|pnpm|pip|git|docker|kubectl) (?:-|\w+ -|install|run)/m,
	],
	[
		"code",
		3,
		/(?:^|[\s/`'"(])[\w-]+(?:\.[\w-]+)*\.(?:tsx?|jsx?|mjs|py|rs|go|java|kt|rb|php|css|html|sql|sh|ya?ml|toml)\b/,
	],
	["code", 2, /\b[a-z]+[A-Z]\w+\b|\b[a-z]+_[a-z_]+\b|\w\(\)|\b(?:fatal|panic): |\bfor \w+ in \w+/],
	[
		"code",
		2,
		/\b(?:script|regex|regular expression|unit tests?|dockerfile|(?:left|inner|outer) join|sql|css|flexbox|jsx|tailwind|component|endpoint|middleware|github actions?|makefile|cli|stack ?trace|segfault|linked list|macro|browser extension|chrome extension|openapi|docker|kubernetes|won't compile|doesn't compile|tests? (?:\w+ ){0,4}fails?|failing tests?|async\/await|(?:python|typescript|javascript|java|go|rust|c\+\+|ruby|php|bash) (?:function|class|program|code|script|module))\b/i,
	],
	[
		"code",
		1,
		/\b(?:function|class|method|hook|query|types?|api|app|deploy(?:ed)?|bug|debug|refactor|implement|compile|database|repo|workflow)\b/i,
	],
	[
		"code",
		1,
		/\b(?:python|typescript|javascript|rust|golang|react|vue|svelte|express|django|rails|node|jest|pytest|postgres|redis)\b/i,
	],
	[
		"code",
		1,
		/\b(?:write|add|fix|build|create|make|convert|change|implement|refactor|give me|show me|i (?:want|need)|how (?:do|would|can|should) i|stop)\b/i,
	],
	// Hard: words for reasoning, choices with consequences, and puzzles.
	[
		"hard",
		5,
		/\b(?:prove|proof|proven|derive|derivation|rigorous(?:ly)?|trade-?offs?|pros and cons|root cause|race condition|time complexity|polynomial[- ]time|find the flaw|second[- ]order)\b/i,
	],
	[
		"hard",
		4,
		/\b(?:step[- ]by[- ]step|think (?:carefully|hard|through|deeply)|reason (?:it |this )?(?:through|carefully)|(?:explain|show) your (?:reasoning|working)|justify|walk through every|in depth|show (?:that|why)|solve for|explain why)\b/i,
	],
	[
		"hard",
		4,
		/\b(?:minimi[sz]e|maximi[sz]e|optimal|evaluate|analy[sz]e|assess|critique|explanations|convince me|expected (?:number|value)|probability|better to|go wrong|decide between|help me (?:decide|choose)|argue|recommend one|work out|what (?:could|would|might) (?:explain|cause|happen)|consider (?:at least|how|every|the)|definitely|how many ways)\b/i,
	],
	[
		"hard",
		4,
		/\b(?:design an? (?:\w+ ){0,3}(?:system|architecture|schema|protocol|algorithm|experiment|strategy)|plan (?:a|the|our|my) (?:\w+ ){0,3}(?:migration|move|rollout|launch|strategy)|should (?:we|i) .{20,})/i,
	],
	["hard", 1, /\b(?:why|compare|how should)\b/i],
	// Extraction: take what is there and give it back in another shape.
	[
		"extract",
		5,
		/\b(?:extract|classify|categori[sz]e|return only|parse th(?:is|ese)|sentiment|pull (?:out )?(?:the|all|every)|pull out)\b/i,
	],
	[
		"extract",
		5,
		/\b(?:label|tag) (?:each|every|these|this|the)\b|\b(?:find|list) (?:all|every)\b.{0,60}\b(?:in|from|mentioned)\b|\bsort (?:these|this|them) (?:into|by)\b/i,
	],
	[
		"extract",
		5,
		/\b(?:which|what|who|how many)\b.{0,40}\b(?:are |is )?(?:named|mentioned|listed)\b|\b(?:in|from) (?:this|the following|these) (?:text|paragraph|document|email|invoice|message|list|transcript|log)\b.{0,3}[?:]/i,
	],
	[
		"extract",
		4,
		/\b(?:as|to|into) (?:an? )?(?:json|csv|table)\b|^(?:json|csv)\b|\b(?:yes or no|true or false|positive or negative|spam)\b.{0,20}:/i,
	],
	// Writing: something to be read by a person.
	[
		"writing",
		4,
		/\b(?:e-?mail|letter|poem|haiku|limerick|essay|story|speech|toast|blog|tagline|slogan|bio|caption|cover letter|reply|apology|press release|release notes|announcement|newsletter|about page|(?:product|job|short) description|text to|tweet|post (?:about|announcing)|lyrics|screenplay|invitation|eulogy|resume|cv)\b/i,
	],
	[
		"writing",
		5,
		/\b(?:proofread|rephrase|reword|rewrite|paraphrase|translate|grammar|punctuation|summari[sz]e|(?:in|into) plain english|in the style of|draft|compose)\b/i,
	],
	[
		"writing",
		5,
		/\bmake (?:this|it|my) .{0,30}\b(?:shorter|clearer|longer|(?:in)?formal|friendlier|better|concise|confident|warmer|punchier|professional)\b|\bsound (?:more|less)\b|\bturn (?:this|these|my) .{0,20}\binto an? (?:\w+ ){0,2}(?:update|summary|paragraph|post)\b/i,
	],
	["writing", 1, /\b(?:write|edit|\d+[- ]words?)\b/i],
];
const order = ["extract", "hard", "code", "writing"] as const;
/** Fewer points than this are a coincidence. */
const enough = 3;
/** "What's a mutex?" is about code, and still a quick question. */
const lookup =
	/^(?:(?:what|who|when|where|which|is|are|was|does|do|can|how (?:many|much|long|old|far))\b|what'?s\b|(?:the )?difference between|git command)/i;

/** What kind of work this is, by rule. No model call, well under a millisecond. */
export function kindOf(request: RunRequest): Kind {
	if (request.tools?.length) return "agent";
	const last = request.messages.findLast((message) => message.role === "user");
	if (!last) return "quick";
	const size = chars(last) / 4;
	if (size > longMessage) return "long";
	// A person's own schema says it outright.
	if (request.format) return "extract";

	const whole = last.content
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("\n")
		.trim();
	const text = whole.length > ends * 2 ? `${whole.slice(0, ends)}\n${whole.slice(-ends)}` : whole;
	// What is asked, without what was pasted under it.
	const ask = text.replace(/```[\s\S]*?(?:```|$)/g, " ").trim();
	const points = { extract: 0, hard: 0, code: 0, writing: 0 };
	// Code signs count wherever they are; the rest only in what was asked.
	for (const [kind, worth, sign] of cues) if (sign.test(kind === "code" ? text : ask)) points[kind] += worth;
	if (ask.length < 90 && lookup.test(ask)) points.code -= 3;
	const most = Math.max(...Object.values(points));
	if (most >= enough) return order.find((kind) => points[kind] === most)!;
	if (size > 1_500) return "long";
	if (/^(?:and|now|also|same|again|do|try|continue|go on|keep going)\b/i.test(ask) && ask.length < 80) {
		// "Now do the same for the other one" is the same work as the message before it.
		const earlier = request.messages.slice(0, request.messages.lastIndexOf(last));
		if (earlier.some((message) => message.role === "user"))
			return kindOf({ ...request, messages: earlier.slice(-6) });
	}
	return byShape(ask, points);
}

/** No clear sign, so go by the shape. A wrong "quick" sends real work to a small model, so quick has to be earned. */
function byShape(ask: string, points: Record<(typeof order)[number], number>): Kind {
	const sentences = ask.split(/[.?!]+\s+(?=\S)/).length;
	const numbers = ask.match(/\d+/g)?.length ?? 0;
	// "Do something with this: the thing". Changing how it reads is writing; anything else is taking it apart.
	const [, before, after] = /^(.{8,120}?):\s+(.{8,})$/s.exec(ask) ?? [];
	if (before && after)
		return /\b(?:say|tone down|clean up|fix|improve|soften|better|nicer|politely|send)\b/i.test(before) &&
			!/^(?:is|are|was|does)\b/i.test(before)
			? "writing"
			: "extract";
	if (points.code >= 2 && !lookup.test(ask)) return "code";
	if (ask.length > 70 && (sentences > 1 || numbers > 1 || /^how (?:would|should|could)\b/i.test(ask)))
		return "hard";
	if (ask.length > 130) return "hard";
	if (
		/^(?:write|give me an?|i need an?|an? )\b/i.test(ask) ||
		/^(?!what|how|why|who|which)[\w -]+ for (?:my|someone|our|an?)\b/i.test(ask)
	)
		return "writing";
	return "quick";
}
