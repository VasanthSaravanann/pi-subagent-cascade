# Changelog

## [0.2.8] - 2026-12-24

### Fixed

- Version metadata is back in step. `skills/subagent-router/SKILL.md` still declared `metadata.version: "0.2.3"` and `package-lock.json` still carried the root version `0.2.3` while the package was at `0.2.7`; both now match `package.json` at `0.2.8`.

### Changed

- Publish workflow actions updated from `checkout@v4` / `setup-node@v4` to v5, matching `check.yml` and dropping the Node 24 deprecation warning recorded in SKILL.md §19.
- No runtime behaviour change.

## [0.2.7] - 2026-12-11

### Changed

- README limitations bullet corrected: the test count is 82 (it said 81), and the fixture claim now names the branches each fixture covers and states that `CONTEXT_FAIL` and `ERROR` have no fixture, instead of implying full branch coverage. `npm run check` line updated from 78 to 82 tests.

## [0.2.6] - 2026-12-02

### Added

- **Gallery preview.** `pi.image` points at `assets/preview.png` (1200×630, generated from a real `routed_subagent` result with `assets/preview.svg` + headless Chrome), so the package card on [pi.dev/packages](https://pi.dev/packages) is no longer text-only. `assets/` is in the published tarball.

### Changed

- Nothing in the tool. This release exists because a registry change is what triggers the catalogue to re-crawl (SKILL.md §16), and the preview only appears after one.

## [0.2.5] - 2026-12-02

### Fixed

- **`apply` was implemented and documented but missing from the tool schema**, so no model could see or set it: every run returned a patch file and never patched the caller's tree, while the README promised `apply: true`. The schema now declares `apply` (boolean) and `test/index.test.ts` asserts the tool schema declares exactly the documented parameters.
- The apply outcome is now the **second** line of the result (`Patch applied in place: <repo>` / `Patch NOT applied: <reason>`) instead of the fifth, so a caller that prints only the head cannot report a `PASS` over an unmodified tree.

### Added

- `test/index.test.ts` registers the extension against a stub API and checks the schema, which is what would have caught a documented-but-unregistered parameter (82 tests, up from 81).

## [0.2.4] - 2026-12-02

### Fixed

- **A gate that already passed at HEAD could still be routed, and billed.** The preflight guard was hardcoded to `expect === "red" && baselineGreen`, so `expect: "green"` (the default) on a green HEAD fell through to the ladder: one run dispatched T0 on a repo whose tests already passed, spent `$0.00271`, and returned `PASS` having changed nothing. The two refusals are now one decision, `preflightDecision(expect, baselineGreen)` in `src/policy.ts`, which stops on a green gate in both directions.
- README: the preflight diagram now shows the three real outcomes, and the limitations list states what the fixtures and the unit suite actually cover instead of describing branches that had no fixture.

### Added

- `fixtures/already-green` — a green-at-HEAD repo; asserts `alreadyGreen`, no ledger row, `$0`, tree untouched.
- `fixtures/baseline` — a red-at-HEAD repo called with `expect: "green"`; asserts `PREEXISTING`, one `tier=baseline` row, `costUsd: 0`.
- Three unit tests for the preflight decision (81 tests total, up from 78).
- README `apply` limitation: the `Applied in place: …` line is the fifth line of the result, so a caller printing only the summary sees `passed the gate` over an unmodified tree.

### Changed

- README badges (`npm/v`, `npm/dm`) instead of a hand-typed version and download count, and the provenance paragraph no longer hardcodes a version + shasum that go stale on the next release — the version is served live by npm and the shasum is `npm view … dist.shasum`.

## [0.2.3] - 2026-11-27

### Fixed

- Publish sequence only; no package code changed. npm staged `0.2.2` behind a 2FA proof-of-presence and reserved the name with its `0.0.0-stage` holding version, so `0.2.3` was published to avoid overwriting the staged version. Both were approved; `0.2.2` is deprecated in favour of `0.2.3`.

## [0.2.2] - 2026-11-27

### Added

- README `Updates` section: how install, the `Package Updates Available` notice, `pi update --extensions`, version pinning and changelog display work for a published package.

### Changed

- Design-doc recovery note in the internal notes: the project directory was wiped except `node_modules`; source was restored from `origin`, three internal docs were reconstructed byte-exactly from a session transcript, two superseded drafts were lost. No product code changed in this release.

## [0.2.1] - 2026-11-25

Publish readiness. No behaviour change beyond one type fix.

### Added

- `npm run typecheck` (`tsc --noEmit`) and `npm run check`, with `typescript` and `@types/node` as dev dependencies.
- CI at `.github/workflows/check.yml`: Ubuntu and macOS, `npm ci`, typecheck, tests.
- `Security` and `Development` sections in the README, plus an explicit platform statement.

### Fixed

- `apply` was missing from the tool parameter type, so the shipped v0.2.0 did not typecheck (`Property 'apply' does not exist on type 'Params'`). Runtime was unaffected because vitest strips types without checking them — which is why the typecheck gate now exists.

### Packaging

- `author`, `repository`, `homepage`, `bugs` and `engines` (`node >= 20`) added, so npm and the Pi package gallery can link back to the source.

## [0.2.0] - 2026-11-25

Survivable unattended: probe, ceiling, lock, apply — plus a reproducible verification matrix.

### Added

- `scripts/probe-models.mjs`: pings candidates through `pi` (60 s deadline), records `contextWindow`, `maxTokens` and `priced`, and writes `~/.pi/agent/cascade/config.json` (mode `0600`). Refuses to promote an unpriced or `<16384`-output model to primary; exits non-zero without overwriting a good config.
- Tier resolution order: tool parameter → `PI_CASCADE_TIER0/1` → `config.json` → compiled default.
- `maxCostUsd` (or `PI_CASCADE_MAX_COST_USD`, default `$1.00`): per-repo ceiling over the **trailing 24 h of UTC**. Over budget, dispatch is refused with the observed total and no row is written.
- Single-flight lock at `~/.pi/agent/cascade/lock` (`{pid, taskId, startedAt}`, created with `wx`, dead-pid reclaim).
- `apply: true`: applies the successful patch in place, but only while the source tree is still clean.
- `profile` (`dev` / `prod` / `max`) on every ledger row; `dev` (credit-funded) attempts are excluded from total spend and `$ / green task`.
- `.venv`, `venv`, `target` and `vendor` are symlinked into attempt worktrees, not just `node_modules`.
- `fixtures/{rust-t0,python-repair,typescript-deps,escalation-t1,env-fail,timeout}`: one reproducible repo per ladder branch.

### Fixed

- A patch could carry the `node_modules` symlink, so `git apply` failed with `Directory not empty` in any repo with deps. Linked dirs are now excluded from the patch.
- A killed attempt could stall for many minutes (measured: 18) waiting for a grandchild that still held stdout. The runner now resolves on a 5 s grace timer after SIGKILL.
- A `PASS` row no longer records an error code scraped from the child's own transcript.
- Attempt sequencing is `runLadder` (pure, tested with a fake executor) instead of an inline loop.

### Verified

Six fixtures, one per ladder branch (`t0`, `t0-repair`, `t1`, `ENV_FAIL`, `TIMEOUT`, `PREEXISTING`). Escalation measured `$0.02408` end to end on `deepseek-v4-pro`; a first-pass `t0` costs about `$0.0023`. Fixtures are synthetic; still no savings claim.

## [0.1.0] - 2026-11-25

First release. Scope is deliberately narrow: a gate-verified cascade, real per-attempt cost, and a local ledger.

### Added

- `routed_subagent` tool: T0 -> T0-repair -> T1, each attempt in its own git worktree.
- `expect` parameter: `"green"` (must stay passing) or `"red"` (make a failing gate pass).
- Host-run gate after every child exits; the child's own report is never trusted.
- Baseline gate at HEAD, so a pre-existing failure is reported as `PREEXISTING` and never attributed to a model.
- Deterministic outcome classification: `PASS`, `CAPABILITY_FAIL`, `ENV_FAIL`, `PREEXISTING`, `TIMEOUT`, `ERROR`.
- Append-only JSONL ledger at `~/.pi/agent/cascade/ledger.jsonl` with per-attempt tokens, cost and error code.
- `/router-stats` and `/router-stats reset`.
- Patch output: a successful run leaves the working tree untouched and returns a patch path.
- `skills/subagent-router` routing skill.

### Changed

- Default T1 is `opencode-go/deepseek-v4-pro` instead of `kimi-k3`: the same escalation costs `$0.02703` instead of `$0.08412` (measured, same `t1 PASS`).
- Context-window preflight via `ctx.modelRegistry`; `CONTEXT_FAIL` (`stopReason: "length"`) never escalates, because T1 does not buy a meaningfully larger window.
- Unpriced providers (no catalog pricing) are recorded as `costKnown: false` and surfaced by `/router-stats` instead of reading as `$0.00`.

### Known limits

- Smoke-tested on one fixture, not benchmarked. No savings claim.
- Escalation and repair paths are covered by unit tests only.
- Worktrees do not carry gitignored files beyond a `node_modules` symlink.
- No cross-run learning, no replay, no session pinning yet.
