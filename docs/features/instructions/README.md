# Instructions and Skills

Status: Implemented

[Module index](../README.md)

Maintain `/` instructions, view local skills, and manage usage guidance for OctoDay's external MCP in "Execution configuration → Instructions and skills". Instructions only expand into prompts sent to the Agent and do not change the executor, read-only boundaries, authorization mode, or pipeline stages.

## Current Capabilities

- [Project history review](../project-history/README.md) allows tasks to search global and current-project instructions (including disabled items) according to project policy. Summaries list only metadata; development records can read descriptions and body text, and provider body text requires separate authorization. `effective` compares only visible instruction definitions and does not scan local skills. Historical snapshots do not update with current definitions and do not serve as execution permission.

- Custom instructions can be set to global or to a specific project. When names match, project-level takes precedence over global, global over scanned skills, and scanned skills over built-in presets. Names cannot repeat within the same scope. Disabled instructions do not participate in resolution.
- Initial setup presets global built-in instructions by version. When a global instruction with the same name already exists, the existing entry is kept and is not automatically restored after deletion. Built-in instructions can be modified, disabled, or deleted.
- Current presets are `/fix`, `/assess`, and `/is-ready`. The unmodified built-in `/deploy` in old data is removed during initialization migration, while customized deployment instructions are kept as ordinary instructions. `/is-ready` combines branch synchronization and clean working tree checks as a prerequisite gate before editing or modifying: for non-`main` branches, check whether synchronized with `main`; for `main`, check whether synchronized with `origin/main`; and check whether the working tree is clean. If any check fails or cannot be confirmed, stop changes and report the reason; after both pass, continue the remaining authorized work for this round. Checks are read-only: no pull, merge, commit, or cleaning of existing changes.
- Tasks and appended messages save the expansion snapshot at the time. When editing a task that has not started, starting execution regenerates the snapshot from the definitions at that time.

For entry points, steps, and resolution rules, see the in-app "Instructions and skills" help. Implementation is in [shared/instructions.ts](../../../shared/instructions.ts) and the [instruction seed](../../../server/storage/migrations.ts).

## Verification

- [Instruction logic and API tests](../../../tests/instructions.test.ts) cover presets, same-scope duplicate names, built-in markers, and non-restoration after deletion.
- [Copy text tests](../../../tests/i18n.test.ts) cover Chinese/English display of built-in descriptions.
- [Input menu tests](../../../tests/browser/instruction-input.spec.ts) cover built-in instructions in the `/` menu.

Synchronization and clean check results on real repositories are not covered; the check is performed by the executor according to the instruction body.
