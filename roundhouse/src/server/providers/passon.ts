// A request in OpenAI's own format, sent on as it came. We only read along to know what it cost.
import type { Raw, Usage } from "../../shared/llm.ts";
import { type AdapterEvent, type Call, hubMark, ProviderError, type Target } from "./adapter.ts";
import {
	type Answered,
	type ChatUsage,
	chatUsage,
	guessUsage,
	type ResponsesUsage,
	responsesUsage,
} from "./calls.ts";
import { address, type Caller, type Dialect, parse } from "./wire.ts";

/** Only OpenAI itself has /responses for certain, and there its current models only call tools. */
export function takes(dialect: Dialect, { protocol, path, body }: Raw): boolean {
	if (protocol !== "openai") return false;
	if (path === "/responses") return dialect === "openai";
	return path === "/chat/completions" && !(dialect === "openai" && Array.isArray(body.tools));
}

type Told = {
	type?: string;
	error?: unknown;
	usage?: ChatUsage | ResponsesUsage | null;
	choices?: {
		delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown };
		finish_reason?: string | null;
	}[];
	delta?: unknown;
	status?: string;
	response?: Answered & { error?: unknown };
	service_tier?: string | null;
	output?: Answered["output"];
};

/** Items that the hub made up for another program have ids that OpenAI doesn't know. */
function withoutOurs(input: unknown) {
	if (!Array.isArray(input)) return input;
	return input.flatMap((item) => {
		if (typeof item?.id !== "string" || !item.id.includes(`_${hubMark}_`)) return [item];
		if (item.type === "reasoning") return [];
		const { id: _, ...rest } = item;
		return [rest];
	});
}

export async function* passOn(
	caller: Caller,
	target: Target,
	call: Call,
	raw: Raw,
): AsyncGenerator<AdapterEvent> {
	const chat = raw.path === "/chat/completions";
	// OpenRouter would move on to one of `models`, which may be turned off here, or cost more than the hub writes down.
	const { models: _, ...rest } = raw.body;
	const body: Record<string, unknown> = { ...rest, model: target.name };
	if (!chat) body.input = withoutOurs(body.input);
	// Without this a stream doesn't say what it cost. Taken out again below when the program didn't ask for it.
	const options = body.stream_options as { include_usage?: boolean } | null | undefined;
	const asked = !chat || !body.stream || !!options?.include_usage;
	if (!asked) body.stream_options = { ...options, include_usage: true };
	const plainer = (tried: Record<string, unknown>, complaint: string) =>
		tried.stream_options !== raw.body.stream_options && /stream_options|include_usage/.test(complaint)
			? { ...tried, stream_options: raw.body.stream_options }
			: null;

	const sent = await caller.send(address(target.baseUrl, raw.path), body, plainer, raw.headers);
	if (sent.limits.length) yield { type: "limits", limits: sent.limits };
	if (sent.failed) throw sent.failed;

	let usage: Usage | null = null;
	let written = 0;
	let ended = false;
	for await (const data of sent.frames) {
		const told = data.trim() === "[DONE]" ? undefined : (parse(data) as Told | undefined);
		const choice = told?.choices?.[0];
		// A whole answer has `error: null` when all is well.
		const wrong =
			told?.type === "error"
				? (told.error ?? told)
				: told?.type === "response.failed"
					? (told.response?.error ?? "")
					: told?.error;
		if (wrong !== undefined && wrong !== null) {
			const problem = caller.problem(wrong);
			problem.raw = { status: 0, body: data, headers: {} };
			throw problem;
		}
		if (chat && told?.usage) {
			const about = { dialect: caller.dialect, model: target.name, tier: told.service_tier };
			usage = chatUsage(told.usage as ChatUsage, about);
		}
		const counted = chat ? null : (told?.response?.usage ?? told?.usage);
		if (counted)
			usage = responsesUsage(counted as ResponsesUsage, told!.response ?? (told as Answered), target.name);
		const piece = choice?.delta?.content ?? choice?.delta?.reasoning_content ?? told?.delta;
		// Pieces of a tool call count too, or a long file being written looks like silence.
		const called = Array.isArray(choice?.delta?.tool_calls)
			? JSON.stringify(choice.delta.tool_calls).length
			: 0;
		const wrote = typeof piece === "string" ? piece.length : called;
		written += wrote;
		sent.pace.writing ||= !!(piece || choice?.delta?.tool_calls);
		ended ||=
			!body.stream ||
			!told ||
			!!choice?.finish_reason ||
			/^response\.(completed|incomplete)$/.test(told.type ?? "");
		sent.pace.finished = ended;
		if (!asked && told?.usage && !told.choices?.length) continue;
		yield { type: "raw", event: chat ? null : told?.type, data, wrote };
		if (!told || (!chat && ended)) break;
	}
	if (!ended) throw new ProviderError("unknown", `${caller.name} hung up before the answer was finished.`);
	const wrote = {
		role: "assistant" as const,
		content: [{ type: "text" as const, text: "x".repeat(written) }],
	};
	yield {
		type: "done",
		stop: "end",
		message: { role: "assistant", content: [] },
		usage: usage ?? guessUsage(call.messages, wrote),
	};
}
