import workersLint from "@cloudflare/oxlint-config/vite-plus";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [react(), cloudflare()],
	fmt: { useTabs: true },
	lint: {
		extends: [workersLint],
		env: workersLint.env,
		ignorePatterns: workersLint.ignorePatterns,
		options: { typeAware: true, typeCheck: true },
		rules: {
			// Indexing by a known id is everywhere here, and these would flag each one.
			"typescript/no-non-null-assertion": "off",
			"typescript/no-unsafe-type-assertion": "off",
			// Taste, not bugs.
			"typescript/array-type": "off",
			"import/consistent-type-specifier-style": "off",
			"unicorn/consistent-function-scoping": "off",
			"unicorn/prefer-structured-clone": "off",
			"quality/no-unsafe-dictionary-type": "off",
			"quality/no-chained-type-assertions": "off",
			"quality/no-array-filter-map": "off",
			"@nkzw/no-instanceof": "off",
			"@nkzw/require-use-effect-arguments": "off",
			"typescript/no-misused-spread": "off",
			// The screen for a phase is looked up, not created.
			"react/static-components": "off",
		},
		overrides: [
			{
				// Phase data is untyped until the real screens settle its shape.
				files: ["src/client/**", "src/bots/**", "scripts/**", "test/**"],
				rules: {
					"typescript/no-explicit-any": "off",
					"typescript/no-unsafe-argument": "off",
					"typescript/no-unsafe-assignment": "off",
					"typescript/no-unsafe-call": "off",
					"typescript/no-unsafe-member-access": "off",
				},
			},
			{
				files: ["scripts/**", "test/**"],
				rules: {
					"no-console": "off",
					"no-promise-executor-return": "off",
					"no-unused-expressions": "off",
					"typescript/require-array-sort-compare": "off",
					"unicorn/no-array-fill-with-reference-type": "off",
				},
			},
			{
				// `import * as entrypoint` lets defineConfig infer the Worker's types.
				// cf only reads the entrypoint's path and doesn't load the module.
				files: ["cloudflare.config.ts"],
				rules: { "import/no-namespace": "off" },
			},
			{
				// Workers Logs captures console output from the Worker.
				files: ["src/**"],
				rules: {
					"no-console": ["error", { allow: ["log", "warn", "error"] }],
				},
			},
		],
	},
});
