# Laboratory browser integration

The UI lives in `ui/src/LaboratoryBrowser.tsx`. Source mapping remains with Claude.
No decoder, database, or server code changes belong to this UI change.

## Check response

The browser consumes an optional `laboratories` array on a check run.
Return it from both `imports.check.list()` and `imports.check.status(runId)`.
Existing SDK operations and request arguments are unchanged.
The TypeScript contract is in `ui/src/api.ts`.

Each entry has:

- `code`, the testing laboratory code from the source request, or null when unassigned.
- `name`, an optional display name. Without it, the UI displays the code.
- `counts.read`, `saved`, `held`, `failed`, and `labels`, using the overall count definitions.

Return one entry per distinct testing laboratory code, including an unassigned entry when needed.
The overall `run.counts` continues to describe the entire source copy.
Laboratory count changes need the same saved cursor boundary as overall count changes.

## Current limitation

The current host has overall counts only. It does not return `laboratories` yet.
Without it, the UI draws no picker and no notice. The counts shown are the source totals.
It never builds a laboratory group from `run.options.labCode`.
A configured code is not proof of each request's testing laboratory.

The UI does not inspect clinical values or change how requests are attributed.
The summary export remains source-wide, and its menu label says so.

## Interaction

Desktop and mobile use a laboratory picker above the results.
It opens a searchable sheet. The sheet fills the phone width.
The picker and results use full-width separators.
Selecting a laboratory changes the displayed counts and outcome bars.
All laboratories returns to the overall counts.
Source details and check settings stay in the page's dots menu.

## Verification boundary

UI tests use synthetic groups to verify selection, search, focus, and polling updates.
They cannot prove the source field mapping or the host's per-laboratory counting.
Those require Claude's implementation and server tests with mixed-laboratory requests.
