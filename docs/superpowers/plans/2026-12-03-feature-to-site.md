# feature-to-site Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new standalone skill `feature-to-site` that imports a `features.yaml` catalog once into a project "Feature table" site (scope, per-platform EA/FC/GA status, Checkbox column, notes, add-feature form), reusing the matrix-to-site site machinery.

**Architecture:** Copy the reusable parts of `matrix-to-site` (static web UI, `build.mjs`, scaffold, GitHub status check, browser test harness) into `feature-to-site/`, drop everything CSV- and requirement-specific, then replace the data model with one template: category files holding features and sub-categories, a fixed status set, derived platform × phase columns. A Python importer turns the catalog into canonical YAML; the UI is adapted in place.

**Tech Stack:** Python 3 + PyYAML (importer, scripts, unittest), vanilla ES modules (web UI, `node --test`), Node ≥ 18 (`build.mjs`), headless Chrome via CDP (DOM goldens), GitHub Actions + Pages.

**Spec:** `docs/superpowers/specs/2026-12-03-feature-to-site-design.md`

All paths below are relative to the `agent-skills/` repo root. `S=feature-to-site`.

## Global Constraints

- `matrix-to-site/` is not modified by any task (`git diff --stat matrix-to-site` stays empty).
- Everything in `feature-to-site/` is English: SKILL.md, references, README, UI text, script messages, comments, tests.
- No sensitive terms in `feature-to-site/` or its fixtures: no company, customer, partner or product names, platform codenames, real manifest namespaces, internal repo names, Jira sites or project keys. Placeholders only: `Board A`, `com.example::has_x`, `PROJ`, `example.atlassian.net`, `example-org/example-repo`.
- Toolchain: `python3` + PyYAML, `node` ≥ 18, `git`; no npm dependencies; no build step for `web/`.
- Install layout in a target repo: `feature-table/` (data in `feature-table/data/`), workflow `.github/workflows/feature-site.yml`, tag prefix `feature-table/`, default deploy branch `feature-table-<project-slug>`, page title `<PROJECT NAME> Feature table` (upper-cased), localStorage prefix `featureTable.`.
- Never push to `main`, `master` or the default branch; never write GitHub settings; the skill makes no Atlassian calls.
- Feature ids from the catalog are never changed; no feature is ever deletable.
- Status set: `no` → "No" (open), `in-progress` → "In progress" (open), `done` → "DONE" (resolved); omitted = not set "—". Phases fixed: EA, FC, GA. Scope: `in-scope` (default, never written) / `out-of-scope`.

## Review Focus

- A title that slugifies to nothing (e.g. non-ASCII only, "觸控板", or "!!!") in the add-feature form must not save an empty id: the id field stays required with a clear message. → Task 3 (`slugify`) and Task 8 (form).
- Two platform names that slugify to the same id ("Board A", "board-a") must fail project creation with a clear message, not silently merge columns. → Task 5.
- An Out-of-scope feature that still has statuses must be ignored by every count and batch, and its data must come back unchanged when it is set In scope again. → Task 2 (`tally`) and Task 3 (`applyBatch`).
- Two people adding a feature with the same id at once: the second save re-applies on the latest file and must fail with "id already exists", not write a duplicate. → Task 3 (`addFeature`).
- Jira URLs in the forms people actually paste (trailing slash, board URL, `?selectedIssue=PROJ-1`, site-only URL) must yield the right site and key, or ask for the key. → Task 5.

---

### Task 1: Skeleton — copy reusable parts, rename, strip, guard

**Files:**
- Create (copied from `matrix-to-site/`): `$S/assets/web/{index.html,app.js,model.js,template.js,style.css,vendor/*}`, `$S/assets/tools/build.mjs`, `$S/assets/package.json`, `$S/assets/feature-site.workflow.yml` (from `matrix-site.workflow.yml`), `$S/scripts/scaffold.py`, `$S/scripts/github_status.py`, `$S/references/github-setup.md`, `$S/tests/browser/{cdp,fake_github,snapshot,export_html,run}.mjs`
- Create: `$S/tests/test_feature_to_site.py` (scaffold + github_status tests ported from `matrix-to-site/tests/test_matrix_to_site.py` `ScaffoldTest.test_refuses_default_branches`, `test_install_and_reinstall`, `GithubStatusTest`), `$S/tests/test_hygiene.py`
- Do not copy: `inspect_csv.py`, `convert_csv.py`, `requirement_matrix.py`, `references/mapping.md`, CSV fixtures, goldens, `*.e2e.mjs`, `*.test.mjs`, `golden_tool.py`.

**Interfaces:**
- Produces: `scaffold.py <repo> --deploy-branch B --project <project.yaml> [--force]` — installs `assets/{web,tools,package.json,README.md}` into `<repo>/feature-table/`, workflow into `.github/workflows/feature-site.yml` with `__DEPLOY_BRANCH__` replaced, saves `--project` as `feature-table/tools/project.yaml`; same refusal and "already installed" behaviour as matrix-to-site's `--mapping` variant. `github_status.py` with `TAG_RULE = "feature-table/*"` and workflow file `feature-site.yml`.

- [ ] **Step 1: Write failing tests.** In `test_feature_to_site.py`, port the listed scaffold/github_status tests with every `matrix-table`→`feature-table`, `matrix-site.yml`→`feature-site.yml`, `--mapping`→`--project`. In `test_hygiene.py`:
  - `test_english_only`: no file under `$S/` (excluding `assets/web/vendor/`) contains a character in the CJK ranges `\u3000-\u9fff\uff00-\uffef`.
  - `test_no_matrix_names`: no file under `$S/` contains `matrix-table`, `matrix-site`, `matrixTable` or (case-insensitive) `matrix table`.
  - Tests that need non-ASCII input (Tasks 3 and 8) write it as escapes (`"\u89f8\u63a7\u677f"`), never as literal characters, so `test_english_only` holds.
  - `test_deny_list`: if env `FEATURE_TO_SITE_DENYLIST` names a file (one term per line, kept outside the repo), no file under `$S/` contains any term case-insensitively; otherwise skipped. Also always forbids the generic patterns `atlassian\.net` other than `example\.atlassian\.net`, and `::` manifest ids not starting with `com.example::`.
- [ ] **Step 2: Run** `python3 -m unittest discover -s feature-to-site/tests -v` — Expected: FAIL (scripts missing / names present).
- [ ] **Step 3: Copy and rename.** Copy the files, then replace every `matrix-table`/`matrix-site`/`matrixTable`/"Matrix table"/"Matrix Site" with the feature-table equivalents (Global Constraints). In `scaffold.py` rename `--mapping` to `--project` and the saved file to `tools/project.yaml`. `run.mjs`: keep only the harness (suite table becomes `{ feature: { golden: "golden/dom", module: "./feature.e2e.mjs" } }`; the site is built by `golden_tool.py` from Task 4 — leave that call in place, it is wired up in Task 4).
- [ ] **Step 4: Run** the same command — Expected: PASS (the web UI is still the old model; nothing exercises it yet).
- [ ] **Step 5: Commit** `git add feature-to-site && git commit -m "feature-to-site: skeleton copied from matrix-to-site"`

### Task 2: `template.js` — statuses, columns, scope, codes, counts, meta validation

Replace `$S/assets/web/template.js` entirely (no requirement/feature-matrix branches remain).

**Files:**
- Modify: `$S/assets/web/template.js`
- Test: `$S/tests/template.test.mjs`

**Interfaces (Produces):**
- `STATUSES` = `[{id:"no",label:"No",resolved:false}, {id:"in-progress",label:"In progress",resolved:false}, {id:"done",label:"DONE",resolved:true}]`, each also with a `title` and a `tone` from `TONES` (builder's choice).
- `PHASES = [{id:"ea",name:"EA"},{id:"fc",name:"FC"},{id:"ga",name:"GA"}]`, `SCOPES = [{id:"in-scope",label:"In scope"},{id:"out-of-scope",label:"Out-of-scope"}]`.
- `columnsOf(meta) → {id, platform, phase, name}[]` — `id = "<platform>-<phase>"`, platform order then phase order.
- `noteKeysOf(meta) → string[]` — `columnsOf` ids then `"qa"`.
- `scopeOf(feature) → "in-scope"|"out-of-scope"`; `inScope(features) → features[]`.
- `statusInfo(value) → {label,title,cls}` (`unset` → `"—"`).
- `tally(features, columnId) → {values:{no,"in-progress",done}, unset, done, open, total}` over in-scope features only.
- `donePct(t) → integer 0..100` (`0` when `total` is 0).
- `checkboxLabel(id) → string` — text after the last `::`, or `"not supported"` when empty.
- `checkboxCoverage(features) → {with, total, pct}` over in-scope features.
- `displayCode(code) → string` — drops one trailing `.0`. `compareCodes(a, b) → number` — numeric per dot-separated segment, letters compared as text.
- `validateMeta(meta) → string[]` — `title` non-empty; `platforms` non-empty list, ids unique and `^[a-z0-9][a-z0-9-]*$`; `phases` absent or exactly `PHASES`; `sections` list with unique ids `^[A-Z]+$`; key `columns` present → error `"columns" is derived from platforms and phases; remove it`.

- [ ] **Step 1: Write failing tests** in `template.test.mjs`:
  - `columnsOf({platforms:[{id:"a"},{id:"b"}]})` ids `["a-ea","a-fc","a-ga","b-ea","b-fc","b-ga"]`; with 5 platforms → 15 columns in order.
  - `noteKeysOf` ends with `"qa"`.
  - `tally` on `[{status:{"a-ea":"done"}}, {status:{"a-ea":"no"}}, {}, {scope:"out-of-scope", status:{"a-ea":"done"}}]` for `"a-ea"` → `values {no:1,"in-progress":0,done:1}, unset 1, done 1, open 1, total 3`; `donePct` → 33.
  - `checkboxLabel("com.example::has_x") === "has_x"`, `checkboxLabel(undefined) === "not supported"`.
  - `displayCode("A.1.0")==="A.1"`, `displayCode("A.13.1")==="A.13.1"`, `displayCode("A")==="A"`; `["A.10","A.9","A.2"].sort(compareCodes)` → `["A.2","A.9","A.10"]`.
  - `validateMeta` returns `[]` for a valid meta; one error each for: duplicate platform id, empty platforms, `columns` present, phases `[ea, ga]`.
- [ ] **Step 2: Run** `node --test feature-to-site/tests/` — Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above in `template.js`.
- [ ] **Step 4: Run** `node --test feature-to-site/tests/` — Expected: PASS.
- [ ] **Step 5: Commit** `feature-to-site: feature-table template helpers`

### Task 3: `model.js` — group files, canonical YAML, validation, add feature, batch

Replace the component model in `$S/assets/web/model.js`.

**Files:**
- Modify: `$S/assets/web/model.js`
- Test: `$S/tests/model.test.mjs`, `$S/tests/batch.test.mjs`

**Interfaces:**
- Consumes: Task 2 exports.
- Produces:
  - Group file shape (category): `{id, catalog_id, name, description?, features: [], children?: [{id, catalog_id, name, description?, features: []}]}`. Key order exactly that.
  - Feature key order: `id, code, name, description, checkbox, custom, scope, status, notes`. `scope: in-scope`, `custom: false`, empty strings/maps are dropped; status keys in `columnsOf` order; notes keys in `noteKeysOf` order; `no` is dumped quoted.
  - `normalizeGroupFile(doc, meta)`, `dumpGroupFile(doc, meta) → string` (js-yaml options as today), `parseYaml(text)`.
  - `validateGroupFile(doc, meta, label) → string[]`: category id `^[A-Z]+\.\d+$` whose section exists; child id `^<category id>\.\d+$`; children have no `children`; feature id `^[a-z0-9][a-z0-9-]*$` unique within the file; unknown keys rejected; status values in `STATUSES`; status keys in `columnsOf`; notes keys in `noteKeysOf`; `scope` in `SCOPES`; `custom` boolean; `checkbox`/`code`/`description` strings; `features` a list (may be empty).
  - `groupsOf(doc) → [{group, parentId|null}]` — category first, then children in file order (display order is applied by the UI with `compareCodes`).
  - `findGroup(doc, id) → group|null`; `findFeature(doc, id) → {group, feature}|null`.
  - `slugify(title) → string` — lowercase ASCII, runs of non `[a-z0-9]` → `-`, trimmed; may return `""`.
  - `addFeature(doc, groupId, {id, name, description, checkbox}, takenIds:Set) → newDoc` — throws `Error("id \"<id>\" already exists")` when `id` is in `takenIds` or in `doc`; throws on empty/invalid id; appends `{..., custom: true}` to the group; does not mutate `doc`.
  - `applyBatch(doc, ids, target, value, {note, date, targetName}) → {doc, changed, skipped, notApplicable, missing}` — `target` is a column id or `"scope"`; for a column: out-of-scope features → `notApplicable`, `value "unset"` removes; for `"scope"`: `"in-scope"` removes the key; a non-empty note appends `batchNoteLine(...)` to `notes[<column id>]`, or to `notes.qa` for scope. Covers features in children too.
  - `batchNoteLine(date, targetName, oldLabel, newLabel, note) → "YYYY-MM-DD · <target>: <old> → <new> — <note>"`; `batchCommitMessage(targetTitle, valueLabel, n) → "feature-table: set <title> to <label> for N feature(s)"`.
  - Keep `cleanText`, `sameFeature`, `utf8ToBase64`. Remove `nextFeatureId`.

- [ ] **Step 1: Write failing tests** (`model.test.mjs`): canonical dump of a fixture doc equals an expected YAML string (key order, `scope: in-scope` dropped, `"no"` quoted, children after features); `validateGroupFile` errors for each rule above (one assertion per rule, message substring); `slugify("Caps Lock (LED)")==="caps-lock-led"`, `slugify("觸控板")===""`, `slugify("!!!")===""`; `addFeature` appends with `custom: true` to a child group, throws `already exists` for an id present in another file (`takenIds`) and in the same doc, throws for `""`. (`batch.test.mjs`): status batch skips out-of-scope (`notApplicable`), scope batch removes key for `in-scope` and appends note to `qa`; a feature set out-of-scope then back in-scope keeps its original `status` and `notes` unchanged.
- [ ] **Step 2: Run** `node --test feature-to-site/tests/` — Expected: FAIL.
- [ ] **Step 3: Implement** in `model.js`.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feature-to-site: group-file data model`

### Task 4: `build.mjs` + golden tool on the new model

**Files:**
- Modify: `$S/assets/tools/build.mjs`
- Test: `$S/tests/test_feature_to_site.py` (`BuildTest`; writes its `_meta.yaml` and two category files — one with children — into a temp `feature-table/data/` from Python dicts, inside a temp git repo with the scaffolded tools)

**Interfaces:**
- Consumes: `validateMeta`, `validateGroupFile`, `dumpGroupFile`, `groupsOf`.
- Produces: `node feature-table/tools/build.mjs check|format|build <dir>`; `data.json = {generated, meta, files: [{path, doc}], versions}` (key `files` replaces `components`); each `versions/<name>.json` = `{meta, files}` read from the tag; `check` prints `OK: <n> categories, <m> sub-categories, <k> features`; feature ids and group ids unique across files (error names both files).

- [ ] **Step 1: Failing tests:** `check` passes on the valid data; fails with both file names when a feature id is duplicated across two files; fails with the `columns` meta error; `format` rewrites an unformatted file to canonical and `check` then passes; `build` writes `data.json` with `files`, and after `git tag -a feature-table/v1` also `versions/v1.json` with `files`.
- [ ] **Step 2: Run** `python3 -m unittest feature-to-site/tests/test_feature_to_site.py -k Build -v` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feature-to-site: build tool on group files`

### Task 5: `make_project.py` — project file, Jira URL, platforms

**Files:**
- Create: `$S/scripts/make_project.py`
- Test: `$S/tests/test_feature_to_site.py` (`ProjectTest`)

**Interfaces:**
- Produces: `python3 scripts/make_project.py --name NAME --platform "Board A" [--platform ...] --repo owner/name --branch B [--jira-url URL] [--jira-key KEY ...]` → `project.yaml` on stdout: `{title: "<NAME upper> Feature table", jira_url?, jira_projects?, repository: {name, branch}, platforms: [{id, name}]}`. Functions `parse_jira_url(url) -> (browse_url: str, keys: list[str])`, `platform_id(name) -> str`. Exit 2 with message `no Jira project key in <url>; pass --jira-key` when a URL gives no key and none was passed. Exit 2 `platforms "<a>" and "<b>" both become "<id>"` on a slug clash; exit 2 when `--branch` is `main`/`master`.

- [ ] **Step 1: Failing tests:** `parse_jira_url` on `https://example.atlassian.net/browse/PROJ` and `…/browse/PROJ-12`, `…/jira/software/projects/PROJ/boards/1`, `…/browse/PROJ/` and `…/jira/software/c/projects/PROJ/issues?selectedIssue=PROJ-1` → `("https://example.atlassian.net/browse/", ["PROJ"])`; `https://example.atlassian.net` → keys `[]`. CLI: no key → exit 2 with the message; `--jira-key PROJ` fixes it; no `--jira-url` → no `jira_*` keys; `--platform "Board A" --platform "board-a"` → exit 2 naming both; title `falcon` → `FALCON Feature table`.
- [ ] **Step 2: Run** `-k Project` — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feature-to-site: project file helper`

### Task 6: `convert_features.py` + `catalog_source.py` — the importer

**Files:**
- Create: `$S/scripts/convert_features.py`, `$S/scripts/catalog_source.py`, `$S/tests/golden_tool.py`, `$S/tests/fixtures/catalog.yaml`, `$S/tests/fixtures/project.yaml`, `$S/tests/golden/{raw,formatted}/*`, `$S/tests/golden/{data.json,verify.txt}`
- Test: `$S/tests/test_feature_to_site.py` (`ImportTest`, `SourceTest`, `GoldenTest`)

**Fixture `catalog.yaml`** (synthetic; covers every input fact in the spec): section `A` "Hardware" with categories written in the order `A.1.0 system` (features `boot-to-shell`; `hardware-watchdog` with description and `metadata.checkbox.manifest-id: com.example::has_watchdog`), `A.2.0 hardware-display` "Display" (feature `hdmi-output` with `code: A.2.0.1` and `metadata.checkbox-manifest-id: com.example::has_hdmi`), `A.10.0 input-device` (own feature `touchpad`; children written `A.10.2 special-keys` [`power-key`] before `A.10.1 keyboard-keys` [`caps-lock`, `num-lock`]), `A.9.0 lab-boards` (no own features; child `A.9.1 board-one` [`relay`]), `A.11.0 empty-category` (no features, no children); section `B` "Software" with `B.1.0 software-display` "Display" [`wayland-session`]. Totals: 2 sections, 6 categories, 3 sub-categories, 10 features, 2 with Checkbox. **`project.yaml`**: title `DEMO Feature table`, Jira `https://example.atlassian.net/browse/` / `[PROJ]`, repository `example-org/example-repo` @ `feature-table-demo`, platforms `board-a` "Board A", `board-b` "Board B".

**Interfaces:**
- Consumes: `project.yaml` from Task 5; output must pass Task 4's `check` unchanged by `format`.
- Produces:
  - `catalog_source.source_info(path, fetch=False) -> dict` — `{path, repo?, commit?, dirty?, sha256?, behind?}`: inside a git work tree → `repo` (origin URL), `commit` (HEAD, full sha), `dirty: True` only when the file has uncommitted changes; outside git → `sha256`. With `fetch=True` runs `git fetch --quiet` (no merge/pull) and sets `behind` = commits HEAD is behind its upstream (omitted when no upstream). CLI `python3 scripts/catalog_source.py <features.yaml> [--fetch]` prints the dict as YAML.
  - `python3 scripts/convert_features.py --features F --project P --out DIR` writes `DIR/_meta.yaml` = project + `repository.path: feature-table/data`, `repository.tag_prefix: feature-table/`, `source` (= `source_info` without fetch, plus `imported: YYYY-MM-DD`), `phases` (= `PHASES`), `sections: [{id, code, catalog_id, name, description}]`; one file per category `<section>.<NN>-<catalog_id>.yaml` (`NN` = zero-padded category number), groups ordered by `compareCodes` semantics, features in file order, `checkbox` from either metadata form, `code` kept, empty descriptions dropped. Prints the verification block and exits 0:
    ```
    catalog: <path> @ <commit[:12]>|sha256:<12>[ (uncommitted changes)]
    sections 2, categories 6, sub-categories 3, features 10
    checkbox: 2 with manifest id, 8 not supported
    verified: 10/10 features present once with the same title and checkbox
    ```
  - `golden_tool.py --features F --project P (--golden DIR [--update] | --site-out DIR)` (adapted from matrix-to-site's): runs `convert_features.py` into a fresh temp git repo with `scaffold.py`, then `build.mjs format`, `check`, `build`; compares `raw/`, `formatted/`, `data.json` (minus `generated`) and `verify.txt`; `--site-out` prints the dist path last.
  - Failures exit 1, one line each, naming ids: duplicate id (group or feature), nesting deeper than section → category → sub-category, missing required key (`title`, `id`, `code` on groups; `title`, `id` on features), two groups with the same display code, a feature id not matching `^[a-z0-9][a-z0-9-]*$`, or any `MISMATCH` from re-reading the written files.

- [ ] **Step 1: Failing tests:** golden comparison via `golden_tool.py --features fixtures/catalog.yaml --project fixtures/project.yaml --golden golden` (generate once with `--update` after implementing, then review the files by hand: order A.1, A.2, A.9, A.10, A.11; A.10 children A.10.1 then A.10.2; `hdmi-output` has `code` and `checkbox`; no `scope` keys; `A.11-empty-category.yaml` has `features: []`); one test per failure case above built by mutating the fixture in a temp file, asserting exit 1 and the id in stderr; `SourceTest`: file in a temp git repo with a commit → `commit` set, no `dirty`; after editing → `dirty: True`; file outside git → `sha256`; a clone behind its upstream with `fetch=True` → `behind: 1`.
- [ ] **Step 2: Run** `-k "Import or Source or Golden"` — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feature-to-site: catalog importer`

### Task 7: UI — loading, index, sidebar, group pages, table, filters

**Files:**
- Modify: `$S/assets/web/app.js`, `$S/assets/web/index.html`, `$S/assets/web/style.css`
- Modify: `$S/tests/golden_tool.py` (add `--set`, see below)
- Create: `$S/tests/browser/feature.e2e.mjs`, `$S/tests/golden/dom/*`
- Test: `$S/tests/test_feature_to_site.py` (`BrowserTest.test_dom`, skipped without `google-chrome`)

**Interfaces:**
- Consumes: Tasks 2–4 (`data.json.files`, `groupsOf`, `findGroup`, `columnsOf`, `tally`, `displayCode`, `compareCodes`, `checkboxLabel`).
- Produces (used by Tasks 8–10): `state.files = [{path, sha, doc, base}]`; `state.groups: Map<groupId, {file, group, parentId, sectionId}>`; `state.index: Map<featureId, {file, groupId, feature}>`; `state.meta.columns` set in memory from `columnsOf(meta)` after every load (never written back). Routes: `#/` overview, `#/g/<groupId>` group page, `#/search` search; query params `q`, `scope` (`in-scope|out-of-scope`), `status` (`no|in-progress|done|unset|notdone`, applied to the focus column), `checkbox` (`has|none`), `open` (feature id, group id, or `new:<groupId>`); `scope`/`status`/`checkbox` survive navigation like today's field filters.

Behaviour (spec "UI"): sidebar = section headings `A · Hardware`, categories by `compareCodes`, sub-categories indented under their category, badge = not-DONE in-scope count on the focus column including children; group page heading `A.10 · Input device`, crumbs `Overview / A · Hardware / A.10 · Input device`, own features then one block per child (`A.10.1 · Keyboard Keys` …), children-only categories show only blocks, sub-category page shows only its features; table columns Feature (name + id in small text + `custom` tag) | Scope | per-platform group EA FC GA | Checkbox (`checkboxLabel`, full id in `title`, muted when not supported) | Notes; out-of-scope rows get class `out-of-scope`, status cells blank; chips for scope, status, checkbox with counts; text filter matches name, id, description, checkbox, notes. Remove all `isReq()` branches, `fields`, risk, coverage, `label`, `comment` code.

- [ ] **Step 1: Failing e2e** in `feature.e2e.mjs` (snapshot mode, not signed in), each ending in `snap(name)`: `group-A.1`, `group-A.10` (asserts block order A.10.1, A.10.2 via `[data-group]` order), `group-A.9`, `group-A.10.1`, `group-A.11` (empty state), `search-notdone`, `filter-out-of-scope` (asserts the `touchpad` row has class `out-of-scope` and no pill), sidebar assertions: section headings in order `A`, `B`; `A.10.1` link nested inside the `A.10` item container.
- [ ] **Step 2: Run** `node feature-to-site/tests/browser/run.mjs feature` — FAIL. **Step 3: Implement.** **Step 4: Run** with `--update` once, review every snapshot by hand against the spec, then run without `--update` — PASS.
- [ ] **Step 5: Commit** `feature-to-site: hierarchy navigation and feature table`

Browser fixture data: `golden_tool.py --site-out` gains `--set <featureId>.<key>=<value>` (repeatable) applied to the imported YAML before `format`/`build`, so the browser run can have statuses, notes and an out-of-scope feature without changing the importer golden. The browser suite uses: `boot-to-shell` board-a ea/fc/ga `done`, board-b-ea `in-progress`; `hardware-watchdog` board-a-ea `no` with note `board-a-ea: see PROJ-12`, `qa: checked`; `touchpad` `scope=out-of-scope` and board-a-ea `done`. `run.mjs` passes these `--set` values.

### Task 8: UI — overview, drawer, editor, add feature

**Files:**
- Modify: `$S/assets/web/app.js`, `$S/assets/web/style.css`
- Modify: `$S/tests/browser/feature.e2e.mjs`, `$S/tests/golden/dom/*`

**Interfaces:**
- Consumes: Task 7 state/routes; Task 3 `addFeature`, `slugify`, `findFeature`; `commit(file, apply, message)` (existing, re-applies on conflict).
- Produces: commit messages `feature-table: edit <id>` and `feature-table: add <id> to <groupId>`.

Behaviour (spec "UI"): overview = one donut per column (`donePct`, legend No / In progress / not set), focus column = last column with any status, cards "In scope N · Out-of-scope M" and "Checkbox: with ÷ in-scope (pct)"; drawer = description (hidden when empty), id, Checkbox, Scope, per platform three phases each with pill + note, then QA note, `custom` tag; group drawer (`open=<groupId>`, "ⓘ Info" button on group pages) shows `code · title`, catalog id and description, read-only; editor: Scope select, status selects, note textareas for all keys; name/description/checkbox inputs only when `custom: true`, read-only text otherwise; id never editable; no Delete button anywhere; add form at `open=new:<groupId>` (button "＋ Add feature" on group pages when signed in): group select listing every category and sub-category as `code · title`, title (required), id (pre-filled by `slugify` while untouched, required, `^[a-z0-9][a-z0-9-]*$`, unique across `state.index` — message `id "<id>" already exists` / `id is required (letters a-z, digits, "-")`), description, Checkbox; hint line "New categories belong in the upstream features.yaml."

- [ ] **Step 1: Failing e2e:** snapshot `overview` and `overview-focus-<other>`; `drawer-hardware-watchdog` (PROJ-12 linked); live mode: `editor-catalog` (no name input, no delete button); change `hardware-watchdog` board-b-ga to DONE and save → fake repo file contains `board-b-ga: done`, commit message `feature-table: edit hardware-watchdog`; `add-form` snapshot; typing title "觸控板" leaves id empty and Save shows the required message; title "Caps lock" → id `caps-lock` → Save shows `already exists`; title "Fn lock" in `A.10.1` → fake repo `A.10-input-device.yaml` contains a `fn-lock` entry with `custom: true` under `keyboard-keys`; opening it shows editable name.
- [ ] **Step 2–4:** run / implement / `--update` once with hand review / run — PASS.
- [ ] **Step 5: Commit** `feature-to-site: overview, editor and add feature`

### Task 9: UI — batch (status and scope), exports

**Files:**
- Modify: `$S/assets/web/app.js`
- Modify: `$S/tests/browser/feature.e2e.mjs`, `$S/tests/golden/dom/*`, `$S/tests/golden/dom/export.csv`

**Interfaces:**
- Consumes: Task 3 `applyBatch`, `batchCommitMessage`; existing `commitFiles` (one commit across files).
- Produces: batch target select = every column (`<Platform> · <Phase>`) plus `Scope`; values No / In progress / DONE / — for columns, In scope / Out-of-scope for Scope; confirmation lists changed / skipped / "skipped N out-of-scope". CSV columns: `Section, Category, Sub-category, ID, Feature, Scope, <Platform> <Phase>…, Checkbox, Custom`.

- [ ] **Step 1: Failing e2e:** tick `boot-to-shell` and `relay` across groups on `#/search`, set Scope → Out-of-scope with note "kick-off" → one commit touching two files, `notes.qa` ends with `· Scope: In scope → Out-of-scope — kick-off`; then status batch board-a-ea DONE on the same two plus `caps-lock` → confirmation says `skipped 2 out-of-scope`; `export.csv` golden (includes out-of-scope rows with Scope value); `checkExportHtml(page, "A.10 · Input device")` and in the exported page clicking the Out-of-scope scope chip then In scope hides `touchpad` (assert row count changes).
- [ ] **Step 2–4:** run / implement / update+review / run — PASS.
- [ ] **Step 5: Commit** `feature-to-site: batch scope and exports`

### Task 10: SKILL.md, README, references — written test-first

**Files:**
- Create: `$S/SKILL.md`, `$S/assets/README.md` (rewritten for the feature table: layout, data shape, statuses, scope, adding features, versions, export, local preview), `$S/references/data-format.md` (feature/group YAML, `_meta.yaml`, validation rules)
- Modify: `$S/references/github-setup.md` (names only, done in Task 1 — verify), repo `README.md` (one line listing `feature-to-site`)
- Test: `$S/tests/test_hygiene.py` (already guards language and terms)

SKILL.md content is fixed by the spec's "SKILL.md flow" and "Project inputs"; frontmatter `name: feature-to-site`, description starts "Use when…" and triggers on: a features.yaml / feature catalog / feature taxonomy, wanting a per-project feature scope and status table (EA/FC/GA, platforms), a GitHub Pages dashboard or customer HTML report from it. Steps reference only scripts that exist: `catalog_source.py --fetch`, `make_project.py`, `scaffold.py`, `convert_features.py`, `build.mjs`, `github_status.py`. Report template: `## <PROJECT> Feature table pushed to <owner/repo>@<branch>`, commit, catalog source line, counts, platforms, decisions, GitHub steps.

- [ ] **Step 1 (RED baseline):** dispatch a fresh subagent with no skill loaded: "Here is `feature-to-site/tests/fixtures/catalog.yaml` and a scratch git repo `<tmp>` with origin `example-org/example-repo`. Make a project feature table site for project `demo`, platforms Board A and Board B, Jira `https://example.atlassian.net/browse/PROJ`, deployable to GitHub Pages." Record verbatim what it does (writes its own UI? pushes to main? asks for platforms? checks catalog freshness?).
- [ ] **Step 2 (GREEN):** write SKILL.md addressing the observed failures; run the same scenario with `feature-to-site/SKILL.md` given to the subagent (pushing replaced by a local bare remote). Expected: it uses the bundled scripts in order, never targets `main`, runs `catalog_source.py --fetch`, `convert_features.py` exits 0, `build.mjs check` prints `OK: 6 categories, 3 sub-categories, 10 features`, report follows the template.
- [ ] **Step 3 (REFACTOR):** close any new gap, re-run once.
- [ ] **Step 4: Run all tests:** `python3 -m unittest discover -s feature-to-site/tests -v` and `node --test feature-to-site/tests/` — PASS; `git diff --stat main -- matrix-to-site` — empty.
- [ ] **Step 5: Commit** `feature-to-site: SKILL.md and docs`
