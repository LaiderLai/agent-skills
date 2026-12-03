// Feature-table scenarios: every state ends in a DOM snapshot compared with tests/golden/dom.
import { check, sleep } from "./cdp.mjs";
import { snapshot } from "./snapshot.mjs";

export async function run({ page, baseUrl, goldenDir, update }) {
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
  await open("#/g/A.10?open=A.10.1");
  await ready(`document.querySelector("#drawer.open h2")`);
  noErrors("drawer");

  console.log("live mode (signed in, fake GitHub)");
  await page.evaluate(`localStorage.setItem("featureTable.settings", JSON.stringify({ token: "test" }))`);
  await open("#/g/A.10");
  await ready(`document.querySelector("#source-badge.live") && document.querySelector('[data-group="A.10.1"] tr[data-open="caps-lock"]')`);
  const liveBlocks = await page.evaluate(`[...document.querySelectorAll("#content [data-group]")].map((b) => b.dataset.group)`);
  check(JSON.stringify(liveBlocks) === JSON.stringify(["A.10", "A.10.1", "A.10.2"]), `live data: A.10 blocks (${liveBlocks})`);
  await page.evaluate(`localStorage.removeItem("featureTable.settings")`);
  noErrors("live");
}
