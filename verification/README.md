# Verification evidence and retention

Keep runnable tests, helpers, reusable probes, independent verifiers, phase summaries and selected evidence under version control. The [pre-cleanup snapshot](https://github.com/ayou33/octoday/tree/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification) contains the original V01–V05.1 runs. Historical paths and commands in phase notes refer to that snapshot. To inspect an archived file locally, use `git show d9080b0:verification/v04/build.log` with the desired path. For a complete archived directory, use a separate checkout of that revision.

## Retained inputs

- The collaboration suite and shared helpers participate in full Node regression. Keep the other feature probes and the [T01 verifier](t01/independent-final-review.ts) with their owners.
- The [V01 failed run](v01/raw/browser-serial/run/manifest.json) exercises real failure selection in [rerun tests](../tests/browser-test-rerun.test.ts). Keep the V01/V02 UI probes in place for their relative imports.
- The [V04 replay expectations](v04/raw/replay/expectations.json) preserve the original selection criteria. The [V05.1 integrated report](v05/raw/v051-final-full-fallback/report.json) and its run directory preserve final acceptance evidence for that snapshot.
- The [estimate baseline](../scripts/verification-durations.json) contains milliseconds per repository-relative test path. It preserves the prior V01 Node aggregation for 121 files and historical browser maxima for 53 files. Three redacted duplicate browser paths were excluded. To refresh, review per-file measurements from complete runs, edit only the corresponding numeric entries and compare representative plans. Missing measurements remain unknown. This file affects estimates only. Browser shard scheduling still accepts its own explicit duration source.

## New runs

Use fresh temporary output directories or unique subdirectories of `verification/local/`. CI publishes sanitized artifacts. New raw outputs are ignored. Review any intentional additions individually for stable paths, permissions and sensitive data. Never reuse a report directory. Keep conclusions, revision, commands, coverage gaps and a reproducible reference in the phase notes. Existing tracked fixtures stay tracked.

Formal regression still requires `pnpm test` and `pnpm test:browser:serial`. Use [the developer guide](../docs/development.md) for scope and qualification rules.

## Retention cleanup acceptance

Closed against the working tree based on `d9080b0`. The cleanup removed 1,284 archived files. All 174 usable duration entries matched an independent reconstruction from 65 archived inputs. Four explicit plans (task dialog, guest client, development guide and planner) retained their checks, selection, fallback and estimates apart from source labels. Local links and pinned archive targets were checked against the working tree and Git tree respectively.

- `pnpm verify:affected` selected full fallback. Type checking, build, style, workspace coverage and cleanup passed. Its full serial browser run `verify-myenx7ov-3ca81264` qualified with 53 files and 123/123 cases. The combined command exited 1 because the Node suite had six failures and one cancellation. Observed symptoms included agent initialization timeouts and an HTTP 503. The cause was not established.
- The second full Node run passed the earlier failures but the Cursor trust file exited with Windows code `3221226505`. The isolated file passed 1/1. Keep tracking the [Windows process stability issue](v03/node-concurrency.md) on recurrence.
- The subsequent default `pnpm test --evidence <fresh-file>` run `node-myep3k5e-f81aa0263eff` passed 1,015/1,015 cases across 137 files. Both full suites passed independent evidence validation with no skipped, cancelled or timed-out cases in the accepted runs. This closeout uses separate complete runs and preserves the original failed combined result.
