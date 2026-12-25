// Anthropic's Messages API, as Claude Code and Anthropic's SDKs speak it.
import type { Message, Part, Stop, Tool } from "../../shared/llm.ts";
import { hubMark } from "../providers/adapter.ts";
import {
	type Asked,
	argsOf,
	type Call,
	type Done,
	effortFrom,
	event,
	hosted,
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

const types: Record<Trouble["code"], string> = {
	no_key: "authentication_error",
	auth: "permission_error",
	not_found: "not_found_error",
	no_model: "invalid_request_error",
	bad_request: "invalid_request_error",
	too_long: "invalid_request_error",
	too_large: "request_too_large",
	quota: "rate_limit_error",
	rate_limit: "rate_limit_error",
	overloaded: "overloaded_error",
	timeout: "timeout_error",
	unreachable: "api_error",
	unknown: "api_error",
	stopped: "api_error",
};
const stops: Record<Stop, string> = {
	end: "end_turn",
	length: "max_tokens",
	tool: "tool_use",
	refusal: "refusal",
	stopped: "end_turn",
};

const refuse = ({ code, message }: Trouble) => ({
	type: "error",
	error: {
		type: types[code],
		// Claude Code looks for these words to know that it should shorten the conversation.
		message:
			code === "too_long" && !/prompt is too long/i.test(message)
				? `prompt is too long: ${message}`
				: message,
	},
});

export const anthropic: Protocol = {
	speaks: "anthropic",
	path: "/messages",
	headers: ["anthropic-version", "anthropic-beta"],
	ping: event("ping", { type: "ping" }),
	refuse,

	read(body, headers) {
		if (!Array.isArray(body.messages)) throw new Refused("bad_request", "messages: a list is required.");
		const ignored = new Set(
			["temperature", "top_p", "top_k", "stop_sequences"].filter((name) => body[name] !== undefined),
		);
		const config = isJson(body.output_config) ? body.output_config : {};
		const format = isJson(config.format) ? config.format : body.output_format;
		const session = headers.get("x-claude-code-session-id");
		const asked: Asked = {
			model: text(body.model),
			stream: body.stream === true,
			ignored,
			thread: session ? `${session}/${headers.get("x-claude-code-agent-id") ?? ""}` : undefined,
			request: {
				messages: [],
				maxOutput: number(body.max_tokens),
				effort: effortFrom(config.effort),
				format:
					isJson(format) && isJson(format.schema) ? { name: "answer", schema: format.schema } : undefined,
			},
		};
		const system =
			typeof body.system === "string" ? [{ type: "text", text: body.system }] : objects(body.system);
		asked.request.messages.push(
			...line(
				"system",
				// Claude Code's note to its own provider about who pays.
				system
					.map((block) => text(block.text))
					.filter((words) => words && !words.startsWith("x-anthropic-billing-header"))
					.map(say),
			),
			...objects(body.messages).flatMap((message) => turn(message, asked)),
		);
		const tools: Tool[] = [];
		const others: string[] = [];
		for (const tool of objects(body.tools))
			if (isJson(tool.input_schema))
				tools.push({
					name: text(tool.name),
					description: text(tool.description),
					schema: tool.input_schema,
				});
			else others.push(text(tool.name) || text(tool.type));
		if (tools.length) asked.request.tools = tools;
		hosted(asked, others, tools);
		const choice = isJson(body.tool_choice) ? body.tool_choice : {};
		insist(
			asked.request,
			choice.type === "tool"
				? { name: text(choice.name) }
				: choice.type === "any" || choice.type === "none"
					? choice.type
					: undefined,
		);
		return asked;
	},

	write(body, about) {
		const thinks = isJson(body.thinking) ? body.thinking : { type: "disabled" };
		const shows = thinks.type !== "disabled" && thinks.display !== "omitted";
		const id = `msg_${about.id}`;
		let index = -1;
		let open: "text" | "thinking" | null = null;
		const send = (type: string, more: Json) => event(type, { type, ...more });
		const close = () => {
			if (!open) return "";
			const signed =
				open === "thinking"
					? send("content_block_delta", { index, delta: { type: "signature_delta", signature: hubMark } })
					: "";
			open = null;
			return signed + send("content_block_stop", { index });
		};
		const begin = (type: "text" | "thinking") => {
			if (open === type) return "";
			const before = close();
			open = type;
			index++;
			const content_block = type === "text" ? { type, text: "" } : { type, thinking: "", signature: "" };
			return before + send("content_block_start", { index, content_block });
		};
		const head = { id, type: "message", role: "assistant", model: about.model };
		const ending = ({ stop, note }: Done) => ({
			stop_reason: stops[stop],
			stop_sequence: null,
			...(stop === "refusal"
				? { stop_details: { type: "refusal", category: null, explanation: note ?? null } }
				: {}),
		});
		const usage = ({ usage: counted }: Done) => ({
			input_tokens: counted.input,
			output_tokens: counted.output,
			cache_read_input_tokens: counted.cacheRead,
			cache_creation_input_tokens: counted.cacheWrite,
		});
		return {
			start: () =>
				send("message_start", {
					message: {
						...head,
						content: [],
						stop_reason: null,
						stop_sequence: null,
						// A guess until the end, where the real count follows.
						usage: {
							input_tokens: about.input,
							output_tokens: 0,
							cache_read_input_tokens: 0,
							cache_creation_input_tokens: 0,
						},
					},
				}),
			text: (words) =>
				begin("text") + send("content_block_delta", { index, delta: { type: "text_delta", text: words } }),
			thinking: (words) =>
				shows
					? begin("thinking") +
						send("content_block_delta", { index, delta: { type: "thinking_delta", thinking: words } })
					: "",
			call(call) {
				const before = close();
				index++;
				return (
					before +
					send("content_block_start", {
						index,
						content_block: { type: "tool_use", id: call.id, name: call.name, input: {} },
					}) +
					send("content_block_delta", {
						index,
						delta: { type: "input_json_delta", partial_json: JSON.stringify(argsOf(call.args)) },
					}) +
					send("content_block_stop", { index })
				);
			},
			end: (done) =>
				close() +
				send("message_delta", { delta: ending(done), usage: usage(done) }) +
				send("message_stop", {}),
			fail: (trouble) => event("error", refuse(trouble)),
			whole: (done) => ({
				...head,
				content: done.message.content.flatMap((part): Json[] => {
					if (part.type === "text") return [{ type: "text", text: part.text }];
					if (part.type === "tool_call")
						return [{ type: "tool_use", id: part.id, name: part.name, input: argsOf(part.args) }];
					if (part.type === "thinking" && part.text && shows)
						return [{ type: "thinking", thinking: part.text, signature: hubMark }];
					return [];
				}),
				...ending(done),
				usage: usage(done),
			}),
		};
	},
};

/** One message of theirs. Results and pictures in it may need messages of their own. */
function turn(message: Json, asked: Asked): Message[] {
	const role = message.role === "assistant" || message.role === "system" ? message.role : "user";
	if (typeof message.content === "string") return line(role, [say(message.content)]);
	const results: Part[] = [];
	const rest: Part[] = [];
	for (const block of objects(message.content)) {
		if (block.type === "tool_result") {
			const inside = objects(block.content);
			results.push({
				type: "tool_result",
				callId: text(block.tool_use_id),
				content:
					typeof block.content === "string"
						? block.content
						: inside
								.map((one) => text(one.text))
								.filter(Boolean)
								.join("\n"),
				...(block.is_error === true ? { isError: true } : {}),
			});
			rest.push(...inside.filter((one) => one.type !== "text").flatMap((one) => part(one, asked)));
		} else rest.push(...part(block, asked));
	}
	return [...line("tool", results), ...line(role, rest)];
}

function part(block: Json, asked: Asked): Part[] {
	switch (block.type) {
		case "text":
			return [say(text(block.text))];
		case "tool_use":
			return [
				{
					type: "tool_call",
					id: text(block.id),
					name: text(block.name),
					args: block.input ?? {},
				} satisfies Call,
			];
		case "image":
		case "document": {
			const source = isJson(block.source) ? block.source : {};
			if (source.type === "text") return [say(text(source.data))];
			if (block.type === "image" && source.type === "base64")
				return [{ type: "image", mime: text(source.media_type), data: text(source.data) }];
			asked.cant = `Only a Claude model from Anthropic can take ${
				block.type === "image" ? "a picture by its address" : "a document"
			}. Ask for one by name.`;
			return [];
		}
		default:
			// Thinking and what Anthropic's own tools found: only its writer can read those.
			return [];
	}
}
