import { describe, expect, it } from "vitest";

/**
 * The extension entry is not exercised by the pure unit tests, and a syntax
 * slip in it would otherwise only surface inside a live pi session. Vite
 * resolves the .js specifiers to the .ts sources, so importing here is a real
 * parse-and-evaluate check of the tool + command registration module.
 */
describe("extension entry", () => {
	it("imports and exposes a registration function", async () => {
		const mod = await import("../src/index.js");
		expect(typeof mod.default).toBe("function");
	});

	/**
	 * `apply` was used by the code and documented in the README but missing from
	 * the typebox parameter schema, so no model could ever see or set it: every
	 * run returned a patch file instead of patching the tree (found 2 Dec).
	 */
	it("declares every documented parameter in the tool schema", async () => {
		const mod = await import("../src/index.js");
		let tool: { parameters?: { properties?: Record<string, { type?: string }> } } | undefined;
		mod.default({
			registerTool: (t: unknown) => {
				tool = t as typeof tool;
			},
			registerCommand: () => {},
		} as never);
		const props = Object.keys(tool?.parameters?.properties ?? {}).sort();
		expect(props).toEqual(["apply", "expect", "gate", "maxCostUsd", "profile", "task", "tier0", "tier1", "timeoutMs"]);
		expect(tool?.parameters?.properties?.apply?.type).toBe("boolean");
	});
});
