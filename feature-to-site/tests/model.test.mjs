import test from "node:test";
import assert from "node:assert/strict";
import { dumpGroupFile, validateGroupFile, groupsOf, findGroup, findFeature, slugify, addFeature, parseYaml } from "../assets/web/model.js";

const meta = { title: "T", platforms: [{ id: "board-a", name: "Board A" }], sections: [{ id: "A" }] };
const fixture = () => ({
  features: [],
  children: [
    { name: "Child", id: "A.1.1", catalog_id: "c2", features: [{ id: "child-one", name: "Child one" }] },
  ],
  name: "Cat",
  catalog_id: "c1",
  id: "A.1",
  features: [
    {
      notes: { qa: "ok", "board-a-ea": "memo", "board-a-fc": "" },
      status: { "board-a-fc": "in-progress", "board-a-ea": "no" },
      scope: "in-scope",
      custom: false,
      checkbox: "com.example::has_x",
      description: "",
      name: "Feat",
      code: "A.1.1",
      id: "feat",
    },
  ],
});

test("canonical dump", () => {
  const expected = `id: A.1
catalog_id: c1
name: Cat
features:
  - id: feat
    code: A.1.1
    name: Feat
    checkbox: com.example::has_x
    status:
      board-a-ea: "no"
      board-a-fc: in-progress
    notes:
      board-a-ea: memo
      qa: ok
children:
  - id: A.1.1
    catalog_id: c2
    name: Child
    features:
      - id: child-one
        name: Child one
`;
  assert.equal(dumpGroupFile(fixture(), meta), expected);
  assert.deepEqual(parseYaml(expected).features[0].status["board-a-ea"], "no");
});

const base = () => ({ id: "A.1", catalog_id: "c", name: "Cat", features: [{ id: "a", name: "A" }] });
const has = (doc, sub) => assert.ok(validateGroupFile(doc, meta, "f").some((e) => e.includes(sub)), sub);

test("valid doc has no errors", () => assert.deepEqual(validateGroupFile(fixture(), meta, "f"), []));
test("validation rules", () => {
  has({ ...base(), id: "a1" }, "id");
  has({ ...base(), id: "B.1" }, "section");
  has({ ...base(), children: [{ id: "A.2.1", name: "x", features: [] }] }, "A.1.<n>");
  has({ ...base(), children: [{ id: "A.1.1", name: "x", features: [], children: [] }] }, "children");
  has({ ...base(), features: [{ id: "Bad_Id", name: "x" }] }, "id");
  has({ ...base(), features: [{ id: "a", name: "x" }, { id: "a", name: "y" }] }, "duplicate");
  has({ ...base(), bogus: 1 }, "unknown key");
  has({ ...base(), features: [{ id: "a", name: "x", bogus: 1 }] }, "unknown key");
  has({ ...base(), features: [{ id: "a", name: "x", status: { "board-a-ea": "maybe" } }] }, "status");
  has({ ...base(), features: [{ id: "a", name: "x", status: { zzz: "no" } }] }, "zzz");
  has({ ...base(), features: [{ id: "a", name: "x", notes: { zzz: "t" } }] }, "zzz");
  has({ ...base(), features: [{ id: "a", name: "x", scope: "maybe" }] }, "scope");
  has({ ...base(), features: [{ id: "a", name: "x", custom: "yes" }] }, "custom");
  has({ ...base(), features: [{ id: "a", name: "x", checkbox: 1 }] }, "checkbox");
  has({ ...base(), features: [{ id: "a", name: "x", code: 1 }] }, "code");
  has({ ...base(), features: [{ id: "a", name: "x", description: 1 }] }, "description");
  has({ ...base(), features: "x" }, "features");
  assert.deepEqual(validateGroupFile({ ...base(), features: [] }, meta, "f"), []);
});

test("groups and find", () => {
  const d = fixture();
  assert.deepEqual(groupsOf(d).map((g) => [g.group.id, g.parentId]), [["A.1", null], ["A.1.1", "A.1"]]);
  assert.equal(findGroup(d, "A.1.1").name, "Child");
  assert.equal(findGroup(d, "zz"), null);
  assert.equal(findFeature(d, "child-one").group.id, "A.1.1");
  assert.equal(findFeature(d, "nope"), null);
});

test("slugify", () => {
  assert.equal(slugify("Caps Lock (LED)"), "caps-lock-led");
  assert.equal(slugify("\u89f8\u63a7\u677f"), "");
  assert.equal(slugify("!!!"), "");
});

test("addFeature", () => {
  const d = fixture();
  const before = JSON.stringify(d);
  const n = addFeature(d, "A.1.1", { id: "new-one", name: "N", description: "", checkbox: "" }, new Set(["other"]));
  assert.equal(JSON.stringify(d), before);
  const added = findFeature(n, "new-one");
  assert.equal(added.group.id, "A.1.1");
  assert.equal(added.feature.custom, true);
  assert.throws(() => addFeature(d, "A.1", { id: "other", name: "N" }, new Set(["other"])), /already exists/);
  assert.throws(() => addFeature(d, "A.1", { id: "child-one", name: "N" }, new Set()), /already exists/);
  assert.throws(() => addFeature(d, "A.1", { id: "", name: "N" }, new Set()));
});
