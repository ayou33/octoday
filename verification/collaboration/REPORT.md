# Iteration Collaboration · Technical Verification Record

> Translated from the original Chinese report. Commands, captured output, identifiers, and recorded test names are preserved verbatim.

**Date** 2026-12-21<br>
**Scope** [Iteration collaboration plan](../../docs/features/iteration-collaboration/README.md) Section 7 technical verification 1–4<br>
**Constraints** Formal business code, page navigation, APIs, production database schema, and existing services were not modified; all verification implementation is under `verification/collaboration/`, using independent ports, temporary data directories, and a temporary SQLite database; the new dependency `sharp@0.35.6` is installed only in this directory.

## How to run

```text
cd verification/collaboration
npm install
npm test
```

Type check (reusing root TypeScript):

```text
pnpm exec tsc --noEmit --target ES2024 --module ESNext --moduleResolution Bundler \
  --allowImportingTsExtensions --strict --skipLibCheck --erasableSyntaxOnly \
  --verbatimModuleSyntax --lib ES2024,DOM,DOM.Iterable verification/collaboration/*.ts
```

## Automated results

`node --test` has 20 items, all passing (about 3.7 seconds); the type check above passes. The verification code did not modify `package.json`, `pnpm-lock.yaml`, `shared/`, `server/`, `src/`, or `tests/`.

| Technical verification | Covered cases | Result |
| --- | --- | --- |
| 1 HTTPS, mobile access path, address/session and identity recovery | Local CA/server certificates (DNS SAN, IPv4/IPv6 SAN, fingerprint, re-issuance, custom certificate override and mismatch); HTTPS trust and hostname verification; invitation landing page does not consume the invitation; CSRF/Origin/Host checks; persistent-login and temporary-access Cookie attributes; screenshot submission and attachment download; 404 isolation for another browser on the same IP; shared-browser identity confirmation and explicit sign-out; 30/90-day and 2-hour session limits; 24-hour invitation recovery, replacing old invitations, preventing identity merging, revoking old sessions, not restoring revoked authorization; global disable | Passed (automated) |
| 2 Independent listener, permission isolation, backup restore, data directory switching | LAN listener rejects workbench API/MCP/SSE/source/environment files; serves only the independent collaborator shell and collaboration APIs; existing workbench still listens on loopback and rejects non-loopback Host; migration fully preserves identities, authorizations, pending requests, versions, source associations, and attachments, invalidates old credentials in the target database, writes a protection marker to the old directory and prevents using it as an entry point again, private keys are not copied; migration interruption recovery (rollback on validation failure, idempotent completion of preference failure after old-database protection, recovery after interruption following commit, both sides blocked while state is unknown); backup does not revoke source sessions and contains no private keys; restore retains business data and invalidates old credentials; corrupted attachments are rejected by collaboration integrity checks | Passed (automated) |
| 3 Combined processing, candidate elements, and single transaction | Candidate elements participate in preview before being persisted; external `/verify-fix` text is not expanded, explicit owner instructions are expanded; snapshot preview matches the saved result; tasks are saved as `saved`/`started: false` with no queued execution; target images are copied and then independent of collaboration attachment cleanup; idempotent retry and notifications fire only after commit; collaborator updates/withdrawals, configuration changes, and read-only conflicts are all rejected with no partial results; injected failures cover element writes, task writes, and processing-record writes, rolling back the transaction completely; collect-only, convert-only, status mapping, and source association | Passed (automated) |
| 4 External content isolation, screenshot storage | Source-range unknown filling, rejection of out-of-range/overlap, edit mapping and undo/redo, UTF-16/Chinese/emoji offsets; ordinary tasks still automatically expand slash commands, collaboration tasks expand only confirmed explicit instructions; external/unknown sources, configuration digest changes, and unconfirmed external parameters all pause expansion and can be re-confirmed; PNG/JPEG/WebP normalization, EXIF orientation correction (6→rotate and swap width/height), removal of EXIF/orientation metadata, format/byte/dimension limits, animated header detection; global image queue concurrency/queue limit/memory budget/timeout release; dual-quota concurrent reservation and re-check at commit, release on failure, version reuse counted once, retention-period cleanup for temporary/withdrawn/project-deletion items, request text retained after cleanup, passed originals retained until project deletion, task images independent | Passed (automated) |

## Key implementation locations

- `tls.ts`: pure Node.js generation of RSA local CA and server certificates (including SAN), with no dependency on external certificate tools.
- `listener.ts`: independent HTTPS listener, independent collaborator entry point and static resources, Host/Origin/CSRF, Session Cookie, rate limiting, and collaboration routes; rejects workbench paths.
- `service.ts`: identity, multi-iteration authorization, temporary/persistent login, recovery, request versions, attachment quotas/reservations/cleanup, source association, and auditing.
- `migration.ts`: migration phase records, old-database protection, target validation, credential invalidation, recovery, and backup/restore validation (reuses existing `Store`, `createBackup`/`prepareRestore`).
- `review.ts`: candidate-element preview and single-transaction commit (reuses existing `planRun`, `preparePrompts`, `Store.writeRun`, `Store.transaction`).
- `provenance.ts` / `provenance-types.ts` / `explicit-snapshot.ts`: source-range and explicit-instruction validation, parameter-source confirmation, edit mapping.
- `images.ts`: `sharp` decoding/orientation correction/normalization, animated header detection, global processing queue and budget.
- `helpers.ts` and `*.test.ts`: test fixtures and four groups of automated verification.

## Uncovered items or items requiring action before the first release

1. **Real phone first-time access not performed**: automation covers certificates, SAN, TLS trust failure, hostname and Cookie attributes, and the same API flow used by phones, but actual certificate installation, full trust, removal, and `.local`/mDNS resolution on iOS Safari / Android Chrome still require manual verification on two real devices. Suggested steps: run the independent listener → obtain and verify the CA certificate and fingerprint through local channels → install and trust on the phone → open the invitation link and confirm identity → submit a request with a screenshot → switch networks/hotspot to verify the session → remove the certificate and confirm rejection. Results must be stored separately from the automated records above.
2. **Real two-device and cross-device IP changes not performed**: multiple browsers on the same IP are covered by automation; a real LAN two-device setup, host IP change, and entry-point pause after custom-certificate mismatch require on-site recording.
3. **Not yet integrated into the formal workbench**: per verification constraints, the data-directory switch in `server/index.ts`, restore validation and credential invalidation in `server/storage/backup.ts`, and the single-transaction collaboration write hook in `server/storage/index.ts` were not modified; `migration.ts` / `review.ts` verified the required protocol and feasibility using existing modules. Before the first release, migration protection/invalidation checks, backup collaboration integrity checks, and the combined commit hook must be wired into the formal path, with corresponding regression tests added.
4. **Collaborator editor range maintenance not integrated into the formal rich-text editor**: server-side validation and pure-function edit mapping (including undo/redo and image/Chinese input-method offset cases) have been verified; the first release needs to integrate source-range and explicit-instruction recording into the existing ProseMirror editor, and verify the prompt optimizer, draft recovery, and queued continuation.
5. **Image dependency evaluation**: `sharp@0.35.6` is installed in an isolated directory; platform binary download is about 8.7 MB, and `node_modules` is about 30 MB (including the wasm fallback). This round verified EXIF orientation correction and metadata removal; the first release needs to check package size, installation method, and startup time on each target platform. Constructed animated PNGs are rejected by `sharp` decoding before reaching header detection; APNG/WebP animated header detection logic has been verified separately.
6. **Automated test helpers**: existing `tests/support.ts` still waits only for `http://127.0.0.1:端口`. This round started the HTTPS listener and certificates itself in isolated tests; the first release needs to add LAN listener ports, HTTPS test certificates, and test-specific bind-entry parameters to the test helpers.
7. **Other boundaries to verify for the first release**: migration notice copy and old-directory manual cleanup UI, backup sensitive-data notice, collaboration quota usage screen in storage management, and certificate expiry reminder and rotation screens are not yet implemented; this round covers protocol and backend constraints.
