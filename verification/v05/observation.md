# V05 Smoke Observation Aggregation

Status: Implemented (2027-01-02)

Owned implementation: `scripts/smoke-observation.ts`  
Shared identity helper: `scripts/smoke-config.ts`  
Owned tests: `tests/smoke-observation.test.ts`

This report covers offline aggregation and promotion recommendation for CI smoke observation records. The observation CLI contract is unchanged; the CI workflow integration is maintained separately (`verification/v05/ci-workflow.md`), and this tool makes no remote calls. The P0-1 review finding (zero-file/zero-case success records and mixed file lists sharing one version could promote) is fixed by required evidence validation and a content-derived smoke configuration identity. The follow-up P2 review findings are also fixed: prototype-named failure stages/categories use safe own-property counters, `caseCount` is bounded by `MAX_SMOKE_CASE_COUNT`, and failures/retry failures/cleanup/artifact problems in other config versions stay visible and block promotion globally.

## Smoke configuration identity

`scripts/smoke-config.ts` derives a deterministic, content-addressed identity from the fixed smoke execution contract:

```json
{
  "schemaVersion": 1,
  "files": ["tests/browser/a.spec.ts", "tests/browser/b.spec.ts", "tests/browser/c.spec.ts"],
  "execution": { "type": "serial-smoke", "shardCount": 1, "inShardConcurrency": 1 },
  "selection": { "source": "smoke" }
}
```

- Canonical JSON uses recursively sorted object keys and the normalized, sorted file list.
- Version format: `smoke-v1-<sha256prefix>` where `sha256prefix` is the first 16 lowercase hexadecimal characters of SHA-256 over the canonical JSON (`SMOKE_CONFIG_HASH_LENGTH = 16`).
- Included inputs: fixed manifest schema version (`1`), normalized sorted file list, execution type (`serial-smoke`), `selection.source = "smoke"`, and scheduling policy (`shardCount = 1`, `inShardConcurrency = 1`).
- The same file list in a different order normalizes to the same identity. Any different file list, count, schema version, execution type, selection source, or scheduling policy yields a different identity.
- Exports include `resolveSmokeConfigIdentity`, `deriveSmokeConfigVersion`, `smokeConfigVersionForFiles`, `normalizeSmokeConfigFiles`, `canonicalSmokeConfigJson`, `computeSmokeConfigHash`, and the shared constants. The helper mirrors the fixed manifest constraints in `scripts/browser-smoke.ts` (3-5 direct `tests/browser/*.spec.ts` children) without modifying that script.

Each record's `smokeConfigVersion` must equal the identity derived from that record's own declared normalized files. A record whose declared version does not match its files is invalid evidence and cannot be counted as a valid first attempt.

## CLI interface

`node scripts/smoke-observation.ts --input <observations.json> [--config <version>] [--json] [--help]`

- `--input` is required unless `--help` is used. Input is a JSON array of observation records; maximum input size is 16 MiB.
- `--config` pins one `smokeConfigVersion` (non-empty identifier, at most 64 characters). Without it, the latest available declared version is selected using the existing natural numeric/segment comparator; because derived identities are hashes, this default order is deterministic but not chronological, so pinning with `--config` is recommended.
- `--json` prints a machine-readable analysis object; otherwise a concise text summary is printed.
- `--help` prints usage and the record schema and exits 0.

Exit codes: `0` success, including when evidence-invalid records are present and the analysis reports `recommendation: "hold"`; `1` structural record/schema errors, invalid input/config, no matching version, or unreadable file; `2` CLI usage error.

## Input record schema and structural validation

Each array entry is an object with:

| Field | Required | Structural validation |
| --- | --- | --- |
| `source` | yes | `"github-actions"` required. `"local"` records are counted in `excludedLocal` and excluded before field validation. Missing, non-string, or other values are validation errors (exit 1). |
| `workflowRunId` | yes | Non-empty identifier `[A-Za-z0-9][A-Za-z0-9._-]{0,79}`; a numeric value must be a positive safe integer and is normalized to string. |
| `runAttempt` | yes | Safe integer >= 1. Only `runAttempt === 1` can be a first-attempt sample; `runAttempt > 1` is a retry attempt. |
| `commitSha` | yes | 7-64 hexadecimal characters; trimmed and normalized to lowercase. |
| `triggeredAt` | yes | ISO date/time with timezone (`YYYY-MM-DDTHH:mm:ss[.sss](Z|±HH:MM)`), at most 64 characters, parseable by `Date.parse`. |
| `event` | yes | Identifier `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. |
| `smokeConfigVersion` | yes | Non-empty identifier, at most 64 characters; string or finite number normalized to string. Must match the derived identity at evidence validation. |
| `runner`, `browserVersion` | yes | Bounded non-empty printable strings (at most 128 characters, trimmed). |
| `files` | yes | Array of unique normalized repository-relative POSIX paths (no absolute paths, backslashes, `.`/`..`, or empty segments). Duplicate entries are structural errors. Stored sorted. Selection count/allowlist is evidence validation. |
| `caseCount` | yes | Safe integer >= 0. Zero or > `MAX_SMOKE_CASE_COUNT` (`1000`) fails evidence validation and remains visible as an invalid record; negative, non-integer, or non-number is a structural error. The current fixed 3-file manifest has 8 cases; 1000 leaves generous headroom for future 3-5 file manifests while rejecting absurd values such as `Number.MAX_SAFE_INTEGER`. |
| `firstResult` | yes | `"pass"` or `"fail"`. |
| `failureStage` | no | Bounded string (empty/null treated as absent). |
| `failureCategory` | no | Bounded string; classification below. Empty/null treated as absent/unclassified. |
| `testDurationMs`, `jobDurationMs` | yes | Finite numbers >= 0. Ordering is evidence validation. |
| `cleanup` | yes | `"ok"`, `"failed"`, or `"unknown"`. |
| `artifact` | yes | `"complete"`, `"missing"`, or `"incomplete"`. |
| `retries` | no | Integer 0-100 or array of at most 100 non-empty strings/objects; tracked separately and included in `retryCount`. |
| `retryCount` | no | Optional integer 0-100; if both `retries` and `retryCount` are present they must agree. |
| `artifactUrl` | no | Bounded printable string, at most 1024 characters. Never fetched. |

Additional structural rules:

- The input must be a JSON array; top-level objects/other JSON are errors.
- Structural sample key is `workflowRunId + runAttempt + smokeConfigVersion`; exact duplicate keys are rejected (exit 1) and no analysis is produced from that input.
- All structural errors are collected; invalid input exits `1` and prints errors to stderr (and `{ "errors": [...] }` when `--json` is set).

## Evidence validation and invalid-record visibility

Structurally valid GitHub records are evaluated at analysis time. Any failing check makes the record invalid evidence. Invalid records are never filtered out or reclassified as passes; they remain in `totals`, `selectedRecords`, `selectedFirstAttempts`, `invalid.records`, and failure/cleanup/artifact reporting where applicable, and they block promotion.

Evidence requirements:

| Check | Rule |
| --- | --- |
| File selection | Normalized files must contain 3-5 unique allowlisted `tests/browser/<name>.spec.ts` direct children (`SMOKE_MIN_FILES = 3`, `SMOKE_MAX_FILES = 5`). Empty, too few/many, non-allowlisted, non-spec, or duplicate lists fail. |
| Config identity | If files satisfy the constraints, `smokeConfigVersion` must equal `smoke-v1-<sha256prefix>` derived from that normalized sorted list. Order of `files` does not affect the identity. |
| Case count | `caseCount` must be an integer from 1 to `MAX_SMOKE_CASE_COUNT` (`1000`) inclusive. Zero, negative, non-integer, and over-limit values fail; over-limit values remain visible as invalid records with reason `case_count`. |
| Result consistency | A passing `firstResult` must not carry `failureStage` or `failureCategory`; such fields on a pass are contradictory evidence. |
| Duration consistency | `testDurationMs` and `jobDurationMs` must be finite, non-negative, and `jobDurationMs >= testDurationMs`. |
| Cleanup | Only `cleanup: "ok"` is valid evidence. `"failed"` and `"unknown"` are invalid and block. |
| Artifact | Only `artifact: "complete"` is valid evidence. `"missing"` and `"incomplete"` are invalid and block regardless of `firstResult`. `"missing"` with `artifactUrl` is additionally inconsistent. |
| Retry semantics | A retry attempt (`runAttempt > 1`) must not report retries (`retryCount` must be 0); otherwise it is invalid. First attempts may report `retries`/`retryCount`; reported retries are tracked but never become first-attempt samples. |
| Unique sample identity | The effective sample identity is `workflowRunId + runAttempt` regardless of config version. The same `(workflowRunId, runAttempt)` appearing across records (for example with different config versions) marks every involved record invalid with `reused_sample_id`. |
| Workflow reuse consistency | All records sharing one `workflowRunId` must have consistent `commitSha`, `event`, `smokeConfigVersion`, and normalized files. Inconsistent reuse marks every involved record invalid with `reused_workflow_run`. Legitimate retries with identical run metadata remain valid retry attempts. |

Evidence-invalid reporting:

- `invalidRecords` (top level and `totals.invalidRecords`): total invalid eligible GitHub records across the entire input, including records declared under other config versions. Any invalid record in the input blocks promotion.
- `invalid: { total, selected, records, byReason }`: `selected` counts invalid records inside the selected config version; `records` lists every invalid record with `workflowRunId`, `runAttempt`, `commitSha`, `smokeConfigVersion`, `firstResult`, `cleanup`, `artifact`, `selected`, and human-readable `reasons`; `byReason` counts reason codes (`files_count`, `files_allowlist`, `files_path`, `case_count`, `config_identity_mismatch`, `duration_consistency`, `result_consistency`, `cleanup_failed`, `cleanup_unknown`, `artifact_missing`, `artifact_incomplete`, `artifact_consistency`, `retry_semantics`, `reused_sample_id`, `reused_workflow_run`).
- `totals.invalidSelectedRecords` and `totals.invalidFirstAttempts` break selected invalid records down further.
- Selected first-attempt failures that are invalid are still listed in `failures.items` with an `invalidReasons` array. Invalid retry attempts keep their row in `retries.records` with `invalidReasons`.
- Cleanup and artifact counts cover all selected first-attempt records, including invalid ones, so failed/unknown cleanup and missing/incomplete artifacts remain visible even when they also make the record invalid.
- `byStage`, `byCategory`, and `invalid.byReason` are prototype-less (`Object.create(null)`) own-property maps, so hostile names such as `__proto__`, `constructor`, and `toString` are counted and serialized as ordinary keys without prototype corruption.

Other-version failure visibility and global blocking:

- Valid (and invalid) records under other config versions are still counted in selected-config metrics only for the selected version, but any failure, failed retry, unresolved cleanup, or missing/incomplete artifact in any other version stays visible and blocks promotion globally.
- `otherVersionFailures` reports `{ total, firstFail, retryFail, cleanupFailed, cleanupUnknown, missingArtifacts, incompleteArtifacts, unexplainedFailures, items }` for non-selected records. `items` lists each affected record with `workflowRunId`, `runAttempt`, `commitSha`, `smokeConfigVersion`, `firstResult`, `cleanup`, `artifact`, `failureStage`, `failureCategory`, `classification`, `selected: false`, `kinds` (`first-failure`, `retry-failure`, `cleanup-failed`, `cleanup-unknown`, `artifact-missing`, `artifact-incomplete`), and optional `invalidReasons`.
- `excludedOtherVersionFailures` (also `totals.otherVersionFailures`) is the `otherVersionFailures.total` count. Other-version records that pass cleanly do not block; selected-config metrics remain per-version.

## Version handling and effective first attempts

- Available versions (declared `smokeConfigVersion` values) are de-duplicated and sorted with a natural segment comparator. The latest is selected by default; `--config` selects exactly one version and fails if no record matches.
- Records of other versions are counted in `excludedOtherVersions`; they do not contribute to selected-config metrics, but invalid records anywhere in the input still block through `invalidRecords`, and failures/cleanup/artifact problems in other versions block through `otherVersionFailures`.
- Selected `runAttempt === 1` records are selected first attempts. Evidence-valid ones are `validFirstAttempts`; invalid ones remain in `selectedFirstAttempts` and `invalidFirstAttempts`.
- `runAttempt > 1` records are retry attempts, shown under `retries` (`attempts`, `workflowRuns`, `pass`, `fail`, and detailed `records`) and never counted as first attempts in totals, valid first attempts, first pass/fail, failure classification, cleanup, artifacts, durations, or budget. Twenty retry-only records therefore cannot promote.
- A first-attempt record's `retries`/`retryCount` is tracked as `firstAttemptRecordsReportingRetries` and `reportedRetryCount`; the record remains a first-attempt sample because its `runAttempt` is 1.

## Computed metrics

- `firstAttempts` (`total`, `pass`, `fail`, `passRate`), `firstPass`, `firstFail`, `commits`, `uniqueCommits`, `durations`, and `smokeBudget` use evidence-valid first attempts of the selected version.
- `failures` classification, `cleanup`, and `artifacts` are reported over all selected first attempts (valid and invalid) so invalid evidence stays visible; when all selected first attempts are valid these counts equal the valid-first subsets. `failures.items` marks invalid failures with `invalidReasons`.
- Failure classification:
  - `test`: `failureCategory` normalized to test/product/assertion/regression/spec/unit/e2e or containing test/product/assert/regression/spec.
  - `infrastructure`: infra/infrastructure/environment/env/runner/browser/network/setup/teardown/workflow/ci/toolchain/dependency(dependencies)/service/machine/host or containing infra/environment/runner/network/browser.
  - `unexplained`: missing/empty category, `unknown`, `unexplained`, `unclassified`, `unresolved`, `other`, or any unrecognized value.
  - Results include counts, safe prototype-less `byStage`/`byCategory` own-property maps, and per-failure items with classification.
- `cleanup`: `ok`, `failed`, `unknown`, plus failure records (both failed and unknown are listed as unresolved).
- `artifacts`: `complete`, `incomplete`, `missing`, plus missing items (incomplete and missing).
- `retries`: separate retry-attempt metrics and records as above.
- Durations use valid first attempts only: `min`, `median` (average of middle two for even counts), `p95` (nearest-rank: rank `ceil(0.95 * n)`, clamped), `max`, rounded to three decimals, in milliseconds, separately for test and job durations.
- Smoke budget `90000` ms over valid first attempts:
  - `withinCount` / `withinRate`: valid first attempts with `testDurationMs <= 90000` and their share.
  - `passWithinCount` / `passWithinRate`: passing valid first attempts within 90 s and their share of all valid first attempts.
  - `passRateWithin90s` / `passRateWithinBudget`: passing share among valid samples within 90 s.
  - Equivalent `within90s*` / `passWithin90s*` aliases are included.
- `totals`: input records, eligible GitHub records, excluded local, excluded other versions, selected records, selected first/retry attempts, valid first attempts, invalid record counters, retry attempts, unique commits, first pass/fail, infrastructure/test/unexplained failures, cleanup failed/unknown, missing/incomplete artifacts, and `otherVersionFailures` count. Top-level aliases remain available and `invalidRecords` / `invalid` / `otherVersionFailures` / `excludedOtherVersionFailures` are added.

## Promotion recommendation

Recommendation is conservative and requires all conditions:

| Condition | Requirement |
| --- | --- |
| `minimumSamples` | At least 20 valid first-attempt samples |
| `multipleCommits` | At least 2 unique normalized commit SHAs among valid first attempts |
| `zeroFirstFailures` | Zero first-attempt failures among all selected first attempts, including invalid ones |
| `zeroUnexplainedInstability` | Zero failures with unclassified/unknown category |
| `zeroCleanupFailures` | Zero `cleanup: "failed"` and zero `cleanup: "unknown"` |
| `zeroMissingArtifacts` | Zero `artifact: "missing"` and zero `artifact: "incomplete"` |
| `zeroInvalidRecords` | Zero invalid evidence records anywhere in the input (config identity/file/case/duration/result/cleanup/artifact/retry/reuse checks) |
| `zeroRetryFailures` | Zero failed retry attempts |
| `zeroOtherVersionFailures` | Zero other-version records with first-attempt failures, retry failures, failed/unknown cleanup, or missing/incomplete artifacts (`otherVersionFailures.total === 0`) |

`promotion.recommended` is true only when all conditions hold; `promotion.reasons` lists every unmet requirement, including invalid-record counts, reason summaries, and other-version failure counts. Twenty zero-file or zero-case success records produce zero valid first attempts, 20 invalid records, and a hold recommendation. Twenty records split across different file lists cannot share one identity; mismatched records are invalid and block. Twenty valid passes for config A plus one failing first attempt or failed retry for config B yield a hold recommendation even when pinned with `--config A`, with the B failure visible under `otherVersionFailures`. A recommendation is a review signal only: a smoke pass never counts as formal acceptance. Budget metrics are reported alongside the decision but are not a hard promotion gate.

## Verification evidence

Run on 2027-01-02 (Windows 11, Node v24.15.0):

- `node --test tests/smoke-observation.test.ts` — 24 tests passed, 0 failed (about 10.6 s).
- `pnpm exec tsc --noEmit --pretty false` — exit 0.

Covered cases with temporary JSON fixtures:

- Config identity determinism, order invariance, canonical payload contents (`schemaVersion`, sorted files, `serial-smoke`, single shard, in-shard concurrency 1, `selection.source = smoke`), hash format, distinct lists producing distinct identities, and invalid list rejection (empty, 2 files, 6 files, duplicates, non-string, non-spec, outside `tests/browser`, nested, absolute, backslash).
- 20 valid first attempts across commits promote with exact median/p95/min/max, cleanup, artifact, failure, retry, and promotion-condition assertions; local record exclusion; other-version exclusion.
- 19 valid first attempts blocked; 20 single-commit samples blocked.
- 20 zero-file/zero-case success records, zero-file-only, zero-case-only, 2-file, 6-file, and non-allowlisted lists never promote; invalid counts and reasons remain visible.
- Mixed file lists sharing one declared version (10 matching + 10 mismatched; all mismatched) never promote; mismatched records stay visible with `config_identity_mismatch`; reversed file order produces the same identity and can promote.
- Non-derived legacy versions (`v2`) or another config's derived version declared for the wrong files are invalid evidence.
- Exact duplicate sample keys rejected (exit 1); reused `(workflowRunId, runAttempt)` across config versions and reused `workflowRunId` with inconsistent commit metadata both produce visible invalid records and block.
- 20 retry attempts (`runAttempt > 1`) yield zero first attempts and cannot promote; retry attempts reporting retries are invalid; normal retries/reported retries are tracked separately without becoming first attempts.
- 20 valid records plus one invalid record remain visible and block (both passing and failing invalid records; invalid failure appears in `failures.items` with `invalidReasons`); an invalid record under another version also blocks globally.
- Version default selection and pinned `--config` isolation, missing-config error, excluded-other-version accounting.
- Cleanup `failed`/`unknown`, missing/incomplete artifacts, missing artifact with `artifactUrl`, reversed duration order, pass with failure fields, unexplained vs test vs infrastructure failures, uppercase commit SHA normalization, <=90s budget rates, nearest-rank p95, malformed types, text output, `--help`, missing input, and unknown options.
- Prototype-named `failureStage`/`failureCategory` values (`__proto__`, `constructor`, `toString`) are counted as own keys in both `byStage` and `byCategory` with counts of 1 and serialize correctly in JSON output.
- `caseCount` upper bound: `Number.MAX_SAFE_INTEGER` and `1001` are invalid visible evidence and block; `1000` is accepted and can promote.
- Other-config-version visibility: 20 valid A passes plus one valid failing first attempt for B, a failed retry for B, failed/unknown cleanup for B, or missing/incomplete artifact for B all block when pinned with `--config A`, with details in `otherVersionFailures`; a clean passing other-version record does not block.

## Limits and open decisions

- Observation input is trusted local/CI JSON after validation; the tool does not query GitHub and cannot independently verify that a supplied `source: "github-actions"` record came from GitHub. Callers/CI must obtain real run data and commit SHAs.
- Config identity validates the declared file list constraints and derives a deterministic hash; it does not read repository files or prove the files still exist or match the repository's current `scripts/browser-smoke-files.json` manifest contents. `caseCount` is bounded to 1-1000 but is not cross-checked against actual test counts per file.
- Reuse detection is based on `workflowRunId`/`runAttempt` and core run metadata (`commitSha`, `event`, `smokeConfigVersion`, normalized files); it cannot detect fabrication of globally consistent unique IDs.
- The 16-hex-character SHA-256 prefix (64 bits) is used for compact, traceable config identities; a collision is considered negligible, and the schema version prefix changes if the canonical payload changes.
- Default version selection over content-derived identities is deterministic by the natural comparator but has no chronological meaning; `--config` should be used when multiple configs exist.
- Budget target is reported, not enforced as a promotion gate. If CI owners want budget enforcement, it can be added as a separate explicit condition after reviewing real smoke durations.
- No real GitHub Actions samples exist yet: real CI observation remains **0/20** valid first-attempt samples, so promotion is not eligible. All evidence above is local synthetic fixture testing.
- The observation CLI contract is unchanged and this report covers only observation tooling changes; CI workflow integration is maintained in the separate workflow/report files, and this tool does not itself promote the smoke job to required status.
