import {
  parseYaml,
  dumpGroupFile,
  validateGroupFile,
  groupsOf,
  findFeature,
  slugify,
  addFeature,
  utf8ToBase64,
  applyBatch,
  sameFeature,
  batchCommitMessage,
  syncPhase,
  syncCommitMessage,
} from "./model.js";
import { PHASES, STATUSES, SCOPES, columnsOf, noteKeysOf, scopeOf, statusInfo, tally, donePct, checkboxLabel, checkboxCoverage, displayCode, compareCodes } from "./template.js";

const DEFAULT_REPO = { name: "", branch: "main", path: "feature-table/data", tag_prefix: "feature-table/" };
const LS = "featureTable.";
const $ = (selector, root = document) => root.querySelector(selector);
// Present only in a standalone report produced by "Export HTML".
const EMBEDDED = document.getElementById("embedded-data");
const VERSION = new URLSearchParams(location.search).get("v");
// URL filters that survive navigation between pages.
const KEPT = ["scope", "status", "checkbox"];

const state = {
  meta: null, // _meta.yaml; meta.columns is derived in memory from columnsOf(meta)
  files: [], // [{ path, sha, doc, base }] one per category file
  groups: new Map(), // group id -> { file, group, parentId, sectionId }
  index: new Map(), // feature id -> { file, groupId, feature }
  source: null, // "live" | "snapshot" | "export"
  generated: null,
  versions: [], // [{ name, tag, date, tagger, message }]
  version: null, // the version being viewed, null = latest
  user: null,
  focus: localStorage.getItem(`${LS}focus`),
  settings: JSON.parse(localStorage.getItem(`${LS}settings`) || "{}"),
  filter: { text: "" },
  draft: null,
  saving: false,
  selection: new Set(), // feature ids ticked for a batch change
  batch: { column: null, value: null, note: "" },
  visibleIds: [],
};

// ---------------------------------------------------------------- helpers

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
const clone = (value) => JSON.parse(JSON.stringify(value));
const statusOf = (feature, column) => feature.status?.[column] || "unset";
const columnOf = (column) => (typeof column === "string" ? state.meta.columns.find((c) => c.id === column) : column);
const pill = (value) => {
  const info = statusInfo(value);
  return `<span class="pill ${info.cls}" title="${esc(info.title)}">${esc(info.label)}</span>`;
};
const statusLabel = (value) => statusInfo(value).label;
const scopeLabel = (value) => SCOPES.find((s) => s.id === value)?.label ?? value;
const isOut = (feature) => scopeOf(feature) === "out-of-scope";
const platformName = (id) => state.meta.platforms.find((p) => p.id === id)?.name ?? id;
const noteName = (key) => (key === "qa" ? "QA" : columnOf(key) ? columnTitle(columnOf(key)) : key);
const sectionOf = (groupId) => state.meta.sections.find((s) => s.id === String(groupId).split(".")[0]);
const sectionTitle = (section) => `${section.id} · ${section.name}`;
const groupTitle = (group) => `${displayCode(group.id)} · ${group.name}`;
const canEdit = () => state.source === "live" && state.settings.token && !state.version;
const groupHref = (id) => `#/g/${id}${keepQuery() ? `?${keepQuery()}` : ""}`;

function keepQuery(params = route().params) {
  const out = new URLSearchParams();
  for (const key of KEPT) if (params.get(key)) out.set(key, params.get(key));
  return out.toString();
}

function columnTitle(column) {
  return `${platformName(column.platform)} · ${column.name}`;
}

function repo() {
  const fromMeta = state.meta?.repository ?? {};
  return {
    name: state.settings.repo || fromMeta.name || DEFAULT_REPO.name,
    branch: state.settings.branch || fromMeta.branch || DEFAULT_REPO.branch,
    path: fromMeta.path || DEFAULT_REPO.path,
    tagPrefix: fromMeta.tag_prefix || DEFAULT_REPO.tag_prefix,
  };
}

const counts = (features, column = state.focus) => tally(features, column);
const notDone = (c) => c.total - c.done;

function allFeatures() {
  return [...state.index.values()].map((x) => x.feature);
}

/** Features of a group; for a category, its own features followed by its sub-categories'. */
function featuresUnder(groupId) {
  const hit = state.groups.get(groupId);
  if (!hit) return [];
  const own = hit.group.features ?? [];
  if (hit.parentId) return own;
  return [...own, ...childrenOf(hit.group).flatMap((c) => c.features ?? [])];
}

const childrenOf = (group) => [...(group.children ?? [])].sort((a, b) => compareCodes(a.id, b.id));
const categoriesOf = (sectionId) => state.files.map((f) => f.doc).filter((d) => d.id.split(".")[0] === sectionId);

function jiraKeys(text) {
  const projects = state.meta.jira_projects ?? [];
  if (!projects.length || !text) return [];
  const re = new RegExp(`\\b(?:${projects.join("|")})-\\d+\\b`, "g");
  return [...new Set(String(text).match(re) ?? [])];
}

function featureJira(feature) {
  return jiraKeys([feature.description, ...Object.values(feature.notes ?? {})].join("\n"));
}

function linkify(text) {
  let html = esc(text);
  html = html.replace(/https?:\/\/[^\s<>"')]+/g, (url) => `<a href="${url}" target="_blank" rel="noopener">${url}</a>`);
  const projects = state.meta.jira_projects ?? [];
  if (projects.length && state.meta.jira_url) {
    const re = new RegExp(`(^|[^\\w/-])((?:${projects.join("|")})-\\d+)\\b`, "g");
    html = html.replace(re, (_, pre, key) => `${pre}<a class="jira" href="${esc(state.meta.jira_url + key)}" target="_blank" rel="noopener">${key}</a>`);
  }
  return html;
}

function columnGroups() {
  return state.meta.platforms.map((p) => ({ label: p.name, platform: p.id, columns: state.meta.columns.filter((c) => c.platform === p.id) }));
}

function toast(html, kind = "") {
  const node = document.createElement("div");
  node.className = `toast ${kind}`;
  node.innerHTML = html;
  $("#toasts").append(node);
  setTimeout(() => node.remove(), kind === "error" ? 9000 : 5000);
}

function decodeBase64(b64) {
  const binary = atob(b64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

function githubUrl(kind, path = "") {
  const { name, branch } = repo();
  return `https://github.com/${name}/${kind}/${encodeURIComponent(branch).replace(/%2F/g, "/")}/${path}`;
}

// ---------------------------------------------------------------- GitHub API

async function gh(path, { method = "GET", body, cache = "no-store" } = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    cache,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${state.settings.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      message = (await res.json()).message || message;
    } catch {
      /* not JSON */
    }
    const error = new Error(`GitHub ${res.status}: ${message}`);
    error.status = res.status;
    throw error;
  }
  return res.status === 204 ? null : res.json();
}

const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");

/** File text at `ref`. The Contents API leaves `content` empty above 1 MB; read those as blobs. */
async function readFileAt(path, ref) {
  const { name } = repo();
  const file = await gh(`/repos/${name}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`);
  const b64 = file.content || (await gh(`/repos/${name}/git/blobs/${file.sha}`, { cache: "default" })).content;
  return { sha: file.sha, text: decodeBase64(b64) };
}

async function loadLive() {
  const { name, branch, path, tagPrefix } = repo();
  state.versions = await listLiveVersions().catch((e) => {
    toast(`Could not list versions: ${esc(e.message)}`, "error");
    return [];
  });
  const version = VERSION ? state.versions.find((v) => v.name === VERSION) : null;
  if (VERSION && !version) toast(`Version “${esc(VERSION)}” not found — showing latest`, "error");
  const ref = version ? `${tagPrefix}${version.name}` : branch;
  const listing = await gh(`/repos/${name}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`);
  const files = listing.filter((f) => f.type === "file" && f.name.endsWith(".yaml"));
  const loaded = await Promise.all(
    files.map(async (file) => {
      const blob = await gh(`/repos/${name}/git/blobs/${file.sha}`, { cache: "default" });
      return { ...file, text: decodeBase64(blob.content) };
    }),
  );
  const metaFile = loaded.find((f) => f.name === "_meta.yaml");
  if (!metaFile) throw new Error(`_meta.yaml not found in ${name}@${ref}:${path}`);
  state.meta = parseYaml(metaFile.text);
  state.files = loaded
    .filter((f) => !f.name.startsWith("_"))
    .map((f) => {
      const doc = parseYaml(f.text);
      return { path: f.path, sha: f.sha, doc, base: clone(doc) };
    });
  state.source = "live";
  state.version = version;
  state.generated = new Date();
}

async function listLiveVersions() {
  const { name, tagPrefix } = repo();
  const refs = await gh(`/repos/${name}/git/matching-refs/${encodePath(`tags/${tagPrefix}`)}`);
  const versions = await Promise.all(
    refs.map(async (ref) => {
      const tag = ref.ref.replace(/^refs\/tags\//, "");
      const version = { name: tag.slice(tagPrefix.length), tag };
      if (ref.object.type === "tag") {
        const info = await gh(`/repos/${name}/git/tags/${ref.object.sha}`, { cache: "default" });
        Object.assign(version, { date: info.tagger?.date, tagger: info.tagger?.name, message: info.message?.trim() });
      } else {
        const info = await gh(`/repos/${name}/git/commits/${ref.object.sha}`, { cache: "default" });
        Object.assign(version, { date: info.committer?.date, tagger: info.committer?.name, message: "" });
      }
      return version;
    }),
  );
  return versions.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

async function loadSnapshot() {
  const res = await fetch("data.json", { cache: "no-store" });
  if (!res.ok) throw new Error(`data.json: HTTP ${res.status}`);
  let data = await res.json();
  state.versions = data.versions ?? [];
  const version = VERSION ? state.versions.find((v) => v.name === VERSION) : null;
  if (VERSION && !version && !state.settings.token) toast(`Version “${esc(VERSION)}” not found — showing latest`, "error");
  if (version) {
    const versionRes = await fetch(`versions/${encodeURIComponent(version.file)}`, { cache: "no-store" });
    if (!versionRes.ok) throw new Error(`${version.file}: HTTP ${versionRes.status}`);
    data = { ...data, ...(await versionRes.json()) };
  }
  state.meta = data.meta;
  state.files = data.files.map((f) => ({ ...f, base: clone(f.doc) }));
  state.source = "snapshot";
  state.version = version;
  state.generated = new Date(data.generated);
}

function loadEmbedded() {
  const data = JSON.parse(EMBEDDED.textContent);
  state.meta = data.meta;
  state.files = data.files.map((f) => ({ ...f, base: f.doc }));
  state.source = "export";
  state.version = data.version;
  state.versions = data.version ? [data.version] : [];
  state.generated = new Date(data.generated);
}

async function load() {
  $("#content").innerHTML = `<div class="loading">Loading feature table…</div>`;
  if (EMBEDDED) {
    loadEmbedded();
  } else {
    let snapshotError;
    try {
      await loadSnapshot();
    } catch (e) {
      snapshotError = e;
    }
    if (state.settings.token) {
      try {
        await loadLive();
      } catch (e) {
        toast(`Live data unavailable: ${esc(e.message)}${state.meta ? " — showing snapshot" : ""}`, "error");
        if (!state.meta) throw e;
      }
    } else if (snapshotError) {
      throw snapshotError;
    }
  }
  // Derived in memory only; _meta.yaml is never written by the UI.
  state.meta.columns = columnsOf(state.meta);
  state.meta.sections = state.meta.sections ?? [];
  state.files.sort((a, b) => compareCodes(a.doc.id, b.doc.id));
  rebuildIndex();
  const columns = state.meta.columns.map((c) => c.id);
  if (!columns.includes(state.focus)) {
    state.focus = [...columns].reverse().find((id) => allFeatures().some((f) => f.status?.[id])) ?? columns[0];
  }
}

function rebuildIndex() {
  state.groups = new Map();
  state.index = new Map();
  for (const file of state.files) {
    for (const { group, parentId } of groupsOf(file.doc)) {
      state.groups.set(group.id, { file, group, parentId, sectionId: group.id.split(".")[0] });
      for (const feature of group.features ?? []) state.index.set(feature.id, { file, groupId: group.id, feature });
    }
  }
  for (const id of state.selection) if (!state.index.has(id)) state.selection.delete(id);
}

/**
 * Commit a change to one category file. `apply(doc)` mutates a copy of the
 * document and returns it; on a concurrent-edit conflict it is re-run against
 * the latest remote copy, and it should throw when the change no longer applies.
 */
async function commit(file, apply, message) {
  const { name, branch } = repo();
  const put = (doc, sha) => {
    const errors = validateGroupFile(doc, state.meta, file.path.split("/").pop());
    if (errors.length) throw Object.assign(new Error("Validation failed"), { errors });
    const text = dumpGroupFile(doc, state.meta);
    return gh(`/repos/${name}/contents/${encodePath(file.path)}`, {
      method: "PUT",
      body: { message, content: utf8ToBase64(text), sha, branch },
    }).then((res) => ({ res, text }));
  };

  let result;
  try {
    result = await put(apply(clone(file.base)), file.sha);
  } catch (e) {
    if (!(e.status === 409 || (e.status === 422 && /sha/i.test(e.message)))) throw e;
    const latest = await readFileAt(file.path, branch);
    result = await put(apply(parseYaml(latest.text), true), latest.sha);
  }
  file.sha = result.res.content.sha;
  file.doc = parseYaml(result.text);
  file.base = clone(file.doc);
  rebuildIndex();
  return result.res.commit;
}

class ConflictError extends Error {}

/**
 * Commit changes to several category files as ONE commit (Git Data API).
 * Each `apply(latestDoc)` receives the file as it is at the branch head and returns the
 * new document, throwing ConflictError when the change no longer applies. If the branch
 * moves before the ref update (non-fast-forward), everything is redone once from the new head.
 */
async function commitFiles(changes, message) {
  const { name, branch } = repo();
  const ref = encodePath(`heads/${branch}`);
  for (let attempt = 0; ; attempt++) {
    const head = (await gh(`/repos/${name}/git/ref/${ref}`)).object.sha;
    const baseTree = (await gh(`/repos/${name}/git/commits/${head}`)).tree.sha;
    const written = [];
    for (const { file, apply } of changes) {
      const latest = await readFileAt(file.path, head);
      const doc = apply(parseYaml(latest.text));
      const errors = validateGroupFile(doc, state.meta, file.path.split("/").pop());
      if (errors.length) throw Object.assign(new Error("Validation failed"), { errors });
      const text = dumpGroupFile(doc, state.meta);
      const blob = await gh(`/repos/${name}/git/blobs`, {
        method: "POST",
        body: { content: utf8ToBase64(text), encoding: "base64" },
      });
      written.push({ file, text, sha: blob.sha });
    }
    const tree = await gh(`/repos/${name}/git/trees`, {
      method: "POST",
      body: { base_tree: baseTree, tree: written.map((f) => ({ path: f.file.path, mode: "100644", type: "blob", sha: f.sha })) },
    });
    const created = await gh(`/repos/${name}/git/commits`, {
      method: "POST",
      body: { message, tree: tree.sha, parents: [head] },
    });
    try {
      await gh(`/repos/${name}/git/refs/${ref}`, { method: "PATCH", body: { sha: created.sha, force: false } });
    } catch (e) {
      if (e.status === 422 && attempt === 0) continue;
      if (e.status === 422) throw new Error("Someone else saved at the same moment — press Save again.");
      throw e;
    }
    for (const f of written) {
      f.file.sha = f.sha;
      f.file.doc = parseYaml(f.text);
      f.file.base = clone(f.file.doc);
    }
    rebuildIndex();
    return { sha: created.sha, html_url: created.html_url };
  }
}

// ---------------------------------------------------------------- routing

function route() {
  const [path, query] = location.hash.replace(/^#/, "").split("?");
  return { parts: (path || "/").split("/").filter(Boolean), params: new URLSearchParams(query ?? "") };
}

function hrefWith(changes) {
  const { parts, params } = route();
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === undefined || value === "") params.delete(key);
    else params.set(key, value);
  }
  const qs = params.toString();
  return `#/${parts.join("/")}${qs ? `?${qs}` : ""}`;
}

function render() {
  const { parts, params } = route();
  document.body.classList.remove("nav-open");
  renderTopbar();
  renderSidebar(parts);
  const content = $("#content");
  document.body.classList.toggle("exported", state.source === "export");
  let view;
  if (parts[0] === "g" && state.groups.has(parts[1])) view = viewGroup(parts[1]);
  else if (parts[0] === "search") view = viewSearch(params);
  else view = viewOverview();
  content.innerHTML = versionBanner() + view;
  renderList();
  renderBatchBar();
  renderDrawer(params.get("open"));
}

// ---------------------------------------------------------------- top bar & sidebar

function renderTopbar() {
  document.title = `${state.meta.title}${state.version ? ` ${state.version.name}` : ""}`;
  $("#app-title").textContent = state.meta.title;
  $("#focus-column").innerHTML = columnGroups()
    .map(
      (group) =>
        `<optgroup label="${esc(group.label)}">${group.columns
          .map((c) => `<option value="${c.id}" ${c.id === state.focus ? "selected" : ""}>${esc(columnTitle(c))}</option>`)
          .join("")}</optgroup>`,
    )
    .join("");
  const badge = $("#source-badge");
  const { name, branch } = repo();
  if (state.source === "export") {
    badge.className = "source-badge";
    badge.innerHTML = `Exported ${esc(state.generated.toLocaleString())}`;
    badge.title = "";
  } else if (state.source === "live") {
    badge.className = "source-badge live";
    badge.innerHTML = `<span class="dot"></span>Live`;
    badge.title = `Live data from ${name}@${branch}, loaded ${state.generated.toLocaleString()}`;
  } else {
    badge.className = "source-badge";
    badge.innerHTML = `<span class="dot"></span>Snapshot`;
    badge.title = `Read-only snapshot built by CI on ${state.generated.toLocaleString()}. Sign in to see live data and edit.`;
  }
  renderVersionPicker();
  $("#account-btn").textContent = state.user ? `@${state.user.login}` : state.settings.token ? "Settings" : "Sign in to edit";
  const { parts, params } = route();
  const search = $("#global-search");
  if (document.activeElement !== search) search.value = parts[0] === "search" ? (params.get("q") ?? "") : "";
}

function renderVersionPicker() {
  const picker = $("#version-picker");
  const select = $("#version-select");
  if (state.source === "export") {
    picker.hidden = !state.version;
    select.disabled = true;
    select.innerHTML = state.version ? `<option>${esc(state.version.name)}</option>` : "";
    return;
  }
  const options = [`<option value="">Latest (${esc(repo().branch)})</option>`];
  for (const v of state.versions) {
    options.push(
      `<option value="${esc(v.name)}" ${state.version?.name === v.name ? "selected" : ""}>${esc(v.name)}${v.date ? ` · ${esc(v.date.slice(0, 10))}` : ""}</option>`,
    );
  }
  if (state.source === "live" && state.settings.token) options.push(`<option value="__new">＋ Create version…</option>`);
  select.innerHTML = options.join("");
}

function versionBanner() {
  const v = state.version;
  if (!v) return "";
  const when = v.date ? new Date(v.date).toLocaleString() : "";
  const latest = `${location.pathname}${location.hash}`;
  return `<div class="version-banner">
    <span class="vb-icon">📌</span>
    <div><strong>Version ${esc(v.name)}</strong>${when ? ` · frozen ${esc(when)}` : ""}${v.tagger ? ` by ${esc(v.tagger)}` : ""}
      ${v.message ? `<div class="vb-msg">${esc(v.message)}</div>` : ""}</div>
    ${state.source === "export" ? "" : `<span class="spacer"></span><span class="muted">Read-only</span><a class="btn" href="${esc(latest)}">Back to latest</a>`}
  </div>`;
}

/** In-scope features not DONE on the focus column. */
function openBadge(c) {
  if (!c.total) return "";
  const n = notDone(c);
  return n ? `<span class="count tone-open" title="${n} not done">${n}</span>` : `<span class="done" title="All done">✓</span>`;
}

function renderSidebar(parts) {
  const all = counts(allFeatures());
  const kept = keepQuery();
  const current = parts[0] === "g" ? parts[1] : null;
  const item = (group, sub) =>
    `<a class="nav-item${sub ? " nav-sub" : ""} ${current === group.id ? "active" : ""}" href="${groupHref(group.id)}">
        <span class="nav-id">${esc(displayCode(group.id))}</span><span class="nav-name">${esc(group.name)}</span>${openBadge(counts(featuresUnder(group.id)))}</a>`;
  const openParams = new URLSearchParams(kept);
  openParams.set("status", "notdone");
  let html = `
    <a class="nav-home ${parts.length === 0 ? "active" : ""}" href="#/">◎ Overview</a>
    <a class="nav-home ${parts[0] === "search" ? "active" : ""}" href="#/search?${openParams}">◔ Not done <span class="counts" style="margin-left:auto"><span class="count tone-open">${notDone(all)}</span></span></a>`;
  for (const section of state.meta.sections) {
    html += `<div class="nav-section" data-section="${esc(section.id)}"><h4>${esc(sectionTitle(section))}</h4>`;
    for (const doc of categoriesOf(section.id)) {
      html += `<div class="nav-group" data-group="${esc(doc.id)}">${item(doc, false)}${childrenOf(doc).map((c) => item(c, true)).join("")}</div>`;
    }
    html += `</div>`;
  }
  $("#sidebar").innerHTML = html;
}

// ---------------------------------------------------------------- overview

const TONE_BAR = { yes: "var(--yes-bar)", open: "var(--tbd-bar)", warn: "var(--tone-warn-bar)" };

function donut(c, size = 92) {
  const total = c.total || 1;
  const r = 38;
  const len = 2 * Math.PI * r;
  let offset = 0;
  const arcs = STATUSES.map((s) => {
    const part = (c.values[s.id] / total) * len;
    const arc = `<circle r="${r}" cx="50" cy="50" fill="none" stroke="${TONE_BAR[s.tone]}" stroke-width="13"
        stroke-dasharray="${part} ${len - part}" stroke-dashoffset="${-offset}" transform="rotate(-90 50 50)"><title>${esc(s.label)}: ${c.values[s.id]}</title></circle>`;
    offset += part;
    return arc;
  }).join("");
  return `<svg width="${size}" height="${size}" viewBox="0 0 100 100">
    <circle r="${r}" cx="50" cy="50" fill="none" stroke="var(--unset)" stroke-width="13"/>${arcs}
    <text x="50" y="52" text-anchor="middle" font-size="19" fill="currentColor" font-weight="500">${donePct(c)}%</text>
    <text x="50" y="66" text-anchor="middle" font-size="9" fill="currentColor" opacity="0.6">done</text></svg>`;
}

function viewOverview() {
  const features = allFeatures();
  const c = counts(features);
  const focus = columnOf(state.focus);
  const out = features.filter(isOut).length;
  const cov = checkboxCoverage(features);
  const platformCards = columnGroups()
    .map(
      (group) => `<div class="card card-pad">
        <div class="platform-head"><h3>${esc(group.label)}</h3></div>
        <div class="donuts">${group.columns
          .map((col) => {
            const cc = counts(features, col.id);
            return `<div class="donut ${col.id === state.focus ? "focused" : ""}" data-focus="${col.id}" title="Focus on ${esc(columnTitle(col))}">
              ${donut(cc)}
              <span class="donut-name">${esc(col.name)}</span>
              <span class="hint">No ${cc.values.no} · In progress ${cc.values["in-progress"]} · not set ${cc.unset}</span>${canEdit() && prevColumn(col) ? `<button type="button" class="btn sync-btn" data-sync="${col.id}">⇐ Sync from ${esc(prevColumn(col).name)}</button>` : ""}
            </div>`;
          })
          .join("")}</div>
      </div>`,
    )
    .join("");
  const row = (group, sub) => {
    const cc = counts(featuresUnder(group.id));
    const n = cc.total || 1;
    return `<a class="comp-row${sub ? " sub" : ""} ${notDone(cc) ? "has-open" : ""}" href="#/g/${group.id}">
      <span class="cid">${esc(displayCode(group.id))}</span>
      <span class="cname">${esc(group.name)}</span>
      <span class="cdesc" title="${esc(group.description)}">${esc(group.description ?? "")}</span>
      <span class="bar">${STATUSES.map((s) => `<span class="tone-${s.tone}" style="width:${(cc.values[s.id] / n) * 100}%"></span>`).join("")}</span>
      <span class="comp-status"><span class="hint">${cc.done}/${cc.total}</span>${openBadge(cc)}</span>
    </a>`;
  };
  const sections = state.meta.sections
    .map((section) => {
      const docs = categoriesOf(section.id);
      if (!docs.length) return "";
      return `<div class="section-block">
        <h2>${esc(sectionTitle(section))}</h2>
        <div class="sub">${esc(section.description ?? "")}</div>
        <div class="card comp-list">${docs.map((d) => row(d, false) + childrenOf(d).map((ch) => row(ch, true)).join("")).join("")}</div>
      </div>`;
    })
    .join("");
  return `
    <div class="page-head">
      <div>
        <h1>${esc(state.meta.title)}</h1>
        <div class="sub">${features.length} features in ${state.groups.size} groups · counts below are for
          <strong>${esc(columnTitle(focus))}</strong></div>
      </div>
      <div class="actions">
        <button class="btn" data-action="export-csv">⤓ Export CSV</button>
        <a class="btn app-only" href="${githubUrl("tree", repo().path)}" target="_blank" rel="noopener">View data on GitHub ↗</a>
      </div>
    </div>
    <div class="grid stats">
      <a class="card stat open" href="#/search?status=notdone">
        <div class="stat-num">${notDone(c)}</div>
        <div class="stat-label">Open items</div>
        <div class="stat-sub">In scope, not DONE on ${esc(columnTitle(focus))}</div>
      </a>
      <a class="card stat resolved" href="#/search?status=done">
        <div class="stat-num">${donePct(c)}<small>%</small></div>
        <div class="stat-label">DONE</div>
        <div class="stat-sub">${c.done} of ${c.total} in scope</div>
      </a>
      <a class="card stat" href="#/search?scope=out-of-scope">
        <div class="stat-num">${c.total}</div>
        <div class="stat-label">Scope</div>
        <div class="stat-sub">In scope ${c.total} · Out-of-scope ${out}</div>
      </a>
      <a class="card stat" href="#/search?checkbox=has&scope=in-scope">
        <div class="stat-num">${cov.pct}<small>%</small></div>
        <div class="stat-label">Checkbox coverage</div>
        <div class="stat-sub">Checkbox: ${cov.with} ÷ ${cov.total} (${cov.pct}%)</div>
      </a>
    </div>
    <div class="grid platforms">${platformCards}</div>
    <div class="legend" style="margin:-8px 0 24px">
      ${STATUSES.map((s) => `<span><i style="background:${TONE_BAR[s.tone]}"></i><b>${esc(s.label)}</b> ${esc(s.title)}</span>`).join("\n      ")}
      <span><i style="background:var(--unset)"></i>Not set</span>
      <span>· Click a chart to change the focus column.</span>
    </div>
    ${sections}`;
}

// ---------------------------------------------------------------- group & search views

function viewGroup(id) {
  const { group, parentId } = state.groups.get(id);
  const section = sectionOf(id);
  const parent = parentId ? state.groups.get(parentId).group : null;
  const crumbs = [`<a href="#/">Overview</a>`, esc(section ? sectionTitle(section) : id.split(".")[0])];
  if (parent) crumbs.push(`<a href="${groupHref(parent.id)}">${esc(groupTitle(parent))}</a>`);
  crumbs.push(esc(groupTitle(group)));
  return `
    <div class="crumbs">${crumbs.join(" / ")}</div>
    <div class="page-head">
      <div>
        <h1>${esc(groupTitle(group))}</h1>
        <div class="sub">${esc(group.description ?? "")}</div>
      </div>
      <div class="actions">
        <a class="btn" href="${hrefWith({ open: group.id })}">ⓘ Info</a>
        ${canEdit() ? `<a class="btn btn-primary" href="${hrefWith({ open: `new:${group.id}` })}">＋ Add feature</a>` : ""}
      </div>
    </div>
    <div class="toolbar">
      <span id="chips-host"></span>
      <input class="filter-input" id="filter-text" placeholder="Filter features…" value="${esc(state.filter.text)}">
    </div>
    <div class="card table-wrap" id="list-host"></div>`;
}

function filterTitle(params) {
  const status = params.get("status");
  const scope = params.get("scope");
  const parts = [];
  if (status) parts.push(status === "notdone" ? "Not done" : statusLabel(status));
  if (scope) parts.push(scopeLabel(scope));
  return parts.length ? `${parts.join(", ")} features` : "All features";
}

function viewSearch(params) {
  const q = params.get("q") ?? "";
  return `
    <div class="crumbs"><a href="#/">Overview</a> / Search</div>
    <div class="page-head">
      <div>
        <h1>${q ? `Results for “${esc(q)}”` : esc(filterTitle(params))}</h1>
        <div class="sub">Status filter applies to <strong>${esc(columnTitle(columnOf(state.focus)))}</strong>.</div>
      </div>
    </div>
    <div class="toolbar"><span id="chips-host"></span></div>
    <div class="card table-wrap" id="list-host"></div>`;
}

function matches(feature, text) {
  if (!text) return true;
  const hay = [feature.id, feature.name, feature.description, feature.checkbox, ...Object.values(feature.notes ?? {})].join("\n").toLowerCase();
  return text
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => hay.includes(word));
}

/** The table blocks for the current page: [{ group, heading, features }]. */
function listBlocks(parts) {
  if (parts[0] === "search") {
    return state.files.flatMap((file) =>
      [file.doc, ...childrenOf(file.doc)].map((group) => ({ group, heading: true, features: group.features ?? [] })),
    );
  }
  const { group, parentId } = state.groups.get(parts[1]);
  const children = parentId ? [] : childrenOf(group);
  const blocks = [];
  if ((group.features ?? []).length || !children.length) blocks.push({ group, heading: false, features: group.features ?? [] });
  for (const child of children) blocks.push({ group: child, heading: true, features: child.features ?? [] });
  return blocks;
}

function renderList() {
  const host = $("#list-host");
  if (!host) return;
  const { parts, params } = route();
  const inSearch = parts[0] === "search";
  const text = inSearch ? (params.get("q") ?? "") : state.filter.text;
  const want = { scope: params.get("scope") ?? "", status: params.get("status") ?? "", checkbox: params.get("checkbox") ?? "" };
  const pass = {
    scope: (f) => !want.scope || scopeOf(f) === want.scope,
    status: (f) => !want.status || (!isOut(f) && (want.status === "notdone" ? statusOf(f, state.focus) !== "done" : statusOf(f, state.focus) === want.status)),
    checkbox: (f) => !want.checkbox || (want.checkbox === "has" ? Boolean(f.checkbox) : !f.checkbox),
  };
  const passAll = (f, skip) => Object.entries(pass).every(([k, fn]) => k === skip || fn(f));

  const blocks = listBlocks(parts);
  const pool = blocks.flatMap((b) => b.features).filter((f) => matches(f, text));
  const chip = (key, value, label, n) =>
    `<button class="chip ${want[key] === value ? "active" : ""}" data-filter="${key}" data-value="${esc(value)}">${esc(label)}<span class="n">${n}</span></button>`;
  const scopePool = pool.filter((f) => passAll(f, "scope"));
  const statusPool = pool.filter((f) => passAll(f, "status"));
  const c = counts(statusPool);
  const boxPool = pool.filter((f) => passAll(f, "checkbox"));
  $("#chips-host").innerHTML = [
    `<span class="chips" data-chips="scope"><span class="chips-label">Scope</span>${chip("scope", "", "All", scopePool.length)}${SCOPES.map((s) => chip("scope", s.id, s.label, scopePool.filter((f) => scopeOf(f) === s.id).length)).join("")}</span>`,
    `<span class="chips" data-chips="status"><span class="chips-label">Status</span>${chip("status", "", "All", statusPool.length)}${STATUSES.map((s) => chip("status", s.id, s.label, c.values[s.id])).join("")}${chip("status", "unset", "Not set", c.unset)}${chip("status", "notdone", "Not done", notDone(c))}</span>`,
    `<span class="chips" data-chips="checkbox"><span class="chips-label">Checkbox</span>${chip("checkbox", "", "All", boxPool.length)}${chip("checkbox", "has", "Has checkbox", boxPool.filter((f) => f.checkbox).length)}${chip("checkbox", "none", "Not supported", boxPool.filter((f) => !f.checkbox).length)}</span>`,
  ].join("");

  const shown = blocks.map((b) => ({ ...b, rows: b.features.filter((f) => matches(f, text) && passAll(f)) })).filter((b) => b.rows.length);
  if (!shown.length) {
    const none = !blocks.some((b) => b.features.length);
    host.innerHTML = `<div class="empty">${none ? "No features in this group yet." : "No matching features."}</div>`;
    state.visibleIds = [];
    return;
  }

  const groups = columnGroups();
  const open = params.get("open");
  const selectable = canEdit();
  state.visibleIds = shown.flatMap((b) => b.rows.map((f) => f.id));
  const width = (selectable ? 1 : 0) + 2 + state.meta.columns.length + 2;
  const selCell = (id) =>
    selectable ? `<td class="sel"><input type="checkbox" data-select="${esc(id)}" ${state.selection.has(id) ? "checked" : ""} aria-label="Select ${esc(id)}"></td>` : "";
  const featureRow = (f) => {
    const out = isOut(f);
    const noteCount = Object.keys(f.notes ?? {}).length;
    const cls = [out ? "out-of-scope" : "", open === f.id ? "selected" : "", !out && statusOf(f, state.focus) !== "done" ? "is-open" : "", state.selection.has(f.id) ? "picked" : ""].filter(Boolean).join(" ");
    const cells = groups
      .flatMap((g) => g.columns.map((col, i) => ({ col, first: i === 0 })))
      .map(({ col, first }) => `<td class="st${first ? " grp-start" : ""}${col.id === state.focus ? " focus" : ""}">${out ? "" : pill(statusOf(f, col.id))}</td>`)
      .join("");
    return `<tr data-open="${esc(f.id)}"${cls ? ` class="${cls}"` : ""}>
      ${selCell(f.id)}<td class="feat"><div class="fname">${esc(f.name)}${f.custom ? ` <span class="tag">custom</span>` : ""}</div><div class="fid">${esc(f.id)}</div></td>
      <td class="scope">${esc(scopeLabel(scopeOf(f)))}</td>${cells}
      <td class="cb grp-start${f.checkbox ? "" : " muted"}"${f.checkbox ? ` title="${esc(f.checkbox)}"` : ""}>${esc(checkboxLabel(f.checkbox))}</td>
      <td class="extra">${featureJira(f)
        .map((k) => `<a class="jira" href="${esc(state.meta.jira_url + k)}" target="_blank" rel="noopener">${k}</a>`)
        .join("")}${noteCount ? `<span class="has-notes" title="${noteCount} note(s)">🗒 ${noteCount}</span>` : ""}</td>
    </tr>`;
  };
  const body = shown
    .map(
      (b) => `<tbody data-group="${esc(b.group.id)}">${b.heading ? `<tr class="comp-heading"><td colspan="${width}"><a href="${groupHref(b.group.id)}">${esc(groupTitle(b.group))}</a></td></tr>` : ""}${b.rows.map(featureRow).join("")}</tbody>`,
    )
    .join("");
  const allPicked = state.visibleIds.length > 0 && state.visibleIds.every((id) => state.selection.has(id));
  const selHead = selectable
    ? `<th class="sel"><input type="checkbox" data-select-all ${allPicked ? "checked" : ""} title="Select all visible rows" aria-label="Select all visible rows"></th>`
    : "";
  host.innerHTML = `<table class="matrix">
    <thead>
      <tr class="groups">${selectable ? "<th></th>" : ""}<th></th><th></th>${groups.map((g) => `<th colspan="${g.columns.length}" class="grp-start">${esc(g.label)}</th>`).join("")}<th class="grp-start"></th><th></th></tr>
      <tr class="cols">${selHead}<th>Feature</th><th>Scope</th>${groups
        .flatMap((g) => g.columns.map((col, i) => `<th class="st${i === 0 ? " grp-start" : ""}${col.id === state.focus ? " focus" : ""}">${esc(col.name)}</th>`))
        .join("")}<th class="grp-start">Checkbox</th><th>Jira · Notes</th></tr>
    </thead>
    ${body}</table>`;
  syncSelectAll();
}

/** Header checkbox: checked when every visible row is ticked, indeterminate when some are. */
function syncSelectAll() {
  const header = $("input[data-select-all]");
  if (!header) return;
  const ticked = state.visibleIds.filter((id) => state.selection.has(id)).length;
  header.checked = ticked > 0 && ticked === state.visibleIds.length;
  header.indeterminate = ticked > 0 && ticked < state.visibleIds.length;
}

// ---------------------------------------------------------------- drawer

function renderDrawer(key) {
  const drawer = $("#drawer");
  const open = Boolean(key);
  drawer.classList.toggle("open", open);
  $("#scrim").classList.toggle("open", open);
  drawer.setAttribute("aria-hidden", String(!open));
  if (!open) {
    state.draft = null;
    return;
  }
  if (key.startsWith("new:")) {
    const groupId = key.slice(4);
    if (!state.groups.has(groupId) || !canEdit()) return closeDrawer();
    if (state.draft?.key !== key) {
      state.draft = { key, kind: "new", groupId, data: { id: "", name: "", description: "", checkbox: "" }, idEdited: false };
    }
    drawer.innerHTML = addEditor();
    return;
  }
  if (state.groups.has(key)) {
    drawer.innerHTML = groupView(state.groups.get(key));
    return;
  }
  const hit = state.index.get(key);
  if (!hit) {
    drawer.innerHTML = `<div class="drawer-body empty">Feature ${esc(key)} not found.</div>`;
    return;
  }
  drawer.innerHTML = state.draft?.key === key ? featureEditor() : featureView(hit);
}

function closeDrawer() {
  if (state.draft?.dirty && !confirm("Discard unsaved changes?")) return;
  state.draft = null;
  location.hash = hrefWith({ open: null });
}

function drawerHead(groupId, title, tags = "") {
  const group = state.groups.get(groupId)?.group;
  return `<div class="drawer-head">
    <div>
      <div class="crumbs">${group ? `<a href="${groupHref(group.id)}">${esc(groupTitle(group))}</a>` : ""}</div>
      <h2>${esc(title)}</h2>
      <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">${tags}</div>
    </div>
    <button class="icon-btn close" data-action="close-drawer" aria-label="Close">✕</button>
  </div>`;
}

function noteCard(key, text) {
  return `<div class="note-card"><header>${esc(noteName(key))}<span class="spacer"></span>
      <button class="btn btn-ghost" style="padding:0 6px;font-size:12px" data-copy>Copy</button></header>
    <pre>${linkify(text)}</pre></div>`;
}

function editButton(key) {
  if (state.source === "export" || state.version) return "";
  return canEdit()
    ? `<button class="btn btn-primary" data-action="edit" data-key="${esc(key)}">✎ Edit</button>`
    : `<button class="btn" data-action="settings">Sign in to edit</button>`;
}

function featureTags(feature) {
  return `<span class="tag">${esc(feature.id)}</span>${feature.custom ? `<span class="tag">custom</span>` : ""}<span class="tag">${esc(scopeLabel(scopeOf(feature)))}</span>`;
}

function featureView({ file, groupId, feature }) {
  const out = isOut(feature);
  const platforms = columnGroups()
    .map(
      (g) => `<div class="status-cell ${g.columns.some((c) => c.id === state.focus) ? "focus" : ""}">
        <div class="sc-name">${esc(g.label)}</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">${g.columns
          .map((c) => `<div style="text-align:center"><div class="hint">${esc(c.name)}</div>${out ? `<span class="muted">—</span>` : pill(statusOf(feature, c.id))}</div>`)
          .join("")}</div>
        ${g.columns.filter((c) => feature.notes?.[c.id]).map((c) => noteCard(c.id, feature.notes[c.id])).join("")}</div>`,
    )
    .join("");
  return `${drawerHead(groupId, feature.name, featureTags(feature))}
    <div class="drawer-body">
      ${feature.description ? `<div class="field-label">Description</div><div class="prose">${linkify(feature.description)}</div>` : ""}
      <div class="field-label">Checkbox</div>
      <div class="prose${feature.checkbox ? "" : " muted"}"${feature.checkbox ? ` title="${esc(feature.checkbox)}"` : ""}>${esc(feature.checkbox || checkboxLabel(feature.checkbox))}</div>
      <div class="field-label">Scope</div>
      <div class="prose">${esc(scopeLabel(scopeOf(feature)))}</div>
      <div class="field-label">Status</div>
      <div class="status-grid">${platforms}</div>
      ${feature.notes?.qa ? `<div class="field-label">QA notes</div>${noteCard("qa", feature.notes.qa)}` : ""}
    </div>
    <div class="drawer-foot">
      ${editButton(feature.id)}
      <span class="spacer"></span>
      <a class="btn btn-ghost app-only" href="${githubUrl("commits", file.path)}" target="_blank" rel="noopener">History ↗</a>
      <a class="btn btn-ghost app-only" href="${githubUrl("blob", file.path)}" target="_blank" rel="noopener">YAML ↗</a>
    </div>`;
}

function groupView({ file, group }) {
  const all = featuresUnder(group.id);
  return `${drawerHead(group.id, groupTitle(group), `<span class="tag">${all.length} feature(s)</span>`)}
    <div class="drawer-body">
      <div class="field-label">Catalog id</div>
      <div class="prose"><code>${esc(group.catalog_id ?? "—")}</code></div>
      <div class="field-label">Description</div>
      <div class="prose">${linkify(group.description ?? "") || `<span class="muted">—</span>`}</div>
      <div class="hint">Categories and sub-categories come from the upstream features.yaml.</div>
    </div>
    <div class="drawer-foot"><span class="spacer"></span>
      <a class="btn btn-ghost app-only" href="${githubUrl("blob", file.path)}" target="_blank" rel="noopener">YAML ↗</a></div>`;
}

function errorsHtml() {
  const errors = state.draft?.errors;
  return errors?.length ? `<div class="errors">Cannot save:<ul>${errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul></div>` : "";
}

function saveButtons() {
  return `<button class="btn btn-primary" data-action="save" ${state.saving ? "disabled" : ""}>${state.saving ? "Saving…" : "Save"}</button>
      <button class="btn" data-action="cancel-edit">Cancel</button>`;
}

function featureEditor() {
  const { groupId, data } = state.draft;
  const seg = (column) => {
    const current = statusOf(data, column.id);
    return `<div class="seg" data-column="${column.id}">${[...STATUSES, { id: "unset", label: "—", title: "Not set" }]
      .map((s) => `<button type="button" data-set-status="${esc(s.id)}" title="${esc(s.title)}" class="${statusInfo(s.id).cls} ${current === s.id ? "on" : ""}">${esc(s.label)}</button>`)
      .join("")}</div>`;
  };
  const statusHtml = state.meta.columns
    .map((c) => `<div class="status-cell ${c.id === state.focus ? "focus" : ""}"><div class="sc-name">${esc(columnTitle(c))}</div>${seg(c)}</div>`)
    .join("");
  const notes = noteKeysOf(state.meta)
    .map(
      (key) => `<div class="form-row"><label>${esc(noteName(key))} notes</label>
        <textarea data-field="notes.${key}" rows="${Math.min(14, Math.max(2, (data.notes?.[key] ?? "").split("\n").length + 1))}"
          placeholder="Evidence, logs, Jira links…">${esc(data.notes?.[key] ?? "")}</textarea></div>`,
    )
    .join("");
  const custom = data.custom
    ? `<div class="form-row"><label>Title *</label><input data-field="name" value="${esc(data.name)}"></div>
      <div class="form-row"><label>Description</label><textarea data-field="description" rows="2">${esc(data.description ?? "")}</textarea></div>
      <div class="form-row"><label>Checkbox manifest id</label><input data-field="checkbox" value="${esc(data.checkbox ?? "")}" placeholder="Empty = not supported"></div>`
    : `<div class="field-label">Title</div><div class="prose">${esc(data.name)}</div>
      ${data.description ? `<div class="field-label">Description</div><div class="prose">${linkify(data.description)}</div>` : ""}
      <div class="field-label">Checkbox</div>
      <div class="prose${data.checkbox ? "" : " muted"}">${esc(data.checkbox || checkboxLabel(data.checkbox))}</div>`;
  const out = isOut(data);
  return `${drawerHead(groupId, `Edit ${data.name}`, featureTags(data))}
    <div class="drawer-body">
      ${errorsHtml()}
      ${custom}
      <div class="field-label">Scope</div>
      <div class="seg" data-scope>${SCOPES.map((s) => `<button type="button" data-set-scope="${s.id}" class="${scopeOf(data) === s.id ? "on" : ""}">${esc(s.label)}</button>`).join("")}</div>
      ${out ? `<div class="hint">Out-of-scope: statuses are kept but ignored.</div>` : `<div class="field-label">Status</div>
      <div class="status-grid">${statusHtml}</div>`}
      <div class="field-label">Notes & evidence</div>
      ${notes}
      <div class="hint">Saving commits directly to <code>${esc(repo().name)}@${esc(repo().branch)}</code>.</div>
    </div>
    <div class="drawer-foot">${saveButtons()}</div>`;
}

function addEditor() {
  const { groupId, data } = state.draft;
  const options = [...state.groups.values()]
    .map(({ group, parentId }) => `<option value="${esc(group.id)}" ${group.id === groupId ? "selected" : ""}>${parentId ? "  " : ""}${esc(groupTitle(group))}</option>`)
    .join("");
  return `${drawerHead(groupId, "New feature")}
    <div class="drawer-body">
      ${errorsHtml()}
      <div class="form-row"><label>Group *</label><select data-field="group">${options}</select></div>
      <div class="form-row"><label>Title *</label><input data-field="name" value="${esc(data.name)}"></div>
      <div class="form-row"><label>ID *</label><input data-field="id" value="${esc(data.id)}" placeholder="e.g. fn-lock-key">
        <div class="hint">Unique key for this feature: lowercase letters a-z, digits and "-" (e.g. <code>fn-lock-key</code>). Filled in from the title until you edit it; it cannot be changed after saving.</div></div>
      <div class="form-row"><label>Description</label><textarea data-field="description" rows="2">${esc(data.description)}</textarea></div>
      <div class="form-row"><label>Checkbox manifest id</label><input data-field="checkbox" value="${esc(data.checkbox)}" placeholder="Empty = not supported"></div>
      <div class="hint">New categories belong in the upstream features.yaml.</div>
    </div>
    <div class="drawer-foot">${saveButtons()}</div>`;
}

function startEdit(key) {
  if (!canEdit()) return openSettings();
  if (state.saving) {
    toast("Wait until the current save finishes, then edit", "error");
    return;
  }
  const hit = state.index.get(key);
  if (!hit) return;
  state.draft = { key, kind: "feature", groupId: hit.groupId, file: hit.file, data: clone(hit.feature) };
  renderDrawer(key);
}

async function saveDraft() {
  const draft = state.draft;
  const { data, kind } = draft;
  if (kind === "new") {
    data.id = String(data.id ?? "").trim();
    const errors = [];
    if (!String(data.name).trim()) errors.push("Title is required");
    if (!/^[a-z0-9][a-z0-9-]*$/.test(data.id)) errors.push('id is required (letters a-z, digits, "-")');
    else if (state.index.has(data.id)) errors.push(`id "${data.id}" already exists`);
    if (errors.length) {
      draft.errors = errors;
      renderDrawer(draft.key);
      return;
    }
  } else if (data.custom && !String(data.name ?? "").trim()) {
    draft.errors = ["Title is required"];
    renderDrawer(draft.key);
    return;
  }
  state.saving = true;
  draft.errors = null;
  renderDrawer(draft.key);
  try {
    let info;
    if (kind === "new") {
      const file = state.groups.get(draft.groupId).file;
      const taken = new Set([...state.index].filter(([, x]) => x.file !== file).map(([id]) => id));
      const fields = { id: data.id, name: data.name, description: data.description || undefined, checkbox: data.checkbox || undefined };
      info = await commit(file, (doc) => addFeature(doc, draft.groupId, fields, taken), `feature-table: add ${data.id} to ${draft.groupId}`);
    } else {
      const original = findFeature(draft.file.base, data.id)?.feature;
      info = await commit(
        draft.file,
        (doc, rebased) => {
          const hit = findFeature(doc, data.id);
          if (!hit) throw new ConflictError(`${data.id} was removed by someone else.`);
          if (rebased && !sameFeature(hit.feature, original, state.meta)) throw new ConflictError(`Someone else changed ${data.id} meanwhile.`);
          hit.group.features[hit.group.features.indexOf(hit.feature)] = data;
          return doc;
        },
        `feature-table: edit ${data.id}`,
      );
    }
    state.saving = false;
    state.draft = null;
    toast(`Saved · <a href="${esc(info.html_url)}" target="_blank" rel="noopener">${esc(info.sha.slice(0, 7))}</a>`);
    if (location.hash === hrefWith({ open: data.id })) render();
    else location.hash = hrefWith({ open: data.id });
  } catch (e) {
    state.saving = false;
    draft.errors = e instanceof ConflictError ? [`${e.message} Your edit was not saved. Copy your changes, reload, and try again.`] : (e.errors ?? [e.message]);
    renderDrawer(draft.key);
  }
}

// ---------------------------------------------------------------- batch change

const BATCH_SCOPE = "scope";
const batchValues = (target) => (target === BATCH_SCOPE ? SCOPES.map((s) => s.id) : [...STATUSES.map((s) => s.id), "unset"]);
const batchValueLabel = (target, v) => (target === BATCH_SCOPE ? scopeLabel(v) : statusLabel(v));
const batchTargetTitle = (target) => (target === BATCH_SCOPE ? "Scope" : columnTitle(columnOf(target)));

function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function batchTarget() {
  const t = state.batch.column;
  return t === BATCH_SCOPE || state.meta.columns.some((c) => c.id === t) ? t : state.focus;
}

function renderBatchBar() {
  let bar = $("#batch-bar");
  if (!canEdit() || !state.selection.size || !$("#list-host")) {
    bar?.remove();
    return;
  }
  if (!bar) {
    bar = Object.assign(document.createElement("div"), { id: "batch-bar", className: "batch-bar" });
    document.body.append(bar);
  }
  const target = batchTarget();
  const value = state.batch.value;
  bar.innerHTML = `
    <strong class="batch-count">${state.selection.size} selected</strong>
    <label class="batch-field">Set <select id="batch-column"><option value="${BATCH_SCOPE}" ${target === BATCH_SCOPE ? "selected" : ""}>Scope</option>${state.meta.columns
      .map((c) => `<option value="${c.id}" ${c.id === target ? "selected" : ""}>${esc(columnTitle(c))}</option>`)
      .join("")}</select></label>
    <span class="seg">${batchValues(target).map(
      (v) => `<button type="button" data-batch-value="${esc(v)}" class="${[target === BATCH_SCOPE ? "" : statusInfo(v).cls, v === value ? "on" : ""].filter(Boolean).join(" ")}">${esc(batchValueLabel(target, v))}</button>`,
    ).join("")}</span>
    <textarea id="batch-note" rows="1" placeholder="Meeting note (optional) — added to the notes of every changed feature">${esc(state.batch.note)}</textarea>
    <button class="btn" data-action="batch-clear">Cancel</button>
    <button class="btn btn-primary" data-action="batch-apply" ${value ? "" : "disabled"}>Apply &amp; save</button>`;
}

/** What the batch would do on the loaded data: per category file, and overall. */
function batchPreview() {
  const target = batchTarget();
  const value = state.batch.value;
  const options = { note: state.batch.note, date: localDate(), targetName: batchTargetTitle(target) };
  const ids = [...state.selection];
  const missing = ids.filter((id) => !state.index.has(id));
  const files = [];
  for (const file of state.files) {
    const mine = ids.filter((id) => state.index.get(id)?.file === file);
    if (!mine.length) continue;
    files.push({ file, ids: mine, ...applyBatch(file.doc, mine, target, value, { ...options, own: new Set(mine) }) });
  }
  return {
    target,
    value,
    options,
    files,
    changed: files.flatMap((f) => f.changed),
    skipped: files.flatMap((f) => f.skipped),
    notApplicable: files.flatMap((f) => f.notApplicable),
    missing,
  };
}

function openBatchConfirm() {
  if (state.draft) {
    toast("Save or cancel the feature you are editing first, then apply the batch", "error");
    return;
  }
  const p = batchPreview();
  const valueLabel = batchValueLabel(p.target, p.value);
  if (!p.changed.length) {
    const out = p.notApplicable.length ? `; ${p.notApplicable.length} out-of-scope` : "";
    const gone = p.missing.length ? `; not found: ${esc(p.missing.join(", "))}` : "";
    toast(`Nothing to change — ${p.skipped.length} selected feature(s) already ${esc(valueLabel)}${out}${gone}`);
    return;
  }
  const dialog = $("#dialog");
  const touched = p.files.filter((f) => f.changed.length);
  dialog.innerHTML = `<form method="dialog" id="batch-confirm">
    <div class="dlg-head"><h2>Apply batch change</h2></div>
    <div class="dlg-body">
      <p style="margin-top:0">Set <strong>${esc(batchTargetTitle(p.target))}</strong> to <strong>${esc(valueLabel)}</strong> on <strong>${p.changed.length}</strong> feature(s).</p>
      <ul class="hint">
        <li>Changed: ${esc(p.changed.join(", "))}</li>
        ${p.skipped.length ? `<li>${p.skipped.length} already ${esc(valueLabel)} — skipped</li>` : ""}
        ${p.notApplicable.length ? `<li>skipped ${p.notApplicable.length} out-of-scope</li>` : ""}${p.missing.length ? `<li>Not found: ${esc(p.missing.join(", "))}</li>` : ""}
        <li>One commit touching ${touched.length} file(s): ${touched.map((f) => esc(groupTitle(f.file.doc))).join(", ")}</li>
      </ul>
      <div class="errors" id="batch-error" hidden></div>
    </div>
    <div class="dlg-foot">
      <button class="btn" value="cancel" formnovalidate>Back</button>
      <button class="btn btn-primary" value="confirm" data-action="batch-confirm">Save ${p.changed.length} change(s)</button>
    </div></form>`;
  dialog.showModal();
  let saving = false;
  dialog.oncancel = (event) => {
    if (saving) event.preventDefault();
  };
  dialog.onclose = () => {
    dialog.onclose = null;
    if ($("#batch-confirm")) dialog.innerHTML = "";
  };
  $("#batch-confirm").addEventListener("submit", async (event) => {
    if (event.submitter?.value !== "confirm") return;
    event.preventDefault();
    const button = event.submitter;
    const back = $('#batch-confirm button[value="cancel"]');
    saving = state.saving = true;
    button.disabled = back.disabled = true;
    button.textContent = "Saving…";
    try {
      const info = await saveBatch(p);
      saving = state.saving = false;
      dialog.oncancel = null;
      dialog.close();
      state.selection.clear();
      state.batch = { column: state.batch.column, value: null, note: "" };
      toast(`Saved ${p.changed.length} change(s) · <a href="${esc(info.html_url)}" target="_blank" rel="noopener">${esc(info.sha.slice(0, 7))}</a>`);
      render();
    } catch (e) {
      saving = state.saving = false;
      const box = $("#batch-error");
      box.hidden = false;
      box.textContent = e instanceof ConflictError ? `${e.message} Nothing was saved — reload and try again.` : (e.errors ?? [e.message]).join("; ");
      button.disabled = back.disabled = false;
      button.textContent = `Save ${p.changed.length} change(s)`;
    }
  });
}

/** One commit for the whole batch; each file is re-applied on its latest copy. */
async function saveBatch(p) {
  const changes = p.files
    .filter((f) => f.changed.length)
    .map(({ file, ids }) => ({
      file,
      apply: (latest) => {
        const conflicts = ids.filter((id) => {
          const now = findFeature(latest, id)?.feature;
          return !now || !sameFeature(now, findFeature(file.base, id)?.feature, state.meta);
        });
        if (conflicts.length) throw new ConflictError(`Changed or removed by someone else meanwhile: ${conflicts.join(", ")}.`);
        return applyBatch(latest, ids, p.target, p.value, { ...p.options, own: new Set(ids) }).doc;
      },
    }));
  return commitFiles(changes, batchCommitMessage(batchTargetTitle(p.target), batchValueLabel(p.target, p.value), p.changed.length));
}

// ---------------------------------------------------------------- phase sync

/** The same platform's column one phase earlier, or null for the first phase. */
function prevColumn(col) {
  const i = PHASES.findIndex((ph) => ph.id === col.phase);
  return i > 0 ? columnOf(`${col.platform}-${PHASES[i - 1].id}`) ?? null : null;
}

function syncPreview(toColumnId) {
  const to = columnOf(toColumnId);
  const from = prevColumn(to);
  const files = state.files.map((file) => ({ file, ...syncPhase(file.doc, from.id, to.id) }));
  const all = (key) => files.flatMap((f) => f[key]);
  return { to, from, files, set: all("set"), overwritten: all("overwritten"), unchanged: all("unchanged"), sourceUnset: all("sourceUnset"), outOfScope: all("outOfScope") };
}

function openSyncConfirm(toColumnId) {
  if (state.draft) {
    toast("Save or cancel the feature you are editing first, then sync", "error");
    return;
  }
  if (state.saving) {
    toast("Wait for the current save to finish, then sync", "error");
    return;
  }
  const p = syncPreview(toColumnId);
  const name = (id) => state.index.get(id)?.feature.name ?? id;
  const n = p.set.length;
  const dialog = $("#dialog");
  dialog.innerHTML = `<form method="dialog" id="sync-confirm">
    <div class="dlg-head"><h2>Sync ${esc(platformName(p.to.platform))} · ${esc(p.to.name)} from ${esc(p.from.name)}</h2></div>
    <div class="dlg-body">
      ${n ? "" : `<p style="margin-top:0">Nothing to change.</p>`}
      <ul class="hint">
        <li>Will set: ${n}${n ? ` — ${esc(p.set.map((x) => name(x.id)).join(", "))}` : ""}</li>
        <li>Overwrites a different value: ${p.overwritten.length}${p.overwritten.length ? `<ul>${p.overwritten.map((x) => `<li>${esc(name(x.id))}: ${esc(statusLabel(x.from))} → ${esc(statusLabel(x.to))}</li>`).join("")}</ul>` : ""}</li>
        <li>Already equal: ${p.unchanged.length}</li>
        <li>${esc(p.from.name)} not set (left as is): ${p.sourceUnset.length}</li>
        <li>Out-of-scope (skipped): ${p.outOfScope.length}</li>
      </ul>
      <div class="errors" id="sync-error" hidden></div>
    </div>
    <div class="dlg-foot">
      <button class="btn" value="cancel" formnovalidate data-action="sync-cancel">${n ? "Cancel" : "Close"}</button>
      ${n ? `<button class="btn btn-primary" value="confirm" data-action="sync-confirm">Sync &amp; save ${n}</button>` : ""}
    </div></form>`;
  dialog.showModal();
  let saving = false;
  dialog.oncancel = (event) => {
    if (saving) event.preventDefault();
  };
  dialog.onclose = () => {
    dialog.onclose = null;
    if ($("#sync-confirm")) dialog.innerHTML = "";
  };
  $("#sync-confirm").addEventListener("submit", async (event) => {
    if (event.submitter?.value !== "confirm") return;
    event.preventDefault();
    const button = event.submitter;
    const back = $('#sync-confirm button[value="cancel"]');
    saving = state.saving = true;
    button.disabled = back.disabled = true;
    button.textContent = "Saving…";
    try {
      const info = await saveSync(p);
      saving = state.saving = false;
      dialog.oncancel = null;
      dialog.close();
      toast(`Synced ${n} feature(s) · <a href="${esc(info.html_url)}" target="_blank" rel="noopener">${esc(info.sha.slice(0, 7))}</a>`);
      render();
    } catch (e) {
      saving = state.saving = false;
      const box = $("#sync-error");
      box.hidden = false;
      box.textContent = e instanceof ConflictError ? `${e.message} Nothing was saved — reload and try again.` : (e.errors ?? [e.message]).join("; ");
      button.disabled = back.disabled = false;
      button.textContent = `Sync & save ${n}`;
    }
  });
}

/** One commit; each touched file is re-synced on its latest copy. */
async function saveSync(p) {
  const changes = p.files
    .filter((f) => f.set.length)
    .map(({ file, set }) => ({
      file,
      apply: (latest) => {
        const now = syncPhase(latest, p.from.id, p.to.id);
        const key = (list) => list.map((x) => `${x.id}:${x.from}`);
        const before = new Set(key(set));
        const after = new Set(key(now.set));
        const differs = [...new Set([...before, ...after].filter((k) => !(before.has(k) && after.has(k))).map((k) => k.split(":")[0]))];
        if (differs.length) throw new ConflictError(`Changed by someone else meanwhile: ${differs.join(", ")}.`);
        return now.doc;
      },
    }));
  return commitFiles(changes, syncCommitMessage(platformName(p.to.platform), p.to.name, p.from.name, p.set.length));
}

// ---------------------------------------------------------------- settings dialog

function openSettings() {
  const dialog = $("#dialog");
  const { name, branch } = repo();
  dialog.innerHTML = `<form method="dialog" id="settings-form">
    <div class="dlg-head"><h2>Sign in to edit</h2></div>
    <div class="dlg-body">
      <p class="hint" style="margin-top:0">Edits are committed straight to GitHub with your own account. You need a
        <strong>fine-grained personal access token</strong> (one time, ~2 minutes):</p>
      <ol>
        <li>Open <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">GitHub → New fine-grained token ↗</a></li>
        <li>Resource owner: <strong>${esc(name.split("/")[0])}</strong> · Repository access: only <strong>${esc(name.split("/")[1])}</strong></li>
        <li>Permissions → Repository → <strong>Contents: Read and write</strong></li>
        <li>Generate, then paste the token below. It is stored only in this browser.</li>
      </ol>
      <div class="form-row"><label>Token</label><input name="token" type="password" autocomplete="off" value="${esc(state.settings.token ?? "")}" placeholder="github_pat_…"></div>
      <details><summary class="hint" style="cursor:pointer">Advanced</summary>
        <div class="form-row" style="margin-top:10px"><label>Repository</label><input name="repo" value="${esc(name)}"></div>
        <div class="form-row"><label>Branch</label><input name="branch" value="${esc(branch)}"></div>
      </details>
      <div class="errors" id="settings-error" hidden></div>
    </div>
    <div class="dlg-foot">
      ${state.settings.token ? `<button class="btn btn-danger" value="signout" style="margin-right:auto">Sign out</button>` : ""}
      <button class="btn" value="cancel">Cancel</button>
      <button class="btn btn-primary" value="save" id="settings-save">Connect</button>
    </div></form>`;
  dialog.showModal();
  $("#settings-form").addEventListener("submit", async (event) => {
    const action = event.submitter?.value;
    if (action === "cancel") return;
    if (action === "signout") {
      state.settings = {};
      state.user = null;
      localStorage.removeItem(`${LS}settings`);
      return reload();
    }
    event.preventDefault();
    const form = new FormData(event.target);
    const meta = state.meta?.repository ?? {};
    const next = {
      token: form.get("token").trim(),
      repo: form.get("repo").trim() !== (meta.name ?? DEFAULT_REPO.name) ? form.get("repo").trim() : undefined,
      branch: form.get("branch").trim() !== (meta.branch ?? DEFAULT_REPO.branch) ? form.get("branch").trim() : undefined,
    };
    const previous = state.settings;
    state.settings = next;
    const button = $("#settings-save");
    button.disabled = true;
    button.textContent = "Checking…";
    try {
      const info = await gh(`/repos/${repo().name}`);
      if (!info.permissions?.push) throw new Error(`This token cannot write to ${repo().name}. Check "Contents: Read and write".`);
      state.user = await gh("/user").catch(() => null);
      localStorage.setItem(`${LS}settings`, JSON.stringify(next));
      dialog.close();
      await reload();
      toast(`Connected${state.user ? ` as @${esc(state.user.login)}` : ""} — editing enabled`);
    } catch (e) {
      state.settings = previous;
      const box = $("#settings-error");
      box.hidden = false;
      box.textContent = e.status === 401 ? "Invalid or expired token." : e.message;
      button.disabled = false;
      button.textContent = "Connect";
    }
  });
}

// ---------------------------------------------------------------- versions (git tags)

function openCreateVersion() {
  const dialog = $("#dialog");
  const { name, branch, tagPrefix } = repo();
  dialog.innerHTML = `<form method="dialog" id="version-form">
    <div class="dlg-head"><h2>Create version</h2></div>
    <div class="dlg-body">
      <p class="hint" style="margin-top:0">Freezes the current data on <code>${esc(branch)}</code> as the git tag
        <code>${esc(tagPrefix)}&lt;version&gt;</code>. Versions are read-only and can be viewed and exported at any time.</p>
      <div class="form-row"><label>Version *</label>
        <input name="version" required pattern="[A-Za-z0-9][A-Za-z0-9._\\-]*" placeholder="e.g. v1.0-beta" autocomplete="off"></div>
      <div class="form-row"><label>Description</label>
        <textarea name="message" rows="3" placeholder="e.g. Delivered to the customer for the Beta milestone"></textarea></div>
      <div class="errors" id="version-error" hidden></div>
    </div>
    <div class="dlg-foot">
      <button class="btn" value="cancel" formnovalidate>Cancel</button>
      <button class="btn btn-primary" value="create" id="version-create">Create version</button>
    </div></form>`;
  dialog.showModal();
  $("#version-form").addEventListener("submit", async (event) => {
    if (event.submitter?.value === "cancel") return;
    event.preventDefault();
    const form = new FormData(event.target);
    const version = form.get("version").trim();
    const message = form.get("message").trim() || `Feature table ${version}`;
    const button = $("#version-create");
    const box = $("#version-error");
    button.disabled = true;
    button.textContent = "Creating…";
    try {
      if (state.versions.some((v) => v.name === version)) throw new Error(`Version “${version}” already exists.`);
      if (`${tagPrefix}${version}` === branch) throw new Error(`Version “${version}” would give the tag the same name as the branch ${branch}; pick another name.`);
      const head = await gh(`/repos/${name}/git/ref/${encodePath(`heads/${branch}`)}`);
      const tag = await gh(`/repos/${name}/git/tags`, {
        method: "POST",
        body: { tag: `${tagPrefix}${version}`, message, object: head.object.sha, type: "commit" },
      });
      await gh(`/repos/${name}/git/refs`, { method: "POST", body: { ref: `refs/tags/${tagPrefix}${version}`, sha: tag.sha } });
      state.versions = [
        { name: version, tag: tag.tag, date: tag.tagger?.date, tagger: tag.tagger?.name, message: tag.message?.trim() },
        ...state.versions,
      ];
      renderVersionPicker();
      dialog.close();
      toast(`Version <strong>${esc(version)}</strong> created · <a href="?v=${encodeURIComponent(version)}${esc(location.hash)}">View</a>`);
    } catch (e) {
      box.hidden = false;
      box.textContent = e.message;
      button.disabled = false;
      button.textContent = "Create version";
    }
  });
}

function switchVersion(value) {
  if (value === "__new") {
    renderVersionPicker();
    return openCreateVersion();
  }
  if (state.draft?.dirty && !confirm("Discard unsaved changes?")) return renderVersionPicker();
  const url = new URL(location.href);
  if (value) url.searchParams.set("v", value);
  else url.searchParams.delete("v");
  location.href = url.toString();
}

// ---------------------------------------------------------------- standalone HTML export

async function exportHtml() {
  const button = $('[data-action="export-html"]');
  button.disabled = true;
  try {
    const files = ["index.html", "style.css", "app.js", "model.js", "template.js", "vendor/js-yaml.mjs"];
    const [html, css, appJs, modelJs, templateJs, yamlJs] = await Promise.all(
      files.map(async (file) => {
        const res = await fetch(file, { cache: "no-store" });
        if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
        return res.text();
      }),
    );
    // Inline the ES modules as data: URLs so the report works from file:// without a server.
    // A data: module cannot resolve relative imports, so every "./x.js" must be replaced;
    // app.js and model.js share one template.js URL so the browser loads a single instance.
    const asModule = (js) => `data:text/javascript;base64,${utf8ToBase64(js)}`;
    const template = JSON.stringify(asModule(templateJs));
    const model = modelJs.replace('"./vendor/js-yaml.mjs"', () => JSON.stringify(asModule(yamlJs))).replace('"./template.js"', () => template);
    const app = appJs.replace('"./model.js"', () => JSON.stringify(asModule(model))).replace('"./template.js"', () => template);
    for (const [name, js] of [["template.js", templateJs], ["model.js", model], ["app.js", app]]) {
      if (/\bfrom\s+["']\.\.?\//.test(js)) throw new Error(`${name} still has a relative import; cannot export`);
    }
    const payload = {
      generated: new Date().toISOString(),
      version: state.version,
      meta: state.meta,
      files: state.files.map(({ path, doc }) => ({ path, doc })),
    };
    const json = JSON.stringify(payload).replace(/</g, "\\u003c");
    const title = `${state.meta.title}${state.version ? ` ${state.version.name}` : ""}`;
    const out = html
      .replace(/<title>.*<\/title>/, () => `<title>${esc(title)}</title>`)
      .replace('<link rel="stylesheet" href="style.css">', () => `<style>\n${css}\n</style>`)
      .replace(
        '<script type="module" src="app.js"></script>',
        () => `<script id="embedded-data" type="application/json">${json}</script>\n  <script type="module">import ${JSON.stringify(asModule(app))};</script>`,
      );
    if (!out.includes('id="embedded-data"') || !out.includes("<style>")) throw new Error("index.html template changed; cannot export");

    const slug = state.meta.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const stamp = payload.generated.slice(0, 10).replace(/-/g, "");
    const a = Object.assign(document.createElement("a"), {
      href: URL.createObjectURL(new Blob([out], { type: "text/html" })),
      download: `${slug}_${state.version?.name ?? "latest"}_${stamp}.html`,
    });
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`Exported ${esc(a.download)}`);
  } catch (e) {
    toast(`Export failed: ${esc(e.message)}`, "error");
  } finally {
    button.disabled = false;
  }
}

// ---------------------------------------------------------------- CSV export

function exportCsv() {
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const header = ["Section", "Category", "Sub-category", "ID", "Feature", "Scope", ...state.meta.columns.map((c) => `${platformName(c.platform)} ${c.name}`), "Checkbox", "Custom"];
  const lines = [header.map(cell).join(",")];
  for (const file of state.files) {
    const section = sectionOf(file.doc.id);
    for (const { group, parentId } of [{ group: file.doc, parentId: null }, ...childrenOf(file.doc).map((c) => ({ group: c, parentId: file.doc.id }))]) {
      for (const f of group.features ?? []) {
        lines.push(
          [
            section ? sectionTitle(section) : "",
            groupTitle(file.doc),
            parentId ? groupTitle(group) : "",
            f.id,
            f.name,
            scopeLabel(scopeOf(f)),
            ...state.meta.columns.map((c) => (f.status?.[c.id] ? statusLabel(f.status[c.id]) : "")),
            f.checkbox ?? "",
            f.custom ? "yes" : "",
          ]
            .map(cell)
            .join(","),
        );
      }
    }
  }
  const blob = new Blob([`\ufeff${lines.join("\r\n")}`], { type: "text/csv" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "feature-table.csv" });
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------------------------------------------------------------- events

document.addEventListener("click", (event) => {
  const target = event.target;
  const action = target.closest("[data-action]")?.dataset.action;
  if (action === "close-drawer") return closeDrawer();
  const sync = target.closest("[data-sync]");
  if (sync) {
    event.stopPropagation();
    return openSyncConfirm(sync.dataset.sync);
  }

  const pick = target.closest("input[data-select]");
  if (pick) {
    if (pick.checked) state.selection.add(pick.dataset.select);
    else state.selection.delete(pick.dataset.select);
    pick.closest("tr")?.classList.toggle("picked", pick.checked);
    syncSelectAll();
    renderBatchBar();
    return;
  }
  if (target.closest("input[data-select-all]")) {
    const all = state.visibleIds.every((id) => state.selection.has(id));
    for (const id of state.visibleIds) all ? state.selection.delete(id) : state.selection.add(id);
    for (const box of document.querySelectorAll("input[data-select]")) {
      box.checked = state.selection.has(box.dataset.select);
      box.closest("tr")?.classList.toggle("picked", box.checked);
    }
    syncSelectAll();
    renderBatchBar();
    return;
  }
  const batchValue = target.closest("[data-batch-value]");
  if (batchValue) {
    state.batch.value = batchValue.dataset.batchValue;
    renderBatchBar();
    return;
  }
  if (action === "batch-clear") {
    state.selection.clear();
    state.batch = { column: state.batch.column, value: null, note: "" };
    for (const box of document.querySelectorAll("input[data-select]")) {
      box.checked = false;
      box.closest("tr")?.classList.remove("picked");
    }
    syncSelectAll();
    renderBatchBar();
    return;
  }
  if (action === "batch-apply") return openBatchConfirm();
  if (action === "settings") return openSettings();
  if (action === "refresh") return reload();
  if (action === "toggle-nav") return document.body.classList.toggle("nav-open");
  if (action === "export-csv") return exportCsv();
  if (action === "export-html") return exportHtml();
  if (action === "edit") return startEdit(target.closest("[data-key]").dataset.key);
  if (action === "save") return saveDraft();
  if (action === "cancel-edit") {
    if (state.draft?.dirty && !confirm("Discard unsaved changes?")) return;
    const { key, kind } = state.draft;
    state.draft = null;
    if (kind === "new") location.hash = hrefWith({ open: null });
    else renderDrawer(key);
    return;
  }

  const focus = target.closest("[data-focus]");
  if (focus) return setFocus(focus.dataset.focus);

  const filter = target.closest("[data-filter]");
  if (filter) {
    location.hash = hrefWith({ [filter.dataset.filter]: filter.dataset.value });
    return;
  }

  const setStatus = target.closest("[data-set-status]");
  if (setStatus && state.draft) {
    const column = setStatus.closest("[data-column]").dataset.column;
    const status = { ...state.draft.data.status };
    if (setStatus.dataset.setStatus === "unset") delete status[column];
    else status[column] = setStatus.dataset.setStatus;
    state.draft.data.status = status;
    state.draft.dirty = true;
    for (const button of setStatus.parentElement.children) button.classList.toggle("on", button === setStatus);
    return;
  }
  const setScope = target.closest("[data-set-scope]");
  if (setScope && state.draft) {
    if (setScope.dataset.setScope === "in-scope") delete state.draft.data.scope;
    else state.draft.data.scope = setScope.dataset.setScope;
    state.draft.dirty = true;
    renderDrawer(state.draft.key);
    return;
  }

  const copy = target.closest("[data-copy]");
  if (copy) {
    const text = copy.closest(".note-card").querySelector("pre").innerText;
    navigator.clipboard.writeText(text).then(() => toast("Copied to clipboard"));
    return;
  }

  const row = target.closest("tr[data-open]");
  if (row && !target.closest("a") && !target.closest("td.sel")) location.hash = hrefWith({ open: row.dataset.open });
});

function onInput(event) {
  const field = event.target.dataset?.field;
  if (field && state.draft) {
    const value = event.target.value;
    const data = state.draft.data;
    if (field.startsWith("notes.")) {
      const notes = { ...data.notes, [field.slice(6)]: value };
      if (!value) delete notes[field.slice(6)];
      data.notes = notes;
    } else if (field === "group") state.draft.groupId = value;
    else {
      data[field] = value;
      if (state.draft.kind === "new") {
        if (field === "id") state.draft.idEdited = Boolean(value);
        if (field === "name" && !state.draft.idEdited) {
          data.id = slugify(value);
          const idInput = $('#drawer [data-field="id"]');
          if (idInput) idInput.value = data.id;
        }
      }
    }
    state.draft.dirty = true;
    return;
  }
  if (event.target.id === "batch-note") {
    state.batch.note = event.target.value;
    return;
  }
  if (event.target.id === "filter-text") {
    state.filter.text = event.target.value;
    renderList();
  }
  if (event.target.id === "global-search") {
    const q = event.target.value;
    const kept = keepQuery();
    const hash = q ? `#/search?q=${encodeURIComponent(q)}${kept ? `&${kept}` : ""}` : "#/";
    history.replaceState(null, "", hash);
    render();
  }
}
document.addEventListener("input", onInput);
document.addEventListener("change", (event) => {
  if (event.target.tagName === "SELECT" && event.target.dataset.field === "group") onInput(event);
  if (event.target.id === "batch-column") {
    state.batch.column = event.target.value;
    if (!batchValues(batchTarget()).includes(state.batch.value)) state.batch.value = null;
    renderBatchBar();
  }
});
$("#focus-column").addEventListener("change", (event) => setFocus(event.target.value));
$("#version-select").addEventListener("change", (event) => switchVersion(event.target.value));

function setFocus(column) {
  state.focus = column;
  localStorage.setItem(`${LS}focus`, column);
  render();
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && route().params.get("open") && !$("#dialog").open) closeDrawer();
  if (event.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
    event.preventDefault();
    $("#global-search").focus();
  }
});

let lastPath = null;
window.addEventListener("hashchange", () => {
  const path = route().parts.join("/");
  if (path !== lastPath) {
    state.filter = { text: "" };
    lastPath = path;
  }
  render();
});
window.addEventListener("beforeunload", (event) => {
  if (state.draft?.dirty) event.preventDefault();
});

async function reload() {
  try {
    await load();
    if (state.settings.token && !state.user && state.source === "live") state.user = await gh("/user").catch(() => null);
    lastPath = route().parts.join("/");
    render();
  } catch (e) {
    $("#content").innerHTML = `<div class="card card-pad" style="max-width:640px;margin:40px auto">
      <h3>Could not load the feature table</h3><p class="muted">${esc(e.message)}</p>
      <p>Sign in with a GitHub token to load live data from the repository.</p>
      <button class="btn btn-primary" data-action="settings">Sign in</button></div>`;
  }
}

reload();
