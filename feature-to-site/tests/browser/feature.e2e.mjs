// Feature-table scenarios: every state ends in a DOM snapshot compared with tests/golden/dom.
import { check, sleep } from "./cdp.mjs";
import { compareGolden, snapshot } from "./snapshot.mjs";
import { checkExportHtml } from "./export_html.mjs";

export async function run({ page, baseUrl, goldenDir, update, fakeGithub }) {
  const snap = (name) => snapshot(page, name, goldenDir, update);
  const ready = (extra = "true") => page.waitFor(`document.querySelector("#content .loading") === null && document.querySelector("#content > *") && ${extra}`);
  const open = async (hash) => {
    await page.goto(`${baseUrl}/`);
    await page.evaluate(`location.hash = ${JSON.stringify(hash)}; location.reload()`);
    await sleep(300);
  };
  const noErrors = (where) => check(page.errors.length === 0, `no page errors (${where})${page.errors.length ? `: ${page.errors.join(" | ")}` : ""}`);

  console.log("snapshot mode (not signed in)");
  await page.goto(`${baseUrl}/`);
  await page.evaluate(`localStorage.clear()`);
  await open("#/");
  await ready(`document.querySelector("#sidebar .nav-section")`);
  noErrors("overview");
  await snap("overview");
  check(!(await page.evaluate(`Boolean(document.querySelector("[data-sync]"))`)), "snapshot mode: no sync buttons");
  // Top-bar menus: light text on the dark top bar, also inside the opened option list.
  const menu = await page.evaluate(`[...document.querySelectorAll("#focus-column option, #version-select option")].map((o) => { const s = getComputedStyle(o); return s.color + " on " + s.backgroundColor; })`);
  check(menu.length > 0 && menu.every((c) => c.startsWith("rgb(255, 255, 255) on rgb(")), `top-bar menu options are white on dark (${[...new Set(menu)]})`);
  const cards = await page.evaluate(`document.querySelector("#content .stats").innerText`);
  check(/In scope 9 · Out-of-scope 1/.test(cards), `scope card text (${cards})`);
  check(/Checkbox: 2 ÷ 9 \(22%\)/.test(cards), `checkbox card text (${cards})`);
  const focusNow = await page.evaluate(`document.querySelector(".donut.focused")?.dataset.focus`);
  check(focusNow === "board-b-ea", `focus column is the last column with any status (${focusNow})`);
  await page.click(`[data-focus="board-a-ea"]`);
  await ready(`document.querySelector('.donut.focused[data-focus="board-a-ea"]')`);
  await snap("overview-focus-board-a-ea");
  await page.click(`[data-focus="board-b-ea"]`);
  await ready(`document.querySelector('.donut.focused[data-focus="board-b-ea"]')`);

  await page.evaluate(`window.__blobs = []; const orig = URL.createObjectURL; URL.createObjectURL = (b) => { window.__blobs.push(b); return orig.call(URL, b); };`);
  await page.click(`[data-action="export-csv"]`);
  const csv = await page.evaluate(`window.__blobs.at(-1).text()`);
  const head = csv.replace(/^\ufeff/, "").split("\r\n")[0];
  check(head === '"Section","Category","Sub-category","ID","Feature","Scope","Board A EA","Board A FC","Board A GA","Board B EA","Board B FC","Board B GA","Checkbox","Custom"', `CSV header (${head})`);
  check(/"touchpad","Touchpad","Out-of-scope"/.test(csv), "CSV has the out-of-scope touchpad row with its scope");
  compareGolden(goldenDir, "export.csv", csv, update);
  await checkExportHtml(page, "A.10 · Input devices", async () => {
    await page.evaluate(`location.hash = "#/g/A.10"`);
    await page.waitFor(`document.querySelector('tr[data-open="touchpad"]')`);
    const rows = () => page.evaluate(`document.querySelectorAll("#content tr[data-open]").length`);
    await page.click(`[data-filter="scope"][data-value="out-of-scope"]`);
    await page.waitFor(`document.querySelector('[data-filter="scope"][data-value="out-of-scope"].active')`);
    const outRows = await rows();
    check(outRows === 1 && (await page.evaluate(`Boolean(document.querySelector('tr[data-open="touchpad"]'))`)), `exported page: Out-of-scope chip shows only touchpad (${outRows})`);
    await page.click(`[data-filter="scope"][data-value="in-scope"]`);
    await page.waitFor(`document.querySelector('[data-filter="scope"][data-value="in-scope"].active')`);
    const inRows = await rows();
    check(inRows > 1 && !(await page.evaluate(`Boolean(document.querySelector('tr[data-open="touchpad"]'))`)), `exported page: In scope chip hides touchpad (${inRows} rows)`);
  });

  const sections = await page.evaluate(`[...document.querySelectorAll("#sidebar .nav-section")].map((s) => s.dataset.section)`);
  check(JSON.stringify(sections) === JSON.stringify(["A", "B"]), `sidebar sections in order A, B (${sections})`);
  const nested = await page.evaluate(`Boolean(document.querySelector('#sidebar .nav-group[data-group="A.10"] a.nav-sub[href^="#/g/A.10.1"]'))`);
  check(nested, "A.10.1 link nested inside the A.10 item container");
  const order = await page.evaluate(`[...document.querySelectorAll("#sidebar .nav-section[data-section=A] > .nav-group")].map((g) => g.dataset.group)`);
  check(JSON.stringify(order) === JSON.stringify(["A.1", "A.2", "A.9", "A.10", "A.11"]), `categories in code order (${order})`);

  await open("#/g/A.1");
  await ready(`document.querySelector("[data-open]")`);
  await snap("group-A.1");

  await open("#/g/A.10");
  await ready(`document.querySelector("[data-open]")`);
  const blocks = await page.evaluate(`[...document.querySelectorAll("#content [data-group]")].map((b) => b.dataset.group)`);
  check(JSON.stringify(blocks) === JSON.stringify(["A.10", "A.10.1", "A.10.2"]), `A.10 blocks: own, A.10.1, A.10.2 (${blocks})`);
  await snap("group-A.10");

  await open("#/g/A.9");
  await ready(`document.querySelector("[data-open]")`);
  const only = await page.evaluate(`[...document.querySelectorAll("#content [data-group]")].map((b) => b.dataset.group)`);
  check(JSON.stringify(only) === JSON.stringify(["A.9.1"]), `children-only category shows only its blocks (${only})`);
  await snap("group-A.9");

  await open("#/g/A.10.1");
  await ready(`document.querySelector("[data-open]")`);
  await snap("group-A.10.1");

  await open("#/g/A.11");
  await ready(`document.querySelector("#content .empty")`);
  await snap("group-A.11");

  await open("#/search?status=notdone");
  await ready(`document.querySelector("[data-open]")`);
  await snap("search-notdone");

  await open("#/g/A.10?scope=out-of-scope");
  await ready(`document.querySelector("[data-open]")`);
  const row = await page.evaluate(`(() => { const r = document.querySelector('tr[data-open="touchpad"]'); return r && { cls: r.className, pills: r.querySelectorAll(".pill").length }; })()`);
  check(row && /\bout-of-scope\b/.test(row.cls) && row.pills === 0, `touchpad row is out-of-scope without pills (${JSON.stringify(row)})`);
  await snap("filter-out-of-scope");

  const kept = await page.evaluate(`document.querySelector('#sidebar a[href^="#/g/A.1?"]')?.getAttribute("href")`);
  check(kept === "#/g/A.1?scope=out-of-scope", `scope filter survives navigation (${kept})`);

  await open("#/g/A.1?open=hardware-watchdog");
  await ready(`document.querySelector("#drawer.open h2")`);
  const jira = await page.evaluate(`Boolean(document.querySelector('#drawer a[href*="PROJ-12"]'))`);
  check(jira, "drawer links PROJ-12");
  await snap("drawer-hardware-watchdog");
  await open("#/g/A.10?open=A.10.1");
  await ready(`document.querySelector("#drawer.open h2")`);
  const gtitle = await page.evaluate(`document.querySelector("#drawer h2").textContent`);
  check(gtitle === "A.10.1 · Keyboard keys", `group drawer title (${gtitle})`);
  const gbody = await page.evaluate(`document.querySelector("#drawer .drawer-body").textContent`);
  check(gbody.includes("keyboard-keys") && !(await page.evaluate(`Boolean(document.querySelector("#drawer [data-action=edit]"))`)), `group drawer shows catalog id, read-only`);
  noErrors("drawer");

  console.log("live mode (signed in, fake GitHub)");
  await page.evaluate(`localStorage.setItem("featureTable.settings", JSON.stringify({ token: "test" }))`);
  await open("#/g/A.10");
  await ready(`document.querySelector("#source-badge.live") && document.querySelector('[data-group="A.10.1"] tr[data-open="caps-lock"]')`);
  const liveBlocks = await page.evaluate(`[...document.querySelectorAll("#content [data-group]")].map((b) => b.dataset.group)`);
  check(JSON.stringify(liveBlocks) === JSON.stringify(["A.10", "A.10.1", "A.10.2"]), `live data: A.10 blocks (${liveBlocks})`);
  check(await page.evaluate(`Boolean([...document.querySelectorAll("#content a.btn")].find((a) => a.textContent.includes("Add feature") && decodeURIComponent(a.getAttribute("href")).includes("open=new:A.10")))`), "＋ Add feature button on group page");

  const original = new Map(fakeGithub.files);
  const file = (suffix) => [...fakeGithub.files].find(([p]) => p.endsWith(suffix))[1];
  const reset = () => {
    fakeGithub.commits.length = 0;
    fakeGithub.files.clear();
    for (const [p, t] of original) fakeGithub.files.set(p, t);
  };

  await open("#/g/A.1?open=hardware-watchdog");
  await ready(`document.querySelector("#source-badge.live") && document.querySelector('#drawer.open [data-action="edit"]')`);
  await page.click(`#drawer [data-action="edit"]`);
  await ready(`document.querySelector('#drawer [data-set-scope]')`);
  const ed = await page.evaluate(`({ name: Boolean(document.querySelector('#drawer [data-field="name"]')), id: Boolean(document.querySelector('#drawer [data-field="id"]')),
    del: [...document.querySelectorAll("#drawer button, #drawer a")].some((b) => /delete/i.test(b.textContent + (b.dataset.action ?? ""))) })`);
  check(!ed.name && !ed.id && !ed.del, `catalog editor: no name/id input, no delete (${JSON.stringify(ed)})`);
  await snap("editor-catalog");
  const noteField = await page.evaluate(`document.querySelector('#drawer textarea[data-field^="notes."]').dataset.field`);
  await page.setField(`#drawer [data-field="${noteField}"]`, "typed before scope toggle");
  await page.click(`#drawer [data-set-scope="out-of-scope"]`);
  await page.click(`#drawer [data-set-scope="in-scope"]`);
  const noteAfter = await page.evaluate(`document.querySelector('#drawer [data-field="${noteField}"]')?.value`);
  check(noteAfter === "typed before scope toggle", `note survives scope toggle (${noteAfter})`);
  await page.setField(`#drawer [data-field="${noteField}"]`, "");
  await page.click(`#drawer .seg[data-column="board-b-ga"] [data-set-status="done"]`);
  await page.click(`#drawer [data-action="save"]`);
  await ready(`document.querySelector('#drawer.open [data-action="edit"]')`);
  check(fakeGithub.commits.length === 1, "edit created one commit");
  check(fakeGithub.commits[0].message === "feature-table: edit hardware-watchdog", `edit commit message (${fakeGithub.commits[0].message})`);
  check(/board-b-ga: done/.test(file("A.01-system.yaml")), "repo file has board-b-ga: done");
  reset();

  await open("#/g/A.10?open=new:A.10");
  await ready(`document.querySelector("#source-badge.live") && document.querySelector('#drawer [data-field="name"]')`);
  const opts = await page.evaluate(`[...document.querySelectorAll('#drawer [data-field="group"] option')].map((o) => o.textContent.trim())`);
  check(opts.includes("A.10.1 · Keyboard keys") && opts.includes("A.9.1 · Board one") && opts.includes("B.1 · Display"), `group options list categories and sub-categories (${opts})`);
  await snap("add-form");
  const idHelp = await page.evaluate(`({ ph: document.querySelector('#drawer [data-field="id"]').placeholder, hint: document.querySelector('#drawer [data-field="id"]').closest(".form-row").querySelector(".hint")?.textContent ?? "" })`);
  check(/e\.g\. /.test(idHelp.ph) && /lowercase/.test(idHelp.hint) && /cannot be changed/.test(idHelp.hint), `ID field explains what to type (${JSON.stringify(idHelp)})`);
  await page.setField('#drawer [data-field="name"]', "\u89f8\u63a7\u677f");
  const emptyId = await page.evaluate(`document.querySelector('#drawer [data-field="id"]').value`);
  check(emptyId === "", `non-ASCII title leaves id empty (${emptyId})`);
  await page.click(`#drawer [data-action="save"]`);
  await ready(`document.querySelector("#drawer .errors")`);
  const req = await page.evaluate(`document.querySelector("#drawer .errors").textContent`);
  check(req.includes('id is required (letters a-z, digits, "-")'), `required message (${req})`);
  await page.setField('#drawer [data-field="name"]', "Caps lock");
  check((await page.evaluate(`document.querySelector('#drawer [data-field="id"]').value`)) === "caps-lock", "slugified id caps-lock");
  await page.click(`#drawer [data-action="save"]`);
  await ready(`document.querySelector("#drawer .errors")?.textContent.includes("already exists")`);
  const dup = await page.evaluate(`document.querySelector("#drawer .errors").textContent`);
  check(dup.includes('id "caps-lock" already exists'), `duplicate message (${dup})`);
  check(fakeGithub.commits.length === 0, "no commit for invalid add");

  await page.setField('#drawer [data-field="group"]', "A.10.1", "change");
  await page.setField('#drawer [data-field="name"]', "Fn lock");
  await page.click(`#drawer [data-action="save"]`);
  await ready(`document.querySelector('#drawer.open [data-action="edit"]')`);
  check(fakeGithub.commits.length === 1 && fakeGithub.commits[0].message === "feature-table: add fn-lock to A.10.1", `add commit message (${fakeGithub.commits[0]?.message})`);
  const text = file("A.10-input-device.yaml");
  const kk = text.slice(text.indexOf("catalog_id: keyboard-keys"), text.indexOf("catalog_id: special-keys"));
  check(/- id: fn-lock\n\s+name: Fn lock\n\s+custom: true\n/.test(kk), `fn-lock entry with custom: true under keyboard-keys\n${text}`);
  await page.click(`#drawer [data-action="edit"]`);
  await ready(`document.querySelector('#drawer [data-field="name"]')`);
  check((await page.evaluate(`document.querySelector('#drawer [data-field="name"]').value`)) === "Fn lock", "custom feature has editable name");
  await page.setField('#drawer [data-field="name"]', "   ");
  await page.click(`#drawer [data-action="save"]`);
  await ready(`document.querySelector("#drawer .errors")`);
  const editReq = await page.evaluate(`document.querySelector("#drawer .errors").textContent`);
  check(editReq.includes("Title is required"), `edit: empty title message (${editReq})`);
  check(fakeGithub.commits.length === 1, "edit: no commit for empty title");
  reset();

  console.log("batch");
  await open("#/search");
  await ready(`document.querySelector("#source-badge.live") && document.querySelector('input[data-select="relay"]')`);
  for (const id of ["boot-to-shell", "relay"]) await page.click(`input[data-select="${id}"]`);
  await page.waitFor(`document.querySelector("#batch-bar")`);
  const targets = await page.evaluate(`[...document.querySelectorAll("#batch-column option")].map((o) => o.textContent)`);
  check(targets.includes("Scope") && targets.includes("Board A · EA"), `batch targets: columns and Scope (${targets})`);
  await page.setField("#batch-column", "scope", "change");
  const scopeValues = await page.evaluate(`[...document.querySelectorAll("[data-batch-value]")].map((b) => b.textContent)`);
  check(JSON.stringify(scopeValues) === JSON.stringify(["In scope", "Out-of-scope"]), `scope batch values (${scopeValues})`);
  await page.click(`[data-batch-value="out-of-scope"]`);
  await page.setField("#batch-note", "kick-off");
  await snap("batch-bar");
  await page.click(`[data-action="batch-apply"]`);
  await page.waitFor(`document.querySelector("#batch-confirm")`);
  await snap("batch-confirm-scope");
  await page.click(`#batch-confirm [data-action="batch-confirm"]`);
  await page.waitFor(`/Saved 2 change/.test(document.querySelector("#toasts")?.textContent ?? "")`);
  check(fakeGithub.commits.length === 1, "scope batch: one commit");
  const touched = Object.keys(fakeGithub.commits[0].changes);
  check(touched.length === 2, `scope batch touches two files (${touched})`);
  for (const id of ["boot-to-shell", "relay"]) {
    const t = [...fakeGithub.files.values()].find((x) => x.includes(`id: ${id}\n`));
    const entry = t.slice(t.indexOf(`id: ${id}\n`)).split(/\n\s*- id: /)[0];
    check(/scope: out-of-scope/.test(entry) && /qa: .*· Scope: In scope → Out-of-scope — kick-off"?\n/.test(entry + "\n"), `${id}: out-of-scope with QA note\n${entry}`);
  }

  for (const id of ["boot-to-shell", "relay", "caps-lock"]) await page.click(`input[data-select="${id}"]`);
  await page.waitFor(`document.querySelector("#batch-bar")`);
  await page.setField("#batch-column", "board-a-ea", "change");
  const statusValues = await page.evaluate(`[...document.querySelectorAll("[data-batch-value]")].map((b) => b.textContent)`);
  check(JSON.stringify(statusValues) === JSON.stringify(["No", "In progress", "DONE", "—"]), `status batch values (${statusValues})`);
  await page.click(`[data-batch-value="done"]`);
  await page.click(`[data-action="batch-apply"]`);
  await page.waitFor(`document.querySelector("#batch-confirm")`);
  const confirmText = await page.evaluate(`document.querySelector("#batch-confirm").textContent`);
  check(confirmText.includes("skipped 2 out-of-scope"), `confirm lists skipped out-of-scope (${confirmText})`);
  await snap("batch-confirm-status");
  await page.click(`#batch-confirm [data-action="batch-confirm"]`);
  await page.waitFor(`/Saved 1 change/.test(document.querySelector("#toasts")?.textContent ?? "")`);
  check(fakeGithub.commits.length === 2 && Object.keys(fakeGithub.commits[1].changes).length === 1, "status batch: one commit, one file");
  reset();

  console.log("phase sync");
  await open("#/");
  await ready(`document.querySelector("#source-badge.live") && document.querySelector("[data-sync]")`);
  const syncButtons = await page.evaluate(`[...document.querySelectorAll("[data-sync]")].map((b) => b.dataset.sync + "=" + b.textContent.trim())`);
  check(
    JSON.stringify(syncButtons) === JSON.stringify(["board-a-fc=\u21d0 Sync from EA", "board-a-ga=\u21d0 Sync from FC", "board-b-fc=\u21d0 Sync from EA", "board-b-ga=\u21d0 Sync from FC"]),
    `sync buttons under FC and GA only (${syncButtons})`,
  );
  const focusBefore = await page.evaluate(`document.querySelector(".donut.focused")?.dataset.focus`);
  const syncText = () => page.evaluate(`document.querySelector("#sync-confirm").textContent.replace(/\\s+/g, " ")`);
  await page.click(`[data-sync="board-b-fc"]`);
  await page.waitFor(`document.querySelector("#sync-confirm")`);
  const focusAfter = await page.evaluate(`document.querySelector(".donut.focused")?.dataset.focus`);
  check(focusAfter === focusBefore, `sync button does not change focus (${focusBefore} -> ${focusAfter})`);
  let st = await syncText();
  check(st.includes("Sync Board B \u00b7 FC from EA") && st.includes("Will set: 1") && st.includes("Boot to shell") && st.includes("EA not set (left as is): 8") && st.includes("Out-of-scope (skipped): 1"), `board-b-fc sync dialog (${st})`);
  await snap("sync-confirm");
  const touchpadBefore = [...fakeGithub.files.values()].find((x) => x.includes("id: touchpad\n"));
  await page.click(`#sync-confirm [data-action="sync-confirm"]`);
  await page.waitFor(`/Synced 1/.test(document.querySelector("#toasts")?.textContent ?? "")`);
  check(fakeGithub.commits.length === 1, "sync: one commit");
  check(fakeGithub.commits[0].message === "feature-table: sync Board B \u00b7 FC from EA for 1 feature", `sync commit message (${fakeGithub.commits[0].message})`);
  check(/board-b-fc: in-progress/.test(file("A.01-system.yaml")), "repo file has board-b-fc: in-progress");
  check([...fakeGithub.files.values()].includes(touchpadBefore), "touchpad file unchanged");
  reset();

  await open("#/");
  await ready(`document.querySelector("#source-badge.live") && document.querySelector("[data-sync]")`);
  await page.click(`[data-sync="board-a-fc"]`);
  await page.waitFor(`document.querySelector("#sync-confirm")`);
  st = await syncText();
  check(st.includes("Already equal: 1") && st.includes("Will set: 1") && st.includes("Hardware watchdog") && st.includes("Out-of-scope (skipped): 1"), `board-a-fc sync dialog (${st})`);
  await page.click(`#sync-confirm [data-action="sync-cancel"]`);
  await page.waitFor(`!document.querySelector("#sync-confirm")`);
  check(fakeGithub.commits.length === 0, "sync cancel: no commit");

  await page.click(`[data-sync="board-a-ga"]`);
  await page.waitFor(`document.querySelector("#sync-confirm")`);
  st = await syncText();
  const syncBtns = await page.evaluate(`[...document.querySelectorAll("#sync-confirm button")].map((b) => b.textContent.trim())`);
  check(st.includes("Nothing to change.") && JSON.stringify(syncBtns) === JSON.stringify(["Close"]), `nothing to sync: only Close (${st} / ${syncBtns})`);
  await page.click(`#sync-confirm [data-action="sync-cancel"]`);
  await page.waitFor(`!document.querySelector("#sync-confirm")`);
  check(fakeGithub.commits.length === 0, "nothing to sync: no commit");

  await page.click(`[data-sync="board-a-fc"]`);
  await page.waitFor(`document.querySelector("#sync-confirm")`);
  const syncLabel = await page.evaluate(`document.querySelector('#sync-confirm [data-action="sync-confirm"]').textContent.trim()`);
  check(syncLabel === "Sync & save 1", `sync confirm label (${syncLabel})`);
  const sysPath = [...fakeGithub.files.keys()].find((k) => k.endsWith("A.01-system.yaml"));
  const sysText = fakeGithub.files.get(sysPath);
  const hw = sysText.indexOf("id: hardware-watchdog\n");
  const hwEnd = sysText.indexOf("board-a-ea:", hw);
  const indent = sysText.slice(sysText.lastIndexOf("\n", hwEnd) + 1, hwEnd);
  fakeGithub.files.set(sysPath, sysText.slice(0, hwEnd) + "board-a-fc: done\n" + indent + sysText.slice(hwEnd));
  check(/board-a-fc: done/.test(fakeGithub.files.get(sysPath).slice(hw)), "simulated concurrent save of hardware-watchdog board-a-fc");
  await page.click(`#sync-confirm [data-action="sync-confirm"]`);
  await page.waitFor(`!document.querySelector("#sync-error")?.hidden`);
  const conflictText = await page.evaluate(`document.querySelector("#sync-error").textContent`);
  check(conflictText.includes("Changed by someone else meanwhile") && conflictText.includes("hardware-watchdog"), `sync conflict error (${conflictText})`);
  check(fakeGithub.commits.length === 0, "sync conflict: no commit");
  await page.click(`#sync-confirm [data-action="sync-cancel"]`);
  await page.waitFor(`!document.querySelector("#sync-confirm")`);
  reset();

  console.log("branch with a slash");
  await open("#/g/A.1?open=hardware-watchdog");
  await ready(`document.querySelector("#source-badge.live") && document.querySelector("#drawer.open h2")`);
  const history = await page.evaluate(`[...document.querySelectorAll("#drawer a")].find((a) => a.textContent.includes("History"))?.getAttribute("href")`);
  check(history?.includes("/commits/feature-table/demo/feature-table/data/"), `History link keeps the slash in the branch (${history})`);
  await page.setField("#version-select", "__new", "change");
  await page.waitFor(`document.querySelector("#version-form")`);
  await page.setField(`#version-form [name="version"]`, "demo", "input");
  await page.click("#version-create");
  await page.waitFor(`!document.querySelector("#version-error").hidden`);
  const verr = await page.evaluate(`document.querySelector("#version-error").textContent`);
  check(verr.includes("same name as the branch"), `version named like the branch is refused (${verr})`);
  check(fakeGithub.commits.length === 0, "no tag created");
  await page.evaluate(`document.querySelector("#dialog").close()`);

  await page.evaluate(`localStorage.removeItem("featureTable.settings")`);
  noErrors("live");
}
