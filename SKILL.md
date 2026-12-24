# pi-subagent-cascade — design of record

> **Not a skill, and not the shipped one.** Users get `skills/subagent-router/SKILL.md`.
> This file is internal engineering notes: tracked in git (since 27 Nov), excluded from the
> npm tarball by the `files` whitelist, and never loaded at runtime. It deliberately has no
> skill frontmatter — a `name: subagent-router` header here would collide with the real skill.

Last updated: 2026-12-24 (UTC)

| | |
|---|---|
| Package | `@vasanthsaravanan/pi-subagent-cascade` |
| Status | **published 24 Dec 2026** — `0.2.8` is `latest` (0.2.4 deprecated, 0.2.3 superseded), 82 tests, 8 fixtures. `0.2.8` fixes version metadata drift (`skills/subagent-router/SKILL.md` and `package-lock.json` still said 0.2.3) and updates the publish workflow actions to v5; published from CI with OIDC trusted publishing and a SLSA provenance attestation (§20). Listed in the pi.dev catalogue since 2 Dec (§16) |
| Repo | github.com/VasanthSaravanann/pi-subagent-cascade (public) |
| Verified against | pi-coding-agent 1.6.0, pi-subagents 0.90.0, pi-subagent-model-router 0.3.0, vitest 3.2.7 |
| Lineage | `subagent_routers.md` → `plan.md` → `execution-plan.md` → this file |
| Uncommitted siblings | `plan.md`, `execution-plan.md`, `protocol .md`, `subagent_routers.md`, `docs/` |

Read by task: §2 constraints, §6 architecture, §7 execution log, §8 test matrix, §9 fixes, §10 environment traps, §12 rules, **§15 to resume after a fresh clone**. §1–§5 are the analysis that produced the scope; they are settled and should not be re-litigated without a measurement.

## 1. Verdict

- **The gap is exactly one thing:** nothing escalates a subagent to a stronger model after a **failed gate**. `pi-subagent-model-router` is confirmed pre-execution-only ("never launches or retries a native run itself"); `pi-subagents` deliberately does not fall back to another model on failure.
- **Everything else the original proposal wanted already exists:** worktree isolation, host-run gates, typed gates, per-launch model, per-child cost. Rebuilding them was the proposal's main error.
- **Cut permanently:** Rust/WASM classifier, Wilson lower-bound skip, `git stash`/`git clean` rollback, 4-bucket taxonomy, config-file cost rates, `/router-replay`.
- **Shipped size:** ~600 lines of TypeScript across 7 modules, not a crate.
- **The missing piece in the proposal was not code, it was order:** repair on the same cheap tier *before* escalating. That is now the second rung of the ladder.

## 2. Verified API facts (these shaped the architecture)

| Assumption | Reality (pi 1.6.0) |
|---|---|
| `before_subagent_spawn` hook | Does not exist. Use `tool_call` / `tool_result` / `tool_execution_*`. |
| Parent sees the child's tool results | No. Child is a separate process; parent only sees its own tools' results. |
| A custom tool can call `subagent` | **No.** `ctx.tools` = `read, bash, edit, write, subagent_launch, bg_wait`. `executeTool("subagent")` returns `{toolCall, result, isError:true}` in ~1 ms. `subagent_launch` exists but is an internal workflow-child contract. |
| Nested tool call result shape | `r.toolCall`, `r.result`, `r.isError` — read `r.result`, not `r.content`. |
| Tool `details` may hold anything | It is structured-cloned. A non-plain payload fails with `(...)=>definition.execute(...) could not be cloned`. |
| `pi` has a `--cwd` flag | **No.** cwd is set on the spawned process. This is what makes per-attempt worktrees possible. |
| Extension commands print output | `ctx.ui.notify` renders only in the TUI. Emit to stderr when `!ctx.hasUI`. |
| Gate exit code is in `details.exitCode` | It was `null` on a non-zero exit. Parse the tool-result text / your own host run instead. |
| Parent must run gates | Yes — always. Never trust a child's own "tests pass". |
| Peer dependency name | `typebox` (not `@sinclair/typebox`, which is a legacy import alias). |
| Package entry | `pi.extensions: ["./src/index.ts"]` works with no build step; `dist` + `tsc` only introduces stale-bundle failures. |

Also verified: `pi --mode json -p --no-session` child emits `message_end` events with assistant `usage.cost.total` (measured `$0.00252` for a 2-turn run) and `toolResult` content carrying `EXIT_CODE=1` plus assertion stderr.

## 3. Gap analysis

| Layer | State |
|---|---|
| Pi core | Virtual models route per request with persistent per-branch `state` (`docs/virtual-models.md`); escalation for the main agent is ~110 LOC (`examples/extensions/jev-router.ts`). Snapshots exist (`examples/extensions/git-checkpoint.ts`). No gate feedback. |
| pi-subagents 0.90.0 | Per-launch model + thinking suffix, `worktree: true`, host-run `options.gate` and typed gates, acceptance/review gates, per-child cost, workflow scripts, watchdog. No model fallback on failure. |
| pi-subagent-model-router 0.3.0 | Rubric/LLM judge before the call, then abstains. No ledger, no feedback, no retry. |
| This package | The missing loop: gate-observed escalation with repair-first, isolation, and a real cost ledger. |

A cascade was also expressible as a ~50-line `pi-subagents` workflow script. That was the correctness baseline to beat, and the reason the first release is deliberately small.

## 4. Economics (why "learning" is deferred)

```
E[cascade]  = C0 + (1 - p0) * C1
E[frontier] = C1
cascade wins iff p0 > C0 / C1
```

With the proposal's own numbers (`C0/C1 = 0.125`), the unconditional cascade is optimal for any task class passing more than 12.5%. Consequences that decided the roadmap:

1. An adaptive "skip T0" layer can save at most **one cheap attempt per task**; the dumb cascade saves ~3× that on a 50% class. The statistics are not where the money is.
2. `minSamplesForSkip: 8` with a 90% Wilson bound requires **0/8 successes** to fire. Inert exactly where it would matter.
3. Cost must come from observed usage, not a config table: blended rates hide cache reads, where the savings actually live.
4. Latency is a first-class term; escalation doubles wall-clock and loses the prompt cache.
5. The ledger is one-armed: `T0: FAIL` says nothing about what T1 would have done. Any adaptive claim needs randomized exploration first.

## 5. Defects avoided, and corrections found by building

Avoided by design (from the proposal): escalating before repair; no baseline gate; observing gates in the child's stderr; promising a failed-diff on escalation that isolation makes impossible; test-weakening as "success".

Found only by running it:

1. **A blanket `PREEXISTING` refusal breaks the primary use case.** "Fix the failing test" starts red by definition; the first smoke run was correctly refused and did nothing. Fixed with `expect: "green" | "red"`. Red remains a hard stop only when green was promised; red becomes the target when asked for.
2. **`/router-stats` was invisible outside the TUI**, so it was untestable and looked broken. Now emits to stderr when `!ctx.hasUI`.
3. **`T0 first-pass 50%` was a lie with two tasks** — the PREEXISTING run was counted in the denominator. Aggregation now reports `routed` tasks and divides by that.
4. **An LLM paraphrases complex gate strings.** A gate with shell arithmetic was rewritten when the model constructed the call, so the intended escalation never fired. Keep gates plain; verify determinism in the tool, not in the prompt.
5. **Worktrees do not carry gitignored files.** `node_modules` is symlinked; `.env` and build artifacts are not. Documented, not solved.

## 6. Shipped architecture (v0.1.0)

```
src/index.ts       tool `routed_subagent` + `/router-stats` command, orchestration
src/runner.ts      spawn `pi --mode json -p --no-session --model <tier>`, parse events
src/isolation.ts   preflight, git worktree add/remove, `sh -c` gate with deadline
src/classify.ts    PASS / CAPABILITY_FAIL / ENV_FAIL / PREEXISTING / TIMEOUT / ERROR
src/policy.ts      ladder sequencing (`runLadder`), prompts, tiers, ceiling, aggregation, stats (pure)
src/ledger.ts      append-only JSONL, task ids, signatures
src/types.ts       shared shapes
test/*.test.ts     78 unit tests (classifier+gate predicate, ladder w/ fake executor, tiers, ceiling, aggregation, ledger, lock, isolation)
skills/subagent-router/SKILL.md   the shipped routing skill
```

Loop:

```
preflight (clean tree, deterministic gate)
  └─ baseline gate at HEAD in a throwaway worktree
       ├─ expect:green and red  → PREEXISTING, stop, $0
       ├─ expect:red and green  → already satisfied, stop, $0
       └─ otherwise
            ├─ t0        cheap model, own worktree → host gate
            ├─ t0-repair cheap model + gate error  → host gate
            └─ t1        frontier model + gate error → host gate
```

- Each attempt: detached worktree from `HEAD`, `node_modules` symlinked, child spawned with that worktree as cwd, gate run on the host afterwards, worktree force-removed.
- Success writes a patch (`git -C wt add -A; git diff --cached --binary`) to `~/.pi/agent/cascade/patches/<taskId>-<tier>.patch`. **The user's tree is never modified** — the change lands with `git apply`.
- Ledger row per attempt (`~/.pi/agent/cascade/ledger.jsonl`): `ts, taskId, repo, sig, tier, attempt, model, outcome, gate, gateExit, errCode, errTail(≤300), baselineGreen, durationMs, costUsd, tokens, patchFile, escalatedTo`. No source, no raw stderr.
- Timeouts: per-attempt deadline (default 8 min) with process-group SIGKILL; `TIMEOUT` never escalates.
- **v0.2.0/0.2.1 unattended safety**, all verified live: model probe writes `~/.pi/agent/cascade/config.json` (0600) and refuses to promote unpriced or <16k-output models; tier resolution is param → `PI_CASCADE_TIER0/1` → config → default; a per-repo **trailing-24h-UTC** cost ceiling (default $1.00) refuses dispatch with the observed total and writes no row; a single-flight lock (`{pid,taskId,startedAt}`, `wx`, dead-pid reclaim) serialises runs; `apply: true` patches the source tree only while it is clean; `node_modules`, `.venv`, `venv`, `target`, `vendor` are linked into every worktree.
- Every ledger row carries `profile` (`dev`/`prod`/`max`); `dev` (credit-funded) attempts are counted separately and excluded from total spend and `$/green task`. Legacy rows read as `prod`.
- `npm run check` = `tsc --noEmit` + vitest, run in CI on Ubuntu and macOS. v0.2.0 shipped a type error because vitest strips types: the typecheck gate exists because of that.
- Host gate runs are executed with `PI_CASCADE_GATE=1` in the environment, so a gate can tell a host run from a child invoking it.
- An unusable tier model (not found / deprecated / provider rejected) ends the ladder as `ERROR` instead of burning the repair and escalation rungs.
- Defaults: T0 `opencode-go/deepseek-v4.1-flash`, T1 `opencode-go/deepseek-v4-pro`; overridable per call (`kimi-k3` only as an explicit opt-in).
- Preflight reads `ctx.modelRegistry`: unknown model → refuse; `contextWindow < 64,000` → refuse. Resolved windows are reported in the tool output and in `details.tiers`.

### 6.1 Model landscape and resolution

Prices are **per 1M tokens** from the catalog; `ctx/out` are the model's own limits. Verified by probe, not assumed.

| Model | $in | $out | ctx | max out | Verdict |
|---|---|---|---|---|---|
| `opencode-go/mimo-v2.6-flash` | 0.14 | 0.28 | 1M | 131k | cheapest usable Chinese flash |
| `opencode-go/deepseek-v4.1-flash` | 0.15 | 0.60 | 1M | **384k** | **T0 default** — measured $0.002–0.004/task |
| `opencode-go/qwen3.8-flash` | 0.15 | 0.47 | 1M | 131k | driver/session default |
| `opencode-go/minimax-m3.1-flash` | 0.15 | 0.60 | 1M | 512k | biggest output among flashes |
| `opencode-go/deepseek-v4-pro` | 0.66 | 1.98 | 1M | 384k | **T1 default** — measured $0.0197 |
| `opencode-go/glm-5.3` | 1.40 | 4.40 | 1M | 131k | alternative T1 |
| `opencode-go/qwen3.8-max` | 2.00 | 6.00 | 1M | 131k | opt-in |
| `opencode-go/kimi-k3` | 3.00 | 15.00 | 1.05M | 1.05M | **opt-in only** — 20× T0 |
| `opencode-go/gpt-6-luna` | 0.10 | 0.50 | 1.05M | 128k | cheapest overall, but priced per input tier above 272k |
| `adaption/*` (all) | — | — | up to 1M | **8k** | credit-funded, **unpriced** — dev/test only |

**Price is not nationality.** The two cheapest paid models in this catalog are American (`gpt-6-luna`, `claude-haiku-5-5`, both $0.10/$0.50); the most expensive are `kimi-k3` ($3/$15) and `qwen3.8-max` ($2/$6), which are not. Rank by `$/capability/context`, never by vendor or country.

Three consequences, all verified by running:

1. **The T0 window is not the constraint.** 1M tokens with a 16,384 reserve (~983k usable) against a measured ~24k-token attempt — 40× headroom. Per-attempt context is isolated by construction: every rung is a fresh `pi --mode json -p --no-session` process.
2. **T1 must add capability, not just price.** `kimi-k3` adds 5% context and 20× cost; the same-family pro tier adds capability for ~4× T0. Measured on the escalation fixture: `kimi-k3` T1 → **$0.08412**, `deepseek-v4-pro` T1 → **$0.02703**, both `t1 PASS`. Same result, 3.1× cheaper.
3. **The adaption fallback is not production-grade.** Every adaption model caps at **8,192 output tokens** and publishes **no pricing**, so rows must read `costKnown:false` and count as $0. It is a credits-funded **dev/test** tier for small tasks, never a silent production swap.

### 6.2 Profiles

| Profile | T0 | T1 | Use |
|---|---|---|---|
| `dev` | `adaption/deepseek-v4-flash` | `adaption/glm-5.2` | fixtures, smoke tests, small tasks — spends credits, not dollars |
| `prod` | `opencode-go/deepseek-v4.1-flash` | `opencode-go/deepseek-v4-pro` | real work; both Chinese, both priced, 1M ctx |
| `max` | `opencode-go/deepseek-v4.1-flash` | `opencode-go/kimi-k3` | explicit opt-in when a task needs the strongest model |

Spend credits on fixtures; spend money only on release verification and real work. Ledger rows carry the profile so credit-funded runs can never be mistaken for cost data.

The driver loop is the real long-context risk, not any child: run a night as a **sequence of short `pi -p` invocations per step**, with state in the repo, the ledger and `~/.pi/agent/cascade/run-*.log`. Never one session holding the whole plan plus every result.

Probe before any long or costly run — a model that answers `PING_OK` is the only model you may spend on:

```bash
pi -ne -p 'Reply with exactly: PING_OK' --model opencode-go/deepseek-v4.1-flash
```

Resolution order (v0.2.0): tool param → `PI_CASCADE_TIER0/1` env → `~/.pi/agent/cascade/config.json` (written by `scripts/probe-models.mjs`) → compiled default. An unusable model is a hard `ERROR`, never a silent fall-through to the ladder (see §9).

Toolchains on this machine: `node 23.9`, `python3 3.15`, `cargo 1.100`, `jq`, `git`. **No `go`** — no Go fixture. Python fixtures use stdlib `unittest`, not pytest.

## 7. Execution log

| Stage | Outcome |
|---|---|
| Analysis against installed sources | 12 API mismatches found; proposal's architecture reduced to one missing policy |
| Repo init | `.gitignore` first, `.hygiene-guard` marker, scoped pre-commit hook, LICENSE, `package.json` (`pi.extensions` → `src/index.ts`, no build) |
| V1-01 spike (gate) | `subagent` not callable from a tool → **subprocess runner** chosen; cost + gate text proven extractable |
| Implementation | 7 modules, ~600 LOC, patch-based output |
| Unit tests | 25 tests / 3 files, green |
| Live fixtures | T0 first-pass PASS `$0.00400`; T0-repair PASS `$0.00690`; red-baseline refusal `$0` |
| Packaging | tarball = 12 files, no internal docs; install-from-tarball verified; `/router-stats` verified in `pi -p` |
| Release | tag `v0.1.0`, pushed; **npm publish deliberately not run** |
| v0.2.0 night | Phases A–D executed in one autonomous loop: 7 commits, six fixtures, six ladder branches, tag `v0.2.0`; publish held |
| Typecheck catch | `tsc --noEmit` on the tagged v0.2.0 failed (`apply` missing from `Params`); vitest strips types, so nothing caught it. Fixed, CI + `npm run check` added, tag `v0.2.1` |
| Publish readiness | metadata, `Security`/`Updates`/`Development` README sections, version consistency; tag `v0.2.2` |
| Wipe + restore | project dir found emptied except `node_modules`; code restored from `origin`, `SKILL.md`/`execution-plan.md`/`subagent_routers.md` rebuilt byte-exact from a session transcript, `plan.md`/`protocol .md` lost |
| Publish | 2FA-staged on first attempts; `0.2.2` burned, `0.2.3` published and approved; verified by installing the registry tarball and running `fixtures/rust-t0` (`t0 PASS $0.00245`) |
| Catalogue check (2 Dec) | pi.dev page exists but shows `Downloads: not available`; package absent from the 5,737-package listing because the row was ingested before npm had download data (§16) |
| README correction (11 Dec) | Limits bullet said 81 tests (82) and implied full branch coverage; `CONTEXT_FAIL`/`ERROR` have no fixture. Corrected; also 78 → 82 in the Development section |
| npm auth lost (11 Dec) | `npm whoami` returned **401**; the 40-char `npm_…` token in `~/.npmrc` is invalid, so the next publish is blocked until it is replaced (§10) |
| Badges (2 Dec) | `npm/v` + `npm/dm` shields in the package README and the profile README; verified serving `v0.2.3` and `529/month` |
| Live re-verify (2 Dec) | `node_modules` had been emptied again (`npm ls` showed 5 unmet deps); fresh `npm install` → `npm run check` clean: `tsc --noEmit` 0 errors, 78/78 tests in 2.4 s. Two live cascades through the **npm-installed 0.2.3** on `fixtures/rust-t0`: `t0 PASS`, `gateExit 0`, 1 attempt, `$0.00467` / `$0.00257`; second run auto-applied the patch (`a + b`) and `cargo test` reports `1 passed`. Spend today `$0.00997` across 3 rows. One run reported PASS yet left the tree unpatched — see §14 |

Commits: `a70edbc` `51a564c` `b19b28b` (scaffold, hygiene guard, manifest) → `053467c` (runner) → `e693957` (tests) → `8287720` (docs + skill) → `099d11a` (stats fix). Tag `v0.1.0`.

## 8. Test matrix

Unit (`npx vitest run`, 25 tests): zero exit → PASS; red baseline → PREEXISTING even on exit 0; compile/assertion → CAPABILITY_FAIL; DNS/connection/port/429/`command not found` → ENV_FAIL; null exit → ERROR; `E0597`/`TS2322`/`ERR_ASSERTION` extraction; ladder ids and order; only CAPABILITY_FAIL continues; repair vs escalation prompt wording; timeout wording; tail bounding; aggregation of first-pass/repairs/escalations; cost charged to the task not the winner; `routed` excludes PREEXISTING; stats caveat; torn-line tolerance; id uniqueness; signature grouping.

**v0.2.0/0.2.1 matrix** — one committed setup script per ladder branch under `fixtures/`, each building a throwaway repo in `/tmp/cascade-verify/<name>`. Observed rows, one machine, one night (synthetic fixtures; no benchmark):

| Fixture | Branch | Rows | Observed |
|---|---|---|---|
| `rust-t0` | `t0` first pass | 1 | `t0 PASS $0.00229`; patch applies; `cargo test` green |
| `python-repair` | `t0-repair` | 2 | `t0 CAPABILITY_FAIL $0.00270` → `t0-repair PASS $0.00293`, total `$0.00563` |
| `typescript-deps` | deps in worktree | 1 | `t0 PASS $0.00273`; gate `pass 4 / fail 0`; patch carries no `node_modules` |
| `escalation-t1` | `t1` | 3 | `t0 $0.00224` → `t0-repair $0.00328` → `t1 PASS $0.01857` on `deepseek-v4-pro`, total **`$0.02408`** |
| `env-fail` | `ENV_FAIL` | 1 | `ENV_FAIL`, `escalatedTo: null`, `$0.00194` |
| `timeout` | `TIMEOUT` | 1 | `TIMEOUT`, `escalatedTo: null`, 20.8 s wall, no orphan |
| baseline | `PREEXISTING` | 1 | refused at HEAD, `$0` |

Older v0.1.0 fixtures at `/tmp/cascade-fix/*` still hold: `easy` (T0 first pass, needs `expect:"red"`), `repair` (T0 fails, repair passes), `broken-at-head` (refuse, `$0`), `t1` (all three tiers, `$0.08412` on `kimi-k3`).

Fixture lessons, all paid for:

1. **The baseline check is a host run.** A counter gate set to "needs two host runs" let `t0` pass first try (baseline=1, t0=2); the repair fixture needs three.
2. **The child runs the gate itself.** Host runs carry `PI_CASCADE_GATE=1` so a gate can tell them apart; without it `t0-repair` passes and escalation never happens.
3. **A reasoning-heavy fixture task turns T1 into `TIMEOUT`** (two runs, `$0.034` and `$0.026`, no gate reached). The escalation fixture asks for a trivial edit; it tests the ladder, not model stamina.
4. **Build artifacts dirty the tree** — the Rust fixture was refused until `target/` and `Cargo.lock` were ignored.

Also verified: a patch from a run applies to a **fresh clone** and turns the gate green (`pass 1 / fail 0`), and the shipped skill loads via `/skill:subagent-router` (returned `SKILL_LOADED`) with the package installed from a local path.

Aggregate after a ledger reset: 2 tasks, 2 routed, 2 green, T0 first-pass 0%, repaired 2, escalated 0, `$0.01355` total, `$0.00678` per green task. n=2, synthetic tasks — a plumbing readout, not a measurement.

## 9. Fixes applied

| Symptom | Cause | Fix |
|---|---|---|
| First smoke run refused everything | baseline guard applied unconditionally | `expect` parameter (green/red) |
| `/router-stats` printed nothing under `-p` | `ctx.ui.notify` is TUI-only | stderr when `!ctx.hasUI` |
| `T0 first-pass 50%` with one routed task | denominator included PREEXISTING | `routed` counter |
| `signature("… rust …")` → `any` | regex required `.rs` | added `\brust\b`, `\bts\b`, `\bgo\b` |
| Tool result clone error | non-plain `details` payload | plain JSON only |
| Commits ignored the new hook | global `core.hooksPath=~/.githooks` | repo-scoped `~/.githooks/pre-commit` + `.hygiene-guard` marker |
| A doc leaked into a test commit | hook was in `.git/hooks`, dead on this machine | `reset --soft` + `git rm --cached`, file preserved |
| Every bare `pi` call 403'd | `defaultModel: kimi-k2.6` deprecated → vercel fallback needs a card | `defaultModel: qwen3.8-flash` (settings backed up) |
| T1 never reached in two fixtures | the child ran the gate itself, advancing the fixture counter | host gate runs now carry `PI_CASCADE_GATE=1` |
| Escalation cost 20× the task | T1 default was the priciest model in the catalog (`kimi-k3`) | T1 default is `deepseek-v4-pro`: measured `$0.08412 → $0.02703`, same `t1 PASS` |
| Unpriced provider rows looked free | Pi reports `usage.cost.total = 0` when pricing is absent, and `cost` exists with zeros | `priced` from the catalog (`cost.input > 0`); `costKnown:false` rows are counted and surfaced by `/router-stats` |
| A context overflow would have escalated | no `stopReason` handling | `CONTEXT_FAIL` outcome from `stopReason: "length"`; never escalates |
| A typo'd tier model would burn all three rungs | no model preflight | detect not-found/deprecated in child stderr → `ERROR`, stop |
| A patch could not be applied anywhere | `capturePatch` staged the linked `node_modules` symlink (mode 120000) | linked dirs excluded from the `git add` pathspec |
| A killed attempt stalled 18 minutes | SIGKILL did not close the pipes; a grandchild held stdout, so `close` never fired | both runners resolve on a 5 s grace timer after the kill |
| A green run recorded `ERR_MODULE_NOT_FOUND` | error code scraped from the child's own transcript | error codes only on non-`PASS` rows |
| `tsc --noEmit` failed on the shipped v0.2.0 | `apply` missing from the tool `Params` type; vitest strips types | field added, `npm run check` + CI |
| Escalation fixture never escalated | reasoning-heavy task → T1 died at the deadline as `TIMEOUT` (which never escalates) | fixture task is a trivial edit |
| Rust fixture refused at preflight | `cargo test` created `target/` and `Cargo.lock` | gitignored in the fixture; documented as a user trap |

## 10. Environment traps

- `core.hooksPath` is set to `~/.githooks`; anything in `.git/hooks/` never runs. The live guard is `~/.githooks/pre-commit`, inert unless the repo root has `.hygiene-guard`.
- Model availability is fragile: `opencode-go` works today (`deepseek-v4.1-flash`, `qwen3.8-flash`, `kimi-k3`), `adaption` is rate-limited, `vercel-ai-gateway` needs a card. Verify with a one-line ping before any long run.
- **Check `bypass_2fa` before blaming the publish (11 Dec).** One request tells you whether a token can publish:
  ```bash
  curl -s -H "Authorization: Bearer $(grep -o '_authToken=.*' ~/.npmrc | cut -d= -f2)" \
    https://registry.npmjs.org/-/npm/v1/tokens | jq '.objects[] | {name, bypass_2fa, expiry}'
  ```
  Two tokens were created on 11 Dec with package-write and a 7-day expiry and **both reported `bypass_2fa: false`**, so `npm publish` returned the same 403 twice. The flag is set (or not) at token creation; nothing client-side can compensate. When it cannot be enabled, an OTP is the only route (`npm publish --otp=<code>`).
- **A valid login is not a valid publish (11 Dec).** A freshly set granular token authenticated fine (`npm whoami` → `vasanthsaravanan`) and still failed `npm publish` with **403** `Two-factor authentication or granular access token with bypass 2fa enabled is required to publish packages`. 401 = dead credential; 403 here = the token is real but lacks the **Bypass 2FA** permission. The account is on auth-and-writes, so publishing needs either an OTP (`npm publish --otp=<code>`) or a bypass-2FA granular token.
- **Bypass-2FA tokens lose direct publish in January 2027** (GitHub changelog, 31 Jul 2026: they will keep only *staging* a publish, which a maintainer approves with 2FA; the account-management restrictions already shipped). The durable path is trusted publishing (OIDC) from Actions or staged publishing — not a long-lived bypass token.
- **npm auth is not durable (measured 11 Dec).** The token that published 0.2.4–0.2.6 returned `401 Unauthorized` on 11 Dec from `npm whoami`, `npm token list` and any write. A 401 is a dead credential, not a 2FA problem (that is 403) — re-run `npm login` or drop a fresh granular token in `~/.npmrc`, then confirm `npm whoami` before touching a version number. On 27 Nov the same file held a rejected 40-char classic token: assume `~/.npmrc` is valid only as long as the last `npm whoami` says so.
- macOS has no `timeout` binary — use spawn timers or the tool's own timeout.
- **Ledger `ts` is UTC ISO.** Any "today's spend" filter built from `date +%F` (local) silently reads `$0.00` and disables the cost ceiling. Verified failure. Use `date -u`, or parse the timestamp.
- `ctx.modelRegistry.find(provider, id)` returns `contextWindow`, `maxTokens` and `cost`; it is the only trustworthy source for those at runtime.
- Pi's catalog fills unknown pricing with `0`, so `usage.cost.total == 0` cannot be distinguished from free without the catalog. Always cross-check `cost.input`.
- Children auto-compact at `contextWindow - 16,384` (default `reserveTokens`), emitting `compaction_start`/`compaction_end`. A compaction is normal, not a failure; only `stopReason: "length"` is terminal.
- Model availability is the most likely 3am failure: probe first, keep the `adaption` fallback, and never let a tier be hardcoded without a config-backed override.
- A **child runs the gate itself** to check its work. Any gate with mutable state must use the `PI_CASCADE_GATE=1` marker to distinguish host runs from child runs, or the fixture will lie to you (this is how two T1 fixture attempts were wasted).
- Worktrees are created under `$TMPDIR/pi-cascade/<taskId>`; stale ones are pruned on removal, but a killed run can leave directories behind.

## 11. Git and tarball boundaries

Never committed: `plan.md`, `protocol*.md`, `subagent_routers.md`, `execution-plan.md`, `docs/`, `VERSION.md`, `v[0-9]*.md`, `*.local.md`.

**Changed 27 Nov:** `SKILL.md` (this file) **is tracked**. It was excluded until a directory wipe destroyed it and the only recovery path was a pi session transcript; a design of record with no backup is a liability. It stays out of the npm tarball through the `files` whitelist in `package.json`, which is the boundary that actually matters for users. Consequence accepted: the repo is public, so this analysis is public too.

Guard before every commit and push:

```bash
git ls-files | grep -E '^(plan\.md|protocol.*\.md|subagent_routers\.md|execution-plan\.md|VERSION\.md|v[0-9][^/]*\.md|docs/)' \
  && echo "FAIL: internal doc staged" || echo "PASS: hygiene clean"
```

Tarball is governed separately by `files` in `package.json`: `["src","skills","README.md","LICENSE","CHANGELOG.md"]`. Verified: `npm pack --dry-run` ships 12 files and zero internal docs. Both boundaries must hold — a doc excluded from git can still ship, and a file excluded from npm still reaches GitHub.

## 12. Hard rules

- Never mutate the user's working tree to roll back; every attempt gets a worktree.
- Never trust a child's self-reported success; only a host-run gate counts.
- Never attribute a red baseline to a model.
- Repair before escalate; never escalate on ENV_FAIL, TIMEOUT, or PREEXISTING.
- Classifier stays ~100 lines and pure. A toolchain change needs a measurement first.
- Cost comes from the child's usage events, never from a config table.
- LEDGER: no source, no raw stderr, bounded tail only.
- `SKILL.md` is tracked and backed up; the npm tarball is governed only by `files`. Never let a design doc exist solely on one disk.
- Never publish an artifact not installed from its own tarball.
- One `subagent-router` skill in the package; design notes live in `docs/`, not a second skill.
- Keep `package.json` version, `CHANGELOG.md` heading, skill `metadata.version`, and the git tag in step.
- Do not ship a savings claim from an unrandomized ledger, and do not let fixtures become benchmarks.

## 13. v0.2.0 night — what shipped

Executed in one autonomous loop, one commit and push per verified step.

| Phase | Step | Result |
|---|---|---|
| A | `A1` gate determinism predicate | `isDeterministicGate` extracted; 13 assertions both directions |
| A | `A2` ladder loop | `runLadder(plan, attempt)` pure + fake-executor tests; live `easy` `t0 PASS $0.00231` |
| A | `A3` skill negative trigger | read-only prompt → 0 tool calls; gated repo prompt → tool called |
| B | `B0` ledger profile | `dev` rows excluded from every dollar figure; legacy rows read `prod` |
| B | `B1` model probe | refuses unpriced/8k-output primaries; a failed probe leaves config untouched |
| B | `B2` tier resolution | param → env → config → default, verified live |
| B | `B3` cost ceiling | trailing-24h UTC per repo; refusal named `$0.00684`, zero rows written |
| B | `B4` lock | live-pid refusal + dead-pid reclaim |
| B | `B5` dep dirs | `.venv` gate passes in the worktree; gitignored `.env` still absent |
| B | `B6` `apply: true` | applied in place on a clean tree; dirty-tree branch is a race guard only |
| C | `C1`–`C6` | all six ladder branches recorded with real rows (§8) |
| C | `C7` | README + CHANGELOG matrix, every number traced to `jq` |
| D | `D1`–`D4` | README truth pass, `v0.2.0` in three places, tarball round trip, tag pushed |
| D | `D5` | **HELD** — `npm publish` is a human decision |

Bugs found by running it, all fixed (details in §9): patch carried the `node_modules` symlink; killed attempt stalled 18 min on a held pipe; `PASS` rows recorded a scraped error code; escalation fixture lied twice (baseline is a host run; reasoning-heavy tasks become `TIMEOUT`); build artifacts dirtied the tree.

Non-finding: `apply: true`'s dirty-tree branch is unreachable in the normal flow, because preflight refuses a dirty tree first. The unit test proves the guard, not the live path.

## 13.1 Publish readiness (v0.2.1)

Checked against `docs/packages.md` of pi-coding-agent 1.6.0.

| Requirement | State |
|---|---|
| `pi.extensions` / `pi.skills` manifest | present; loading verified from the packed tarball |
| Host packages in `peerDependencies` `"*"`, never `dependencies` | compliant; **zero runtime deps** |
| `pi-package` keyword → gallery eligibility | present |
| `CHANGELOG.md` with `## [x.y.z]` headings | 0.1.0 / 0.2.0 / 0.2.1 |
| `files` boundary | 19 files, no internal docs |
| `npm publish --dry-run` | clean, no warnings |
| Name free on npm | 404 → unpublished; scope authenticated |
| Source visible | GitHub repo public |
| typecheck + tests in CI | `.github/workflows/check.yml`, Ubuntu + macOS |
| Version consistency | package.json, lock, CHANGELOG, skill metadata all 0.2.1 |

Distribution is Pi's own machinery: `pi-package` keyword for the gallery, install records the source in settings, and unpinned npm installs get the `Package Updates Available` notice plus `pi update --extensions` / `pi update <source>`. A version-pinned or local install is never update-checked. Changelogs show only when `package.json`'s `version` advances.

Not closable by me: `npm publish` needs a 2FA OTP, and Windows support is unclaimed rather than fixed.

## 13.2 Publish log (27 Nov 2026, UTC)

Chronological, including the failures. Everything under "Result" was observed, not intended.

| Time | Action | Result |
|---|---|---|
| 04:08–05:45 | v0.2.0 night (Phases A–D) | 78 tests, six fixtures, tag `v0.2.0`; publish held |
| 05:47 | `tsc --noEmit` on the shipped v0.2.0 | failed: `apply` missing from `Params` → fixed, tag `v0.2.1`, CI + typecheck added |
| 05:48 | `npm publish --dry-run` | clean, 19 files, no warnings |
| 05:49 | `npm whoami` | **401** — the 40-char classic token in `~/.npmrc` was rejected; the OTP cannot fix a 401 |
| 05:52 | `npm login` (human) | token replaced; `whoami` → `vasanthsaravanan` |
| 05:54 | `npm publish --otp <code>` | **403** "Two-factor authentication or granular access token with bypass 2fa enabled is required" — the code was stale |
| 05:54 | `npm publish --access public` | **403**, same reason (no OTP at all) |
| 06:00 | `npm publish --access public` (0.2.2) | **202** "being processed" — a *staged* publish, not a release. Registry created `0.0.0-stage` ("Temporary package placeholder for staged publishing") under our own account |
| 06:03 | republish 0.2.2 | **409** "Cannot publish over previously staged version \"0.2.2\"" |
| 06:05 | bump to 0.2.3, tag, publish | **202** again — staged |
| 06:07 | human approves in the npm UI | `versions: [0.0.0-stage, 0.2.2, 0.2.3]`, `latest: 0.2.3` |
| 06:09 | `npm unpublish …@0.0.0-stage` | **403** "Granular access tokens that bypass two-factor authentication may not perform this action" — needs the web UI |
| 06:10 | `npm deprecate …@0.2.2` | accepted; 0.2.2 marked deprecated |
| 06:12 | install from registry, run `fixtures/rust-t0` | `t0 PASS`, `$0.00245` — the published code works |

Findings that are product knowledge, not trivia:

1. **2FA-staged publish is a distinct state.** `202` + a `0.0.0-stage` holding version means uploaded-but-not-released. A second publish of the same version then fails `409`. Either bump the patch version or approve the stage.
2. **`npm stage list` lies to a classic token.** It returned "No staged packages found" while a stage existed; `GET /-/stage` returned `{"items":[],"total":0}`. Do not use it to decide whether a publish landed.
3. **The registry packument is CDN-cached.** `npm view` and `curl` reported only `0.0.0-stage` for ~7 minutes after approval. `curl "https://registry.npmjs.org/<pkg>?t=$(date +%s)"` showed the truth immediately. Never conclude a publish failed from a cached read.
4. **Bypass-2FA granular tokens are read/publish-only now.** They can publish but not unpublish; the error cites gh.io/npm-gat-bypass2fa-deprecation. Destructive npm operations need a browser session.
5. **A staging bug in the *pipeline*, not the product.** The 0.2.2 version number was burned by the first staged attempt, so the deprecated version and the live one differ only in changelog text. Keep the publish step separate from the version bump so a retry does not consume a number.

Artifact identity check that should be repeated every release:

```bash
npm pack --dry-run 2>&1 | grep shasum            # local
npm view @vasanthsaravanan/pi-subagent-cascade@<v> dist.shasum
# then: curl -sL "$(npm view …@<v> dist.tarball)" | shasum
```

## 14. Open items

- **Published 27 Nov:** `0.2.3` is `latest`; `0.2.2` is live but deprecated (identical code, published minutes apart while npm staged the first attempt). The `0.0.0-stage` holding version remains: `npm unpublish` is refused for bypass-2FA granular tokens, so it needs the npm web UI (Manage versions) if it should disappear.
- **Publish path that actually works:** a bypass-2FA granular token in `~/.npmrc` plus `npm publish --access public`. With 2FA enforced and no OTP, npm returns `202` and stages the publish behind a `0.0.0-stage` holding version; republishing the same version then fails with `409 Cannot publish over previously staged version`. Bump the patch version or approve the stage in the UI.
- **Registry cache:** `curl`/`npm view` kept reporting only `0.0.0-stage` for ~10 minutes after the publish was approved. A cache-busted request (`?t=<epoch>`) showed the new versions immediately; do not conclude a publish failed from a cached packument.
- **Recovery note (27 Nov, kept for the lesson):** the project directory was wiped except `node_modules` — no `.git`, no source. Code came back from `origin` (tags v0.1.0 … v0.2.3); `SKILL.md`, `execution-plan.md` and `subagent_routers.md` were reconstructed byte-exactly from a pi session transcript. `plan.md` and `protocol .md` were unrecoverable and are superseded. **`SKILL.md` is now tracked** (27 Nov) after that incident, so a fresh clone restores the context (§15). The `~/Desktop/pi-subagent-cascade-notes/` folder was retired once this file absorbed the drafts' remaining value: a second copy outside git only goes stale.
- Windows is unclaimed, not fixed: `sh -c` gates and process-group SIGKILL are POSIX. Deliberately absent from CI.
- **pi.dev catalogue listing is missing (§16).** The package has a gallery page but no download figure, so it is excluded from `/packages` browsing and search. `0.2.4` was staged on 2 Dec as the re-ingest trigger (§17); approval is pending, so the test of this hypothesis has not run yet.
- **Releases now go live unattended.** `0.2.4` and `0.2.5` both returned `202` and became `latest` 1–2 minutes later with no UI approval (§17.3), unlike 27 Nov (§13.2). Nothing may assume the staged-publish wall; read the packument.
- **The detail page still advertised `0.2.5` and no preview at 06:12Z**, 21 min after `0.2.6` was published, while the front page and the listing already showed it. Re-check before repeating "the preview is live" (§16).
- **`apply` reaches the model as of 0.2.5.** Before that the parameter was documented and implemented but absent from the tool schema, so every run returned a patch file and callers hand-applied it (§17).
- **`apply` is invisible in the summary's first line (2 Dec).** The result text begins `Task … passed the gate on t0 …` whether or not the patch was applied; the `Applied in place: …` line is the fifth. A parent agent told to "print the outcome line" therefore produces a PASS report over an unmodified tree — observed once. Also note `apply` arriving as the string `"true"` still validates, so the value reaching `applyPatch` is not always a JSON boolean. Cheap fix: put `applied` in the first line, and coerce the flag explicitly.
- **`node_modules` empties itself between sessions** (twice now: 27 Nov wipe, 2 Dec). Nothing in `npm ls` is installed, so a fresh clone/checkout cannot run `npm run check` until `npm install`. Not a code defect, but it is the first thing that makes the artifact look broken.
- Known production gaps, in order: the lock is machine-wide rather than per repo; no stale-worktree sweep after a hard kill; the gate is an exit code, so a deleted/skipped test still passes; no steering, resume, or crash recovery.

## 15. Returning to this project

The repo is the whole context: `SKILL.md` (this file, tracked since 27 Nov), `README.md`, `CHANGELOG.md`, `fixtures/`, `src/`, `test/`. Nothing needed to resume lives only on a laptop disk.

```bash
git clone https://github.com/VasanthSaravanann/pi-subagent-cascade.git
cd pi-subagent-cascade && npm install && npm run check      # tsc + 78 tests
pi install npm:@vasanthsaravanan/pi-subagent-cascade        # or ./  for the checkout
```

### Working rules that carried the last two nights

- **One step = one commit, PASS before advancing.** Two fix attempts, then that step's `If it fails` line. Never leave a step half-done.
- **Every step in a run sheet has four lines**, which is what made the v0.2.0 night recoverable: `Do:` the change; `Verify:` the command whose output decides pass/fail (a test count, a row count, a named string); `Commit:` the message; `If it fails:` the documented fallback, so a red step never becomes improvisation.
- **State lives outside the session**: commits, `~/.pi/agent/cascade/ledger.jsonl`, and `~/.pi/agent/cascade/run-$(date +%F).log` (one line per step: ts, step, PASS/FAIL, spend). Logs stay out of the repo.
- **No raw output in context.** Write long runs to the log, keep a ≤3-line summary. If the driver's own context passes ~150k tokens, stop, write a 5-line handover (`done / next / blocked / spend / open questions`), start a fresh session.
- **One driver model per night**, and re-read `SKILL.md` §8 before claiming anything about cost.
- **Time-boxing (used for the v0.2.0 night):** at 1 h drop optional correctness-lite steps; at 4 h ship only the steps that protect an unattended run; at 7 h run only the two fixtures that carry the headline claims; at 9 h do docs + tag and stop. A correct small release beats a broken large one.

### Stop conditions (halt and report, do not improvise)

1. The probe finds zero working models on both providers.
2. Two consecutive steps fail after two fix attempts each.
3. `git push` fails (auth) — commit locally, stop.
4. Reaching the publish step — that is a human decision, never a loop step (see §13.2 for why).
5. The budget ceiling is exceeded and verification is incomplete.

### Backlog

Not started, in order: patch-apply UX polish; failing-test-set comparison for partial progress; per-signature stats with a shared prior; **randomized exploration** (required before any adaptive claim — the ledger is one-armed, `T0: FAIL` says nothing about what T1 would have done); then the adaptive skip.

Still rejected: `/router-pin` and `/router-replay` — no counterfactual data to answer them, and the 24 h ledger window is too short to pretend otherwise. Kept out permanently: Rust/WASM classifier, Wilson lower-bound skip, `git stash`/`git clean` rollback, 4-bucket taxonomy, config-file cost rates (§1).

### Drafts that are gone and do not need restoring

`plan.md`, `protocol .md`, `execution-plan.md`, `subagent_routers.md` were never tracked and were lost in the 27 Nov wipe (two were recovered, then folded in here). Their content is summarised in §1–§5 and §7; `execution-plan.md`'s remaining value — spend policy, working rules, stop conditions, backlog — is now in this section (§6.2 already covers profiles and probing). Nothing in them is required to build, test, or release.

## 16. pi.dev catalogue status (measured 2 Dec 2026)

### What was observed

| Check | Result |
|---|---|
| `https://pi.dev/packages/@vasanthsaravanan/pi-subagent-cascade` | **200** — full page: version `0.2.3`, description, README, resolved `pi` manifest, types `extension, skill` |
| `Downloads` field on that page | **`not available`** |
| `/packages?name=subagent-cascade` (name/description/author filter) | `No packages match this filter.` |
| `/packages?sort=name` pages 108–109 (where `@validflow/ccneed-cli`, `@valdo766hi/pi-lazy-skill-tool`, `@vtstech/pi-status` sit) | package absent from the 5,737-entry listing |
| `api.npmjs.org/downloads/point/last-month/@vasanthsaravanan/pi-subagent-cascade` | **529** (last-week 529, last-day 28 on 2026-11-30) |
| Least-downloaded package in the listing (last page of `sort=downloads`) | 206/mo — every listed package carries a non-null figure |

Control observations that make the cause narrow:

- pi.dev renders exactly the npm API's numbers (spot-checked: `@mrclrchtr/supi-prompt-improver` 2,687/mo = npm 2,687; `pi-notepad` 410/mo vs npm 417 read later; `@zigai/pi-mention-project` 224/mo vs 199).
- Packages ingested *after* npm had stats are listed with numbers (`nao-fleet`, created 27 Nov 08:48 and listed at 1,075/mo; several published 2 min before the check are listed).
- A package that does not exist on pi.dev returns 404 (`react`, `express`, `left-pad`), so our 200 means the row exists in the catalogue index — it is the *listing* that excludes it.
- Nothing in the manifest is wrong: `pi-package` keyword present, `pi.extensions`/`pi.skills` resolve, tarball carries README/LICENSE/CHANGELOG, README renders.

### Diagnosis (confident) and what is still unproven

Ingestion ran on 27 Nov at ~06:0x — minutes after the staged publish was approved at 06:07 (§13.2) and before npm had published any download data for the package. The catalogue stored the row with `downloads = null`; the browsable listing is built from rows that have a figure, so the page exists while the package is unfindable.

Unproven: whether the gallery refreshes a known package's download figure on a schedule, and whether a registry `modified` change is the only trigger. Five days with no value suggests it does not poll, only re-ingests on publish. Falsifier: publish `0.2.4` and see whether the number appears within one crawl cycle.

### Fix paths, cheapest first

1. **Patch release** — any real change bumps registry `modified`, which should re-ingest with downloads known. Expect the npm 2FA staging dance from §13.2 (`202` + UI approval), so this is a human step, not a loop step.
2. **Ask for a re-index** — the `report` link on the package page opens `github.com/earendil-works/pi/issues/new?template=package-report.yml` with the package name prefilled.
3. **Do nothing about the count itself** — npm is correct; only the catalogue snapshot is stale.

### Distribution side effect

`~/Desktop/VasanthSaravanann/README.md` (the GitHub profile) and this repo's `README.md` now carry live shields.io badges instead of a hand-typed version: `npm/v` and `npm/dm` for `@vasanthsaravanan/pi-subagent-cascade`, so the version and the monthly download count track npm with no edit. Verified serving `npm: v0.2.3` and `downloads: 529/month`. `img.shields.io/npm/dt` (all-time) 301s and is not used.

The package README change is a real (docs-only) diff, so it is the natural content of the `0.2.4` patch release that §16 recommends for forcing a catalogue re-ingest — one action fixes both the stale README header on npm and the missing pi.dev listing. The badge edit alone does not change registry `modified` until it is published.

## 17. 0.2.4 — a fixture that found a bug in the shop window (2 Dec 2026)

The README claimed *"each ladder branch has a reproducible fixture"* and the verification table carried a `(baseline)` row with no fixture behind it. Writing the missing fixture (`fixtures/already-green`, a green-at-HEAD repo) exposed a real spend defect on the first run:

| Time | Action | Result |
|---|---|---|
| 15:24 | `fixtures/already-green`, `expect:"green"`, gate already passing at HEAD | **`t0 PASS`, `$0.00271` spent**, no changes produced |
| 15:26 | Read `src/index.ts:172` | guard was hardcoded `expect === "red" && baselineGreen`; `expect:"green"` + green HEAD matched neither refusal and fell through to the ladder |
| 15:27 | Extracted `preflightDecision(expect, baselineGreen)` into `policy.ts`, wired into the tool, 3 unit tests | 81/81 tests, `tsc --noEmit` clean |
| 15:28 | Re-ran the fixture through the local package (`pi -ne -e .`) | `Nothing to fix: the gate … already passes at HEAD.` — no ledger row, `$0`, tree untouched |
| 15:28 | `fixtures/baseline` (red at HEAD, `expect:"green"`) through the local package | `PREEXISTING`, 1 row `tier=baseline costUsd=0`, `gateExit 101`, no model |
| 15:29 | `npm run check` | 81 tests, 19 → 21 tarball files (the two new fixtures) |
| 15:30 | `npm publish --access public` | **202 staged**, `latest` still `0.2.3`, `versions` unchanged after 60 s |

Facts worth keeping:

1. **A green gate was billable.** `expect:"green"` is the default, so the common "make these tests stay green" call on a repo that was *already* green paid `$0.00271` for a no-op PASS. Everything the tool claims about not spending on `PREEXISTING` was true only in the other direction.
2. **A fixture is a test of the README, not just of the code.** The sentence "each ladder branch has a reproducible fixture" was false for the baseline row; making it true found the defect. Keep the claim and the fixture in the same commit.
3. **`pi -e <path>` collides with an installed copy** of the same package: `Tool "routed_subagent" conflicts with …`. Use `pi -ne -e <path>` to load only the local extension. This is the only way to exercise unreleased code without unpublishing or editing `settings.json`.
4. **The staged-publish wall is unchanged** (§13.2): `202` + "being processed", `latest` not moved, `/-/stage` still reports `{"items":[],"total":0}` while a stage exists. Approval is a browser action; a token cannot self-approve.

Verification command that does not need a release:

```bash
sh fixtures/already-green/setup.sh && cd /tmp/cascade-verify/c7
pi -ne -e /path/to/pi-subagent-cascade -p 'Call routed_subagent with gate "cargo test --quiet" and expect "green".'
# expect: "Nothing to fix … nothing was spent.", 0 new ledger rows
```

### State at the end of this session

- Git: `9a0eada` (fix + fixtures + tests), `cae2838` (release 0.2.4), tag `v0.2.4` pushed.
- npm: **0.2.4 is staged, not released.** `latest` is `0.2.3`. Approve the staged publish in the npm UI, then `curl "https://registry.npmjs.org/@vasanthsaravanan%2Fpi-subagent-cascade?t=$(date +%s)"` should show `0.2.4` and a new `time.modified`.
- Local tarball shasum for the upload: `71385b3f833746c3331c6f025a76e7962ba2c5d5`, 21 files, 32.0 kB.
- After approval: install from the registry, re-run `fixtures/rust-t0` and `fixtures/already-green` against the *registry* copy, then re-check §16 — the publish changes `modified`, which is the event the pi.dev catalogue is expected to re-ingest on.

### 0.2.5 — the parameter no model could see (same session, 15:33–15:45Z)

The 0.2.4 release shipped from a green suite and still had a hole a fixture could not catch, because the defect was in what the *model* is shown, not in what the code does.

| Time | Action | Result |
|---|---|---|
| 15:31 | `rust-t0` through the recently published **0.2.4** with `apply=true` | `t0 PASS $0.00409`, tree unpatched; the parent model wrote "`apply=true` is not part of the tool's schema" |
| 15:32 | Read `src/index.ts:33–79` | `apply` is in the `Params` type and used at line 307, and documented in README line 53 — **absent from the typebox `parameters` object** |
| 15:33 | Added `apply: Type.Optional(Type.Boolean(...))`; moved the apply outcome to the result's **second** line | — |
| 15:34 | Schema test in `test/index.test.ts` (register against a stub API, assert the property set) | 82/82 tests, `tsc` clean |
| 15:36 | `pi -ne -e .` + `rust-t0` with `apply=true` (JSON capture) | args carried `apply`, result line 2 `Patch applied in place: /private/tmp/cascade-verify/c1`, tree patched, gate green |
| 15:37 | `npm publish` 0.2.5 | `202` staged; **`latest: 0.2.5` 100 s later with no UI interaction** |
| 15:38 | `pi install npm:@…` | global install moved to 0.2.5; model listed the schema as `task, gate, tier0, tier1, timeoutMs, expect, profile, maxCostUsd, apply` |
| 15:39 | `fixtures/already-green` through the **registry** copy | `Nothing to fix … nothing was spent`, 0 ledger rows, tree untouched |

Findings:

1. **A documented parameter that is not in the schema is invisible.** The README promised `apply: true` for six days; every model was shown eight parameters and had to hand-apply the patch with `git apply` after the call. Documentation, code and schema were three different truths. The new test ties the schema to the documented set.
2. **Fixing the schema is not enough on its own** — the human who reads only the first line still saw `passed the gate`. The apply outcome is now line 2.
3. **Two publish paths, one lesson:** the 27 Nov publish needed a human UI approval (§13.2); on 2 Dec both 0.2.4 and 0.2.5 returned `202` and became `latest` in 1–2 minutes unattended. Do not assume the staged-publish wall exists or does not exist — check the packument.
4. **A `-ne -e` omission produced a false reading of my own code.** One run (`run2.jsonl`) reported the schema as lacking `apply` after the fix; it had been launched without `-ne -e`, so it loaded the *installed* 0.2.4 instead of the working tree. When a local build and an installed copy of the same package coexist, state which one you launched, in the same log line.
5. **pi.dev had not re-crawled at 04:49Z** — page still `Version 0.2.3`, `Downloads: not available`, still absent from the filter. §16's hypothesis (a registry `modified` change forces re-ingest with download data) is therefore still untested; check again before drawing a conclusion.

### State at the end of this session

- Git: `9a0eada` preflight fix → `cae2838` 0.2.4 → `32f8b75` schema fix; tags `v0.2.4`, `v0.2.5` pushed.
- npm: **`latest` is 0.2.5** (`5a01c21b976e5ef5d303c2266d6365b30a20b6b6`, 22 files). `0.2.4` is `71385b3f833746c3331c6f025a76e7962ba2c5d5`. Local `pi install` is on 0.2.5.
- Tests: 82, `npm run check` green. Fixtures: 8, every preflight and ladder branch.
- Spend today: `$0.02804` over 9 ledger rows (ledger has 56 rows total).
- Open: pi.dev re-crawl (§16); the `apply` guard for a tree dirtied mid-run is documented but not fixture-tested; Windows still unclaimed.

## 18. Release discipline — the 0.2.4/0.2.5 churn (2 Dec 2026)

Two versions went out 7 min 37 s apart (`0.2.4` at 04:31:41Z, `0.2.5` at 04:39:18Z). That was avoidable and it is the process failure of this session, not a product one.

What each version actually was:

| Version | Defect | Was a *limitation* fixed? |
|---|---|---|
| `0.2.4` | A gate already green at HEAD could be routed and billed (`$0.00271` for a no-op PASS) | No — behaviour and spend |
| `0.2.5` | `apply` was documented and implemented but absent from the tool schema, so no model could set it | No — the shipped API was unusable as documented |

The mistake: `0.2.4` was published before the registry copy was exercised end to end. The `apply` defect was observable *at the moment of publishing* (`pi install` + one fixture run would have shown the model dropping the flag), and it was found six minutes later. Both should have been one release.

Rule adopted (add to the four-line step template in §15):

- **Publish is the last step of a verified artifact, not the first step of testing it.** Exercise the *registry* copy (`npm pack` from the registry, `pi -ne -e <extracted>`, one fixture per branch) while the version number is still unpublished, then publish once.
- **If a defect is found within one working session of a publish, prefer a superseding release to a second number.** One release per session; multiple numbers per session means the verification step was skipped, not that the bug was subtle.

Cleanup: `0.2.4` is **deprecated** (not unpublished) with the reason in the deprecation message, the same treatment `0.2.2` got. `npm unpublish` stays a 72-hour window and a destructive act; deprecation is reversible and keeps the changelog truthful.

### Evidence note on the download number (for §16 and the README)

The 529 "monthly downloads" decomposes exactly by version for the same window:

```
0.0.0-stage  195   (the 2FA holding version — never a real install)
0.2.2        137   (deprecated minutes after 0.2.3 shipped)
0.2.3        197   (the only version anyone could have used before today)
```

`195 + 137 + 197 = 529`. So the only figure that ever meant "someone installed this tool" was ~197/month, and a third of the headline number was a stub npm resolved during the staged publish. Anyone quoting the headline is quoting a publish artefact.

### Resolved — 05:42Z, same day

`§16`'s hypothesis was right, and the publish was the trigger:

| Check | 04:49Z | 05:42Z |
|---|---|---|
| Page version | `0.2.3` | **`0.2.5`** |
| `Downloads` | `not available` | **`529/mo · 529/wk`** |
| `?name=subagent-cascade` | `No packages match this filter.` | **appears in the results** |
| `?name=vasanthsaravanan` (author) | no matches | **appears** |

So: a registry `modified` change is what makes the catalogue re-ingest, and the re-ingest is when the download figure is fetched. The row had been stranded for five days because nothing about the package had changed since it was ingested minutes before npm had any stats.

Two caveats to keep with this:

1. **The catalogue now advertises the inflated number.** `529/mo` is `195` (`0.0.0-stage` stub) + `137` (`0.2.2`, deprecated) + `197` (real). pi.dev shows the total; the badge in the READMEs shows the same total. Nothing in npm's API separates "installs of a usable version" for a headline figure.
2. **The lag is ~1 hour, not minutes.** Observed between 04:49Z and 05:42Z after the 04:39Z publish. Do not conclude the catalogue is broken from a check taken minutes after a release.

### Listed is not the same as visible (2 Dec, 06:10Z)

Asked again "why is my package not on pi.dev/packages" while `pi-lean-ctx` (18 min old) was on screen. Measured answer:

- The package **is** on the listing: `/packages?page=74`, immediately below `tempguru-pi`, printed as `@vasanthsaravanan/pi-subagent-cascade … 529/mo · 1h ago · extension`. That is roughly **#3,680 of 5,737** packages.
- The default sort is **Most downloads**, so that is page 74 of 115. Downloads fall ~0.19 per position in that band (571/mo on page 70 → 474/mo on page 80), which is why the page number looks arbitrary.
- The **"Recently published" strip holds only the last ~8 modified packages** — at 06:10Z those were 18 m, 22 m, 25 m, 33 m old. A publish is visible there for well under an hour, then it drops out even though the listing entry stays.
- `pi-lean-ctx` looked "listed" only because it was still inside that strip window.

So the three visibility surfaces are independent: the strip (minutes), search/filter (once re-ingested), and the ranked listing (sorted by downloads, page ~74). Before 05:42Z today the package was on none of them; after the re-ingest it is on all three. Nothing else is owed to the catalogue owner — the ranking is downloads, and per §18 the honest number is ~200/mo, not 529.

### npm's README panel lags the artifact (11 Dec)

Asked why npm still showed the old limitations bullet after the fix shipped in 0.2.7. The artifact was correct the whole time — three independent reads agree:

| Source | Contains `82 tests` / `CONTEXT_FAIL` / `Eight fixtures`? |
|---|---|
| `…/-/pi-subagent-cascade-0.2.7.tgz` → `package/README.md` line 137 | yes, byte-identical to the repo file |
| packument `readme` (15,692 chars — what npmjs.com renders) | yes; contains no `81 tests` and no `78 tests` |
| `pi.dev/packages/@vasanthsaravanan/pi-subagent-cascade` | yes |

So this is a *display* cache, not a publish defect: www.npmjs.com serves cached HTML for the README panel and needs a hard reload, and its version selector must be on `0.2.7`. The per-version packument endpoint (`/pkg/0.2.7`) carries **no** `readme` field at all — only the top-level packument does, which is why grepping the wrong endpoint looks like "the readme is missing". Verify with the top-level document, never the version document.

### 0.2.6 — front page at last, and the two crawl paths (2 Dec, 06:07Z)

Asked a third time "I should see my package on pi.dev/packages". The answer was to give the catalogue something new to index: `0.2.6` ships a gallery preview (`pi.image`, `assets/preview.png`, 1200×630, rendered from `assets/preview.svg` with headless Chrome at `--window-size=1200,630`; `qlmanage` was rejected because it renders square and upscales the SVG to 1200×1200).

Result, 15 minutes after the 05:51:46Z publish:

```
/ · Recently published
  14m ago  @vasanthsaravanan/pi-subagent-cascade
           Gate-verified cheap-to-frontier subagent escalation for pi-subagents,
           with a JSONL cost ledger.
```

The package is now on the **front page** of pi.dev/packages, between `@hex4c59/pi-ext-code-cards` (15 m) and `@anfilat/bit-by-bit`.

What the same check showed about the crawler, which is the reusable part:

| Surface | 15 min after publish | Lag |
|---|---|---|
| Front-page "Recently published" strip | **updated** | ~15 min |
| Ranked listing entry (`?name=`) | present | minutes |
| Detail page version / downloads / preview image | still `0.2.5`, `529/mo`, no image | **~70 min** (0.2.4→0.2.5 took the same) |

So there are two paths: a fast one that tracks `time.modified` for the strip and listing, and a slow one that refreshes the detail page's version, download figures and preview media. A release is "on the site" long before its own page admits it. Do not re-release in that window (that is how 0.2.4 happened).

Preview generation, reproducible:

```bash
cd assets
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless --disable-gpu \
  --hide-scrollbars --force-device-scale-factor=1 --window-size=1200,630 \
  --screenshot=$PWD/preview.png "file://$PWD/preview.html"   # html: <img src="preview.svg" width=1200 height=630>
```

`pi.image` must be an **absolute https URL** — the registry packuments that carry one (e.g. `billion-context`) point at `raw.githubusercontent.com`, and a relative path is not resolved by the catalogue. The URL has to be live *before* `npm publish`, so the asset commit is pushed first.

### Confirmed by the owner — 2 Dec, 06:12Z

Reported from the browser: the package is visible on <https://pi.dev/packages> and works. Measured at the same moment, so the file records which surface was confirmed rather than "it works":

| Check | Observed 06:12Z |
|---|---|
| `?name=subagent-cascade` | match — listed |
| Front-page "Recently published" strip | contained the package at 06:07Z, labelled `16m ago` (published 05:51:46Z) |
| Detail page | **still `0.2.5`**, `529/mo · 529/wk`, **no preview image** — slow crawl, ~70 min observed for `0.2.4 → 0.2.5` |

So the confirmation covers the listing and the front page, not yet the preview card. The remaining check is one request, not a loop:

```bash
curl -s "https://pi.dev/packages/@vasanthsaravanan/pi-subagent-cascade" \
  | grep -o 'Version</dt><dd><code>[^<]*\|raw.githubusercontent.com[^"]*'
# expect 0.2.6 and the assets/preview.png URL before claiming the preview is live
```

Provenance of this session, one line each: 0.2.4 fixed a billable no-op PASS (§17), 0.2.5 made `apply` reachable (§17), 0.2.6 put the package on the front page with a preview (§16) — and 0.2.4 should not have been a separate number (§18).


## 19. Trusted publishing — the end of the token tax (11 Dec 2026)

The token path was exhausted before it was abandoned. Three granular tokens were created in one hour; all three reported `bypass_2fa: false` from npm's own API, and every `npm publish` returned the same 403. The fourth token was revoked mid-session, so the failure changed to 401 — two different errors for the same dead end. Nothing client-side can add the bypass flag.

What worked instead, in `.github/workflows/publish.yml`:

| Requirement | Implementation |
|---|---|
| No stored credential | `id-token: write`, no `NPM_TOKEN`, no `NODE_AUTH_TOKEN`, no `registry-url` (that input writes an `_authToken` line into `.npmrc`) |
| npm CLI ≥ 11.5.1 | `npm install -g npm@latest` — **Node 22 still ships npm 10.x**, so the runner is not enough on its own |
| Verify before publish | `npm ci`, `npm run check` (82 tests), then a tag/`package.json` guard that fails the job on a mismatch |
| Publish | `npm publish --provenance --access public` |

Run `48782431864`, tag `v0.2.7`, 27 s, all steps green. Registry result:

```
latest      : 0.2.7            published 2026-12-11T12:30:24Z
attestations: .../attestations/…@0.2.7  predicateType slsa.dev/provenance/v1
provenance  : search.sigstore.dev/?logIndex=4346537071
```

### Three things this taught that a token would not have

1. **The tag must contain the workflow that publishes it.** `v0.2.7` originally pointed at `6dea23a`, a tree from before `publish.yml` existed, so pushing the workflow could not fire a tag event at all. The tag was force-updated to `7895a74` — legitimate only because `0.2.7` had never been published. **Never retag a version that is already on npm.**
2. **Tarball shasum is not portable across npm versions.** The CI tarball is `a62ec3c9…`, the identical local pack was `20116cac…`. Every shipped file hashes byte-identically (`package.json`, `README.md`, `CHANGELOG.md`, `src/*`, `skills/`, `assets/preview.png`); the bytes differ because npm 11 packs differently from 10.9.2. Identity is now: npm version + attestation + per-file hashes, not a single shasum (§13.2's check needs that caveat).
3. **`actions/setup-node@v4` now runs on Node 24 with a deprecation warning** (checkout@v4 too). Harmless on this run; `check.yml` already uses v5, so publish.yml is the odd one out.

### What is left to do by hand

Nothing for a normal release: bump `package.json`, commit, `git tag -a vX.Y.Z`, `git push --follow-tags` → the workflow publishes and signs. The only manual asset is the one-time trusted-publisher declaration on npmjs.com (organization, repository `pi-subagent-cascade`, workflow filename `publish.yml`), which needs an interactive 2FA prompt and is therefore never automatable.


## 20. 0.2.8 — version metadata sync (24 Dec 2026)

Trigger: asked to release the next version. Registry showed `latest: 0.2.7` (published 2026-12-11T12:30:24Z), so the next version is `0.2.8`. The README limitation paragraph describing 8 fixtures and 82 tests was already correct and shipped in `0.2.7`; no product behaviour was changed.

What was out of step before this release:

| Surface | Before | After |
|---|---|---|
| `package.json` version | 0.2.7 | 0.2.8 |
| `package-lock.json` root version (2 places) | 0.2.3 | 0.2.8 |
| `skills/subagent-router/SKILL.md` `metadata.version` | 0.2.3 | 0.2.8 |
| `.github/workflows/publish.yml` actions | `checkout@v4`, `setup-node@v4` | v5 (matches `check.yml`, drops Node 24 warning from §19) |
| `CHANGELOG.md` | no 0.2.8 section | `## [0.2.8] - 2026-12-24` |

Verification before publish:

- `npm run check` → `tsc --noEmit` clean, 82/82 tests passing in 2.34 s.
- `npm pack --dry-run` → version `0.2.8`, 23 files, 123.5 kB.
- Release credential: a fresh granular token was validated read-only (`GET /-/whoami` 200 user `vasanthsaravanan`; token list reported `bypass_2fa: true`, expiry 2026-12-26) but the release path remains GitHub OIDC trusted publishing via tag `v0.2.8` (§19); the token is not stored in the repo or the workflow.

Publish evidence (24 Dec 2026):

- Commit `c81f8d2`, annotated tag `v0.2.8` pushed to `origin/main` at 01:35:48Z.
- Publish workflow run `51483806401` completed green in 34 s: `npm ci`, `npm run check` (82 tests), tag/version guard and `npm publish --provenance --access public` all passed.
- Registry reported `202` "being processed" at 01:36:16Z; the cache-busted packument showed `latest: 0.2.8` at 01:40:24Z (about 4 minutes later), matching the processing delay caveat in §13.2.
- `npm view @vasanthsaravanan/pi-subagent-cascade@0.2.8`: `version: 0.2.8`, `latest: 0.2.8`, `dist.shasum: f086bcb01da54b875fc239382ee89968e156df43`, attestations include SLSA provenance v1. Publish log transparency log index `4573010392`.
- Registry tarball verified locally: 23 files, `package.json` version `0.2.8`, shipped skill `metadata.version` `"0.2.8"`, `CHANGELOG.md` starts with `## [0.2.8] - 2026-12-24`.
- pi.dev detail page still rendered `0.2.7` when checked at ~01:41Z; the slow crawl lag observed in §16/§19 is ~70 minutes, so do not treat that as a publish failure.
