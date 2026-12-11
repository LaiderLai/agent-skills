import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SKILL = os.path.join(HERE, "..")
SCRIPTS = os.path.join(SKILL, "scripts")

def run(*args, cwd=None, env=None):
    return subprocess.run(
        [sys.executable, *args],
        check=False,
        cwd=cwd,
        capture_output=True,
        text=True,
        env=env,
    )


def git(cwd, *args):
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
    )



class ScaffoldTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.remote = os.path.join(self.tmp, "remote.git")
        self.repo = os.path.join(self.tmp, "repo")
        subprocess.run(
            ["git", "init", "-q", "--bare", "-b", "main", self.remote], check=True
        )
        subprocess.run(
            ["git", "clone", "-q", self.remote, self.repo],
            check=True,
            capture_output=True,
        )
        git(self.repo, "checkout", "-q", "-b", "main")
        git(self.repo, "commit", "-q", "--allow-empty", "-m", "init")
        git(self.repo, "push", "-q", "origin", "main")
        git(self.repo, "remote", "set-head", "origin", "main")

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def scaffold(self, *args):
        return run(os.path.join(SCRIPTS, "scaffold.py"), self.repo, *args)

    def test_refuses_default_branches(self):
        for branch in ("main", "master"):
            self.assertEqual(
                self.scaffold("--deploy-branch", branch).returncode, 1, branch
            )

    def test_install_and_reinstall(self):
        project = os.path.join(self.tmp, "project.yaml")
        with open(project, "w") as f:
            f.write("name: Demo\n")
        self.assertEqual(
            self.scaffold(
                "--deploy-branch", "feature-table/demo", "--project", project
            ).returncode,
            0,
        )
        with open(
            os.path.join(self.repo, ".github", "workflows", "feature-site.yml")
        ) as f:
            workflow = f.read()
        self.assertTrue(workflow.startswith("name: Feature Site"))
        self.assertNotIn("__DEPLOY_BRANCH__", workflow)
        self.assertIn("refs/heads/feature-table/demo", workflow)
        self.assertTrue(
            os.path.exists(
                os.path.join(self.repo, "feature-table", "tools", "project.yaml")
            )
        )
        self.assertEqual(
            self.scaffold("--deploy-branch", "feature-table/demo").returncode, 1
        )  # already installed


META = {
    "title": "Demo Feature table",
    "platforms": [{"id": "board-a", "name": "Board A"}],
    "sections": [{"id": "A", "name": "Hardware"}],
    "repository": {"name": "example-org/example-repo", "branch": "main",
                   "path": "feature-table/data", "tag_prefix": "feature-table/"},
}
SYSTEM = {
    "id": "A.1", "name": "System",
    "features": [{"id": "sys-one", "name": "System one", "status": {"board-a-ga": "done"}}],
}
INPUT = {
    "id": "A.10", "name": "Input device",
    "features": [{"id": "inp-one", "name": "Input one"}],
    "children": [{"id": "A.10.1", "name": "Touchpad",
                  "features": [{"id": "tp-one", "name": "Touchpad one"}]}],
}


class BuildTest(unittest.TestCase):
    def setUp(self):
        import yaml
        self.yaml = yaml
        self.tmp = tempfile.mkdtemp()
        self.repo = os.path.join(self.tmp, "repo")
        os.makedirs(self.repo)
        git(self.repo, "init", "-q", "-b", "main")
        git(self.repo, "commit", "-q", "--allow-empty", "-m", "init")
        r = run(os.path.join(SCRIPTS, "scaffold.py"), self.repo,
                "--deploy-branch", "feature-table/demo")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.data = os.path.join(self.repo, "feature-table", "data")
        os.makedirs(self.data, exist_ok=True)
        self.write("_meta.yaml", META)
        self.write("A.01-system.yaml", SYSTEM)
        self.write("A.10-input-device.yaml", INPUT)

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def write(self, name, doc):
        with open(os.path.join(self.data, name), "w") as f:
            self.yaml.safe_dump(doc, f, sort_keys=False)

    def build(self, *args):
        return subprocess.run(
            ["node", "feature-table/tools/build.mjs", *args],
            cwd=self.repo, capture_output=True, text=True)

    def format_all(self):
        self.assertEqual(self.build("format").returncode, 0)

    def test_check_passes(self):
        self.format_all()
        r = self.build("check")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("OK: 2 categories, 1 sub-categories, 3 features", r.stdout)

    def test_duplicate_feature_id_names_both_files(self):
        dup = dict(INPUT, features=[{"id": "sys-one", "name": "Dup"}])
        self.write("A.10-input-device.yaml", dup)
        r = self.build("check")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("A.01-system.yaml", r.stderr)
        self.assertIn("A.10-input-device.yaml", r.stderr)

    def test_columns_meta_rejected(self):
        self.write("_meta.yaml", dict(META, columns=[]))
        r = self.build("check")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn('"columns" is derived', r.stderr)

    def test_format_fixes_unformatted(self):
        r = self.build("check")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("not canonically formatted", r.stderr)
        self.assertIn("Run: node feature-table/tools/build.mjs format", r.stderr)
        self.format_all()
        self.assertEqual(self.build("check").returncode, 0)

    def test_build_writes_data_and_versions(self):
        self.format_all()
        out = os.path.join(self.tmp, "site")
        r = self.build("build", out)
        self.assertEqual(r.returncode, 0, r.stderr)
        with open(os.path.join(out, "data.json")) as f:
            data = json.load(f)
        self.assertEqual(len(data["files"]), 2)
        self.assertNotIn("components", data)
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "data")
        git(self.repo, "tag", "-a", "feature-table/v1", "-m", "first")
        r = self.build("build", out)
        self.assertEqual(r.returncode, 0, r.stderr)
        with open(os.path.join(out, "versions", "v1.json")) as f:
            v = json.load(f)
        self.assertEqual(len(v["files"]), 2)
        self.assertEqual(v["meta"]["title"], META["title"])


FAKE_GH = r'''#!/usr/bin/env python3
"""Stand-in for `gh`: answers `gh api <path>` from responses.json (a list per path, consumed in order)."""
import json, os, sys
state = os.path.join(os.path.dirname(os.path.abspath(__file__)), "responses.json")
if sys.argv[1:2] == ["auth"]:
    sys.exit(0)
path = sys.argv[-1]
data = json.load(open(state))
queue = data.get(path)
if not queue:
    sys.stderr.write("gh: Not Found (HTTP 404)\n")
    sys.exit(1)
answer = queue.pop(0) if len(queue) > 1 else queue[0]
json.dump(data, open(state, "w"))
if answer == 404:
    sys.stderr.write("gh: Not Found (HTTP 404)\n")
    sys.exit(1)
print(json.dumps(answer))
'''


class GithubStatusTest(unittest.TestCase):
    """github_status.py against a fake `gh`, so no network is needed."""

    REPO, BRANCH = "org/repo", "feature-table/demo"
    SHA = "abc1234def5678abc1234def5678abc1234def56"  # full sha of the pushed commit
    SHORT = SHA[:7]

    def run_status(self, responses, *extra):
        with tempfile.TemporaryDirectory() as tmp:
            gh = os.path.join(tmp, "gh")
            with open(gh, "w") as f:
                f.write(FAKE_GH)
            os.chmod(gh, 0o755)
            with open(os.path.join(tmp, "responses.json"), "w") as f:
                json.dump(responses, f)
            env = {**os.environ, "PATH": tmp + os.pathsep + os.environ["PATH"]}
            return run(
                os.path.join(SCRIPTS, "github_status.py"),
                self.REPO,
                self.BRANCH,
                *extra,
                env=env,
            )

    def base(self, deployed_ref):
        r = f"repos/{self.REPO}"
        return {
            f"{r}/pages": [
                {"build_type": "workflow", "html_url": "https://x.pages.github.io/"}
            ],
            f"{r}/environments/github-pages": [
                {"name": "github-pages", "deployment_branch_policy": None}
            ],
            f"{r}/environments/github-pages/deployment-branch-policies": [
                {"branch_policies": []}
            ],
            f"{r}/deployments?environment=github-pages&per_page=20": [
                [
                    {
                        "id": 7,
                        "ref": deployed_ref,
                        "sha": self.SHA,
                        "created_at": "2026-11-23T06:00:12Z",
                    }
                ]
            ],
            f"{r}/deployments/7/statuses": [[{"state": "success"}]],
        }

    def runs_path(self):
        return f"repos/{self.REPO}/actions/runs?branch={self.BRANCH}&per_page=20"

    def test_wildcard_rules_cover_the_branch_and_tags(self):
        responses = self.base(self.BRANCH)
        responses[f"repos/{self.REPO}/environments/github-pages/deployment-branch-policies"] = [
            {"branch_policies": [{"type": "branch", "name": "feature-table/*"}, {"type": "tag", "name": "feature-table/*"}]}
        ]
        out = self.run_status(responses)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertNotIn("add branch rule", out.stdout)
        self.assertNotIn("add tag rule", out.stdout)

    def test_unrelated_wildcard_rule_does_not_cover_the_branch(self):
        responses = self.base(self.BRANCH)
        responses[f"repos/{self.REPO}/environments/github-pages/deployment-branch-policies"] = [
            {"branch_policies": [{"type": "branch", "name": "release/*"}, {"type": "tag", "name": "feature-table/*"}]}
        ]
        out = self.run_status(responses)
        self.assertIn(f"add branch rule {self.BRANCH}", out.stdout)
        self.assertNotIn("add tag rule", out.stdout)

    def test_waits_for_the_push_run_before_reporting(self):
        responses = self.base(self.BRANCH)
        run_obj = {
            "id": 42,
            "name": "Feature Site",
            "html_url": "https://github.com/run/42",
            "head_sha": self.SHA,
        }
        older = {
            "id": 41,
            "name": "Feature Site",
            "status": "completed",
            "conclusion": "failure",
            "head_sha": "f" * 40,
        }
        responses[self.runs_path()] = [
            {"workflow_runs": [older]},
            {
                "workflow_runs": [
                    {**run_obj, "status": "in_progress", "conclusion": None}
                ]
            },
            {
                "workflow_runs": [
                    {**run_obj, "status": "completed", "conclusion": "success"}
                ]
            },
        ]
        # a short sha must work too (GitHub's head_sha filter needs the full one)
        out = self.run_status(
            responses, "--wait-for", self.SHORT, "--interval", "0", "--timeout", "5"
        )
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("workflow run: Feature Site success", out.stdout)
        self.assertIn(f"live site: deployed from {self.BRANCH}", out.stdout)
        self.assertNotIn(
            "3 run the first deployment", out.stdout
        )  # already deployed by the push run

    def test_reports_the_failed_job(self):
        responses = self.base("other-branch")
        responses[self.runs_path()] = [
            {
                "workflow_runs": [
                    {
                        "id": 43,
                        "name": "Feature Site",
                        "status": "completed",
                        "conclusion": "failure",
                        "html_url": "https://github.com/run/43",
                        "head_sha": self.SHA,
                    }
                ]
            }
        ]
        responses[f"repos/{self.REPO}/actions/runs/43/jobs"] = [
            {
                "jobs": [
                    {"name": "Validate and build", "conclusion": "success"},
                    {"name": "Deploy to GitHub Pages", "conclusion": "failure"},
                ]
            }
        ]
        out = self.run_status(
            responses, "--wait-for", self.SHA, "--interval", "0", "--timeout", "5"
        )
        self.assertIn("workflow run: Feature Site failure", out.stdout)
        self.assertIn("failed job: Deploy to GitHub Pages", out.stdout)
        self.assertIn("3 run the first deployment", out.stdout)

    def test_gives_up_when_no_run_appears(self):
        responses = self.base(self.BRANCH)
        responses[self.runs_path()] = [{"workflow_runs": []}]
        out = self.run_status(
            responses, "--wait-for", self.SHA, "--interval", "0", "--timeout", "0"
        )
        self.assertIn("no finished workflow run for abc1234", out.stdout)


class ProjectTest(unittest.TestCase):
    SITE = "https://example.atlassian.net"

    def make(self, *args):
        return run(os.path.join(SCRIPTS, "make_project.py"), *args)

    def base(self, *extra):
        return self.make(
            "--name", "falcon", "--platform", "Board A",
            "--repo", "example-org/example-repo", "--branch", "feature-table/falcon",
            *extra,
        )

    def test_parse_jira_url(self):
        sys.path.insert(0, SCRIPTS)
        import make_project
        want = (self.SITE + "/browse/", ["PROJ"])
        for path in (
            "/browse/PROJ", "/browse/PROJ-12", "/browse/PROJ/",
            "/jira/software/projects/PROJ/boards/1",
            "/jira/software/c/projects/PROJ/issues?selectedIssue=PROJ-1",
        ):
            self.assertEqual(make_project.parse_jira_url(self.SITE + path), want, path)
        self.assertEqual(make_project.parse_jira_url(self.SITE), (self.SITE + "/browse/", []))
        dc = "https://jira.example.com/jira"
        for path in ("/browse/PROJ", "/projects/PROJ/issues", "/browse/PROJ-3"):
            self.assertEqual(make_project.parse_jira_url(dc + path), (dc + "/browse/", ["PROJ"]), path)

    def test_jira_url_needs_scheme(self):
        r = self.base("--jira-url", "example.atlassian.net/browse/PROJ")
        self.assertEqual(r.returncode, 2)
        self.assertIn("Jira URL must start with https://: example.atlassian.net/browse/PROJ", r.stderr)

    def test_jira_url_placeholder_host_fails(self):
        for url in ("https://<site>.example.com/browse/PROJ", "https://exa mple.example.com/browse/PROJ", "https:///browse/PROJ"):
            r = self.base("--jira-url", url)
            self.assertEqual(r.returncode, 2, url)
            self.assertIn("Jira URL has an invalid host", r.stderr, url)
        self.assertEqual(self.base("--jira-url", "https://jira.example.com:8443/jira/browse/PROJ").returncode, 0)

    def test_bad_jira_key(self):
        for bad in ("1AB", "A", "PR-J", ""):
            r = self.base("--jira-url", self.SITE, "--jira-key", bad)
            self.assertEqual(r.returncode, 2, bad)
            self.assertIn('invalid Jira key "%s"' % bad.upper(), r.stderr)

    def test_no_key_fails_then_key_fixes(self):
        r = self.base("--jira-url", self.SITE)
        self.assertEqual(r.returncode, 2)
        self.assertIn("no Jira project key in " + self.SITE + "; pass --jira-key", r.stderr)
        r = self.base("--jira-url", self.SITE, "--jira-key", "proj")
        self.assertEqual(r.returncode, 0, r.stderr)
        import yaml
        d = yaml.safe_load(r.stdout)
        self.assertEqual(d["jira_url"], self.SITE + "/browse/")
        self.assertEqual(d["jira_projects"], ["PROJ"])
        self.assertEqual(d["title"], "FALCON Feature table")
        self.assertEqual(d["repository"], {"name": "example-org/example-repo", "branch": "feature-table/falcon"})
        self.assertEqual(d["platforms"], [{"id": "board-a", "name": "Board A"}])

    def test_no_jira(self):
        import yaml
        d = yaml.safe_load(self.base().stdout)
        self.assertNotIn("jira_url", d)
        self.assertNotIn("jira_projects", d)

    def test_lists_are_indented(self):
        # yamllint's default `indentation` rule wants list items indented under their key.
        out = self.base("--platform", "Board B", "--jira-url", self.SITE + "/browse/PROJ").stdout
        self.assertIn("jira_projects:\n  - PROJ\n", out)
        self.assertIn("platforms:\n  - id: board-a\n    name: Board A\n  - id: board-b\n", out)

    def test_key_without_url(self):
        self.assertEqual(self.base("--jira-key", "PROJ").returncode, 2)

    def test_slug_clash_and_empty(self):
        r = self.make("--name", "x", "--platform", "Board A", "--platform", "board-a",
                      "--repo", "o/r", "--branch", "b")
        self.assertEqual(r.returncode, 2)
        self.assertIn('platforms "Board A" and "board-a" both become "board-a"', r.stderr)
        r = self.make("--name", "x", "--platform", "\u89f8\u63a7\u677f", "--repo", "o/r", "--branch", "b")
        self.assertEqual(r.returncode, 2)
        self.assertIn("\u89f8\u63a7\u677f", r.stderr)

    def test_protected_branch(self):
        for b in ("main", "master"):
            r = self.make("--name", "x", "--platform", "A", "--repo", "o/r", "--branch", b)
            self.assertEqual(r.returncode, 2)


FIXTURES = os.path.join(HERE, "fixtures")
CATALOG = os.path.join(FIXTURES, "catalog.yaml")
PROJECT = os.path.join(FIXTURES, "project.yaml")


class ImportTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)

    def convert(self, mutate=None, out=None):
        import yaml

        with open(CATALOG, encoding="utf-8") as f:
            cat = yaml.safe_load(f)
        if mutate:
            mutate(cat)
        path = os.path.join(self.tmp, "cat.yaml")
        with open(path, "w", encoding="utf-8") as f:
            yaml.safe_dump(cat, f, sort_keys=False)
        return run(
            os.path.join(SCRIPTS, "convert_features.py"),
            "--features", path, "--project", PROJECT,
            "--out", out or os.path.join(self.tmp, "out"),
        )

    def cats(self, cat):
        return cat[0]["children"]

    def assertFails(self, mutate, needle):
        res = self.convert(mutate)
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        self.assertIn(needle, res.stderr)

    def test_ok_summary(self):
        res = self.convert()
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("sections 2, categories 6, sub-categories 3, features 10", res.stdout)
        self.assertIn("checkbox: 2 with manifest id, 8 not supported", res.stdout)
        self.assertIn("verified: 10/10 features present once", res.stdout)

    def test_check_passes_without_format(self):
        work = os.path.join(self.tmp, "repo")
        os.makedirs(work)
        subprocess.run(["git", "init", "-q", work], check=True)
        res = run(os.path.join(SCRIPTS, "scaffold.py"), work, "--deploy-branch", "feature-table-x", "--project", PROJECT)
        self.assertEqual(res.returncode, 0, res.stderr)
        res = self.convert(out=os.path.join(work, "feature-table", "data"))
        self.assertEqual(res.returncode, 0, res.stderr)
        chk = subprocess.run(
            ["node", os.path.join(work, "feature-table", "tools", "build.mjs"), "check"],
            cwd=work, capture_output=True, text=True,
        )
        self.assertEqual(chk.returncode, 0, chk.stdout + chk.stderr)

    def test_duplicate_feature_id(self):
        def m(c):
            self.cats(c)[0]["features"][1]["id"] = "boot-to-shell"
        self.assertFails(m, "boot-to-shell")

    def test_duplicate_group_id(self):
        def m(c):
            self.cats(c)[4]["code"] = "A.10.0"
        self.assertFails(m, "A.10")

    def test_nesting_too_deep(self):
        def m(c):
            self.cats(c)[2]["children"][0]["children"] = [{"title": "T", "id": "too-deep", "code": "A.10.2.1"}]
        self.assertFails(m, "special-keys")

    def test_missing_keys(self):
        for key in ("title", "id", "code"):
            def m(c, key=key):
                del self.cats(c)[0][key]
            res = self.convert(m)
            self.assertEqual(res.returncode, 1)
            self.assertIn(key, res.stderr)
        def f(c):
            del self.cats(c)[0]["features"][0]["title"]
        self.assertFails(f, "boot-to-shell")

    def test_same_display_code(self):
        def m(c):
            self.cats(c)[4]["code"] = "A.1"
        self.assertFails(m, "A.1")

    def test_bad_feature_id(self):
        def m(c):
            self.cats(c)[0]["features"][0]["id"] = "Bad_Id"
        self.assertFails(m, "Bad_Id")

    def test_subcategory_code_prefix(self):
        def m(c):
            self.cats(c)[2]["children"][0]["code"] = "A.11.2"
        self.assertFails(m, "special-keys")

    def test_category_code_prefix(self):
        def m(c):
            self.cats(c)[0]["code"] = "B.1.0"
        self.assertFails(m, "system")

    def test_tricky_strings_stay_canonical(self):
        def m(c):
            f = self.cats(c)[0]["features"][0]
            f["title"] = "Yes: it's # tricky"
            f["description"] = "line one\n\nline two with \"quotes\""
            self.cats(c)[1]["features"][0]["title"] = "123"
        work = os.path.join(self.tmp, "repo")
        os.makedirs(work)
        subprocess.run(["git", "init", "-q", work], check=True)
        run(os.path.join(SCRIPTS, "scaffold.py"), work, "--deploy-branch", "feature-table-x", "--project", PROJECT)
        self.convert(m, out=os.path.join(work, "feature-table", "data"))
        chk = subprocess.run(
            ["node", os.path.join(work, "feature-table", "tools", "build.mjs"), "check"],
            cwd=work, capture_output=True, text=True,
        )
        self.assertEqual(chk.returncode, 0, chk.stdout + chk.stderr)


class SourceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        sys.path.insert(0, SCRIPTS)
        import catalog_source

        self.src = catalog_source.source_info

    def test_git_commit_and_dirty(self):
        repo = os.path.join(self.tmp, "r")
        os.makedirs(repo)
        git(repo, "init", "-q")
        path = os.path.join(repo, "f.yaml")
        with open(path, "w") as f:
            f.write("- a\n")
        git(repo, "add", ".")
        git(repo, "commit", "-q", "-m", "x")
        info = self.src(path)
        self.assertEqual(len(info["commit"]), 40)
        self.assertNotIn("dirty", info)
        self.assertNotIn("sha256", info)
        with open(path, "a") as f:
            f.write("- b\n")
        self.assertIs(self.src(path)["dirty"], True)

    def test_outside_git(self):
        path = os.path.join(self.tmp, "f.yaml")
        with open(path, "w") as f:
            f.write("- a\n")
        info = self.src(path)
        self.assertEqual(len(info["sha256"]), 64)
        self.assertNotIn("commit", info)

    def test_behind_upstream(self):
        remote = os.path.join(self.tmp, "remote.git")
        a, b = os.path.join(self.tmp, "a"), os.path.join(self.tmp, "b")
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", remote], check=True)
        subprocess.run(["git", "clone", "-q", remote, a], check=True, capture_output=True)
        with open(os.path.join(a, "f.yaml"), "w") as f:
            f.write("- a\n")
        git(a, "add", ".")
        git(a, "commit", "-q", "-m", "one")
        git(a, "push", "-q", "origin", "HEAD:main")
        subprocess.run(["git", "clone", "-q", remote, b], check=True, capture_output=True)
        with open(os.path.join(a, "f.yaml"), "a") as f:
            f.write("- b\n")
        git(a, "commit", "-q", "-am", "two")
        git(a, "push", "-q", "origin", "HEAD:main")
        self.assertNotIn("behind", self.src(os.path.join(b, "f.yaml")))
        self.assertEqual(self.src(os.path.join(b, "f.yaml"), fetch=True)["behind"], 1)


class GoldenTest(unittest.TestCase):
    def test_matches_golden(self):
        res = run(
            os.path.join(HERE, "golden_tool.py"),
            "--features", CATALOG, "--project", PROJECT,
            "--golden", os.path.join(HERE, "golden"),
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)


@unittest.skipUnless(shutil.which("node"), "node not installed")
@unittest.skipUnless(shutil.which("google-chrome"), "google-chrome not installed")
class BrowserTest(unittest.TestCase):
    """Drives the built site in headless Chrome against a fake GitHub and compares DOM snapshots."""

    def test_dom(self):
        res = subprocess.run(
            ["node", os.path.join(HERE, "browser", "run.mjs"), "feature"],
            check=False,
            capture_output=True,
            text=True,
            timeout=300,
        )
        self.assertEqual(res.returncode, 0, res.stdout[-3000:] + res.stderr[-2000:])
