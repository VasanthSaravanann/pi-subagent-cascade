import { describe, expect, it } from "vitest";
import { aggregate, attemptTask, errTail, formatStats, planAttempts, preflightDecision, resolveCostCeiling, resolveProfile, resolveTier, runLadder, shouldContinue, spendInWindow } from "../src/policy.js";
import type { AttemptRow, Outcome } from "../src/types.js";

const row = (over: Partial<AttemptRow>): AttemptRow => ({
	ts: "2026-01-01T00:00:00.000Z",
	taskId: "t",
	repo: "/repo",
	sig: "repo:ts:fix",
	tier: "t0",
	attempt: 1,
	model: "m",
	outcome: "PASS",
	gate: "node --test",
	gateExit: 0,
	baselineGreen: true,
	durationMs: 1,
	costUsd: 0.01,
	costKnown: true,
	tokens: { input: 1, output: 1, cacheRead: 0 },
	...over,
});

describe("preflight", () => {
	it("never spends on a gate that already passes, in either direction", () => {
		expect(preflightDecision("green", true)).toBe("already-green");
		expect(preflightDecision("red", true)).toBe("already-green");
	});

	it("refuses a red baseline the caller believed was green", () => {
		expect(preflightDecision("green", false)).toBe("preexisting");
	});

	it("routes only a red baseline the caller said should be red", () => {
		expect(preflightDecision("red", false)).toBe("run");
	});
});

describe("ladder", () => {
	it("is T0, T0-repair, T1", () => {
		const tiers = planAttempts("a/b", "c/d");
		expect(tiers.map((t) => t.id)).toEqual(["t0", "t0-repair", "t1"]);
		expect(tiers.map((t) => t.model)).toEqual(["a/b", "a/b", "c/d"]);
	});

	it("continues only on capability failures", () => {
		expect(shouldContinue("CAPABILITY_FAIL")).toBe(true);
		for (const o of ["PASS", "ENV_FAIL", "PREEXISTING", "TIMEOUT", "ERROR"] as const) {
			expect(shouldContinue(o)).toBe(false);
		}
	});
});

/** Fake executor: feeds scripted outcomes, records calls, checks sequencing. */
function fakeLadder(outcomes: Array<{ outcome: Outcome; output?: string }>) {
	const calls: Array<{ tier: string; index: number; previous: { outcome: Outcome; output: string } | null }> = [];
	const plan = planAttempts("cheap", "strong");
	const run = runLadder(plan, async (tier, index, previous) => {
		calls.push({ tier: tier.id, index, previous });
		const next = outcomes[calls.length - 1];
		if (!next) throw new Error(`ladder ran past the scripted ${outcomes.length} outcomes`);
		return { outcome: next.outcome, output: next.output ?? `out:${tier.id}` };
	});
	return { calls, run, plan };
}

describe("cost ceiling", () => {
	const now = Date.parse("2026-01-02T12:00:00.000Z");
	const rows = [
		row({ repo: "/a", costUsd: 0.4, ts: "2026-01-02T00:00:00.000Z" }),
		row({ repo: "/a", costUsd: 0.35, ts: "2026-01-01T13:00:00.000Z" }), // 23h old — inside
		row({ repo: "/a", costUsd: 5.0, ts: "2026-01-01T11:00:00.000Z" }), // 25h old — outside
		row({ repo: "/b", costUsd: 0.9, ts: "2026-01-02T10:00:00.000Z" }),
		row({ repo: "/a", costUsd: 9.9, ts: "garbage" }),
		row({ repo: "/a", costUsd: 9.9, ts: "2026-01-03T10:00:00.000Z" }), // future — ignored
	];

	it("sums only this repo inside the trailing 24h, parsing ts as a date", () => {
		expect(spendInWindow(rows, "/a", now)).toBeCloseTo(0.75, 6);
	});

	it("separates repos", () => {
		expect(spendInWindow(rows, "/b", now)).toBeCloseTo(0.9, 6);
	});

	it("honours a custom window", () => {
		expect(spendInWindow(rows, "/a", now, 13 * 60 * 60 * 1000)).toBeCloseTo(0.4, 6);
	});

	it("resolves param > env > $1.00 and ignores junk", () => {
		expect(resolveCostCeiling(2.5, "9")).toBe(2.5);
		expect(resolveCostCeiling(undefined, "0.5")).toBe(0.5);
		expect(resolveCostCeiling(undefined, undefined)).toBe(1.0);
		expect(resolveCostCeiling(undefined, "not-a-number")).toBe(1.0);
		expect(resolveCostCeiling(0, "-1")).toBe(1.0);
	});
});

describe("resolveTier precedence", () => {
	it("param > env > config > default", () => {
		expect(resolveTier("param", "env", "cfg", "default")).toBe("param");
		expect(resolveTier(undefined, "env", "cfg", "default")).toBe("env");
		expect(resolveTier(undefined, undefined, "cfg", "default")).toBe("cfg");
		expect(resolveTier(undefined, undefined, undefined, "default")).toBe("default");
		expect(resolveTier("  ", " env ", undefined, "default")).toBe("env");
		expect(resolveTier(undefined, "", "", "default")).toBe("default");
	});
});

describe("profile", () => {
	it("resolves param > config > prod", () => {
		expect(resolveProfile("dev", "max")).toBe("dev");
		expect(resolveProfile(undefined, "dev")).toBe("dev");
		expect(resolveProfile(undefined, undefined)).toBe("prod");
		expect(resolveProfile("nonsense", "also-nonsense")).toBe("prod");
		expect(resolveProfile("MAX")).toBe("max");
	});

	it("keeps credit-funded dev attempts out of every dollar figure", () => {
		const a = aggregate([
			row({ taskId: "d", profile: "dev", outcome: "PASS", costUsd: 0, costKnown: false }),
			row({ taskId: "p", profile: "prod", outcome: "PASS", costUsd: 0.01 }),
		]);
		expect(a.devAttempts).toBe(1);
		expect(a.tasks).toBe(1);
		expect(a.green).toBe(1);
		expect(a.totalCostUsd).toBeCloseTo(0.01, 6);
		expect(a.costPerGreenUsd).toBeCloseTo(0.01, 6);
		expect(formatStats(a)).toContain("credit-funded");
	});

	it("stays quiet when nothing ran on credits", () => {
		expect(formatStats(aggregate([row({ taskId: "p" })]))).not.toContain("credit-funded");
		expect(aggregate([row({ taskId: "p" })]).devAttempts).toBe(0);
	});

	it("reads legacy rows without a profile as prod", () => {
		const a = aggregate([row({ taskId: "legacy", costUsd: 0.02 })]);
		expect(a.tasks).toBe(1);
		expect(a.devAttempts).toBe(0);
	});
});

describe("runLadder", () => {
	it("stops after one rung when T0 passes first", async () => {
		const { calls, run } = fakeLadder([{ outcome: "PASS" }]);
		const steps = await run;
		expect(steps.map((s) => s.tier.id)).toEqual(["t0"]);
		expect(calls).toHaveLength(1);
		expect(calls[0].previous).toBeNull();
	});

	it("fail then pass runs t0, then t0-repair", async () => {
		const steps = await fakeLadder([{ outcome: "CAPABILITY_FAIL", output: "AssertionError: 2 == 3" }, { outcome: "PASS" }]).run;
		expect(steps.map((s) => s.tier.id)).toEqual(["t0", "t0-repair"]);
	});

	it("fail fail pass runs the full ladder", async () => {
		const steps = await fakeLadder([
			{ outcome: "CAPABILITY_FAIL" },
			{ outcome: "CAPABILITY_FAIL" },
			{ outcome: "PASS" },
		]).run;
		expect(steps.map((s) => s.tier.id)).toEqual(["t0", "t0-repair", "t1"]);
		expect(steps.at(-1)?.outcome).toBe("PASS");
	});

	it.each(["ENV_FAIL", "TIMEOUT", "ERROR", "PREEXISTING", "CONTEXT_FAIL"] as const)(
		"a %s on the first rung stops the ladder at one step",
		async (outcome) => {
			const { calls, run } = fakeLadder([{ outcome }]);
			const steps = await run;
			expect(steps).toHaveLength(1);
			expect(calls).toHaveLength(1);
		},
	);

	it("passes the previous outcome and output forward", async () => {
		const { calls, run } = fakeLadder([
			{ outcome: "CAPABILITY_FAIL", output: "gate said no" },
			{ outcome: "PASS" },
		]);
		await run;
		expect(calls[1].previous).toEqual({ outcome: "CAPABILITY_FAIL", output: "gate said no" });
	});

	it("never runs more rungs than the plan has", async () => {
		const steps = await fakeLadder([
			{ outcome: "CAPABILITY_FAIL" },
			{ outcome: "CAPABILITY_FAIL" },
			{ outcome: "CAPABILITY_FAIL" },
		]).run;
		expect(steps).toHaveLength(3);
		expect(steps.at(-1)?.outcome).toBe("CAPABILITY_FAIL");
	});
});

describe("attemptTask", () => {
	it("passes the original task on the first attempt", () => {
		expect(attemptTask("fix it", "npm test", null, "t0")).toBe("fix it");
	});

	it("distils the gate error for the repair attempt", () => {
		const text = attemptTask("fix it", "npm test", { outcome: "CAPABILITY_FAIL", output: "AssertionError: 2 == 3" }, "t0-repair");
		expect(text).toContain("same model");
		expect(text).toContain("AssertionError");
		expect(text).toContain("Do not weaken");
		expect(text).toContain("fix it");
	});

	it("labels an escalation differently from a repair", () => {
		const text = attemptTask("fix it", "npm test", { outcome: "CAPABILITY_FAIL", output: "x" }, "t1");
		expect(text).toContain("cheaper model already failed");
	});

	it("reports a timeout as such", () => {
		expect(attemptTask("t", "g", { outcome: "TIMEOUT", output: "" }, "t1")).toContain("timed out");
	});

	it("bounds the error tail", () => {
		expect(errTail("a".repeat(2000), 100).length).toBeLessThanOrEqual(101);
	});
});

describe("aggregate", () => {
	const rows: AttemptRow[] = [
		row({ taskId: "a", tier: "t0", attempt: 1, costUsd: 0.01 }),
		row({ taskId: "b", tier: "t0", attempt: 1, outcome: "CAPABILITY_FAIL", costUsd: 0.02 }),
		row({ taskId: "b", tier: "t0-repair", attempt: 2, costUsd: 0.02 }),
		row({ taskId: "c", tier: "t0", attempt: 1, outcome: "CAPABILITY_FAIL", costUsd: 0.01 }),
		row({ taskId: "c", tier: "t0-repair", attempt: 2, outcome: "CAPABILITY_FAIL", costUsd: 0.01 }),
		row({ taskId: "c", tier: "t1", attempt: 3, costUsd: 0.05 }),
	];

	it("counts tasks, first-pass, repairs and escalations", () => {
		const a = aggregate(rows);
		expect(a.tasks).toBe(3);
		expect(a.routed).toBe(3);
		expect(a.green).toBe(3);
		expect(a.t0FirstPass).toBe(1);
		expect(a.repairs).toBe(2);
		expect(a.escalations).toBe(1);
	});

	it("charges every attempt to the task, not the winner only", () => {
		const a = aggregate(rows);
		expect(a.totalCostUsd).toBeCloseTo(0.12, 6);
		expect(a.costPerGreenUsd).toBeCloseTo(0.04, 6);
	});

	it("counts a task as green only when the last attempt passed", () => {
		const a = aggregate([row({ taskId: "x", outcome: "CAPABILITY_FAIL" })]);
		expect(a.green).toBe(0);
		expect(a.costPerGreenUsd).toBe(0);
	});

	it("separates preexisting from capability", () => {
		const a = aggregate([row({ taskId: "p", tier: "baseline", attempt: 0, outcome: "PREEXISTING", costUsd: 0 })]);
		expect(a.preexisting).toBe(1);
		expect(a.routed).toBe(0);
		expect(a.t0FirstPass).toBe(0);
	});

	it("renders a caveat with the stats", () => {
		expect(formatStats(aggregate(rows))).toContain("caveat");
	});
});

describe("unknown provider pricing", () => {
	it("counts unpriced attempts instead of reporting them as free", () => {
		const a = aggregate([
			row({ taskId: "a", costUsd: 0, costKnown: false }),
			row({ taskId: "b", costUsd: 0.01, costKnown: true }),
		]);
		expect(a.unknownCost).toBe(1);
		expect(formatStats(a)).toContain("cost unknown");
	});

	it("stays quiet when every attempt is priced", () => {
		expect(formatStats(aggregate([row({ taskId: "a" })])).includes("cost unknown")).toBe(false);
	});
});
