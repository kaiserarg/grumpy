// OpenAI's Chat Completions, which most other programs speak.
import type { Message, Part, Tool } from "../../shared/llm.ts";
import {
	type Asked,
	argsFrom,
	argsOf,
	type Call,
	type Done,
	effortFrom,
	event,
	hosted,
	imageFrom,
	insist,
	isJson,
	type Json,
	line,
	number,
	objects,
	type Protocol,
	Refused,
	say,
	type Trouble,
	text,
} from "./protocol.ts";

const kinds: Partial<Record<Trouble["code"], [type: string, code: string | null]>> = {
	no_key: ["authentication_error", "invalid_api_key"],
	auth: ["permission_error", "provider_key"],
	not_found: ["invalid_request_error", "model_not_found"],
	too_long: ["invalid_request_error", "context_length_exceeded"],
	// The word programs know for "waiting a moment won't help".
	quota: ["insufficient_quota", "insufficient_quota"],
	rate_limit: ["rate_limit_error", "rate_limit_exceeded"],
	no_model: ["invalid_request_error", "no_model"],
	bad_request: ["invalid_request_error", null],
	too_large: ["invalid_request_error", null],
};
export const refuse = ({ code, message }: Trouble) => {
	const [type, word] = kinds[code] ?? ["server_error", code];
	return { error: { message, type, param: null, code: word } };
};
export const keepAlive = ": still working\n\n";

/** What `usage` says, in either of OpenAI's two spellings. There, input counts what came from the cache as well. */
export const inputOf = ({ usage }: Done) => usage.input + usage.cacheRead + usage.cacheWrite;

export const chat: Protocol = {
	speaks: "openai",
	path: "/chat/completions",
	headers: ["openai-beta"],
	ping: keepAlive,
	refuse,

	read(body) {
		if (!Array.isArray(body.messages)) throw new Refused("bad_request", "messages: a list is required.");
		const ignored = new Set(
			["temperature", "top_p", "stop", "seed", "logprobs", "presence_penalty", "frequency_penalty"].filter(
				(name) => body[name] != null && body[name] !== false && body[name] !== 0,
			),
		);
		const format = isJson(body.response_format) ? body.response_format : {};
		const wanted = isJson(format.json_schema) ? format.json_schema : {};
		const asked: Asked = {
			model: text(body.model),
			stream: body.stream === true,
			ignored,
			thread: text(body.prompt_cache_key) || undefined,
			request: {
				messages: [],
				maxOutput: number(body.max_completion_tokens) ?? number(body.max_tokens),
				effort: effortFrom(body.reasoning_effort),
				format: isJson(wanted.schema)
					? { name: text(wanted.name) || "answer", schema: wanted.schema }
					: undefined,
			},
		};
		if ((number(body.n) ?? 1) > 1)
			asked.cant = "This model gives one answer at a time. Leave out n, or set it to 1.";
		asked.request.messages.push(...objects(body.messages).flatMap((message) => turn(message, asked)));
		if (format.type === "json_object")
			asked.request.messages.push(...line("system", [say("Answer with one JSON object and nothing else.")]));
		const tools: Tool[] = [];
		const others: string[] = [];
		for (const tool of objects(body.tools)) {
			const it = isJson(tool.function) ? tool.function : undefined;
			if (it)
				tools.push({
					name: text(it.name),
					description: text(it.description),
					schema: isJson(it.parameters) ? it.parameters : { type: "object", properties: {} },
				});
			else others.push(text(tool.type));
		}
		if (tools.length) asked.request.tools = tools;
		hosted(asked, others, tools);
		const choice = body.tool_choice;
		insist(
			asked.request,
			choice === "none"
				? "none"
				: choice === "required"
					? "any"
					: isJson(choice) && isJson(choice.function)
						? { name: text(choice.function.name) }
						: undefined,
		);
		return asked;
	},

	write(body, about) {
		const head = {
			id: `chatcmpl-${about.id}`,
			created: Math.floor(about.at.getTime() / 1000),
			model: about.model,
		};
		const chunk = (more: Json) => event(null, { ...head, object: "chat.completion.chunk", ...more });
		const delta = (part: Json, finish_reason: string | null = null) =>
			chunk({ choices: [{ index: 0, delta: part, logprobs: null, finish_reason }] });
		const finish = {
			end: "stop",
			stopped: "stop",
			length: "length",
			tool: "tool_calls",
			refusal: "content_filter",
		};
		const usage = (done: Done) => ({
			prompt_tokens: inputOf(done),
			completion_tokens: done.usage.output,
			total_tokens: inputOf(done) + done.usage.output,
			prompt_tokens_details: {
				cached_tokens: done.usage.cacheRead,
				cache_write_tokens: done.usage.cacheWrite,
			},
		});
		const toolCall = (call: Call) => ({
			id: call.id,
			type: "function",
			function: { name: call.name, arguments: JSON.stringify(argsOf(call.args)) },
		});
		const wantsUsage = isJson(body.stream_options) && body.stream_options.include_usage === true;
		let calls = 0;
		return {
			start: () => delta({ role: "assistant", content: "" }),
			text: (words) => delta({ content: words }),
			// Not in OpenAI's own docs, but where DeepSeek, llama.cpp and the programs that show thinking have it.
			thinking: (words) => delta({ reasoning_content: words }),
			call: (call) => delta({ tool_calls: [{ index: calls++, ...toolCall(call) }] }),
			end: (done) =>
				(done.stop === "refusal" ? delta({ refusal: done.note ?? "The model declined this." }) : "") +
				delta({}, finish[done.stop]) +
				(wantsUsage ? chunk({ choices: [], usage: usage(done) }) : "") +
				event(null, "[DONE]"),
			fail: (trouble) => event(null, refuse(trouble)),
			whole(done) {
				const { content } = done.message;
				const joined = (type: "text" | "thinking") =>
					content.map((part) => (part.type === type ? part.text : "")).join("");
				const made = content.filter((part) => part.type === "tool_call");
				return {
					...head,
					object: "chat.completion",
					choices: [
						{
							index: 0,
							message: {
								role: "assistant",
								content: joined("text") || null,
								refusal: done.stop === "refusal" ? (done.note ?? "The model declined this.") : null,
								...(joined("thinking") ? { reasoning_content: joined("thinking") } : {}),
								...(made.length ? { tool_calls: made.map(toolCall) } : {}),
							},
							logprobs: null,
							finish_reason: finish[done.stop],
						},
					],
					usage: usage(done),
				};
			},
		};
	},
};

function turn(message: Json, asked: Asked): Message[] {
	const parts: Part[] =
		typeof message.content === "string"
			? message.content
				? [say(message.content)]
				: []
			: objects(message.content).flatMap((one) => part(one, asked));
	if (message.role === "tool")
		return line("tool", [
			{
				type: "tool_result",
				callId: text(message.tool_call_id),
				content: parts.map((one) => (one.type === "text" ? one.text : "")).join("\n"),
			},
		]);
	if (message.role !== "assistant")
		return line(message.role === "system" || message.role === "developer" ? "system" : "user", parts);
	const calls = objects(message.tool_calls).flatMap((one): Part[] => {
		const it = isJson(one.function) ? one.function : undefined;
		return it
			? [{ type: "tool_call", id: text(one.id), name: text(it.name), args: argsFrom(text(it.arguments)) }]
			: [];
	});
	return line("assistant", [...parts, ...calls]);
}

/** A piece of a message, as both of OpenAI's protocols have it under slightly different names. */
export function part(one: Json, asked: Asked): Part[] {
	switch (one.type) {
		case "text":
		case "input_text":
		case "output_text":
			return [say(text(one.text))];
		case "refusal":
			return [say(text(one.refusal))];
		case "image_url":
		case "input_image": {
			const image = imageFrom(text(isJson(one.image_url) ? one.image_url.url : one.image_url));
			if (image) return [image];
			asked.cant =
				"This model can't fetch a picture by its address. Send the picture itself, as a data: URL.";
			return [];
		}
		default:
			asked.cant = `This model can't take "${text(one.type)}" in a message.`;
			return [];
	}
}
