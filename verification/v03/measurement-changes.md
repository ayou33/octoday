# V03 Environment Measurement: Browser Version Detection

Date: 2026-12-31. Scope: browser version capture in `environment.browserVersion`
and `environment.browser.version`. No test selection, scheduling, verification
policy, or exit-code behavior was changed.

## Problem

`detectBrowser()` in `scripts/browser-tests.ts` only parsed a dotted version
from a path segment. Windows Chrome and Edge install paths
(`.../Application/chrome.exe`, `.../Application/msedge.exe`) have no version
segment, so `environment.browserVersion` was always `null` on Windows.

## Change

Files changed:

- `scripts/browser-tests.ts`: added pure version helpers and a bounded,
  read-only metadata probe used during `captureEnvironment()`.
- `tests/browser-test-environment.test.ts`: new deterministic unit tests using
  in-memory fixtures and injected probes; no real installed browser is
  required.
- `verification/v03/measurement-changes.md`: this record.

Detection order for the selected browser path:

1. Version segment in the browser path (existing behavior preserved).
2. Version segment in the resolved `realpath` target (POSIX symlinks).
3. Platform metadata when the browser executable exists:
   - Windows: read `FileVersionInfo` (`ProductVersion`, then `FileVersion`) via
     `powershell.exe` with a 5s timeout and 16 KiB output cap. The path is
     passed through an environment variable (`OCTODAY_BROWSER_VERSION_PROBE`),
     not interpolated into the script, and the target executable is never
     launched. Falls back to the highest numeric sibling version directory
     (for example `Application/131.0.6778.86/`).
   - macOS: read `Contents/Info.plist` from the enclosing `.app` bundle
     (bounded to 256 KiB) and parse `CFBundleShortVersionString`, then
     `CFBundleVersion`.
   - Linux: read bounded `version`, `product_version`, or `VERSION` files next
     to the executable and resolved target.
4. Any failure, missing file, unsupported platform, or unparsable metadata
   returns `null` without throwing.

The existing manifest fields and shapes are unchanged: `browser` still records
`name`, `path`, `exists`, `version`, and `source`; top-level `browserVersion`
now receives the resolved version where available. No dependencies were added.
A direct-invocation guard was added to the module entry point so the pure
helpers can be imported by the unit test without running the runner; `node
scripts/browser-tests.ts --help` still exits 0.

## Verification

Commands run:

```text
node --test tests/browser-test-environment.test.ts
pnpm exec tsc --noEmit
node scripts/browser-tests.ts --help
```

Results:

- `tests/browser-test-environment.test.ts`: 10 passed, 0 failed. Covers path
  parsing, bounded metadata text parsing, numeric version-directory selection,
  XML plist parsing, Windows resource metadata, Windows sibling-directory
  fallback, macOS plist lookup, Linux metadata lookup, symlink realpath
  resolution, missing browsers, unsupported platforms, and throwing probes
  (non-fatal).
- `pnpm exec tsc --noEmit`: passed with no output.
- `node scripts/browser-tests.ts --help`: exit code 0 (direct invocation
  unaffected).
- Read-only real-machine check on Windows 11 (not part of the unit test):
  Chrome resolved `159.0.8154.113` and Edge resolved `159.0.4402.78` via
  `windows-file-version` in about 250 ms each.

Full browser suites and `pnpm build` were not run for this change.

## Residual limits

- Linux browser packages that do not ship a version file next to the
  executable (including Playwright's bundled `chromium-<revision>` layout)
  still record `browserVersion: null`; detecting those would require executing
  the browser or adding a dependency, which this change intentionally avoids.
- Binary macOS `Info.plist` (`bplist00`) is not parsed; XML plists such as
  Chrome and Edge are supported.
- Windows metadata probing depends on `powershell.exe` being available. If it
  fails, the sibling version-directory fallback is used; if that is absent or
  stale, the version may be `null` or reflect the newest versioned sibling
  directory.
- Older manifests remain readable, but a baseline captured before this change
  on Windows recorded `browserVersion: null`, while new runs record the actual
  version. Baseline identity comparison will therefore report the now-observable
  environment change and requires a fresh baseline, as with any environment
  change.
