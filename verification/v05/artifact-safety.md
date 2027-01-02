# V05 Artifact Safety: Minimal Sanitized Smoke Artifact and Upload Gate

Status: Implemented (2027-01-02)

Owned implementation:
- `scripts/prepare-smoke-artifact.ts` (artifact preparation and readiness marker)
- `scripts/smoke-artifact-upload-gate.ts` (independent upload gate CLI)

Owned tests: `tests/smoke-artifact.test.ts`

This report covers the artifact preparation, upload-gate boundary, and the workflow contract it uses. The workflow change now integrates the unique runner-temp artifact directory, prepare step, upload gate step, and conditional upload using this contract; this work does not modify `.github/workflows/engine-matrix.yml`, the runner, package scripts, verification map, or other developer documentation. No network calls are made.

## Goal and non-goals

`scripts/prepare-smoke-artifact.ts` converts an existing browser-test run directory into a small allowlisted CI artifact suitable for upload on passing runs, failed test runs, and explicitly safe incomplete diagnostics:

- Reuse the existing `manifest.json` (`BrowserTestManifest`, schema version 2) and structured JSONL reporter schema (schema version 1) without creating or running tests.
- Always produce a diagnostic summary when evidence is missing, corrupt, or incomplete, never claiming a successful test status without complete evidence.
- Keep raw stdout/stderr logs, shard logs, profiles, temporary directories, `node_modules`, user data, environment dumps, and non-allowlisted files out of the artifact.
- Never reuse a fixed workspace artifact directory, never overwrite existing files or directories, and never follow symbolic links or Windows junctions when reading inputs, creating the artifact, or validating it for upload.
- Write an explicit readiness marker inside the artifact and emit GitHub step outputs only after the exact allowlisted file set validates.

`scripts/smoke-artifact-upload-gate.ts` revalidates the prepared artifact in a separate CLI process before upload. It is fail-closed: `upload_ready=true` and `upload_path` are emitted only when every check passes. The gate never creates, modifies, or deletes artifact files.

Non-goals: scheduling tests, running browser services, uploading artifacts, deciding workflow permissions, or modifying any existing workflow, package script, map entry, or product code.

## CLI interfaces

### Prepare

`node scripts/prepare-smoke-artifact.ts --run <runDir> --artifact <artifactDir> --github-run-id <id> --github-run-attempt <n> --commit <sha> --event <name> --runner <name> [--github-summary <file>] [--github-output <file>]`

Required arguments are validated before any artifact output:

- `--run`: existing safe run directory (or a missing directory, which produces a safe incomplete diagnostic).
- `--artifact`: absolute unique directory under the OS temp directory or `RUNNER_TEMP`; missing (created exclusively component by component) or an existing empty plain directory. Relative paths, traversal segments, filesystem roots, paths inside the repository workspace (`cwd` or `GITHUB_WORKSPACE`), non-empty directories, files, links, and junctions are rejected.
- `--github-run-id`: 1-64 character identifier `[A-Za-z0-9][A-Za-z0-9._-]*`.
- `--github-run-attempt`: positive integer (1-6 digits).
- `--commit`: 7-64 hexadecimal characters.
- `--event`: 1-64 character identifier.
- `--runner`: bounded printable string, at most 128 characters.
- `--github-summary`: optional regular file appended in place; existing content is preserved.
- `--github-output`: optional GitHub step output file. Updates preserve unrelated lines and are appended with the protocol below.

Exit codes:

- `0`: the artifact is complete and the readiness marker and exact file set validated. The recorded test run itself may still have failed; its true status (`failed`) is preserved in the artifact, marker, and step summary.
- `1`: an artifact or safe diagnostic was written, but evidence was missing/corrupt/incomplete, the run input was unsafe (no marker, not uploadable), a write failed, the readiness marker failed validation, or the GitHub summary/output step failed.
- `2`: usage error, unsafe artifact path, or artifact directory conflict. Nothing is written to the artifact directory.

The CLI prints `artifact`, `artifactStatus`, `testStatus`, and `artifactReady`, and writes errors to stderr. Secret values and raw input content are not printed.

### Upload gate

`node scripts/smoke-artifact-upload-gate.ts --artifact <artifactDir> [--github-output <file>]`

Exit codes:

- `0`: the artifact validated; `upload_ready=true` and `upload_path=<absolute real path>` were written (when `--github-output` is provided).
- `1`: the artifact was rejected or GitHub output could not be written; `upload_ready=false` and a fixed `upload_reason` code were written. No `upload_path` is emitted.
- `2`: usage error; `upload_ready=false` with reason `usage` is written when `--github-output` can be located, and upload must not run.

The gate prints only `upload_ready`, `upload_path` on success, and `upload_reason` on failure. It never prints artifact file content, secrets, or untrusted file names.

## Integrated workflow contract (implemented by the workflow change)

The workflow must provision a unique per-job directory under runner temp, for example `${RUNNER_TEMP}/octoday-smoke-artifact/${GITHUB_RUN_ID}/${GITHUB_RUN_ATTEMPT}/XXXXXX` created with `mktemp`, with step id `smoke_artifact_dir` and step output `dir`.

1. Prepare step (id `prepare_smoke_artifact`, `if: always()`, `continue-on-error: true`):

```text
node scripts/prepare-smoke-artifact.ts --run "$SMOKE_RUN_DIR" --artifact "${{ steps.smoke_artifact_dir.outputs.dir }}" --github-run-id "${{ github.run_id }}" --github-run-attempt "${{ github.run_attempt }}" --commit "${{ github.sha }}" --event "${{ github.event_name }}" --runner "${{ runner.os }}-${{ runner.arch }}" --github-summary "$GITHUB_STEP_SUMMARY" --github-output "$GITHUB_OUTPUT"
```

2. Verify step (id `verify_smoke_artifact`, `if: always()`, `continue-on-error: true`):

```text
node scripts/smoke-artifact-upload-gate.ts --artifact "${{ steps.prepare_smoke_artifact.outputs.artifact_path }}" --github-output "$GITHUB_OUTPUT"
```

3. Upload step (`actions/upload-artifact@v4`): condition `if: always() && steps.verify_smoke_artifact.outputs.upload_ready == 'true'`, path `${{ steps.verify_smoke_artifact.outputs.upload_path }}`, `if-no-files-found: error`, and `include-hidden-files: true` because `.smoke-artifact-ready.json` is a hidden dotfile. No fixed workspace `smoke-artifact` path or reuse is permitted. The hidden-file upload input is owned by the workflow change.

The workflow now integrates these prepare, gate, and upload steps; the marker name stays `.smoke-artifact-ready.json`. This report does not claim remote CI or GitHub Actions execution.

## Outcome dimensions

Preparation reports independent dimensions instead of collapsing them into one boolean:

| Dimension | Where recorded | Values |
| --- | --- | --- |
| Test result | `summary.json` `testStatus` / `status`, marker `testStatus` | `passed`, `failed`, `incomplete`, or a recorded non-pass manifest status |
| Safe preparation | marker presence + `preparationStatus`, prepare `artifactReady`, exit code | `safe` only after all writes, marker creation, and full revalidation succeed; otherwise no marker / `false` |
| Artifact completeness | `summary.json` `artifactStatus`, marker `artifactStatus` / `diagnostic` | `complete`, or `incomplete` diagnostic (`diagnostic: true`) |
| Preparation failure | prepare exit code, stderr, absence of marker, `artifact_ready=false` | usage/unsafe artifact path/conflict (exit 2) or write/marker/summary failure (exit 1) |
| Upload safety | gate exit code, `upload_ready`, `upload_reason` | `true` only after independent gate revalidation; otherwise `false` with a fixed reason code |

`artifact_ready=true` means the artifact directory is safe to upload; it does not mean the tests passed or the recorded evidence was complete. `testStatus` and `artifactStatus` carry those facts.

## Readiness marker

The artifact contains `.smoke-artifact-ready.json` (allowlisted, regular, link-free, at most 64 KiB), written exclusively only after all evidence, `summary.json`, `summary.md`, and optional GitHub summary handling succeed.

Schema version 1 fields:

| Field | Meaning |
| --- | --- |
| `schemaVersion` | `1` |
| `kind` | `octoday-smoke-artifact-ready` |
| `artifactKind` | `octoday-smoke-artifact-summary` |
| `preparationStatus` | `safe` |
| `artifactStatus`, `diagnostic` | `complete`/`false` or `incomplete`/`true` (must agree with `summary.json`) |
| `testStatus`, `runId`, `source` | Sanitized test status, manifest run ID (or `null`), and validated workflow identity (`githubRunId`, `githubRunAttempt`, `commit`, `event`, `runner`) matching `summary.json` |
| `preparedAt` | ISO-8601 UTC timestamp |
| `locationDigest` | SHA-256 binding to the canonical real artifact directory path (prevents copying a marker/artifact to another directory without storing a local path in the artifact) |
| `files` | Sorted list of every other artifact file as `{ path, bytes, sha256 }`; paths must be allowlisted, unique, and exclude the marker itself |
| `fileCount`, `totalBytes` | Exact counts/sizes matching `files` |
| `contentDigest` | SHA-256 over sorted `files`: for each entry, UTF-8 bytes of `${path}\0${bytes}\0${sha256}\n` |

The marker is included in the expected file set and in `summary.json` `artifactFiles`; the gate rejects an artifact if the marker is missing, malformed, linked, or does not match the directory.

## Path, link, and overwrite safety

- Run, artifact, output, and summary paths reject NUL/control characters, filesystem roots, invalid Windows characters, trailing dots/spaces, reserved Windows names, and traversal segments.
- Existing path components are inspected with `lstat` from a trusted anchor (real OS temp directory, working directory, home, `RUNNER_TEMP`, or filesystem root). Any symbolic link or Windows junction component is rejected. `realpath` must remain inside the anchor.
- The artifact directory must be absolute, outside the repository workspace, under the OS temp directory or `RUNNER_TEMP`, and missing or an empty plain directory. It is created component by component with exclusive `mkdir`, never adopting concurrently created directories. Non-empty directories, existing files, links, and junctions are rejected without modifying or deleting existing contents. Artifact and run directories must not contain each other.
- Input reads are restricted to direct allowlisted paths below the real run directory. `lstat` checks every component, rejects links and hard links (`nlink > 1`), re-checks `fstat` after opening with `O_NOFOLLOW` where supported, and reads only bounded regular files.
- Artifact files are created with `O_CREAT | O_EXCL` (`wx` equivalent) and `O_NOFOLLOW`, so existing files are never overwritten. Subdirectories are only the allowlisted `reports/` directory.
- The optional GitHub summary and GitHub output must be regular non-link files (or a new file whose parent is an existing link-free directory). Existing content is appended with `O_APPEND`/`O_NOFOLLOW`; a directory, link, or hard link is rejected.
- Manifest-provided report and verify-log paths are resolved inside the run directory; relative `..` traversal, absolute paths outside the run, non-allowlisted subdirectories, and non-allowlisted verify-log names are rejected.

## Artifact contents and allowlist

Only these files can be written:

| Artifact file | Source | Handling |
| --- | --- | --- |
| `summary.json` | Generated | Always written. Sanitized summary with `artifactStatus`, `testStatus`, run/source identity, files, digests, counts, acceptance, selection, cleanup, verify, reports, durations, failure evidence, errors, and artifact file list (including the marker). |
| `summary.md` | Generated | Always written. Concise human-readable summary of the same facts, failure-aware. |
| `verify.log` | `<run>/logs/verify.log` when safely reachable, otherwise synthesized | Safe log is bounded, redacted, path-normalized, and copied; unsafe/oversized/escaping logs are rejected and recorded as errors while a synthesized log is written from manifest and report facts. A missing safe log or absent chain is synthesized without making an otherwise complete artifact incomplete. |
| `manifest.json` | `<run>/manifest.json` | Written when the manifest is a bounded, parseable JSON object. Top-level fields are filtered to the existing manifest schema allowlist (plus `counts`/`digests` if present); shard fields and diagnostics fields are filtered; environment fields are filtered except known schema keys and sensitive keys (redacted). |
| `reports/<name>.jsonl` | `<run>/reports/<name>.jsonl` | Direct `*.jsonl` children only (safe name pattern), each parsed line-by-line as JSON, sanitized, and re-serialized. Primary shard reports require `run_complete.complete === true`; auxiliary JSONL files (for example durations) only need valid JSON manifest lines. Non-JSONL files are ignored. |
| `.smoke-artifact-ready.json` | Generated | Readiness marker described above. Always present for a safe artifact; hashes and binds the other files and the artifact directory path. |

Never copied: `logs/shard-*.stdout.log`, `logs/shard-*.stderr.log`, notification logs, profile or user-data files, temporary directories, `node_modules`, arbitrary run files, environment dumps, and non-allowlisted report files. Manifest diagnostics `stderrTail`-style raw log tails are replaced with `[OMITTED]`.

## Sanitization, path normalization, and bounds

- Every string recursively passes through the existing `redactSensitiveText` from `scripts/browser-test-report-shared.ts` (Bearer tokens, credential key/value patterns, API key phrases, pairing codes, query secrets, headers, 24-hex identifiers).
- Object keys that name credentials (`token`, `password`, `secret`, `api_key`, `authorization`, `cookie`, `credential`, and variants) have their values replaced with `[REDACTED]`. Arbitrary top-level and nested environment dump keys are dropped by the manifest allowlist.
- Known absolute roots are normalized to placeholder tokens: manifest `root` to `<workspace>`, run paths to `<run>`, the artifact directory to `<artifact>`, OS temp to `<temp>`, home to `<home>`. Remaining absolute path fields (including values containing spaces) and embedded absolute paths are replaced with `<abs>`. Path separators in rewritten paths are normalized to `/`.
- Embedded absolute path boundaries in free text: POSIX paths starting with `/` (not `//`) at a token boundary, Windows drive paths `X:\` or `X:/`, and UNC paths `\\server\share`, `//server/share`, and `\\?\`/`\\.\` extended forms are replaced with `<abs>` regardless of surrounding prose. A token boundary stops at whitespace and the delimiters double quote, single quote, backtick, `<`, `>`, `|`, `;`, `:`, `,`, `(`, `)`, `[`, `]`, `{`, `}`, `?`, and `*`. Unquoted paths with spaces extend only across continuation tokens that contain a path separator or file extension, end the text, or end at clear punctuation; quoted paths, parenthesized stack paths (preserving an optional `:line:column` suffix), and path fields replace the whole absolute value including spaces. Single-letter slash forms such as `/s` are not treated as paths.
- Preserved non-filesystem forms: relative paths without a leading slash, known placeholders (`<workspace>`, `<run>`, `<artifact>`, `<temp>`, `<home>`, `<abs>`), web URLs (`http`, `https`, `ws`, `wss`, `ftp`) including paths inside them, and application route paths `/api/...` and `/mcp/...` in free text. `file://` URLs are replaced with `<abs>` because they name local files. Path fields are replaced with `<abs>` even if their value resembles a route path.
- Credentials are redacted before path replacement (`Bearer`, key/value secrets, API keys, query secrets, headers, 24-hex tokens), path replacement never recreates the input string, and the D reproduction keeps `token=[REDACTED]` with all four filesystem paths replaced.
- The marker is built from the already sanitized summary (`testStatus`, `runId`, `source`), contains no error text or paths (only `locationDigest`), and is validated with strict field and format checks.
- Summary, GitHub step summary, and marker include true test status, files/cases, durations, qualification (`formal`/`selected-strict`/`diagnostic`), cleanup status, verification status/mode, artifact status/path/readiness, errors, and failure evidence. A recorded `passed` manifest with missing/corrupt reports is reported as `incomplete`, never `passed`; a manifest with `failed` stays `failed` even when reports are missing.

Bounds:

| Input / artifact constraint | Limit |
| --- | --- |
| `manifest.json` | 4 MiB |
| Each JSONL report | 16 MiB |
| Total reports | 48 MiB |
| Report file count | 16 |
| Single JSONL line | 1,048,576 characters |
| Verify log | 256 KiB |
| `summary.json` / `summary.md` | 4 MiB each |
| Readiness marker | 64 KiB |
| Artifact total size / file count / directory entries | 64 MiB / 21 / 32 |
| GitHub output file | 4 MiB |
| Recorded errors / failure evidence | 200 / 100 |
| Manifest `runId` / `status` | 256 / 64 printable characters |

## Upload gate revalidation

`validatePreparedSmokeArtifact` performs a full independent filesystem pass (invoked by both prepare as a post-write self-check and by the gate in its own process):

1. Path: non-empty, absolute, no traversal segments, valid platform path characters, not a filesystem root, not inside the workspace (`cwd`/`GITHUB_WORKSPACE`), under an allowed temp root (lexical and real path), exists, plain directory, no link/junction component, real path inside the allowed roots.
2. Tree scan: bounded entry count, only regular files and the single allowlisted `reports/` directory, no symlinks/junctions/hard links/special files, real paths inside the artifact root, no unexpected or empty directories, only allowlisted file paths, required `summary.json`/`summary.md`/`verify.log`, required marker, total size limit.
3. Marker: bounded read without following links; strict schema v1 fields and value formats; `preparationStatus: safe`; `diagnostic` consistent with `artifactStatus`; `locationDigest` matches the current real artifact path; `files` sorted, unique, allowlisted, excluding marker, sizes within per-file limits; `fileCount`/`totalBytes`/`contentDigest` internally consistent.
4. File hashes: every non-marker file read through link-free bounded opens; actual path/bytes/SHA-256 list must exactly equal `marker.files`; marker must not omit or add files; total bytes match.
5. Content checks: `summary.json` is a valid object whose `schemaVersion`, `kind`, `artifactStatus`, `testStatus`, `runId`, `source`, and `artifactFiles` match the marker and directory; complete artifacts require `summary.complete === true`, empty `errors`, `manifest.json`, and at least one report; `summary.md` and `verify.log` are non-empty; `manifest.json` if present is a JSON object; every report line is a bounded JSON object and reports are non-empty.
6. Output: on success append `upload_ready=true` and `upload_path=<real artifact path>`; on failure append `upload_ready=false` and `upload_reason=<fixed code>` without `upload_path`. Any unexpected exception becomes `internal_error` and exit 1.

Fixed reason codes include `artifact_empty`, `artifact_invalid_path`, `artifact_relative`, `artifact_traversal`, `artifact_root`, `artifact_in_workspace`, `artifact_not_temp`, `artifact_missing`, `artifact_not_directory`, `artifact_link`, `artifact_escape`, `artifact_unavailable`, `unexpected_entry`, `missing_entry`, `invalid_file`, `file_link`, `file_hardlink`, `file_too_large`, `limit_exceeded`, `read_failed`, `marker_missing`, `marker_invalid`, `marker_link`, `marker_too_large`, `marker_mismatch`, `hash_mismatch`, `digest_mismatch`, `summary_invalid`, `summary_mismatch`, `location_mismatch`, `manifest_invalid`, `reports_invalid`, `verify_log_invalid`, `internal_error`, and `usage`.

## GitHub step output protocol

Both CLIs append to the file passed as `--github-output` using regular-file, link-free inspection and bounded reads:

- Prepare owns `artifact_ready` and `artifact_path`; gate owns `upload_ready`, `upload_path`, and `upload_reason`.
- New lines are appended so unrelated keys written by other steps are preserved. If the file already contains any owned key (for example a stale `artifact_ready=true` from a prior invocation), only those owned-key lines are removed and the remaining content is preserved byte-for-byte in order before appending the new values once. On failure only the false/ready-false line (and safe reason for the gate) is present; no stale true or path remains.
- Values are validated to contain no CR, LF, or NUL; only booleans, fixed reason codes, and the absolute artifact/upload path are emitted. Rejected output paths (directory, link, hard link, invalid target) fail nonzero.

## Failure-state matrix

| Scenario | Prepare exit | Marker | `artifact_ready` | Gate result | Upload |
| --- | --- | --- | --- | --- | --- |
| Complete evidence, tests passed | 0 | valid, `complete`/`safe` | `true` + `artifact_path` | `upload_ready=true` | allowed |
| Complete evidence, tests failed (cleanup/verify may fail) | 0 | valid, `complete`/`safe`, `testStatus: failed` | `true` + `artifact_path` | `upload_ready=true` | allowed |
| Missing run, corrupt manifest, missing/corrupt report, truncated report, bounded oversized input | 1 | valid diagnostic, `incomplete`/`safe`, `diagnostic: true`, exact files | `true` + `artifact_path` | `upload_ready=true` | allowed as explicit safe diagnostic |
| Unsafe run input (junction/link/hard link/path escape/root/invalid path) | 1 (or 2 for usage) | none | `false` only | `upload_ready=false` (`marker_missing`) | rejected |
| Artifact path relative/traversal/root/in workspace/not temp file/link/non-empty/concurrent conflict | 2 | none (artifact untouched) | `false` only | `upload_ready=false` | rejected |
| Evidence write, summary write, marker write/validation, or GitHub summary failure | 1 | none or invalid | `false` only | `upload_ready=false` | rejected |
| Gate: missing/empty/relative/traversal/root/workspace/non-temp/file/nested path | n/a | n/a | n/a | `upload_ready=false`, exit 1 or 2 | rejected |
| Gate: missing marker, invalid marker, extra/missing file, extra directory, modified file, hash mismatch, modified digest, marker copied to another directory/artifact, link/junction/hard link, report/manifest/summary invalid | n/a | tampered/missing | n/a | `upload_ready=false` with fixed reason, exit 1 | rejected |
| Gate: valid artifact with stale `upload_ready=true`/`upload_path` in output | n/a | valid | n/a | output replaced once with true/path; stale owned keys removed | allowed |

Safe diagnostic design: an incomplete artifact is uploadable only when prepare completed all writes without unsafe input, wrote a valid marker with `preparationStatus: safe`, `artifactStatus: incomplete`, `diagnostic: true`, and the exact allowlisted file set hashes and directory binding validate in the gate. It contains only generated, sanitized summary/markdown/verify-log (plus any safely parsed/sanitized manifest/report evidence), never raw inputs or logs. Any unsafe input, preparation error, or missing/invalid marker fails closed.

## Verification evidence

Run on 2027-01-02 on the local Windows 11 host (Node v24.15.0), using isolated temporary fixtures that were removed after each run:

- `node --test tests/smoke-artifact.test.ts` — 50 tests passed, 0 failed (about 16.9 s; 1 conditional file-symlink subtest skipped with an `EPERM` diagnostic on this Windows host; junction and hard-link cases ran).
- `pnpm build` (`tsc --noEmit && vite build`) — exit 0.
- Direct isolated CLI checks in temporary directories (removed afterward): prepare on a missing run wrote a safe diagnostic marker and `artifact_ready=true`/`artifact_path=<temp artifact>` then exited 1; the gate accepted that path with exit 0 and `upload_ready=true`/`upload_path=<temp artifact>`; the gate on an empty path exited 1, preserved the pre-existing `keep=value` line, removed stale `upload_ready=true`/`upload_path=/stale/path`, and wrote `upload_ready=false` with `upload_reason=artifact_empty`. The temporary directory was removed and confirmed absent. No remote CI or GitHub Actions run was executed.

Covered cases: complete passing artifact with marker schema, hashes, digest, path binding, redaction, no raw/secret/workspace/run leakage, and step summary; embedded POSIX/UNC/drive path redaction (including the independent-review reproduction `db at /srv/secret/octoday.sqlite and /opt/data/profile.json failed for user; unc \\fileserver\share\private.db and C:\Users\someone\AppData\db.sqlite token=leak-secret`), quoted/unquoted/parenthesized/field paths with spaces, and preservation of relative paths, `/api/...`/`/mcp/...` routes, URLs, and redacted credentials; failing run with failure evidence and cleanup failure still marked complete/ready and uploadable; missing-run, corrupt-manifest, and missing-report safe incomplete diagnostics uploadable; unsafe report-path escape no marker and rejected; non-empty/stale directory, relative/workspace/root artifact path, and artifact reuse rejection without overwrite; GitHub output preserving unrelated keys, removing stale owned keys, and emitting each key once on success/failure; gate success and fail-closed cases for missing/empty/relative/traversal/root/workspace/non-temp/file/nested paths, missing marker, extra files/directories/reports, missing required file, modified file hash, tampered marker fields/digest, marker copied to another directory or artifact, artifact root junction, reports junction, file symlink (conditional), hard link, multiple workflow runs/attempts with distinct paths and no mixing, gate without `--github-output`, and gate stale-output replacement.

## Limitations and unverified items

- File-level symbolic links could not be created in this Windows environment without elevation (`EPERM`); the artifact file-symlink subtest was conditionally skipped (reported as a diagnostic). Directory junction rejection, hard-link rejection, path-traversal/escape rejection, and the file link-check code path were exercised with junctions/hard links and code inspection. On POSIX or a Windows environment with file-symlink privilege, the file-link case should run unchanged.
- The readiness marker is an integrity/consistency and directory-binding marker, not a cryptographic signature: there is no CI secret or key. It prevents stale/partial/mixed/accidental/tampered-without-rewriting artifacts and marker copying, but a malicious actor who can write arbitrary files at the exact same directory path could forge a self-consistent marker and files. The trust boundary is the local runner temp directory generated and owned by the prepare step.
- The artifact is a diagnostic/evidence bundle, not a formal acceptance artifact. Qualification is copied from the manifest/selection; a smoke pass never counts as formal acceptance.
- Residual gate-to-upload TOCTOU window: the artifact directory is created under runner temp before tests run, and the gate validates it in a separate step before `actions/upload-artifact` reads it. A same-user process on the runner could modify the directory between gate validation and upload; the trust boundary is the isolated same-user runner temp directory and per-attempt directory naming. The gate closes stale/partial/mixed/reused artifacts and detects tampering present at gate time, not concurrent replacement after validation. This limitation is accepted and documented for the workflow review.
- Hidden marker upload: `.smoke-artifact-ready.json` is a dotfile and requires `include-hidden-files: true` on the upload step; that workflow input is owned by the workflow change (Agent C) and is not modified in these files.
- The workflow integration contract is now implemented by the workflow change; this work did not modify `.github/workflows/engine-matrix.yml` and remote CI/GitHub Actions execution remains unverified locally.
