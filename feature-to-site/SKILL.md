---
name: feature-to-site
description: Use when someone has a features.yaml feature catalog or feature taxonomy (sections, categories, sub-categories, features with ids and optional Checkbox manifest ids) and wants a per-project feature scope and status table — In scope / Out-of-scope and EA / FC / GA status per platform, with notes — as a browsable, editable GitHub Pages dashboard or a standalone HTML report for customers, or asks to deploy such a feature table site to a repo or branch, even if they only say "turn our features.yaml into a project page" or "track which catalog features project X supports on each board".
---

# Feature to Site

## Overview

`assets/` holds a finished, tested site for one project's feature table: static web UI
(hierarchical sidebar, overview donuts per platform × phase, filters, drawer, in-browser
editing, add feature, batch status / scope changes and "Sync from EA/FC" on the overview
(copy the previous phase's statuses onto FC/GA) that commit through the GitHub API,
version tags, HTML/CSV export), the `build.mjs` validator/builder and a GitHub Pages
workflow. `scripts/` imports the catalog and installs the site. Each editor signs in
with their own fine-grained GitHub token (only this repo, Contents: Read and write),
which is stored in that browser's localStorage on that machine.
Your job is the part that differs per project: **collect the project inputs, import the
catalog losslessly, push to a dedicated branch, and hand over the GitHub settings
steps.** Do not write your own UI, converter or workflow, and do not copy
`features.yaml` into the target repo — the bundled importer writes the only data
files, with every feature In scope and the catalog source recorded.

Rules of the model, to explain when asked:
- The catalog is **imported once** and never re-synced. Structural changes (new
  sections, categories or sub-categories, renames) belong upstream in `features.yaml`;
  the project site only **adds features** (marked custom).
- **Nothing is deletable.** A feature the project will not do is set **Out-of-scope**.
- Statuses per platform × phase (EA, FC, GA): No (not done yet), In progress, DONE,
  or not set. Scope defaults to In scope.

Needs `python3` with PyYAML, `node` ≥ 18, `git`, and push access to the target repo
(applying the GitHub settings afterwards needs repo **admin**). An authenticated `gh`
is optional: it lets step 9 tailor the GitHub steps (read-only). The skill makes no
Jira/Atlassian calls. Paths below are relative to this skill's directory; `$REPO` is
the target repo, `$B` the deploy branch, `$WORK` a scratch directory
(`WORK=$(mktemp -d)`; note the path, shell variables may not survive between commands).

## Steps

1. **Collect inputs** (ask in as few questions as possible):
   - **features.yaml path.** Then check it first:
     `python3 scripts/catalog_source.py <features.yaml> --fetch` (read-only
     `git fetch`). It always prints `path` and `commit` (outside git: `path` and
     `sha256`), and only the keys that apply: `repo` when the clone has an origin,
     `dirty: true` when the file has uncommitted changes, `behind` when the branch
     has a resolvable upstream (it is computed only with `--fetch`; absent after
     `--fetch` = freshness unknown (no upstream) — say so). If `behind` > 0, tell
     the user the clone is N commits behind and **ask before pulling — never
     pull yourself**. If `dirty: true`, report that the file has uncommitted changes
     (they are imported as-is and recorded).
   - **Target repo** (`$REPO`), a local clone of a GitHub repo. If the user only has a
     GitHub URL, ask whether you may clone it and where.
   - **Project name.** The page title is always `<PROJECT NAME> Feature table`, upper
     case whatever the user typed.
   - **Jira URL** — ask "paste your project's Jira URL" (e.g.
     `https://example.atlassian.net/browse/PROJ` or a board URL
     `…/jira/software/projects/PROJ/boards/1`), not "Jira key". `make_project.py`
     derives the site and key from it. Ask for the key only if it reports none was
     found; ask about other keys only if the user mentions more. No Jira → leave it out.
   - **Platforms**: the user lists 1..n names (e.g. `Board A`, `Board B`); never
     assume a count. Each gets an id (slug) and the fixed phases EA, FC, GA.
   - **Deploy branch** (`$B`), optional. Never `main`, `master` or the repo's default
     branch. If none is given — or one of those is asked for — use
     `feature-table/<project-slug>` (lowercase, hyphens) and say why. Versions are
     tags `feature-table/<version>`, so a version can never be named
     `<project-slug>` (the site refuses it). Merging `$B` into the default branch is
     the user's job: never merge it and never open a PR.
   - **GitHub repository** is derived, not asked: parse `owner/name` from
     `git -C $REPO remote get-url origin`. Only if origin is not on GitHub, ask for it
     (the `owner/name` part of the repo's GitHub URL, which the web editor needs).
   If you cannot ask, pick sensible values and list them as decisions in the report.
2. **Write the project file**:
   `python3 scripts/make_project.py --name <name> --platform "Board A" --platform "Board B" --repo <owner/name> --branch $B [--jira-url <url>] [--jira-key KEY ...] > $WORK/project.yaml`
   (`--platform` and `--jira-key` repeat). It fails with a clear message when two
   platform names give the same id, when the URL holds no key (then ask for it and
   pass `--jira-key`), or for `main`/`master`. Never hand-write `project.yaml`.
3. **Confirm with the user** before importing — a short table: title, platforms
   (name → id), Jira site and key(s), catalog source (the keys `catalog_source.py`
   printed) and the catalog counts. Skip only if the user said not to ask; then
   list these as decisions in the report.
4. **Branch**: `$REPO` must be clean. Always start from the remote's **latest**
   default-branch commit, never from a possibly stale local copy:
   `git -C $REPO fetch origin`, then find the default branch: try
   `git -C $REPO symbolic-ref --short refs/remotes/origin/HEAD`; if that fails (it
   often does in fresh clones), run `git -C $REPO remote show origin` and read
   "HEAD branch". If neither gives it, ask the user — never guess it from the
   branch list.
   - If `$B` does not exist locally or on `origin`:
     `git -C $REPO checkout -b $B origin/<default>` (or `git switch -c`).
   - If `$B` already exists — locally or as `origin/$B` (e.g. an earlier install,
     or edits committed from the web) — **stop and ask the user** what to do (for
     example: pick a new branch name created from the latest default, or let them
     handle the existing branch). Never reuse, reset, rebase or force-push it on
     your own.
5. **Install**: `python3 scripts/scaffold.py $REPO --deploy-branch $B --project $WORK/project.yaml`
   It refuses `main`, `master` and the default branch; if it warns that the default
   branch could not be determined, confirm with the user that `$B` is not it.
   If it reports **already installed**, stop and ask the user which they want — never
   pick for them:
   - **Update the site code only**: re-run with `--force` (keeps `data/`) and skip step 6.
   - **Re-import the catalog**: replaces all of `data/`, losing every edit made on the
     web since the import (scopes, statuses, notes, custom features). Suggest creating
     a version first so the old data stays viewable, then re-run with `--force` and
     continue with step 6.
6. **Import**: `python3 scripts/convert_features.py --features <features.yaml> --project $WORK/project.yaml --out $REPO/feature-table/data`
   It must exit 0. Report its verification block (catalog source; sections,
   categories, sub-categories, features; Checkbox with / without manifest id;
   `verified: N/N`). An `error:` (duplicate id, 4th nesting level, missing key, code
   not under its parent) or `MISMATCH` is a catalog problem: report the offending ids
   and have it fixed upstream — never edit the catalog copy or the generated YAML to
   make it pass.
7. **Validate**: in `$REPO`, `node feature-table/tools/build.mjs format`, then
   `node feature-table/tools/build.mjs check` (prints `OK: <n> categories, <n>
   sub-categories, <n> features`, matching step 6) and
   `node feature-table/tools/build.mjs build $WORK/preview`. Run the repo's own
   linters on the new files only when the repo has a config for them (e.g. a
   `.yamllint` file). Report findings on bundled or generated files to the user
   instead of hand-editing them; never "fix" generated YAML by hand.
8. **Commit and push** one commit to `$B` only (`git push -u origin $B`). Never
   force-push, and never push to `main`, `master` or the default branch. If the push
   is rejected for permissions, tell the user rather than retrying another way.
   Stop there: do not merge `$B` into the default branch and do not open a PR —
   the user does that.
9. **Check GitHub, read-only.** If `origin` (parsed in step 1) is not on
   github.com, skip this step entirely, say so in the report and list **all**
   GitHub steps. Otherwise run:
   `python3 scripts/github_status.py <owner/name> $B --wait-for $(git -C $REPO rev-parse HEAD)`.
   It waits for the workflow run your push started, reports its result, then reads
   Pages / deploy rules / which branch the live site comes from and lists the manual
   steps still needed. A repo has **one** Pages site: if it warns that the live site
   comes from another branch (e.g. another table in the same repo), put that warning
   at the top of the report, because deploying `$B` replaces that site.
   `--wait-for` waits up to `--timeout` seconds (default 600). If `gh` is missing or
   not authenticated, the script says it cannot check: report that and hand over
   **all** GitHub steps.
10. **Report** using the template below, with only the still-needed steps from
    [references/github-setup.md](references/github-setup.md) filled in (all steps if
    the check could not run). **Do not change repository settings yourself** (no
    write `gh api` calls for Pages or environments) — the user applies them.

Data layout and validation rules: [references/data-format.md](references/data-format.md).

## Pitfalls

| Trap | Do instead |
|------|-----------|
| Writing your own page, converter or workflow | Use the bundled scripts and `assets/` only |
| Pushing to `main` / the default branch | Dedicated `feature-table/<project-slug>` branch, one commit |
| Branching from a stale local default branch | `git fetch origin`, branch from `origin/<default>` |
| `$B` already exists (locally or on origin) | Stop and ask; never reuse, reset, rebase or force-push it |
| Merging `$B` or opening a PR | Don't — the user merges into the default branch |
| Importing a stale catalog | `catalog_source.py --fetch` first; behind → ask before pulling, never pull |
| Copying `features.yaml` into the repo | Only `convert_features.py` output goes in; the source is recorded in `_meta.yaml` |
| User wants a new category / sub-category | It belongs upstream in `features.yaml`; the site only adds features |
| User wants to delete a feature | Not possible; set it Out-of-scope |
| User wants to pull later catalog changes in | No re-sync; only a full re-import (loses web edits; version first) |
| Asking for a "Jira key" | Ask for the Jira URL; ask for the key only if none is found |
| Assuming two platforms | Ask for the list; two names with the same id fail — rename one |
| Importer error or MISMATCH | Report the ids; fix upstream; never hand-edit the YAML |
| Setting Pages source or environments yourself | Report the steps from `github_status.py` |

## Report template

```
## <PROJECT> Feature table pushed to <owner/repo>@<branch>
- Commit <sha> pushed to origin/<branch>, based on origin/<default> @ <sha7>
  (default branch untouched; merging <branch> into it is up to you)
- Catalog: <features.yaml path as given> @ <commit>[ (<repo>)][, uncommitted changes];
  <up to date | N commits behind upstream | freshness unknown (no upstream)>
  (omit parts whose key catalog_source.py did not print; outside git: sha256:<hash>)
- <S> sections, <C> categories, <SC> sub-categories, <F> features (verified F/F);
  Checkbox: <n> with manifest id, <m> not supported; all In scope, no statuses yet
- Platforms: <Board A (board-a)>, ... × EA / FC / GA
- Jira: <site> key(s) <KEY, ...> (or: none)
- Preview built and `build.mjs check` OK

### Decisions to confirm
- <values you picked: branch name, platform ids, Jira key, catalog not pulled ...>
- <linter findings on bundled / generated files, if any (not hand-edited)>

### What you need to do on GitHub
<warning from github_status.py, if any>
<only the steps still needed, from references/github-setup.md, with OWNER/REPO/BRANCH filled in>
```

The site is not live until the user finishes those steps; say so rather than claiming
it is deployed.
