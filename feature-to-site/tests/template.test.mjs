import test from "node:test";
import assert from "node:assert/strict";
import {
  columnsOf, noteKeysOf, tally, donePct, checkboxLabel, checkboxCoverage,
  displayCode, compareCodes, validateMeta, scopeOf, inScope, statusInfo, STATUSES, PHASES,
} from "../assets/web/template.js";

const ids = (n) => Array.from({ length: n }, (_, i) => ({ id: `p${i}` }));

test("columnsOf orders platforms then phases", () => {
  assert.deepEqual(columnsOf({ platforms: [{ id: "a" }, { id: "b" }] }).map((c) => c.id),
    ["a-ea", "a-fc", "a-ga", "b-ea", "b-fc", "b-ga"]);
  const cols = columnsOf({ platforms: ids(5) });
  assert.equal(cols.length, 15);
  assert.equal(cols[14].id, "p4-ga");
  assert.equal(cols[3].platform, "p1");
  assert.equal(cols[3].phase, "ea");
  assert.equal(cols[0].name, "EA");
  assert.equal(cols[3].name, "EA");
  assert.equal(cols[4].name, "FC");
});

test("noteKeysOf ends with qa", () => {
  const keys = noteKeysOf({ platforms: [{ id: "a" }] });
  assert.deepEqual(keys, ["a-ea", "a-fc", "a-ga", "qa"]);
});

test("tally counts in-scope only", () => {
  const fs = [{ status: { "a-ea": "done" } }, { status: { "a-ea": "no" } }, {},
    { scope: "out-of-scope", status: { "a-ea": "done" } }];
  const t = tally(fs, "a-ea");
  assert.deepEqual(t.values, { no: 1, "in-progress": 0, done: 1 });
  assert.equal(t.unset, 1);
  assert.equal(t.done, 1);
  assert.equal(t.open, 1);
  assert.equal(t.total, 3);
  assert.equal(donePct(t), 33);
  assert.equal(donePct(tally([], "a-ea")), 0);
});

test("scope and status info", () => {
  assert.equal(scopeOf({}), "in-scope");
  assert.equal(inScope([{}, { scope: "out-of-scope" }]).length, 1);
  assert.equal(statusInfo("unset").label, "—");
  assert.equal(statusInfo("unset").cls, "unset");
  assert.equal(statusInfo("done").label, "DONE");
  assert.equal(statusInfo("done").cls, "tone-yes");
  assert.notEqual(STATUSES[0].tone, STATUSES[1].tone);
  assert.deepEqual(PHASES.map((p) => p.id), ["ea", "fc", "ga"]);
});

test("checkbox helpers", () => {
  assert.equal(checkboxLabel("com.example::has_x"), "has_x");
  assert.equal(checkboxLabel(undefined), "not supported");
  assert.equal(checkboxLabel("com.example::"), "not supported");
  const c = checkboxCoverage([{ checkbox: "x::a" }, {}, { scope: "out-of-scope", checkbox: "x::b" }]);
  assert.deepEqual(c, { with: 1, total: 2, pct: 50 });
});

test("codes", () => {
  assert.equal(displayCode("A.1.0"), "A.1");
  assert.equal(displayCode("A.13.1"), "A.13.1");
  assert.equal(displayCode("A"), "A");
  assert.deepEqual(["A.10", "A.9", "A.2"].sort(compareCodes), ["A.2", "A.9", "A.10"]);
});

test("validateMeta", () => {
  const ok = { title: "T", platforms: [{ id: "a" }, { id: "b-1" }], sections: [{ id: "A" }], jira_url: "x" };
  assert.deepEqual(validateMeta(ok), []);
  assert.equal(validateMeta({ ...ok, platforms: [{ id: "a" }, { id: "a" }] }).length, 1);
  assert.equal(validateMeta({ ...ok, platforms: [] }).length, 1);
  const c = validateMeta({ ...ok, columns: [] });
  assert.equal(c.length, 1);
  assert.match(c[0], /"columns" is derived from platforms and phases; remove it/);
  assert.equal(validateMeta({ ...ok, phases: [{ id: "ea", name: "EA" }, { id: "ga", name: "GA" }] }).length, 1);
  assert.deepEqual(validateMeta({ ...ok, phases: PHASES }), []);
});
