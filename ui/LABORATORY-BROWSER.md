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
The overall `run.counts` continues to describe the entire source.
Laboratory count changes need the same saved cursor boundary as overall count changes.

## Where the codes come from

The plugin's decode puts `laboratory: { code }` on each group: the first characters of the lab
number, as many as the site profile says (`src/site.rs`, `lab_code_len`). CE counts by it.
A host that does not return `laboratories` still works: the UI draws no picker and no notice,
and the counts shown are the source totals.
It never builds a laboratory group from `run.options.labCode`.
A configured code is not proof of each request's testing laboratory.

The UI does not inspect clinical values or change how requests are attributed.
The summary export remains source-wide, and its menu label says so. It adds one row per
laboratory: its code, or Unassigned laboratory, and its read, saved, held and failed counts.

## Held requests by laboratory

Each held row may carry `laboratory: string | null`, the request's code.
`held` and `heldItems` take an optional `laboratory`: a code from the run's `laboratories`.
The Feedback tab draws a Laboratory filter beside the others, listing the codes of the chosen
source's last check, and a Laboratory column. A null code cannot be sent, so it is not listed.
On a host that does not return `laboratories`, neither is drawn.
The exports follow the filters on screen. An export made with a laboratory chosen puts the code,
cut to letters and digits, in the file name: `held-findings-all-<code>-<date>.csv`.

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
