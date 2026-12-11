// Shared data model for the feature table: used by the web editor (browser)
// and by tools/build.mjs (Node, CI) so both write byte-identical YAML.
import { load, dump } from "./vendor/js-yaml.mjs";

import { STATUSES, STATUS_IDS, SCOPES, columnsOf, noteKeysOf, scopeOf } from "./template.js";

export { STATUSES, STATUS_IDS };

const GROUP_KEYS = ["id", "catalog_id", "name", "description", "features", "children"];
const CHILD_KEYS = ["id", "catalog_id", "name", "description", "features"];
const FEATURE_KEYS = ["id", "code", "name", "description", "checkbox", "custom", "scope", "status", "notes"];
const FEATURE_ID = /^[a-z0-9][a-z0-9-]*$/;

export function cleanText(value) {
  if (value === undefined || value === null) return "";
  return String(value)
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "    ")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function orderedMap(map, order, clean) {
  if (!map || typeof map !== "object" || Array.isArray(map)) return undefined;
  const keys = [...order.filter((k) => k in map), ...Object.keys(map).filter((k) => !order.includes(k))];
  const out = {};
  for (const key of keys) {
    const v = clean(map[key]);
    if (v) out[key] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

function prune(obj, keep = []) {
  for (const [key, value] of Object.entries(obj)) {
    if (keep.includes(key)) continue;
    if (value === undefined || value === "") delete obj[key];
  }
  return obj;
}

export function normalizeFeature(feature, meta) {
  const out = {
    id: cleanText(feature.id),
    code: typeof feature.code === "string" ? cleanText(feature.code) : feature.code,
    name: cleanText(feature.name),
    description: typeof feature.description === "string" ? cleanText(feature.description) : feature.description,
    checkbox: typeof feature.checkbox === "string" ? cleanText(feature.checkbox) : feature.checkbox,
    custom: feature.custom === false ? undefined : feature.custom,
    scope: feature.scope === "in-scope" ? undefined : feature.scope,
    status: orderedMap(feature.status, columnsOf(meta).map((c) => c.id), (v) => v),
    notes: orderedMap(feature.notes, noteKeysOf(meta), cleanText),
  };
  for (const key of Object.keys(feature)) {
    if (!FEATURE_KEYS.includes(key)) out[key] = feature[key];
  }
  return prune(out);
}

function normalizeGroup(group) {
  const out = {
    id: cleanText(group.id),
    catalog_id: typeof group.catalog_id === "string" ? cleanText(group.catalog_id) : group.catalog_id,
    name: cleanText(group.name),
    description: cleanText(group.description),
    features: Array.isArray(group.features) ? group.features : group.features ?? [],
  };
  return out;
}

export function normalizeGroupFile(doc, meta) {
  const build = (g) => {
    const out = normalizeGroup(g);
    out.features = Array.isArray(g.features) ? g.features.map((f) => normalizeFeature(f, meta)) : g.features ?? [];
    return out;
  };
  const out = build(doc);
  if (Array.isArray(doc.children) && doc.children.length) out.children = doc.children.map((c) => {
    const child = build(c);
    for (const key of Object.keys(c)) if (!CHILD_KEYS.includes(key)) child[key] = c[key];
    return prune(child, ["features"]);
  });
  else if (doc.children !== undefined && !Array.isArray(doc.children)) out.children = doc.children;
  for (const key of Object.keys(doc)) if (!GROUP_KEYS.includes(key)) out[key] = doc[key];
  return prune(out, ["features"]);
}

export function parseYaml(text) {
  return load(text);
}

export function dumpGroupFile(doc, meta) {
  return dump(normalizeGroupFile(doc, meta), {
    indent: 2,
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
  });
}

const isMap = (v) => v && typeof v === "object" && !Array.isArray(v);

/** Returns a list of human readable errors; empty when valid. */
export function validateGroupFile(doc, meta, label = doc?.id ?? "?") {
  const errors = [];
  const err = (msg) => errors.push(`${label}: ${msg}`);
  if (!isMap(doc)) return [`${label}: not a YAML mapping`];
  const sectionIds = (meta.sections ?? []).map((s) => s.id);
  const columnIds = columnsOf(meta).map((c) => c.id);
  const noteKeys = noteKeysOf(meta);
  const seen = new Set();

  const checkFeatures = (group, where) => {
    if (!Array.isArray(group.features)) return err(`${where}features must be a list`);
    group.features.forEach((feature, index) => {
      const at = `${where}feature #${index + 1}${feature?.id ? ` (${feature.id})` : ""}`;
      const ferr = (msg) => err(`${at}: ${msg}`);
      if (!isMap(feature)) return ferr("not a mapping");
      for (const key of Object.keys(feature)) if (!FEATURE_KEYS.includes(key)) ferr(`unknown key "${key}"`);
      if (typeof feature.id !== "string" || !FEATURE_ID.test(feature.id)) ferr(`id "${feature.id ?? ""}" must match ${FEATURE_ID}`);
      else if (seen.has(feature.id)) ferr("duplicate id");
      else seen.add(feature.id);
      if (!cleanText(feature.name)) ferr("name is required");
      for (const key of ["code", "checkbox", "description"]) {
        if (feature[key] !== undefined && typeof feature[key] !== "string") ferr(`${key} must be text`);
      }
      if (feature.custom !== undefined && typeof feature.custom !== "boolean") ferr("custom must be true or false");
      if (feature.scope !== undefined && !SCOPES.some((s) => s.id === feature.scope)) {
        ferr(`scope "${feature.scope}" must be one of ${SCOPES.map((s) => s.id).join(", ")}`);
      }
      if (feature.status !== undefined) {
        if (!isMap(feature.status)) ferr("status must be a mapping");
        else {
          for (const [column, value] of Object.entries(feature.status)) {
            if (!columnIds.includes(column)) ferr(`status column "${column}" is not a platform/phase column`);
            if (!STATUS_IDS.includes(value)) ferr(`status "${column}: ${value}" must be one of ${STATUS_IDS.join(", ")}`);
          }
        }
      }
      if (feature.notes !== undefined) {
        if (!isMap(feature.notes)) ferr("notes must be a mapping");
        else {
          for (const [key, value] of Object.entries(feature.notes)) {
            if (!noteKeys.includes(key)) ferr(`notes key "${key}" must be one of ${noteKeys.join(", ")}`);
            if (typeof value !== "string") ferr(`notes "${key}" must be text`);
          }
        }
      }
    });
  };

  for (const key of Object.keys(doc)) if (!GROUP_KEYS.includes(key)) err(`unknown key "${key}"`);
  if (!/^[A-Z]+\.\d+$/.test(doc.id ?? "")) err(`id "${doc.id}" must look like "A.1"`);
  else if (!sectionIds.includes(doc.id.split(".")[0])) err(`section "${doc.id.split(".")[0]}" is not defined in _meta.yaml`);
  if (!cleanText(doc.name)) err("name is required");
  if (doc.description !== undefined && typeof doc.description !== "string") err("description must be text");
  checkFeatures(doc, "");

  if (doc.children !== undefined) {
    if (!Array.isArray(doc.children)) err("children must be a list");
    else {
      doc.children.forEach((child, i) => {
        const where = `child #${i + 1}${child?.id ? ` (${child.id})` : ""}: `;
        if (!isMap(child)) return err(`${where}not a mapping`);
        for (const key of Object.keys(child)) {
          if (key === "children") err(`${where}children cannot have "children"`);
          else if (!CHILD_KEYS.includes(key)) err(`${where}unknown key "${key}"`);
        }
        if (typeof child.id !== "string" || !new RegExp(`^${escapeRe(String(doc.id))}\\.\\d+$`).test(child.id)) {
          err(`${where}id must look like "${doc.id}.<n>"`);
        }
        if (!cleanText(child.name)) err(`${where}name is required`);
        checkFeatures(child, where);
      });
    }
  }
  return errors;
}

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function groupsOf(doc) {
  return [{ group: doc, parentId: null }, ...(doc.children ?? []).map((c) => ({ group: c, parentId: doc.id }))];
}

export const findGroup = (doc, id) => groupsOf(doc).find((g) => g.group.id === id)?.group ?? null;

export function findFeature(doc, id) {
  for (const { group } of groupsOf(doc)) {
    const feature = (group.features ?? []).find((f) => f.id === id);
    if (feature) return { group, feature };
  }
  return null;
}

export function slugify(title) {
  return String(title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function addFeature(doc, groupId, { id, name, description, checkbox }, takenIds = new Set()) {
  if (typeof id !== "string" || !FEATURE_ID.test(id)) throw new Error(`invalid id "${id ?? ""}": use lowercase letters, digits and dashes`);
  if (takenIds.has(id) || findFeature(doc, id)) throw new Error(`id "${id}" already exists`);
  const out = JSON.parse(JSON.stringify(doc));
  const group = findGroup(out, groupId);
  if (!group) throw new Error(`group "${groupId}" not found`);
  group.features = [...(group.features ?? []), { id, name, description, checkbox, custom: true }];
  return out;
}

export function sameFeature(a, b, meta) {
  return JSON.stringify(normalizeFeature(a ?? {}, meta)) === JSON.stringify(normalizeFeature(b ?? {}, meta));
}

/** One meeting-note line: `YYYY-MM-DD · <target>: <OLD> → <NEW> — <note>`. */
export function batchNoteLine(date, targetName, oldLabel, newLabel, note) {
  return `${date} · ${targetName}: ${oldLabel} → ${newLabel} — ${cleanText(note)}`;
}

const statusLabel = (v) => (v === "unset" ? "—" : STATUSES.find((s) => s.id === v)?.label ?? v);
const scopeLabel = (v) => SCOPES.find((s) => s.id === v)?.label ?? v;

/**
 * Set a column status (or "scope") on the features of `doc` listed in `ids`, children included.
 * Out-of-scope features are reported in `notApplicable` for column targets. Features already
 * at `value` are skipped. A non-empty note is appended to notes[<column>] (notes.qa for scope).
 * `doc` is not mutated.
 */
export function applyBatch(doc, ids, target, value, { note = "", date, targetName, own } = {}) {
  const out = JSON.parse(JSON.stringify(doc));
  const wanted = new Set(ids);
  const changed = [];
  const skipped = [];
  const notApplicable = [];
  const text = cleanText(note);
  const isScope = target === "scope";
  const present = new Set();
  for (const { group } of groupsOf(out)) {
    for (const feature of group.features ?? []) {
      present.add(feature.id);
      if (!wanted.has(feature.id)) continue;
      let oldLabel, newLabel;
      if (isScope) {
        const old = scopeOf(feature);
        if (old === value) {
          skipped.push(feature.id);
          continue;
        }
        if (value === "in-scope") delete feature.scope;
        else feature.scope = value;
        oldLabel = scopeLabel(old);
        newLabel = scopeLabel(value);
      } else {
        if (scopeOf(feature) === "out-of-scope") {
          notApplicable.push(feature.id);
          continue;
        }
        const old = feature.status?.[target] || "unset";
        if (old === value) {
          skipped.push(feature.id);
          continue;
        }
        feature.status = { ...feature.status };
        if (value === "unset") delete feature.status[target];
        else feature.status[target] = value;
        if (!Object.keys(feature.status).length) delete feature.status;
        oldLabel = statusLabel(old);
        newLabel = statusLabel(value);
      }
      if (text) {
        const key = isScope ? "qa" : target;
        const line = batchNoteLine(date, targetName, oldLabel, newLabel, text);
        const existing = cleanText(feature.notes?.[key]);
        feature.notes = { ...feature.notes, [key]: existing ? `${existing}\n\n${line}` : line };
      }
      changed.push(feature.id);
    }
  }
  const missing = own ? [...own].filter((id) => wanted.has(id) && !present.has(id)) : [];
  return { doc: out, changed, skipped, notApplicable, missing };
}

/** Commit message for a batch: `feature-table: set <title> to <label> for N feature(s)`. */
export function batchCommitMessage(targetTitle, valueLabel, n) {
  return `feature-table: set ${targetTitle} to ${valueLabel} for ${n} feature(s)`;
}

export function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Copy `fromColumn` statuses onto `toColumn` for in-scope features; never touches notes. */
export function syncPhase(doc, fromColumn, toColumn) {
  const out = JSON.parse(JSON.stringify(doc));
  const set = [];
  const overwritten = [];
  const unchanged = [];
  const sourceUnset = [];
  const outOfScope = [];
  for (const { group } of groupsOf(out)) {
    for (const feature of group.features ?? []) {
      if (scopeOf(feature) === "out-of-scope") {
        outOfScope.push(feature.id);
        continue;
      }
      const source = feature.status?.[fromColumn] || "unset";
      if (source === "unset") {
        sourceUnset.push(feature.id);
        continue;
      }
      const old = feature.status?.[toColumn] || "unset";
      if (old === source) {
        unchanged.push(feature.id);
        continue;
      }
      feature.status = { ...feature.status, [toColumn]: source };
      set.push({ id: feature.id, from: old });
      if (old !== "unset") overwritten.push({ id: feature.id, from: old, to: source });
    }
  }
  return { doc: out, set, overwritten, unchanged, sourceUnset, outOfScope };
}

/** Commit message for a phase sync: `feature-table: sync <Platform> · <Phase> from <Prev> for N feature(s)`. */
export function syncCommitMessage(platformName, phaseName, prevName, n) {
  return `feature-table: sync ${platformName} \u00b7 ${phaseName} from ${prevName} for ${n} feature${n === 1 ? "" : "s"}`;
}
