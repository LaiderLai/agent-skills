# feature-to-site: sync a phase from the previous phase

## Why

FC normally continues from where EA ended, and GA from FC. Today every FC / GA status
is set by hand, one cell at a time (or with a batch over ticked rows). Teams want to
carry a whole platform's previous-phase statuses forward in one step, then adjust the
few that differ.

## Goals

- On the overview dashboard, a button under each platform's **FC** and **GA** donut:
  "⇐ Sync from EA" / "⇐ Sync from FC".
- It copies, for that platform, the previous phase's status into this phase for every
  **In scope** feature, as **one commit** across all category files.
- A confirmation dialog shows what will change before anything is saved.

## Non-goals

- Per-feature or per-selection sync (editor drawer / batch bar) — edit afterwards.
- Copying notes.
- Syncing across platforms, or EA from anything.

## Anti-goals

- Silently overwriting statuses the user set by hand without showing it first.
- Touching Out-of-scope features.

## Approaches

- A. Button in the single-feature editor — one feature at a time. Rejected: the need is
  carrying a whole phase forward.
- B. "= EA" value in the batch bar — only ticked rows. Rejected for the same reason.
- **C. Button under the FC / GA donut on the overview (chosen by the user)** — whole
  platform at once, then fix individual features in the editor.

## Behaviour

- Shown only when signed in (live data, not a version, not an exported report), under
  the FC and GA donuts of every platform. EA has none.
- For each In scope feature of that platform: target = source status.
  - Source not set → target left as is (my call: "nothing to carry forward" should not
    erase a value someone set).
  - Target already equal → skipped.
  - Target set to a different value → overwritten (counted separately in the dialog).
  - Out-of-scope features → untouched.
- Confirmation dialog: "Sync lyoncore · FC from EA" with counts — will set N
  (of which M overwrite an existing different value, listed by feature), unchanged K,
  source not set S, out-of-scope O — and Cancel / Sync & save. Nothing to change →
  the dialog says so and offers only Close.
- Saved through the existing multi-file commit path (one commit; concurrent-edit
  handling as for batch): message
  `feature-table: sync <Platform> · FC from EA for N feature(s)`.
- No notes are written.

## Left to the builder

Exact button style and dialog layout (follow the existing batch confirmation dialog);
where the model helper lives (a pure function next to `applyBatch` in `model.js`,
unit-tested).
