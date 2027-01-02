# V04.1 Final Evidence Safety (P0-2)

Status: Implemented and verified for `scripts/run-regression-tests.ts` and `tests/run-regression-tests.test.ts`.

## Problem fixed

`--evidence <file>` used the requested destination directly as the Node reporter output, removed any existing target before spawning tests, and appended `wrapper_complete` directly to that path. It could delete/overwrite a pre-existing file (for example `README.md`), follow links, or append to a path replaced during the run.

## Implementation

`scripts/run-regression-tests.ts` now:

- Validates the evidence destination before creating any scratch file or spawning tests: non-empty/NUL/blank checks, absolute/relative normalization, filesystem-root and trailing-separator rejection, Windows reserved/invalid-name rejection, symlink/junction component scan, existing target rejection (regular, empty, old, corrupt, directory, hard link, alias), ancestor link rejection, existing-directory/writable-parent checks, and protected-path checks (Git internals, source/config directories and files, `verification/collaboration`). Any rejection returns exit code 2 without starting tests or touching the target.
- Creates a private scratch directory and exclusively created (`wx`) scratch evidence file inside the target's parent directory, and points Node's reporter at that private file. No test process ever writes to the destination path.
- Verifies the scratch directory/file identity (`dev`/`ino`, with `birthtimeMs` fallback), regular-file status, and link count before appending `wrapper_complete` through an owned file descriptor. Replaced/deleted/symlinked scratch paths fail without writing to the replacement.
- Publishes the completed evidence file only at the end using an exclusive hard link (`linkSync`), after re-checking that the destination does not exist. It never removes, renames, truncates, or appends to an existing destination; concurrent losers fail with `EEXIST` and leave the winner intact.
- Cleans the private scratch path on normal and error paths (including spawn errors, publish failures, and self-signal exit), and returns nonzero when evidence append/publish fails even if the child exited 0.

Valid new local/full evidence, JSONL schema, reporter output, structured validation, child stdout/stderr/exit propagation, resource cleanup, and default `pnpm test` behavior are unchanged.

## Tests

`tests/run-regression-tests.test.ts` now includes:

- Refusal to overwrite existing evidence (old stale-deletion test replaced) with unchanged content/hash.
- Rejection before test start (marker test not run) for existing regular/README/empty/valid-old/corrupt evidence, directories, target junction, target file symlink where available, junction parent and nested junction component, existing hard link, Git internals, protected source/config/docs/collaboration paths, missing parent, file parent, invalid arguments (trailing separator, root, empty option, option value missing, NUL, blank, Windows reserved/trailing-dot names), and non-writable parent (POSIX only).
- Brand-new relative and absolute evidence creation validated as local structured evidence.
- Target replacement during the run (regular file and junction) leaving the replacement untouched, returning nonzero, and cleaning scratch.
- `wrapper_complete` failure via deleted or junction-replaced scratch file: nothing published, victim untouched, scratch removed, nonzero exit.
- Two concurrent real wrapper processes on the same new path: exactly one success, winner evidence validates with one run ID, loser fails without corrupting the winner, no scratch left.
- Failing and abruptly crashing children still publish the wrapper trailer, leave unrelated files hash-identical, and leave no scratch files.

Commands run (2027-01-01):

```text
node node_modules/typescript/bin/tsc --noEmit
TSC_OK

node --test tests/run-regression-tests.test.ts
tests 18
pass 17
fail 0
skipped 1
```

The one skipped case is the read-only parent permission test on Windows (`skip: process.platform === 'win32'`); Windows filesystem permissions do not enforce read-only directory write denial in this environment. All other cases passed with 0 failures.
