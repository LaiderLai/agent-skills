# feature-to-site Phase Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Under each platform's FC and GA donut on the overview, a "⇐ Sync from EA / FC" button copies the previous phase's statuses for all In scope features in one commit, after a confirmation dialog.

**Architecture:** A pure `syncPhase` in `model.js` computes the change per category file (unit-tested); `app.js` renders the buttons, a confirmation dialog built from a preview over all files, and saves through the existing `commitFiles` (one commit, concurrent-edit safe).

**Tech Stack:** vanilla ES modules, `node --test`, headless-Chrome e2e (`tests/browser/run.mjs feature`).

**Spec:** `docs/superpowers/specs/2026-12-11-feature-to-site-phase-sync-design.md`

All paths relative to `agent-skills/`. `S=feature-to-site`.

## Global Constraints

- `matrix-to-site/` untouched; English only; no sensitive terms; non-ASCII test input as escapes; no `__pycache__` tracked.
- Button labels exactly `⇐ Sync from EA` (FC) and `⇐ Sync from FC` (GA); none under EA; only when `canEdit()` (live, signed in, not a version, not an export).
- Commit message exactly `feature-table: sync <Platform> · <Phase> from <Prev> for N feature(s)` (`feature` when N is 1).
- Source not set → target untouched; equal → unchanged; different → overwritten; Out-of-scope → untouched; notes never written.

## Review Focus

- Feature whose source status is not set but target is set: target must survive. → Task 1 test.
- Out-of-scope feature with a source status: must not be changed. → Task 1 test.
- Features in sub-categories (children) must be synced like top-level ones. → Task 1 test.
- Nothing to change (all equal / not set): dialog says so, no commit. → Task 2 e2e.
- Someone saved in between (file changed at branch head): `commitFiles` re-applies `syncPhase` on the latest file, so the result reflects the latest data. → covered by reuse of `commitFiles` (Task 2 uses the same `apply` pattern as `saveBatch`).

---

### Task 1: `syncPhase` in model.js

**Files:**
- Modify: `$S/assets/web/model.js`
- Test: `$S/tests/batch.test.mjs`

**Interfaces:**
- Produces: `syncPhase(doc, fromColumn, toColumn) → {doc, set: [{id, from}], overwritten: [{id, from, to}], unchanged: string[], sourceUnset: string[], outOfScope: string[]}` — `doc` is a category file (features + children), not mutated; `set` lists every feature whose target changes (`from` = old target value or `"unset"`); `overwritten` ⊂ `set` where the old target was a different set value; ids in file order, category features before children.
- Produces: `syncCommitMessage(platformName, phaseName, prevName, n) → string`.

- [ ] **Step 1: Write failing tests** in `batch.test.mjs` (`test("syncPhase …")`): on a doc with features
  `a {ea: done}` (fc unset) → set; `b {ea: no, fc: done}` → overwritten (`{id:"b", from:"done", to:"no"}`); `c {ea: in-progress, fc: in-progress}` → unchanged; `d {fc: done}` (ea unset) → sourceUnset and `fc` stays `done`; `e {scope: out-of-scope, ea: done}` → outOfScope and unchanged in doc; a child-group feature `f {ea: done}` → set; notes of all features identical before/after; input doc deep-equal to a pre-call clone. `syncCommitMessage("Board A","FC","EA",1) === "feature-table: sync Board A · FC from EA for 1 feature"` and `…,3)` ends `for 3 features`.
- [ ] **Step 2: Run** `node --test feature-to-site/tests/` — FAIL (not exported).
- [ ] **Step 3: Implement** both in `model.js` (statuses keyed `<platform>-<phase>` as everywhere; reuse `scopeOf`).
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feature-to-site: syncPhase model helper`

### Task 2: Overview buttons, confirmation dialog, save

**Files:**
- Modify: `$S/assets/web/app.js` (`viewOverview` donut cards; new `openSyncConfirm(toColumnId)`, `saveSync(preview)`; click handler `data-sync="<toColumnId>"`), `$S/assets/web/style.css` (button under donut)
- Modify: `$S/tests/browser/feature.e2e.mjs`, `$S/tests/golden/dom/*` (re-baseline), `$S/assets/README.md` and `$S/SKILL.md` Overview line (one sentence each)

**Interfaces:**
- Consumes: `syncPhase`, `syncCommitMessage` (Task 1); `commitFiles(changes, message)` where `changes = [{file, apply: (latestDoc) => newDoc}]` exactly like `saveBatch`; `columnsOf`/`state.meta.columns` (`{id, platform, phase, name}`), `PHASES` order gives the previous phase.
- Produces: buttons `button[data-sync="<platform>-fc"]` / `"<platform>-ga"`; dialog `#sync-confirm` with `[data-action="sync-confirm"]` / `[data-action="sync-cancel"]`.

Dialog text (counts over all files): title `Sync <Platform> · <Phase> from <Prev>`; lines `Will set: N` (feature names listed), `Overwrites a different value: M` (each `name: OLD → NEW` using status labels), `Already equal: K`, `<Prev> not set (left as is): S`, `Out-of-scope (skipped): O`. When N is 0: text `Nothing to change.` and only a Close button. Clicking the donut itself still changes focus; the button must not (stop propagation).

- [ ] **Step 1: Failing e2e** (signed-in section, fixture statuses from `run.mjs`: boot-to-shell board-a ea/fc/ga done, board-b-ea in-progress; hardware-watchdog board-a-ea no; touchpad out-of-scope board-a-ea done):
  - Not signed in (snapshot mode): no `[data-sync]` on the overview.
  - Signed in: buttons exist for `board-a-fc`, `board-a-ga`, `board-b-fc`, `board-b-ga`; none for `*-ea`; labels as in Global Constraints.
  - Click `[data-sync="board-b-fc"]` → `#sync-confirm` shows `Will set: 1` (boot-to-shell), `EA not set (left as is): 8`, `Out-of-scope (skipped): 1`; snapshot `sync-confirm`; confirm → one commit, message `feature-table: sync Board B · FC from EA for 1 feature`, repo file `A.01-system.yaml` contains `board-b-fc: in-progress`; touchpad's file unchanged. Then `reset()`.
  - Click `[data-sync="board-a-fc"]` → `Already equal: 1` (boot-to-shell), `Will set: 1` (hardware-watchdog, to No), `Out-of-scope (skipped): 1`; Cancel → no commit.
  - Click `[data-sync="board-a-ga"]` → `Nothing to change.`, only Close, no commit.
  - Clicking a sync button does not change the focused donut.
- [ ] **Step 2: Run** `node feature-to-site/tests/browser/run.mjs feature` — FAIL.
- [ ] **Step 3: Implement** in app.js/style.css; one-sentence doc mentions in README ("Sync from EA/FC" on the overview) and SKILL.md Overview list.
- [ ] **Step 4: Run** with `--update` once, hand-check golden diffs (overview snapshots in snapshot mode must be unchanged — buttons only when signed in), then run without `--update`; also `python3 -m unittest discover -s feature-to-site/tests` and `node --test feature-to-site/tests/` — PASS.
- [ ] **Step 5: Commit** `feature-to-site: sync a phase from the previous phase on the overview`
