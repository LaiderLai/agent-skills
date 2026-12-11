import test from "node:test";
import assert from "node:assert/strict";
import { applyBatch, batchNoteLine, batchCommitMessage, findFeature, syncPhase, syncCommitMessage } from "../assets/web/model.js";

const doc = () => ({
  id: "A.1", name: "Cat",
  features: [
    { id: "f1", name: "One", status: { "board-a-ea": "no" } },
    { id: "f2", name: "Two", scope: "out-of-scope", status: { "board-a-ea": "done" }, notes: { qa: "keep" } },
  ],
  children: [{ id: "A.1.1", name: "C", features: [{ id: "f3", name: "Three" }] }],
});

test("status batch skips out-of-scope, covers children", () => {
  const r = applyBatch(doc(), ["f1", "f2", "f3", "gone"], "board-a-ea", "done",
    { note: "sync", date: "2026-12-03", targetName: "Board A \u00b7 EA", own: new Set(["gone", "f1"]) });
  assert.deepEqual(r.changed, ["f1", "f3"]);
  assert.deepEqual(r.notApplicable, ["f2"]);
  assert.deepEqual(r.missing, ["gone"]);
  assert.equal(findFeature(r.doc, "f3").feature.status["board-a-ea"], "done");
  assert.equal(findFeature(r.doc, "f1").feature.notes["board-a-ea"], "2026-12-03 \u00b7 Board A \u00b7 EA: No \u2192 DONE \u2014 sync");
  assert.deepEqual(applyBatch(doc(), ["f1"], "board-a-ea", "done", { date: "d", targetName: "x" }).missing, []);
});

test("unset removes", () => {
  const r = applyBatch(doc(), ["f1"], "board-a-ea", "unset", { date: "d", targetName: "x" });
  assert.equal(findFeature(r.doc, "f1").feature.status, undefined);
});

test("scope batch", () => {
  const r = applyBatch(doc(), ["f2", "f1"], "scope", "in-scope", { note: "back", date: "2026-12-03", targetName: "Scope" });
  assert.deepEqual(r.changed, ["f2"]);
  assert.deepEqual(r.skipped, ["f1"]);
  const f2 = findFeature(r.doc, "f2").feature;
  assert.equal("scope" in f2, false);
  assert.equal(f2.notes.qa, "keep\n\n2026-12-03 \u00b7 Scope: Out-of-scope \u2192 In scope \u2014 back");
  assert.deepEqual(f2.status, { "board-a-ea": "done" });
});

test("out then in keeps status and notes", () => {
  const d = doc();
  const out = applyBatch(d, ["f1"], "scope", "out-of-scope", { date: "d", targetName: "Scope" }).doc;
  const back = applyBatch(out, ["f1"], "scope", "in-scope", { date: "d", targetName: "Scope" }).doc;
  assert.deepEqual(findFeature(back, "f1").feature, d.features[0]);
});

test("lines", () => {
  assert.equal(batchNoteLine("2026-12-03", "T", "\u2014", "No", "n"), "2026-12-03 \u00b7 T: \u2014 \u2192 No \u2014 n");
  assert.equal(batchCommitMessage("Board A \u00b7 EA", "DONE", 2), "feature-table: set Board A \u00b7 EA to DONE for 2 feature(s)");
});

test("syncPhase copies source phase to target phase", () => {
  const d = {
    id: "A.1", name: "Cat",
    features: [
      { id: "a", name: "A", status: { "board-a-ea": "done" }, notes: { qa: "x" } },
      { id: "b", name: "B", status: { "board-a-ea": "no", "board-a-fc": "done" } },
      { id: "c", name: "C", status: { "board-a-ea": "in-progress", "board-a-fc": "in-progress" } },
      { id: "d", name: "D", status: { "board-a-fc": "done" } },
      { id: "e", name: "E", scope: "out-of-scope", status: { "board-a-ea": "done" } },
    ],
    children: [{ id: "A.1.1", name: "C", features: [{ id: "f", name: "F", status: { "board-a-ea": "done" } }] }],
  };
  const before = JSON.parse(JSON.stringify(d));
  const r = syncPhase(d, "board-a-ea", "board-a-fc");
  assert.deepEqual(d, before);
  assert.deepEqual(r.set, [{ id: "a", from: "unset" }, { id: "b", from: "done" }, { id: "f", from: "unset" }]);
  assert.deepEqual(r.overwritten, [{ id: "b", from: "done", to: "no" }]);
  assert.deepEqual(r.unchanged, ["c"]);
  assert.deepEqual(r.sourceUnset, ["d"]);
  assert.deepEqual(r.outOfScope, ["e"]);
  assert.equal(findFeature(r.doc, "d").feature.status["board-a-fc"], "done");
  assert.equal(findFeature(r.doc, "e").feature.status["board-a-fc"], undefined);
  assert.equal(findFeature(r.doc, "a").feature.status["board-a-fc"], "done");
  assert.equal(findFeature(r.doc, "b").feature.status["board-a-fc"], "no");
  assert.equal(findFeature(r.doc, "f").feature.status["board-a-fc"], "done");
  for (const id of ["a", "b", "c", "d", "e", "f"]) {
    assert.deepEqual(findFeature(r.doc, id).feature.notes, findFeature(before, id).feature.notes);
  }
});

test("syncCommitMessage", () => {
  assert.equal(syncCommitMessage("Board A", "FC", "EA", 1), "feature-table: sync Board A \u00b7 FC from EA for 1 feature");
  assert.ok(syncCommitMessage("Board A", "FC", "EA", 3).endsWith("for 3 features"));
});
