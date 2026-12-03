#!/usr/bin/env python3
"""Describe where a features.yaml comes from.

    python3 catalog_source.py <features.yaml> [--fetch]

Prints path, repo, commit, dirty (uncommitted changes) and, with --fetch,
how many commits HEAD is behind its upstream. Outside git, a sha256 is given.
"""
import argparse
import hashlib
import subprocess
import sys
from pathlib import Path

import yaml


def _git(cwd, *args):
    res = subprocess.run(
        ["git", "-C", str(cwd), *args], check=False, capture_output=True, text=True
    )
    return res.stdout.strip() if res.returncode == 0 else None


def source_info(path, fetch=False):
    path = Path(path).resolve()
    top = _git(path.parent, "rev-parse", "--show-toplevel")
    if top is None:
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        return {"path": str(path), "sha256": digest}
    info = {"path": str(path.relative_to(Path(top).resolve()))}
    repo = _git(top, "remote", "get-url", "origin")
    if repo:
        info["repo"] = repo
    commit = _git(top, "rev-parse", "HEAD")
    if commit:
        info["commit"] = commit
    if _git(top, "status", "--porcelain", "--", str(path)):
        info["dirty"] = True
    if fetch:
        subprocess.run(
            ["git", "-C", top, "fetch", "--quiet"], check=False, capture_output=True
        )
        behind = _git(top, "rev-list", "--count", "HEAD..@{u}")
        if behind is not None:
            info["behind"] = int(behind)
    return info


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("features")
    ap.add_argument("--fetch", action="store_true")
    a = ap.parse_args()
    yaml.safe_dump(
        source_info(a.features, fetch=a.fetch), sys.stdout, sort_keys=False
    )


if __name__ == "__main__":
    main()
