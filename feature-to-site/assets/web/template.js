// Pure helpers for the feature table template, shared by the web app (browser) and tools (Node).

export const TONES = ["yes", "no", "open", "neutral", "info", "warn"];

export const STATUSES = [
  { id: "no", label: "No", resolved: false, tone: "warn", title: "Open – not done" },
  { id: "in-progress", label: "In progress", resolved: false, tone: "open", title: "Open – work in progress" },
  { id: "done", label: "DONE", resolved: true, tone: "yes", title: "Resolved – done" },
];
export const STATUS_IDS = STATUSES.map((s) => s.id);

export const PHASES = [
  { id: "ea", name: "EA" },
  { id: "fc", name: "FC" },
  { id: "ga", name: "GA" },
];

export const SCOPES = [
  { id: "in-scope", label: "In scope" },
  { id: "out-of-scope", label: "Out-of-scope" },
];

const UNSET = { label: "—", title: "Not set", cls: "unset" };

export function columnsOf(meta) {
  return (meta?.platforms ?? []).flatMap((p) =>
    PHASES.map((ph) => ({ id: `${p.id}-${ph.id}`, platform: p.id, phase: ph.id, name: `${p.name ?? p.id} ${ph.name}` })),
  );
}

export const noteKeysOf = (meta) => [...columnsOf(meta).map((c) => c.id), "qa"];

export const scopeOf = (feature) => (feature?.scope === "out-of-scope" ? "out-of-scope" : "in-scope");
export const inScope = (features) => features.filter((f) => scopeOf(f) === "in-scope");

export function statusInfo(value) {
  if (!value || value === "unset") return { ...UNSET };
  const s = STATUSES.find((x) => x.id === value);
  if (!s) return { label: value, title: value, cls: "unset" };
  return { label: s.label, title: s.title, cls: `tone-${s.tone}` };
}

export function tally(features, columnId) {
  const values = Object.fromEntries(STATUS_IDS.map((id) => [id, 0]));
  let unset = 0;
  const items = inScope(features);
  for (const f of items) {
    const v = f.status?.[columnId];
    if (v && Object.hasOwn(values, v)) values[v]++;
    else unset++;
  }
  return { values, unset, done: values.done, open: values.no + values["in-progress"], total: items.length };
}

export const donePct = (t) => (t.total ? Math.round((t.done / t.total) * 100) : 0);

export function checkboxLabel(id) {
  const label = String(id ?? "").split("::").pop();
  return label || "not supported";
}

export function checkboxCoverage(features) {
  const items = inScope(features);
  const withBox = items.filter((f) => f.checkbox).length;
  return { with: withBox, total: items.length, pct: items.length ? Math.round((withBox / items.length) * 100) : 0 };
}

export const displayCode = (code) => String(code).replace(/\.0$/, "");

export function compareCodes(a, b) {
  const pa = String(a).split(".");
  const pb = String(b).split(".");
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i], y = pb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    const c = nx && ny ? Number(x) - Number(y) : x < y ? -1 : x > y ? 1 : 0;
    if (c) return c;
  }
  return 0;
}

/** Returns a list of human readable errors for _meta.yaml. */
export function validateMeta(meta) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return ["_meta.yaml: not a YAML mapping"];
  const errors = [];
  const err = (msg) => errors.push(`_meta.yaml: ${msg}`);
  const unique = (ids, what) => {
    const seen = new Set();
    for (const id of ids) {
      if (seen.has(id)) err(`duplicate ${what} "${id}"`);
      seen.add(id);
    }
  };
  if (typeof meta.title !== "string" || !meta.title.trim()) err("title must not be empty");
  if ("columns" in meta) err('"columns" is derived from platforms and phases; remove it');

  if (!Array.isArray(meta.platforms) || !meta.platforms.length) err("platforms must be a non-empty list");
  else {
    const ids = meta.platforms.map((p) => p?.id);
    for (const id of ids) {
      if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(id)) err(`platform id "${id ?? ""}" must match ^[a-z0-9][a-z0-9-]*$`);
    }
    unique(ids, "platform id");
  }

  if (meta.phases !== undefined && JSON.stringify(meta.phases) !== JSON.stringify(PHASES)) {
    err("phases must be exactly EA, FC, GA (or omitted)");
  }

  if (!Array.isArray(meta.sections)) err("sections must be a list");
  else {
    const ids = meta.sections.map((s) => s?.id);
    for (const id of ids) if (typeof id !== "string" || !/^[A-Z]+$/.test(id)) err(`section id "${id ?? ""}" must match ^[A-Z]+$`);
    unique(ids, "section id");
  }
  return errors;
}
