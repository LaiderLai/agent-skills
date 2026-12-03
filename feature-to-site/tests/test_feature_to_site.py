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
                "--deploy-branch", "feature-table-demo", "--project", project
            ).returncode,
            0,
        )
        with open(
            os.path.join(self.repo, ".github", "workflows", "feature-site.yml")
        ) as f:
            workflow = f.read()
        self.assertTrue(workflow.startswith("name: Feature Site"))
        self.assertNotIn("__DEPLOY_BRANCH__", workflow)
        self.assertIn("refs/heads/feature-table-demo", workflow)
        self.assertTrue(
            os.path.exists(
                os.path.join(self.repo, "feature-table", "tools", "project.yaml")
            )
        )
        self.assertEqual(
            self.scaffold("--deploy-branch", "feature-table-demo").returncode, 1
        )  # already installed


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

    REPO, BRANCH = "org/repo", "feature-table-demo"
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
