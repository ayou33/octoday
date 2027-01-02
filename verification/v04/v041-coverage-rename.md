# V04.1 Final Rename Coverage and Explicit Test Disposition Report

Date: 2027-01-01. Scope: P0-B conservative rename replacement verification and the explicit `testDispositions` path in `scripts/verify-change.ts`, regression coverage in `tests/verify-plan.test.ts`, and this report. No changes were made to `scripts/verify-execute.ts`, `tests/verify-execution.test.ts`, `scripts/verification-map.json`, documentation, or `package.json`.

## Problem

A Git-recognized rename was previously marked `replacement-verified` from the target path, runnable shape, and current map ownership alone. Renaming a test while deleting cases, weakening assertions, marking tests skipped, or otherwise rewriting the test content still looked like an equivalent replacement as long as `scripts/verification-map.json` pointed the old path at the new path.

## Changes in `scripts/verify-change.ts`

### Conservative content-identity check

- Auto `replacement-verified` now requires normalized content equality between:
  - the original base blob, read read-only with `git show <comparisonBase>:<oldPath>` using the mode-specific comparison base (`HEAD` for working tree, merge-base for `--base`, parent/root-aware base for `--commit`, range start for `--range`, `HEAD` for explicit paths), and
  - the actual current working-tree target file (`readFileSync`; the index alone is not used, so unstaged target edits are captured).
- For historical `--commit` / `--range` plans, the target blob at the target commit is also read with `git show` and must match the working tree and base; a historical target that differs from the working tree stays unresolved.
- Safe normalization is intentionally narrow: strict UTF-8 decoding (invalid bytes are unreadable, not equal), strip one leading UTF-8 BOM, and convert CRLF to LF. Code, assertions, comments, indentation, whitespace, case counts, and final newlines remain significant.
- Both sides must be readable regular files/text; missing or unreadable base blobs, target trees, working-tree targets, or target commits produce an unresolved `requires-owner-disposition` entry.
- The old path must be validly owned by the comparison-base map (`comparison.mapStatus === 'ok'` with at least one owner label), and the current map must not retain a stale reference to the deleted old path.
- The target must be a runnable test of the same category (`node`, `browser`, or `collaboration`), present in the compared target tree and current working tree, mapped by the current map, and included in the effective selected test scope (`plan.nodeTests` / `plan.browserTests`, after check expansion, fallback, and `--no-browser` handling). Node-to-browser or other category changes stay unresolved.
- Ambiguous replacements stay unresolved: multiple Git rename records for the old path, or another changed target test with identical content to the old base no longer leave a unique candidate. Copy plus delete is accepted only when Git reports a rename and the identical-content rules pass; otherwise it stays unresolved.
- Applies equally to Node tests, browser specs, collaboration tests, and cross-module moves.

### Explicit `testDispositions` in `scripts/verification-map.json`

`scripts/verification-map.json` may now contain an optional `testDispositions` array. The field is data-only; no separate state file or map mutation is written by the planner.

```json
{
  "testDispositions": [
    {
      "path": "tests/example.test.ts",
      "type": "retired",
      "reason": "Intentional retirement: covered by the replacement workflow.",
      "originalSha256": "<64 lowercase hex characters>"
    },
    {
      "path": "tests/old-name.test.ts",
      "type": "replaced",
      "reason": "Rewritten assertions now live in the replacement runnable test.",
      "originalSha256": "<64 lowercase hex characters>",
      "replacement": "tests/new-name.test.ts"
    }
  ]
}
```

Validation in `validateVerificationMap` / map loading:

- `testDispositions` must be an array of objects; duplicate exact paths are rejected.
- `path` and `replacement` must be canonical repo-relative literal runnable test paths. Wildcards/globs (`*`, `?`), absolute paths, `..`, empty/dot segments, trailing slashes, and non-runnable paths are rejected with `MAP_INVALID` errors naming `testDispositions[index]`.
- `type` must be `retired` or `replaced`; `reason` must be non-empty after trimming.
- `originalSha256` must be a 64-character hexadecimal SHA-256 of the normalized comparison-base content of `path` (strict UTF-8, BOM stripped, CRLF→LF; same normalization as rename identity). Missing/malformed hashes, unreadable/missing base blobs, and mismatches are clear `MAP_INVALID` errors. Once the base content changes, the old disposition hash no longer validates (no reuse).
- `replaced` requires `replacement` and rejects a replacement equal to the deleted path; `retired` rejects a `replacement` field.
- A valid `retired` disposition resolves only the exact deleted path and is reported as `disposition: 'retired-verified'`, `resolved: true`, without `newPath`/`replacement`. A valid `replaced` disposition resolves only when the replacement is runnable, exists in the target and working tree, is mapped by the current map, keeps the test category, and is in the effective selected scope; it reports `disposition: 'replacement-verified'` with `newPath`/`replacement`. A stale current-map reference to the deleted path still keeps the entry unresolved.
- These values reuse `DeletedTestDisposition` and flow through `coverageGap`; the executor already treats any non-`requires-owner-disposition` disposition as resolved.

### How a module owner records a disposition

1. Remove the deleted test path from the owning module's `nodeTests` / `browserTests` (or tooling `tests`) so the current map does not retain a stale reference.
2. Compute the normalized base-content hash of the deleted test, for example:

   ```js
   import { normalizedTestContentSha256 } from './scripts/verify-change.ts'
   // hash of the comparison-base version of the deleted test file
   console.log(normalizedTestContentSha256(baseFileBytes))
   ```

3. Add one exact entry to `testDispositions`:
   - intentional retirement: `type: "retired"`, non-empty `reason`, matching `originalSha256`;
   - intentional rewrite/replacement: `type: "replaced"`, non-empty `reason`, matching `originalSha256`, plus `replacement` pointing to the runnable replacement test mapped in the current map and selected by the plan.
4. Keep the entry tied to that exact base content; if the test content differs at the next comparison base, update or remove the old entry rather than reusing it.

## Tests added in `tests/verify-plan.test.ts`

The existing 46 tests were preserved unchanged. Added 13 regressions (59 total):

- Content-identical renames: Node with CRLF + BOM vs LF base, cross-module move, browser spec, and collaboration test move.
- Changed content: case count reduction 6→5, removed assertion, `test.skip`, constant assertion, same-count content change, cross-module content change.
- Unstaged modification after a staged rename (working-tree content differs from index/base).
- Multiple/split rename candidates and mapping only one target; Node-to-browser category change; collaboration move with missing map.
- Unreadable original and target test content.
- Historical `--commit` target differing from the working tree, both via a post-commit working-tree edit and a target commit whose content differs while the working tree was restored to base content.
- `testDispositions` validation errors: missing/malformed/mismatched `originalSha256`, wildcard path, non-runnable path, empty reason, duplicate path, `replaced` without replacement, `retired` with replacement, missing base path, unknown type.
- Old disposition hash reuse after base test content changes (`MAP_INVALID`).
- Valid `retired` disposition (including stale old-map reference staying unresolved) and valid `replaced` disposition, plus unmapped and out-of-scope replacements staying unresolved.
- Mapping removal alone and ordinary module/source-only/public-core scopes.
- End-to-end `planVerification` + `executeVerification` with valid Node/Browser evidence: changed-content rename leaves `coverageGap.unresolved=true`, `formalComplete=false`, exit `INCOMPLETE` (5); identical-content rename passes with `coverageGap.unresolved=false`, `formalComplete=true`, `status='full_pass'`, exit `OK` (0).

## Verification

- `node --test tests/verify-plan.test.ts`: 59 tests, 59 passed, 0 failed, 0 skipped (101,386 ms).
- `node node_modules/typescript/bin/tsc --noEmit --pretty false`: exit code 0, no diagnostics.
- Main working tree was not mutated by test runs; all destructive Git reproductions ran in isolated temporary directories.
