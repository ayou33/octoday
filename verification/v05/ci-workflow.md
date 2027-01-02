# V05 CI workflow hardening and validation

Status: P1-1, P1-2, and P1-3 implemented and locally verified; P0-2 workflow wiring integrated. Real GitHub Actions execution and the 20-run observation remain pending (0/20 samples; no remote CI or repository settings were changed).

Scope of this change: `.github/workflows/engine-matrix.yml`, `scripts/ci-browser-preflight.ts`, `tests/ci-browser-preflight.test.ts`, `tests/ci-workflow.test.ts`, and this report. The raw actionlint evidence is in `verification/v05/raw/ci-workflow-actionlint.log`. No `package.json`/lockfile change, new dependency, permanent binary, workflow permission change, or GitHub setting change was made. The artifact preparation/gate scripts are owned by the P0-2 implementation and were not edited here; the workflow and tests integrate their documented CLI contract.

## Workflow state

Triggers (`push`, `pull_request`, `workflow_dispatch` without filters), `permissions: contents: read`, no `pull_request_target`, no secrets or `GITHUB_TOKEN`, and pinned official actions (`actions/checkout@v6`, `actions/setup-node@v6`, `actions/upload-artifact@v4`, checkouts with `persist-credentials: false`) are preserved.

### Regression (unchanged, blocking)

Three-platform matrix `windows-latest`, `macos-latest`, `ubuntu-latest`, `fail-fast: false`, `timeout-minutes: 15`, no `needs`, no job- or step-level `continue-on-error`: checkout, Node 24, `npm install --global pnpm@12.5.1`, `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm test`. This remains the blocking multi-platform build/test gate.

### Style (P1-2 observation boundary)

- Matrix and steps are unchanged: three platforms in parallel with regression, `fail-fast: false`, `timeout-minutes: 10`, same checkout/setup/pnpm/frozen-install prefix, and the real `pnpm style:check` command with no `if` downgrade or exit-code swallowing inside the step. `style` has no `needs` and regression does not wait for style.
- The job now has job-level `continue-on-error: true` so style results are observation-only/non-blocking while the real three-platform baseline is unverified. The command still runs, a non-zero exit stays visible as a job failure annotation, and step-level failures are not hidden.
- Promotion to a required gate is **pending**: it requires a recorded real three-platform `pnpm style:check` baseline (Windows, macOS, Ubuntu) and a separate, explicit decision/authorization. Nothing in this change promotes or enforces style as required. No GitHub branch-protection or required-check setting was touched.

### Browser smoke (P1-1 preflight and P0-2 artifact contract)

`browser-smoke` remains Linux-only (`ubuntu-latest`), `timeout-minutes: 15`, job-level `continue-on-error: true` (observation-only), no `needs`, and no job-level permissions. `SMOKE_RUN_DIR` is unchanged.

Step sequence after the checkout/setup/pnpm/frozen-install prefix:

1. **Prepare unique smoke artifact directory** (`id: smoke_artifact_dir`) runs before build/smoke so it is still created if a later step fails:
   `base="${RUNNER_TEMP}/octoday-smoke-artifact/${GITHUB_RUN_ID}/${GITHUB_RUN_ATTEMPT}"`, `mkdir -p "$base"`, `dir="$(mktemp -d "${base}/XXXXXX")"`, `echo "dir=$dir" >> "$GITHUB_OUTPUT"`. The artifact is never staged in a workspace `smoke-artifact` directory.
2. `pnpm build` runs once.
3. **Browser preflight** (P1-1): `node scripts/ci-browser-preflight.ts --platform linux --github-env "$GITHUB_ENV" --github-summary "$GITHUB_STEP_SUMMARY" --github-output "$GITHUB_OUTPUT"`. It has no `if` and no `continue-on-error`, so a preflight failure is a visible failed step; the smoke step then does not run with an unknown browser. Only this Linux smoke job runs the preflight; regression and style do not.
4. **Run browser smoke** keeps its exact serial command `pnpm test:browser:smoke --out "verification/v05/raw/ci-smoke/run-${{ github.run_id }}-${{ github.run_attempt }}"` with no `if` and no step-level `continue-on-error`, so the test step retains its real exit code.
5. **Prepare smoke artifact** (`id: prepare_smoke_artifact`, `if: always()`, `continue-on-error: true`) invokes `node scripts/prepare-smoke-artifact.ts --run "$SMOKE_RUN_DIR" --artifact "${{ steps.smoke_artifact_dir.outputs.dir }}" ... --github-summary "$GITHUB_STEP_SUMMARY" --github-output "$GITHUB_OUTPUT"` with the existing GitHub metadata arguments.
6. **Verify smoke artifact** (`id: verify_smoke_artifact`, `if: always()`, `continue-on-error: true`) invokes `node scripts/smoke-artifact-upload-gate.ts --artifact "${{ steps.prepare_smoke_artifact.outputs.artifact_path }}" --github-output "$GITHUB_OUTPUT"`.
7. **Upload smoke artifact** uses `actions/upload-artifact@v4` with `if: always() && steps.verify_smoke_artifact.outputs.upload_ready == 'true'`, `path: ${{ steps.verify_smoke_artifact.outputs.upload_path }}`, name `browser-smoke-${{ github.run_id }}-${{ github.run_attempt }}`, `retention-days: 7`, `if-no-files-found: error`, and `include-hidden-files: true`. The hidden-files opt-in is required because upload-artifact@v4 excludes dotfiles by default and the sanitized bundle contains the `.smoke-artifact-ready.json` marker referenced by `summary.json`; without it, the downloaded bundle would omit that marker. Upload still requires exact equality with `'true'` from the fail-closed gate, so an unset/unknown/false output or a failed prepare/verify step cannot upload; there is no unconditional or workspace-path upload.

Step-level `continue-on-error` is limited to `prepare_smoke_artifact` and `verify_smoke_artifact` (both under `always()`), which allows the gate decision and summary to be attempted without hiding the test step's real failure. Job-level `continue-on-error` remains only on `style` and `browser-smoke` observation jobs.

### P1-1 Linux browser preflight implementation

`scripts/ci-browser-preflight.ts` probes explicit candidate executables only; it never installs a browser, searches `PATH`, or runs a package manager. Candidate paths align with the repository harness/runner lists (`/usr/bin/google-chrome`, `/usr/bin/chromium`, `/usr/bin/chromium-browser`, and `/opt/google/chrome/google-chrome` for Linux; the documented Chrome/Edge paths for Windows and Chrome for macOS).

For each candidate it checks: regular file existence, execute permission bits on non-Windows platforms, executable header matching the target platform (ELF for Linux, PE/MZ for Windows, Mach-O/fat for macOS, or a `#!` wrapper), preserves an explicit `--browser` / `OCTODAY_BROWSER` / `FRONT_DAY_BROWSER` override as the single candidate, then launches `<browser> --version` and parses the version. It records browser name, version, source (`cli`, `env:OCTODAY_BROWSER`, `env:FRONT_DAY_BROWSER`, or `candidate`), platform, and path.

On success it appends `OCTODAY_BROWSER=<verified path>` to the file passed to `--github-env` (`$GITHUB_ENV`), appends step outputs (`browser_path`, `browser_name`, `browser_version`, `browser_source`, `browser_platform`, status), writes a Markdown summary to `$GITHUB_STEP_SUMMARY`, and verifies that the runner's resolution equals the selected path. This is the same environment-precedence mechanism honored by `tests/support.ts` `browserPath()` and `scripts/browser-tests.ts` `detectBrowser()`, both of which read `process.env.OCTODAY_BROWSER || process.env.FRONT_DAY_BROWSER` before fallback candidates; therefore the run uses the exact verified executable.

Failures exit non-zero (usage errors exit 2) with an explicit classification: `missing`, `not_executable`, `platform_mismatch`, `launch_failed`, `version_failed`, `path_mismatch`, or `env_write_failed`. On failure no `OCTODAY_BROWSER` value is written, the failure is recorded in outputs/summary when paths are available, and stderr reports the code and candidate detail.

The implementation accepts injectable filesystem, header, version-probe, runner-resolution, and append dependencies with a `--platform` override, so Linux execution-bit and header behavior is deterministically tested on Windows using temporary fixtures without real Linux binaries. The CLI is also exercised end-to-end with the current Node binary as a real executable candidate.

## P1-3 credible workflow validation

Official validation was re-run after adding `include-hidden-files: true`, with pinned release tooling installed only in a temporary directory outside the repository (`C:\Users\ayooo\AppData\Local\Temp\tmp.xqPNQRMoYu`), and removed after verification:

- actionlint `v1.7.12` (`windows_amd64` release ZIP). Computed SHA-256 `6e7241b51e6817ea6a047693d8e6fed13b31819c9a0dd6c5a726e1592d22f6e9` matched the official `actionlint_1.7.12_checksums.txt` entry.
- ShellCheck `v0.12.0` (`windows.zip` release) passed to actionlint via `-shellcheck`.

Real command and result (full evidence in `verification/v05/raw/ci-workflow-actionlint.log`):

```
actionlint -no-color -shellcheck <temp>/shellcheck/shellcheck.exe .github/workflows/engine-matrix.yml
exit=0
```

actionlint reported zero findings for `.github/workflows/engine-matrix.yml` with ShellCheck integration enabled (including recognition of the upload-artifact@v4 `include-hidden-files` input), in addition to (not replacing) the repository structural tests. The temporary tool directory and archives were deleted afterwards; no binary, archive, or dependency was committed. The repository has no permanent actionlint dependency. `tests/ci-workflow.test.ts` includes an optional actionlint test that runs only when `ACTIONLINT_BIN` (and optionally `SHELLCHECK_BIN`) is supplied in the environment; normal test runs require no network and no external binary.

Structural tests in `tests/ci-workflow.test.ts` retain the dependency-free indentation-aware YAML subset parser and now verify: workflow/job/step syntax and ordering; triggers and permissions; three-platform regression matrix and commands; style matrix, real command, and observation-only boundary comment/flag; smoke job Linux runner, serial and single-build ordering, unique runner-temp artifact directory shell steps (`RUNNER_TEMP`, `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`, `mktemp -d`, `dir=` output); balanced `${{ }}` delimiters and earlier-step output references; exact prepare/verify/upload command and `always()`/`upload_ready == 'true'` wiring; fail-closed upload path, missing-file behavior, and `include-hidden-files: true` so the ready marker is bundled; no workspace `smoke-artifact` staging/upload; no secrets/write permissions/extra actions; only pinned action versions; no browser installs or guessing commands; existing referenced scripts (`ci-browser-preflight.ts`, `prepare-smoke-artifact.ts`, `smoke-artifact-upload-gate.ts`) and package entries; and the runner/harness `OCTODAY_BROWSER` precedence used by preflight.

## Local test and type-check results (2027-01-02)

Without external tools (no network, no actionlint binary):

```
node --test tests/ci-workflow.test.ts tests/ci-browser-preflight.test.ts
tests 24, pass 24, fail 0, skipped 0
```

With temporary tool binaries supplied through environment variables:

```
ACTIONLINT_BIN=<temp>/actionlint/actionlint.exe SHELLCHECK_BIN=<temp>/shellcheck/shellcheck.exe \
  node --test tests/ci-workflow.test.ts tests/ci-browser-preflight.test.ts
tests 25, pass 25, fail 0, skipped 0
```

`node_modules/.bin/tsc --noEmit` exited 0 after the P0-2 scripts and these changes were in place.

## Limits and residual risks

- **Remote CI has not run for this change.** GitHub Actions runtime behavior, hosted `ubuntu-latest` Chrome availability/version, action tag resolution, artifact upload service behavior, and real job annotations remain unverified; observation samples remain 0/20 and promotion of smoke to required status is not eligible. No remote workflow, branch protection, or required check was modified.
- **Style promotion is pending.** The style job is intentionally observation-only; a green real three-platform baseline and a separate decision are still required before making it blocking.
- **Actionlint scope.** actionlint with ShellCheck verifies workflow schema, expressions, action inputs, and shell snippets, but cannot prove runtime runner contents, actual browser binary/version on GitHub's Linux image, or remote artifact behavior. The structural YAML parser is a deliberate subset, not a full YAML implementation; actions/expressions/schema confidence comes from actionlint when run with the optional environment variables and from the real run recorded in the raw log.
- **Platform coverage of preflight tests.** Linux execute-bit and ELF checks are exercised through deterministic injected platform/filesystem probes and fixtures on this Windows host, not by booting a Linux runner. The preflight's real `--version` launch was exercised with the local Node executable, not a real Chrome installation.
- **P0-2 scripts.** `scripts/prepare-smoke-artifact.ts` and `scripts/smoke-artifact-upload-gate.ts` are owned by the P0-2 change; this work verifies workflow wiring and script existence/CLI text, not the internal artifact sanitization/gate logic beyond their own tests.
- **Observation campaign.** The 20 valid first-attempt GitHub Actions smoke runs, timing budget, failure handling, and promotion decision remain outside this task and are still pending.
