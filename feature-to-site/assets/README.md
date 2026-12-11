# Feature table

Which catalog features this project covers, and their EA / FC / GA status on each
platform, with notes — browsable, editable from the browser, versioned with git tags
and exportable as a standalone HTML report. Imported once from the feature catalog
(`features.yaml`); the catalog source is recorded in `data/_meta.yaml`.

## Layout

```
feature-table/
├── data/
│   ├── _meta.yaml            # title, Jira, repository, catalog source, platforms, sections
│   └── A.01-<catalog-id>.yaml  # one file per category (sub-categories inside)
├── web/                      # static web UI (viewer + editor), no build step
│   └── model.js              # shared by the UI and tools: validation + canonical YAML
└── tools/
    ├── build.mjs             # check | format | build <dir>
    └── project.yaml          # project settings used for the import
```

A category file looks like this:

```yaml
id: A.13
catalog_id: input-device
name: Input device
features:
  - id: hardware-watchdog
    name: Hardware watchdog
    checkbox: com.example::has_hardware_watchdog
    status: {board-a-ea: done, board-a-fc: in-progress}
    notes: {board-a-ea: "...", qa: "..."}
children:
  - id: A.13.1
    catalog_id: keyboard-keys
    name: Keyboard Keys
    features: [...]
```

Full rules: see the skill's `references/data-format.md`.

| Status | Shown as | Meaning |
|--------|----------|---------|
| `no` | No | **Open** – not done yet |
| `in-progress` | In progress | **Open** – work in progress |
| `done` | DONE | **Resolved** |
| *(omitted)* | — | Not set |

- Each platform has the phases EA, FC and GA; notes exist per platform × phase plus QA.
- **Scope**: every feature starts **In scope**. A feature the project will not do is
  set **Out-of-scope**: it stays listed (greyed, also in exports), its statuses and
  notes are kept but ignored by every count, chart, filter and batch.
- **Checkbox** shows the manifest id from the catalog (the part after `::`, full id
  on hover), or *not supported* when there is none.
- Jira keys listed in `jira_projects` and URLs in notes are linked automatically.

## Catalog changes

The catalog is imported once and not re-synced. New sections, categories or
sub-categories belong in the upstream `features.yaml`. The project can only **add
features**; no feature can be deleted — use Out-of-scope instead.

## Editing

**In the browser (anyone with repo access):** open the site, click **Sign in to edit**
and paste a fine-grained GitHub token (Repository access: only this repo;
Permissions → Contents: Read and write). The token is stored in this browser's
localStorage on this machine only. Saving commits straight to the deploy
branch, live immediately for signed-in users; the read-only snapshot redeploys in
1–2 minutes. Concurrent edits to different features merge automatically; editing
the same feature concurrently is rejected.

- Scope, statuses and notes are editable on every feature. Title, description, id and
  Checkbox are read-only for catalog features.
- **＋ Add feature** (on category and sub-category pages): group, title, id
  (generated from the title, editable, unique across the site), description and
  Checkbox manifest id. It is saved In scope with `custom: true`. A custom feature's
  title, description and Checkbox stay editable; its id is fixed once saved.

**Batch change (e.g. after a review meeting):** tick the rows (or the header checkbox
for all visible rows), choose a status column (No / In progress / DONE / —) or
**Scope** (In scope / Out-of-scope), optionally type a meeting note, then
**Apply & save** — one commit. A status batch skips Out-of-scope features and says
how many. The note is appended to the column's note, or to the QA note for a Scope
change, as `YYYY-MM-DD · <column>: <old> → <new> — <note>`.

**In git:** edit the YAML, then

```sh
node feature-table/tools/build.mjs format   # normalise formatting
node feature-table/tools/build.mjs check    # validate (also run by CI)
```

## Versions

A version is an annotated tag `feature-table/<version>`. Create one from
**Version → ＋ Create version…** (signed in) or with git; view it from the menu or
`…/?v=<version>`. Versions are read-only. Deleting a tag does not redeploy:
run the workflow manually afterwards.

## Sync a phase

When signed in, **⇐ Sync from EA** / **⇐ Sync from FC** under each FC / GA donut on the
overview copies the previous phase's statuses onto that phase in one commit, after a
confirmation listing what will be set, overwritten or skipped (not-set and out-of-scope
features are left as is).

## Export

**⤓ Export HTML** downloads a single self-contained file of the viewed version that
opens offline (for customers). Out-of-scope features are included, and the Scope
filter is kept so readers can hide them. **⤓ Export CSV** on the overview gives one
row per feature: section, category, sub-category, id, title, scope, statuses,
Checkbox and whether it is custom.

## Local preview

```sh
node feature-table/tools/build.mjs build /tmp/ft && python3 -m http.server -d /tmp/ft 8000
```
