import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { checkArgs } from "../../src/server/engines/args.ts";
import { estimate, fit, goodContext } from "../../src/server/engines/fit.ts";
import { readShape, readShapeOf } from "../../src/server/engines/gguf.ts";
import { quantOf } from "../../src/server/engines/hf.ts";
import { machine, type Sources } from "../../src/server/engines/machine.ts";
import { reason, startServer } from "../../src/server/engines/server.ts";
import { gguf, small, u64 } from "./local.ts";

const shapeOf = (bytes: Buffer) =>
	readShape(async (offset, length) => bytes.subarray(offset, offset + length), bytes.length, 64);
const gb = 1024 ** 3;

describe("a GGUF file's header", () => {
	it("says what the model is", async () => {
		const shape = await shapeOf(gguf(small()));
		expect(shape).toMatchObject({
			architecture: "llama",
			name: "Tiny",
			layers: 2,
			context: 8192,
			vocab: 3,
			params: 256,
			embeddingBytes: 512,
			tied: true,
			tools: true,
			thinking: true,
		});
		// 2 layers, 4 heads of 16.
		expect(shape.cache).toMatchObject({ key: 128, value: 128, window: 0, fixed: 0 });
		expect((await shapeOf(gguf(small(), { output: true }))).tied).toBe(false);
	});

	it("knows layers that only look back a window, and layers with a state of fixed size", async () => {
		const gemma = await shapeOf(
			gguf({
				"general.architecture": "gemma3",
				"gemma3.block_count": 12,
				"gemma3.embedding_length": 64,
				"gemma3.attention.head_count": 4,
				"gemma3.attention.head_count_kv": 1,
				"gemma3.attention.key_length": 10,
				"gemma3.attention.value_length": 10,
				"gemma3.attention.sliding_window": 1024,
			}),
		);
		expect(gemma.cache).toMatchObject({ key: 20, windowKey: 100, window: 1024 });
		const hybrid = await shapeOf(
			gguf({
				"general.architecture": "lfm2",
				"lfm2.block_count": 3,
				"lfm2.embedding_length": 64,
				"lfm2.attention.head_count": 4,
				"lfm2.attention.head_count_kv": [0, 2, 0],
			}),
		);
		expect(hybrid.cache.key).toBe(32);
	});

	it("never believes a size that can't be true", async () => {
		const good = gguf(small());
		const huge = (at: number, value: bigint) => {
			const bytes = Buffer.from(good);
			u64(value).copy(bytes, at);
			return shapeOf(bytes);
		};
		await expect(huge(8, 2n ** 60n)).rejects.toThrow(/claims .* tensors/);
		await expect(huge(16, 2n ** 63n)).rejects.toThrow(/claims .* settings/);
		await expect(huge(24, 2n ** 40n)).rejects.toThrow(/claims .* text/);
		await expect(shapeOf(good.subarray(0, 200))).rejects.toThrow(/ends in the middle/);
		await expect(shapeOf(good.subarray(0, -900))).rejects.toThrow(/shorter than its header/);
		await expect(shapeOf(Buffer.from("<!doctype html> not a model"))).rejects.toThrow(/isn't a GGUF/);
		await expect(shapeOf(gguf({ "general.architecture": "x", "x.block_count": 4e9 }))).rejects.toThrow(
			/layers/,
		);
	});
});

describe("whether it fits", () => {
	it("gives fits, tight and too big, with the numbers", async () => {
		const shape = await shapeOf(gguf(small()));
		const on = { ram: 16 * gb, free: 12 * gb, gpus: [], unified: false };
		expect(fit(shape, 4 * gb, 4096, on)).toMatchObject({ verdict: "fits" });
		expect(fit(shape, 13 * gb, 4096, on)).toMatchObject({ verdict: "tight" });
		const big = fit(shape, 40 * gb, 4096, on);
		expect(big.verdict).toBe("big");
		expect(big.note).toBe(
			"Needs about 40.1 GB with 4,096 tokens of context. This machine can give it 14.4 GB at most.",
		);
	});

	it("counts a graphics card first, and the processor for the rest", async () => {
		const shape = await shapeOf(gguf(small()));
		const card = { name: "RTX", total: 8 * gb, free: 8 * gb };
		const on = { ram: 32 * gb, free: 20 * gb, gpus: [card], unified: false };
		expect(fit(shape, 6 * gb, 4096, on)).toMatchObject({ verdict: "fits" });
		const part = fit(shape, 12 * gb, 4096, on);
		expect(part.verdict).toBe("tight");
		expect(part.note).toContain("Part of it will run on the processor");
	});

	it("picks a shorter context when the longest doesn't fit", async () => {
		const shape = await shapeOf(gguf(small("x", { "llama.context_length": 131_072 })));
		shape.cache.key = shape.cache.value = 32 * 1024;
		const on = { ram: 16 * gb, free: 12 * gb, gpus: [], unified: false };
		expect(goodContext(shape, 5 * gb, on)).toBe(32_768);
		expect(goodContext(shape, 9 * gb, on)).toBe(16_384);
		// A smaller cache type makes room.
		const smaller = ["--cache-type-k", "q8_0", "--cache-type-v", "q8_0"];
		expect(estimate(shape, 0, 32_768, smaller).cache).toBeLessThan(estimate(shape, 0, 32_768).cache * 0.6);
	});

	it.skipIf(!process.env.LAB)(
		"agrees with what llama.cpp takes, within a tenth",
		async () => {
			const lab = join(homedir(), "lab");
			const folder = mkdtempSync(join(tmpdir(), "roundhouse-"));
			onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
			for (const name of ["Qwen3-0.6B-Q8_0", "Qwen3-1.7B-Q4_K_M"]) {
				for (const context of [4096, 16_384]) {
					const model = join(lab, "gguf", `${name}.gguf`);
					const server = await startServer({
						server: join(lab, "bin/llama-server"),
						model,
						args: ["--ctx-size", String(context), "--parallel", "1", "--log-verbosity", "4"],
						folder,
					});
					await server.ready;
					await server.stop();
					// "|   - Host |  1083 = 157 + 896 + 30 |", and a line for each other kind of memory, printed at the end.
					const taken = server
						.log()
						.slice(-6)
						.map((line) => /\|\s+(\d+) =\s+\d+ \+/.exec(line)?.[1])
						.reduce((sum, mb) => sum + Number(mb ?? 0), 0);
					const need = estimate(await readShapeOf(model), statSync(model).size, context).total / 1024 ** 2;
					console.log(`${name} at ${context}: ${Math.round(need)} MB estimated, ${taken} MB reported`);
					expect(taken).toBeGreaterThan(500);
					expect(Math.abs(need - taken) / taken).toBeLessThan(0.1);
				}
			}
		},
		120_000,
	);
});

describe("this machine", () => {
	const linux = (files: Record<string, string>, ask: Sources["ask"] = async () => null): Sources => ({
		platform: "linux",
		arch: "x64",
		total: 1,
		free: 1,
		file: async (path) => files[path] ?? null,
		ask,
	});
	const meminfo = "MemTotal:       16000000 kB\nMemFree:  100 kB\nMemAvailable:    8000000 kB\n";

	it("believes a container's limit over the machine's memory", async () => {
		expect(await machine(linux({ "/proc/meminfo": meminfo }))).toMatchObject({
			ram: 16_000_000 * 1024,
			free: 8_000_000 * 1024,
		});
		const limited = await machine(
			linux({
				"/proc/meminfo": meminfo,
				"/proc/self/cgroup": "0::/user.slice/app.scope\n",
				"/sys/fs/cgroup/user.slice/memory.max": "4000000000",
				"/sys/fs/cgroup/user.slice/memory.current": "3000000000",
				"/sys/fs/cgroup/user.slice/memory.stat": "anon 5\ninactive_file 1000000000\n",
				"/sys/fs/cgroup/user.slice/app.scope/memory.max": "max",
			}),
		);
		expect(limited).toMatchObject({ ram: 4e9, free: 2e9 });
	});

	it("asks for graphics memory", async () => {
		const nvidia = await machine(
			linux({}, async (program) =>
				program === "nvidia-smi" ? "NVIDIA RTX 4090, 24564, 20000\nNVIDIA DGX, [N/A], [N/A]\n" : null,
			),
		);
		expect(nvidia.gpus).toEqual([
			{ name: "NVIDIA RTX 4090", total: 24564 * 1024 ** 2, free: 20000 * 1024 ** 2 },
		]);
		const amd = await machine(
			linux({}, async (program) =>
				program === "rocm-smi"
					? '{"card0": {"VRAM Total Memory (B)": "17163091968", "VRAM Total Used Memory (B)": "1000000000"}}'
					: null,
			),
		);
		expect(amd.gpus[0]).toMatchObject({ total: 17163091968, free: 16163091968 });
	});

	it("counts what macOS can give back, and that graphics use the same memory", async () => {
		const mac = await machine({
			platform: "darwin",
			arch: "arm64",
			total: 16 * gb,
			free: 1,
			file: async () => null,
			ask: async (program) =>
				program === "vm_stat"
					? "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:   100000.\nPages active: 5.\nPages inactive:    200000.\n"
					: null,
		});
		expect(mac).toMatchObject({ unified: true, free: 300_000 * 16384, gpus: [] });
	});
});

it("takes known arguments only", () => {
	expect(checkArgs(["-ngl 20", "--threads=4", "--cpu-moe"])).toEqual({
		args: ["--gpu-layers", "20", "--threads", "4", "--cpu-moe"],
	});
	const refused = [
		"--log-file /tmp/x",
		"--tools all",
		"--host 0.0.0.0",
		"--model-url http://x",
		"--rpc x:1",
		"-m x",
	];
	for (const bad of [
		...refused,
		"--api-key-file x",
		"--threads",
		"--threads 4;ls",
		"-c 9",
		"__proto__",
		"--top-k 5 5",
	]) {
		expect(checkArgs([bad]), bad).toHaveProperty("error");
	}
});

it("finds the size in a file's name", () => {
	expect(quantOf("Qwen3-0.6B-Q4_K_M.gguf")).toBe("Q4_K_M");
	expect(quantOf("UD-IQ1_S/Kimi-UD-IQ1_S-00001-of-00009.gguf")).toBe("UD-IQ1_S");
	expect(quantOf("BF16/model-00001-of-00002.gguf")).toBe("BF16");
	expect(quantOf("Qwen3.gguf")).toBe(null);
});

it("says why a server stopped", () => {
	const end = { code: 1, signal: null };
	expect(reason(["x: error loading model: unknown model architecture: 'abc'"], end)).toContain('"abc"');
	expect(reason(["0.1 E ggml_backend: failed to allocate buffer of size 9"], end)).toContain("out of memory");
	expect(reason(["fine"], { code: null, signal: "SIGKILL" })).toContain("memory ran out");
	expect(reason(["0.01.000.111 I ok", "0.01.000.112 E srv  start: port is taken"], end)).toBe(
		"It stopped: srv start: port is taken",
	);
	expect(reason([], end)).toBe("It stopped by itself (code 1).");
});

it("says when the program is missing", async () => {
	const folder = mkdtempSync(join(tmpdir(), "roundhouse-"));
	onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
	writeFileSync(join(folder, "x.gguf"), gguf(small()));
	const server = await startServer({
		server: join(folder, "nothing"),
		model: join(folder, "x.gguf"),
		folder,
	});
	await expect(server.ready).rejects.toThrow("program is missing");
});
