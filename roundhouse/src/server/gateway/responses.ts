// OpenAI's Responses API, which Codex needs. Nothing is stored: every request carries its whole conversation.
import type { Message, Part, Tool } from "../../shared/llm.ts";
import { hubMark } from "../providers/adapter.ts";
import { inputOf, keepAlive, part, refuse } from "./chat.ts";
import {
	type Asked,
	argsFrom,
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
	text,
} from "./protocol.ts";

/** A tool as the model knows it, and how the program wants to hear of it. */
type Named = { tool: Tool; name: string; namespace?: string; free: boolean };
const wireName = (namespace: string, name: string) => (namespace ? `${namespace}__${name}` : name);

function toolsOf(body: Json) {
	const known = new Map<string, Named>();
	const others: string[] = [];
	const add = (tool: Json, space = "") => {
		const name = text(tool.name);
		if (tool.type === "namespace") for (const one of objects(tool.tools)) add(one, name);
		else if (tool.type === "function" || tool.type === "custom") {
			const free = tool.type === "custom";
			// A free-form tool takes plain text, often in a grammar of its own. Other models get a field for that text.
			const grammar = free && isJson(tool.format) ? text(tool.format.definition) : "";
			const wire = wireName(space, name);
			known.set(wire, {
				name,
				free,
				...(space ? { namespace: space } : {}),
				tool: {
					name: wire,
					description:
						text(tool.description) + (grammar && `\n\nThe input follows this grammar:\n${grammar}`),
					schema: free
						? { type: "object", properties: { input: { type: "string" } }, required: ["input"] }
						: isJson(tool.parameters)
							? tool.parameters
							: { type: "object", properties: {} },
				},
			});
		} else others.push(text(tool.type));
	};
	for (const tool of objects(body.tools)) add(tool);
	return { known, others };
}

export const responses: Protocol = {
	speaks: "openai",
	path: "/responses",
	headers: ["openai-beta"],
	ping: keepAlive,
	refuse,

	read(body, headers) {
		const ignored = new Set(["temperature", "top_p", "truncation"].filter((name) => body[name] != null));
		const reasoning = isJson(body.reasoning) ? body.reasoning : {};
		const format = isJson(body.text) && isJson(body.text.format) ? body.text.format : {};
		const asked: Asked = {
			model: text(body.model),
			stream: body.stream === true,
			ignored,
			thread:
				text(body.prompt_cache_key) || headers.get("session_id") || headers.get("session-id") || undefined,
			request: {
				messages: line("system", body.instructions ? [say(text(body.instructions))] : []),
				maxOutput: number(body.max_output_tokens),
				effort: effortFrom(reasoning.effort),
				format: isJson(format.schema)
					? { name: text(format.name) || "answer", schema: format.schema }
					: undefined,
			},
		};
		if (body.previous_response_id || body.conversation)
			asked.cant =
				"The hub doesn't keep answers. Send the whole conversation as input, with store set to false.";
		if (body.background) asked.cant = "Answers in the background aren't kept here. Ask with stream instead.";
		if (typeof body.input === "string") asked.request.messages.push(...line("user", [say(body.input)]));
		else if (Array.isArray(body.input)) asked.request.messages.push(...history(objects(body.input), asked));
		else throw new Refused("bad_request", "input: text or a list is required.");
		if (format.type === "json_object")
			asked.request.messages.push(...line("system", [say("Answer with one JSON object and nothing else.")]));
		const { known, others } = toolsOf(body);
		const tools = [...known.values()].map(({ tool }) => tool);
		if (tools.length) asked.request.tools = tools;
		hosted(asked, others, tools);
		const choice = body.tool_choice;
		insist(
			asked.request,
			choice === "none"
				? "none"
				: choice === "required"
					? "any"
					: isJson(choice) && (choice.type === "function" || choice.type === "custom")
						? { name: wireName(text(choice.namespace), text(choice.name)) }
						: undefined,
		);
		return asked;
	},

	write(body, about) {
		const { known } = toolsOf(body);
		let sequence = 0;
		let made = 0;
		const output: Json[] = [];
		const send = (type: string, more: Json) => event(type, { type, sequence_number: sequence++, ...more });
		const id = (kind: string) => `${kind}_${hubMark}_${about.id}${made++}`;
		const response = (status: string, more: Json = {}): Json => ({
			id: `resp_${hubMark}_${about.id}`,
			object: "response",
			created_at: Math.floor(about.at.getTime() / 1000),
			status,
			model: about.model,
			output: [...output],
			error: null,
			incomplete_details: null,
			instructions: null,
			metadata: {},
			parallel_tool_calls: true,
			previous_response_id: null,
			store: false,
			temperature: null,
			tool_choice: "auto",
			tools: [],
			top_p: null,
			usage: null,
			...more,
		});
		const message = (item: string, status: string, content: Json[]) => ({
			type: "message",
			id: item,
			role: "assistant",
			status,
			content,
		});
		const textPart = (words: string) => ({ type: "output_text", text: words, annotations: [], logprobs: [] });
		const reasoning = (item: string, words: string) => ({
			type: "reasoning",
			id: item,
			summary: words ? [{ type: "summary_text", text: words }] : [],
		});
		const callItem = (call: Call) => {
			const { name, namespace, free } = known.get(call.name) ?? { name: call.name, free: false };
			const args = argsOf(call.args);
			const shared = { call_id: call.id, name, ...(namespace ? { namespace } : {}), status: "completed" };
			return free
				? { type: "custom_tool_call", id: id("ctc"), ...shared, input: text(args.input ?? args.unreadable) }
				: { type: "function_call", id: id("fc"), ...shared, arguments: JSON.stringify(args) };
		};
		const usage = (done: Done) => ({
			input_tokens: inputOf(done),
			input_tokens_details: {
				cached_tokens: done.usage.cacheRead,
				cache_write_tokens: done.usage.cacheWrite,
			},
			output_tokens: done.usage.output,
			output_tokens_details: { reasoning_tokens: 0 },
			total_tokens: inputOf(done) + done.usage.output,
		});
		const finished = (done: Done) =>
			response(done.stop === "length" ? "incomplete" : "completed", {
				usage: usage(done),
				...(done.stop === "length" ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
			});
		const declined = (done: Done) => [{ type: "refusal", refusal: done.note ?? "The model declined this." }];

		let open: { type: "text" | "thinking"; id: string; words: string } | null = null;
		const close = () => {
			if (!open) return "";
			const { type, id: item_id, words } = open;
			open = null;
			const at = { item_id, output_index: output.length };
			const item =
				type === "text"
					? message(item_id, "completed", [textPart(words)])
					: { ...reasoning(item_id, words), status: "completed" };
			const last =
				type === "text"
					? send("response.output_text.done", { ...at, content_index: 0, text: words, logprobs: [] }) +
						send("response.content_part.done", { ...at, content_index: 0, part: textPart(words) })
					: send("response.reasoning_summary_text.done", { ...at, summary_index: 0, text: words }) +
						send("response.reasoning_summary_part.done", {
							...at,
							summary_index: 0,
							part: { type: "summary_text", text: words },
						});
			output.push(item);
			return last + send("response.output_item.done", { output_index: at.output_index, item });
		};
		const write = (type: "text" | "thinking", words: string) => {
			let before = "";
			if (open?.type !== type) {
				before = close();
				open = { type, id: id(type === "text" ? "msg" : "rs"), words: "" };
				const at = { item_id: open.id, output_index: output.length };
				const item = type === "text" ? message(open.id, "in_progress", []) : reasoning(open.id, "");
				before +=
					send("response.output_item.added", { output_index: output.length, item }) +
					(type === "text"
						? send("response.content_part.added", { ...at, content_index: 0, part: textPart("") })
						: send("response.reasoning_summary_part.added", {
								...at,
								summary_index: 0,
								part: { type: "summary_text", text: "" },
							}));
			}
			open.words += words;
			const at = { item_id: open.id, output_index: output.length, delta: words };
			return (
				before +
				(type === "text"
					? send("response.output_text.delta", { ...at, content_index: 0, logprobs: [] })
					: send("response.reasoning_summary_text.delta", { ...at, summary_index: 0 }))
			);
		};
		return {
			start: () =>
				send("response.created", { response: response("in_progress") }) +
				send("response.in_progress", { response: response("in_progress") }),
			text: (words) => write("text", words),
			thinking: (words) => write("thinking", words),
			call(call) {
				const before = close();
				const item = callItem(call);
				const [field, kind] =
					item.type === "custom_tool_call"
						? (["input", "custom_tool_call_input"] as const)
						: (["arguments", "function_call_arguments"] as const);
				const whole = (item as Json)[field];
				const at = { item_id: item.id, output_index: output.length };
				const events =
					send("response.output_item.added", {
						output_index: output.length,
						item: { ...item, [field]: "", status: "in_progress" },
					}) +
					send(`response.${kind}.delta`, { ...at, delta: whole }) +
					send(`response.${kind}.done`, { ...at, name: item.name, [field]: whole }) +
					send("response.output_item.done", { output_index: output.length, item });
				output.push(item);
				return before + events;
			},
			end(done) {
				let last = close();
				if (done.stop === "refusal") {
					const item = message(id("msg"), "completed", declined(done));
					const output_index = output.length;
					output.push(item);
					last +=
						send("response.output_item.added", { output_index, item }) +
						send("response.output_item.done", { output_index, item });
				}
				const whole = finished(done);
				return last + send(`response.${whole.status}`, { response: whole });
			},
			fail(trouble) {
				const { code, message: words } = refuse(trouble).error;
				return send("response.failed", {
					response: response("failed", { error: { code: code ?? "invalid_prompt", message: words } }),
				});
			},
			whole(done) {
				for (const one of done.message.content) {
					if (one.type === "text") output.push(message(id("msg"), "completed", [textPart(one.text)]));
					else if (one.type === "tool_call") output.push(callItem(one));
					else if (one.type === "thinking" && one.text) output.push(reasoning(id("rs"), one.text));
				}
				if (done.stop === "refusal") output.push(message(id("msg"), "completed", declined(done)));
				return finished(done);
			},
		};
	},
};

/** A flat list of items. What the model said and called in one go becomes one message again. */
function history(items: Json[], asked: Asked): Message[] {
	const messages: Message[] = [];
	const add = (role: Message["role"], parts: Part[]) => {
		if (!parts.length) return;
		const last = messages.at(-1);
		if (last?.role === role && role !== "system") last.content.push(...parts);
		else messages.push({ role, content: parts });
	};
	for (const item of items) {
		const name = wireName(text(item.namespace), text(item.name));
		switch (item.type ?? "message") {
			case "message": {
				const role = item.role === "developer" || item.role === "system" ? "system" : item.role;
				const parts =
					typeof item.content === "string"
						? [say(item.content)]
						: objects(item.content).flatMap((one) => part(one, asked));
				add(role === "assistant" || role === "system" ? role : "user", parts);
				break;
			}
			case "function_call":
				add("assistant", [
					{ type: "tool_call", id: text(item.call_id), name, args: argsFrom(text(item.arguments)) },
				]);
				break;
			case "custom_tool_call":
				add("assistant", [
					{ type: "tool_call", id: text(item.call_id), name, args: { input: text(item.input) } },
				]);
				break;
			case "function_call_output":
			case "custom_tool_call_output": {
				const inside = objects(item.output).flatMap((one) => part(one, asked));
				const said = inside.map((one) => (one.type === "text" ? one.text : "")).filter(Boolean);
				const content = typeof item.output === "string" ? item.output : said.join("\n");
				add("tool", [{ type: "tool_result", callId: text(item.call_id), content }]);
				const images = inside.filter((one) => one.type === "image");
				if (images.length) add("user", images);
				break;
			}
			case "item_reference":
				asked.cant = "The hub doesn't keep answers, so it can't look up an item. Send the item itself.";
				break;
			default:
				// Reasoning is the business of whoever wrote it. The rest belongs to tools that run at OpenAI.
				if (item.type !== "reasoning") asked.ignored.add(text(item.type));
		}
	}
	return messages;
}
