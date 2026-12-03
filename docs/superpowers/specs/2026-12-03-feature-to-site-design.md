# feature-to-site: project feature table from the features catalog

## Why

`matrix-to-site` turns a hand-kept CSV into a browsable, editable matrix site. Some teams
no longer keep that CSV: the list of features already exists as a maintained catalog,
`features.yaml` (a feature taxonomy: sections → categories →
sub-categories → features, with optional Checkbox manifest ids). What a project needs on
top of the catalog is its own decisions and progress: which features are in scope, and
per platform how far each in-scope feature is at EA / FC / GA, with notes.

`feature-to-site` is a new, separate skill that starts a project site from the latest
catalog at project kick-off and then lets the project maintain scope, status and notes
on the web, reusing the matrix-to-site site (editing through the GitHub API, batch
changes, versions, HTML/CSV export, GitHub Pages).

## Goals

- One command flow (like matrix-to-site's steps) that imports `features.yaml` into a
  project site for a user-given project with **1..n platforms**.
- Per feature: Scope (In scope / Out-of-scope), and for in-scope features a status per
  platform × phase (EA, FC, GA): **No / In progress / DONE**.
- A read-only **Checkbox** column showing the catalog's manifest id, or
  `not supported` when there is none.
- Notes per platform × phase, plus **QA** notes.
- Sidebar mirrors the catalog hierarchy (section → category → sub-category); the main
  area lists features.
- People who do not know git/YAML can **add a feature** from the web.

## Non-goals

- Syncing a running project with later catalog changes. The catalog is read once at
  kick-off; later upstream changes only affect projects started afterwards.
- Adding or editing sections, categories or sub-categories from the web (structural
  changes belong upstream in `features.yaml`; the site says so).
- Editing catalog-derived fields (title, description, id, Checkbox) of imported
  features from the web.
- Importing test reports / Checkbox results (future work; keep the data model open for
  it, nothing more).
- CSV input, the requirement-matrix template.

## Anti-goals (a failure even if it works)

- Any change in `matrix-to-site` behaviour or files.
- Catalog features getting renumbered or re-keyed: feature `id`s from `features.yaml`
  are the keys everything hangs off and must never change.
- Customer / project / company names in the skill repo (fixtures are synthetic).
- Writing to Jira or Confluence (repo rule, `agent-skills/AGENTS.md`); this skill does not
  call the Atlassian server at all.

## Constraints

- Skill is self-contained in `agent-skills/feature-to-site/` (installable on its own).
- Same toolchain as matrix-to-site: `python3` + PyYAML, `node` ≥ 18, `git`; no build step
  for the web UI.
- Generated YAML is canonical (`build.mjs format` is a no-op after import) and lint-clean.
- Never push to `main`, `master` or the default branch; never change GitHub settings —
  same rules and `github_status.py` flow as matrix-to-site.
- **Everything in the skill is in English** (SKILL.md, references, README, UI text,
  script messages, comments, tests).
- **No sensitive terms anywhere in the skill or its fixtures**: no company, customer,
  partner or product names, platform codenames, real manifest namespaces, internal repo
  names, Jira sites or project keys. Fixtures and examples use neutral placeholders
  (`Board A`, `com.example::has_x`, `PROJ`, `example.atlassian.net`). A test greps the
  skill directory for a deny-list of such terms (the list itself kept outside the repo
  or limited to generic patterns).

## Approaches

- **A. Copy matrix-to-site into a new standalone skill and adapt it (chosen).** Drop
  CSV inspection/conversion and the requirement template; add a catalog importer and the
  UI changes below. Independent install and simpler code (one template); cost: fixes in
  the shared parts (editing, versions, export) must be ported by hand between the two
  skills.
- B. Third template inside matrix-to-site, new skill holds only SKILL.md + importer.
  One copy of the UI, but couples the skills (installing one needs the other) and adds a
  third branch to an already two-template UI; every change risks matrix-to-site goldens.
- C. New site from scratch. Rejected: re-does tested editing, merge, versions, export,
  deploy.

The user picked A.

## The input: `features.yaml`

Schema: `schemata/feature_taxonomy.yaml` in the catalog repo. Shape observed in the current file
(3 sections, 27 categories, 6 sub-categories, 339 features):

```yaml
- title: Hardware / Linux Kernel      # section (top level)
  code: A
  id: hardware-linux-kernel
  description: ...
  children:
    - title: Input device             # category
      code: A.13.0
      id: input-device
      description: ...
      features:                       # a category may have features AND children
        - title: Hardware watchdog
          id: hardware-watchdog       # kebab id, unique in the whole file, never deleted (upstream CI)
          description: ""             # currently empty for every feature
          metadata:
            checkbox:
              manifest-id: com.example::has_hardware_watchdog
      children:
        - title: Keyboard Keys        # sub-category
          code: A.13.1
          id: keyboard-keys
          description: ...
          features: [...]
```

Facts the importer must handle:

- Groups nest up to 3 levels (section → category → sub-category). The schema allows any
  depth; the importer rejects a 4th level with a clear message rather than guessing.
- A category can have its own features and children (A.13), or only children (A.16).
- Sibling order is given by `code`, **not** file order (A.13.3 appears before A.13.2),
  and must be compared numerically (A.10 after A.9).
- Group titles repeat across sections (Display, Audio, Camera, Connectivity, Security);
  ids are unique.
- Features have no `code` (the schema allows an optional one; if present, it is kept for
  display but order stays the file order).
- Checkbox manifest id is `metadata.checkbox.manifest-id`, or the schema's alternative
  `metadata.checkbox-manifest-id`. Both are read.
- Group and feature `id`s are unique across the whole file (verified by importer).

## Project inputs (asked by the skill)

- **features.yaml path.** The importer records in `_meta.yaml` where it came from: the
  path, and when the file is inside a git repo its remote URL and commit; otherwise the
  file's sha256. Because the catalog is never re-synced, the skill checks freshness
  first (my call): when the file is in a git clone it runs a read-only `git fetch` and,
  if the clone is behind its upstream branch, tells the user and asks before pulling
  (never pulls on its own). Uncommitted changes to `features.yaml` are reported and
  recorded as `dirty: true` in `source`.
- **Target repo** and **deploy branch** — as matrix-to-site (default branch name
  `feature-table-<project-slug>`; never main/master/default).
- **Project name.** Page title `<PROJECT NAME> Feature table` (upper-cased).
- **Jira URL** — asked as one thing in user-facing wording: "paste your project's Jira
  URL", e.g. `https://<site>.atlassian.net/browse/PROJ` or a board URL
  `…/jira/software/projects/PROJ/boards/1`. The skill derives `jira_url` (site) and
  `jira_projects` (key) from it; only if no key can be found does it ask for the key. A
  project may have several keys (ask "any other keys?" only if the user mentions more).
  No Jira → no links.
- **Platforms**: count and names are unknown in advance; the user lists 1..n names. Each
  gets a slug id and the fixed phases EA, FC, GA. Hardware/description per platform is
  optional.
- GitHub `owner/name` derived from `origin`, as matrix-to-site.

## Data model

Installed into `$REPO/feature-table/` (data in `feature-table/data/`, workflow
`.github/workflows/feature-site.yml`, tag prefix `feature-table/`) so its files do not
clash with a matrix-to-site install in the same repo. That is file-level only (my call):
a repo has one GitHub Pages site, so deploying one replaces the other; the skill relies
on `github_status.py`'s existing "live site comes from another branch" warning and puts
it at the top of the report. Serving both tables from one Pages site is out of scope.

### `_meta.yaml`

```yaml
title: FALCON Feature table
jira_url: https://example.atlassian.net/browse/
jira_projects: [FALCON]
repository: {name: owner/repo, branch: feature-table-falcon, path: feature-table/data, tag_prefix: feature-table/}
source:                                   # where the catalog came from (informational)
  path: data/features.yaml
  repo: https://github.com/example/catalog   # when available
  commit: 535551a…                              # or sha256: … when not in git
  imported: 2026-12-03
platforms:
  - {id: board-a, name: Board A}
  - {id: board-b, name: Board B}
phases: [{id: ea, name: EA}, {id: fc, name: FC}, {id: ga, name: GA}]   # fixed
sections:
  - {id: A, code: A, catalog_id: hardware-linux-kernel, name: Hardware / Linux Kernel, description: ...}
```

Status columns are derived, not stored: `<platform>-ea|fc|ga` in platform order. Note
keys are the same ids plus `qa`.

### Group files

One file per category, `A.01-<catalog-id>.yaml` (display code `A.1`, zero-padded file
number for sorting); sub-categories live inside their category file:

```yaml
id: A.13                    # display code: catalog code with a trailing ".0" removed
catalog_id: input-device
name: Input device
description: ...
features: [...]             # the category's own features (may be empty)
children:
  - id: A.13.1
    catalog_id: keyboard-keys
    name: Keyboard Keys
    description: ...
    features: [...]
```

Groups carry no notes (my call: nothing asked for them; descriptions come from the
catalog).

### Feature

```yaml
- id: hardware-watchdog            # catalog id, never changed
  name: Hardware watchdog
  description: ...                 # omitted when empty
  checkbox: com.example::has_hardware_watchdog   # omitted = "not supported"
  custom: true                     # only on features added in the project
  scope: out-of-scope              # omitted = in scope
  status: {board-a-ea: done, board-a-fc: in-progress, board-b-ea: "no"}
  notes: {board-a-ea: ..., qa: ...}
```

- **Scope**: default **In scope** for every imported and new feature (the user's call);
  stored only when Out-of-scope so the import stays small.
- **Status set**: `no` → **No** (not started / not done yet, open), `in-progress` →
  **In progress** (open), `done` → **DONE** (resolved). Omitted = not set (—). "No" means
  "not done yet", not "won't support": not doing a feature is expressed by Out-of-scope.
  `no` must be written quoted in YAML (canonical dump handles it).
- **Out-of-scope** features keep any status/notes data but it is ignored everywhere
  (counts, donuts, chips, filters, batch); the editor hides status fields for them and
  keeps their data, as in the requirement matrix.
- Feature ids must be unique across the whole site (catalog + custom) and match
  `^[a-z0-9][a-z0-9-]*$`.
- Canonical key order: `id, name, description, checkbox, custom, scope, status, notes`.
- Room for a later test-report link: unknown keys on a feature are a validation error
  today; a future `test:` key is a later change, not designed here.

## Importer (`scripts/convert_features.py`)

`python3 scripts/convert_features.py --features <features.yaml> --project <project.yaml> --out $REPO/feature-table/data`

- `project.yaml` (written by the agent in a scratch dir, like matrix-to-site's mapping)
  holds title, Jira, repository, platforms. It is saved as `tools/project.yaml`.
- Writes `_meta.yaml` and one file per category, sorted by numeric code; features in file
  order; everything In scope; no statuses; Checkbox from either metadata form.
- **Verification** (must exit 0, printed like matrix-to-site): counts of sections,
  categories, sub-categories, features; every catalog feature id present exactly once in
  the output with the same title and Checkbox value; number with / without Checkbox.
  A mismatch, duplicate id, 4th nesting level, or missing required key fails with the
  offending ids.
- `scaffold.py` is matrix-to-site's adapted to the new paths, with the same "already
  installed" handling: **update site code only** (`--force`, keeps `data/`) or
  **re-import** (replaces `data/`, loses web edits; suggest a version first).

## UI (changes vs. matrix-to-site's feature matrix)

- **Titles**: groups shown as `code · title`, e.g. `A.1 · System`, `A.13.1 · Keyboard
  Keys`; sections as `A · Hardware / Linux Kernel`. Features show the title with the id
  in small text; no generated numbers.
- **Sidebar**: section headings; categories under them in code order; sub-categories
  indented under their category; per-group open counts as today (counting in-scope
  features only, including children for a parent).
- **Category page**: the category's own features first, then one titled block per
  sub-category with its features. A category with no own features shows only the blocks.
  A sub-category page shows only its features. Crumbs: `Overview / A · section / A.13 ·
  category`.
- **Table columns**: Feature | Scope | per platform group EA FC GA | Checkbox | Notes.
  Checkbox shows the part after `::` with the full id on hover, or `not supported`
  (muted). Out-of-scope rows are greyed with status cells blank.
- **Chips / filters**: Scope (All / In scope / Out-of-scope) and status (No / In progress
  / DONE / Not set) over in-scope features; Checkbox (has / not supported); URL params
  like the existing `status=` so they survive navigation.
- **Overview**: per platform × phase donut of DONE ÷ in-scope features, with No / In
  progress / not set counts; cards for In-scope vs Out-of-scope totals and Checkbox
  coverage of in-scope features (with ÷ in-scope). Default focus column: last phase with
  data. "Open items" = in-scope features not DONE on the focus column.
- **Drawer**: description (hidden when empty), id, Checkbox, Scope, then per platform the
  three phase statuses each with its note, then QA notes. `custom` features carry a
  "custom" tag.
- **Editing** (signed in): Scope, statuses and notes on any feature. Title, description,
  id and Checkbox are read-only for catalog features.
- **Add feature** (signed in): button on category and sub-category pages; form fields:
  group (pre-selected, any category or sub-category), title (required), id
  (auto-generated kebab from the title, editable, must be unique site-wide — checked
  before commit), description, Checkbox manifest id (empty → not supported). Saved with
  `custom: true`, In scope, appended to the group's features, as one commit through the
  existing save path.
- **Custom features** (user's call): title, description and Checkbox stay editable, so a
  typo in something the project added can be fixed. No feature can be deleted, custom
  or catalog (use Out-of-scope). The id of a custom feature is fixed once saved.
- A short line on the add form: "New categories belong in the upstream features.yaml."
- **Batch**: existing tick-rows flow; target can be a status column (No / In progress /
  DONE / —) **or Scope** (In scope / Out-of-scope), needed for marking many features
  out of scope at the start. Status batch skips out-of-scope features and says how many.
  Meeting note goes to the column's note key; for a Scope change it goes to `qa` (my
  call), as `YYYY-MM-DD · Scope: In scope → Out-of-scope — <note>`.
- Versions, HTML export, CSV export (one row per feature: section, category, sub-category,
  id, title, scope, statuses, Checkbox), sign-in and concurrent-edit merging unchanged.
- **Out-of-scope features stay visible everywhere, including exports for customers**
  (user's call). The exported HTML keeps the Scope filter, so a reader can hide
  Out-of-scope items there; CSV export includes them with their Scope value. No import
  option to leave groups out: every catalog feature is imported.

## SKILL.md flow (adapted from matrix-to-site)

1. Collect inputs (above). 2. Write `project.yaml` in `$WORK`. 3. Confirm with the user:
platforms, Jira key(s), source commit, counts. 4. Branch. 5. Scaffold. 6. Import (must
exit 0; report verification). 7. `build.mjs format`, `check`, `build`. 8. One commit,
push `$B`. 9. `github_status.py`. 10. Report: counts, platforms, source commit, decisions,
GitHub steps still needed.

## Tests

- Synthetic catalog fixture (no real names): 2+ sections, a category with own features
  and children, a category with only children, siblings out of code order, codes A.2 and
  A.10, duplicate group titles across sections, both Checkbox metadata forms, a feature
  with a description and a `code`.
- Importer unit tests: ordering, ids, Checkbox, counts, failure cases (duplicate id, 4th
  level, missing key).
- Golden files for import output and `build.mjs` data, as in matrix-to-site.
- Model tests: validation (scope values, status set, unique ids, custom keys), canonical
  dump, batch over status and scope.
- Browser e2e (copied CDP harness): sidebar hierarchy, category page with sub-blocks,
  table columns, out-of-scope greying, drawer, editing, add feature (id clash rejected),
  batch scope, export.
- Skill behaviour test per writing-skills (agent follows SKILL.md on the fixture).

## Decided with the user

Approach A; input is `features.yaml`, imported once at kick-off, no later sync; special
cases added by users on the web (features only); structural changes go upstream; Scope
In / Out with default **In scope**; per platform EA / FC / GA with No / In progress /
DONE; notes per platform × phase plus QA; Checkbox column between statuses and notes,
`not supported` when no manifest id; platforms count and names given by the user;
`code · title` display; hierarchical sidebar; features in the main area; ask for a "Jira
URL" rather than "Jira key"; out-of-scope features visible to customers (HTML export
keeps the Scope filter); custom features editable (title, description, Checkbox) but no
feature is ever deletable.

## My calls (for the user to check)

- Scope stored only when Out-of-scope; "No" = not done yet (not "won't support");
  completion = DONE ÷ in-scope.
- Trailing `.0` dropped from codes; features unnumbered, id shown in small text.
- Groups carry no notes.
- Install directory `feature-table/`, title "… Feature table", branch
  `feature-table-<slug>`, tag prefix `feature-table/`.
- Batch can change Scope; its meeting note goes to the QA note.
- Pages: one site per repo, warn only (no combined site with matrix-to-site).
- Catalog freshness check with read-only `git fetch`, pull only with consent.

## Left to the builder

Colours for No / In progress / DONE, exact card layout, tooltip wording, how the
platform group headers wrap with many platforms (must stay usable with ~5 platforms ×
3 phases).
