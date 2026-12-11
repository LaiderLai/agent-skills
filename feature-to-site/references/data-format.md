# Data format

Everything lives in `feature-table/data/` of the target repo. `convert_features.py`
writes it once; afterwards the web editor and `build.mjs format` keep it canonical.
`node feature-table/tools/build.mjs check` applies the rules below (CI runs it too).

## `_meta.yaml`

```yaml
title: PROJ Feature table
jira_url: https://example.atlassian.net/browse/     # optional; links Jira keys in notes
jira_projects:                                      # optional
  - PROJ
repository:
  name: example-org/example-repo
  branch: feature-table/proj
  path: feature-table/data
  tag_prefix: feature-table/
source:                       # where the catalog came from (informational)
  path: data/features.yaml
  repo: https://github.com/example-org/catalog      # when the file is in a git clone
  commit: 0123456789abcdef...                       # or sha256: ... outside git
  dirty: true                                       # only when it had uncommitted changes
  imported: "2026-01-31"
platforms:
  - id: board-a
    name: Board A
  - id: board-b
    name: Board B
phases:                       # fixed; may be omitted
  - id: ea
    name: EA
  - id: fc
    name: FC
  - id: ga
    name: GA
sections:
  - id: A
    code: A
    catalog_id: hardware
    name: Hardware
    description: ...
```

Rules:
- `title` must not be empty.
- `platforms` is a non-empty list; ids match `^[a-z0-9][a-z0-9-]*$` and are unique.
- `phases` is exactly EA, FC, GA, or omitted. There is no `columns` key: status
  columns are derived as `<platform>-ea`, `<platform>-fc`, `<platform>-ga` in platform
  order. Note keys are those column ids plus `qa`.
- `sections` is a list; ids match `^[A-Z]+$` and are unique.

## Group files

One file per category, named `<section>.<NN>-<catalog id>.yaml` (e.g.
`A.01-system.yaml`; `NN` is the zero-padded category number, for sorting).
Sub-categories live inside their category file; there is no deeper level.

```yaml
id: A.13                  # display code: catalog code without a trailing ".0"
catalog_id: input-device
name: Input device
description: ...          # optional
features: []              # the category's own features (may be empty)
children:                 # optional sub-categories
  - id: A.13.1
    catalog_id: keyboard-keys
    name: Keyboard Keys
    description: ...
    features: [...]
```

Rules:
- Group keys: `id, catalog_id, name, description, features, children`; sub-category
  keys are the same without `children`. Unknown keys are errors.
- Category `id` looks like `A.1` and its section must exist in `_meta.yaml`;
  sub-category ids look like `<category id>.<n>`.
- `name` is required; `features` must be a list.
- Groups carry no notes, scope or status.

## Feature

```yaml
- id: hardware-watchdog                         # catalog id, never changed
  code: "1.2"                                   # optional, display only
  name: Hardware watchdog
  description: ...                              # omitted when empty
  checkbox: com.example::has_hardware_watchdog  # omitted = "not supported"
  custom: true                                  # only on features added in the project
  scope: out-of-scope                           # omitted = In scope
  status:
    board-a-ea: done
    board-a-fc: in-progress
    board-b-ea: "no"
  notes:
    board-a-ea: ...
    qa: ...
```

Canonical key order: `id, code, name, description, checkbox, custom, scope, status, notes`.

| `status` value | Shown as | Meaning |
|----------------|----------|---------|
| `no` | No | Open – not done yet (always quoted in YAML) |
| `in-progress` | In progress | Open – work in progress |
| `done` | DONE | Resolved |
| *(omitted)* | — | Not set |

Rules:
- `id` matches `^[a-z0-9][a-z0-9-]*$` and is unique across the whole site (catalog
  and custom features).
- `name` is required; `code`, `description`, `checkbox` are text; `custom` is true or false.
- `scope` is `in-scope` or `out-of-scope`; `in-scope` is the default and is not written.
- `status` keys must be derived status columns; values one of `no`, `in-progress`, `done`.
- `notes` keys must be status columns or `qa`; values are text.
- Any other key is an error.
- Out-of-scope features keep their status and notes, but they are ignored by every
  count, chart, filter and batch until the feature is set In scope again.
- Features are never deleted.
