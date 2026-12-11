#!/usr/bin/env python3
"""Generate or compare golden files for a features.yaml + project.yaml.

    python3 golden_tool.py --features X --project Y --golden DIR [--update]
    python3 golden_tool.py --features X --project Y --site-out DIR [--set ID.KEY=VALUE ...]
        # build only, print dist path; --set edits a feature before format/build,
        # e.g. boot-to-shell.status.board-a-ea=done, touchpad.scope=out-of-scope

Golden layout: raw/*.yaml (importer output), formatted/*.yaml (after build.mjs format),
data.json, verify.txt. dom/ (browser snapshots) is ignored. Volatile values
(the whole source block) are replaced by placeholders.
Exit 0 when identical, 1 with a unified diff otherwise.
"""

import argparse
import difflib
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent
SCRIPTS = SKILL / "scripts"
VOLATILE = {
    "path": "<path>",
    "repo": "<repo>",
    "commit": "<commit>",
    "imported": "<imported>",
}


def sh(*args, cwd=None, ok=(0,)):
    res = subprocess.run(list(args), check=False, cwd=cwd, capture_output=True, text=True)
    if res.returncode not in ok:
        sys.exit(f"command failed: {args}\n{res.stdout}\n{res.stderr}")
    return res


def normalise_meta(text):
    """Replace the `source:` block of _meta.yaml with fixed placeholders."""
    fixed = "".join(f"  {k}: {v}\n" for k, v in VOLATILE.items())
    return re.sub(r"(?m)^source:\n(?:[ ]+.*\n)+", "source:\n" + fixed, text)


def normalise_source(data):
    meta = data.get("meta") if isinstance(data, dict) else None
    if isinstance(meta, dict) and isinstance(meta.get("source"), dict):
        meta["source"] = dict(VOLATILE)
    return data


def apply_sets(data_dir, sets):
    """Apply `<featureId>.<dot.path>=<value>` edits to the imported group files."""
    import yaml

    for spec in sets:
        target, sep, value = spec.partition("=")
        fid, _, path = target.partition(".")
        if not sep or not fid or not path:
            sys.exit(f"--set {spec!r}: expected <featureId>.<key>=<value>")
        for f in sorted(Path(data_dir).glob("*.yaml")):
            if f.name.startswith("_"):
                continue
            doc = yaml.safe_load(f.read_text(encoding="utf-8"))
            groups = [doc, *(doc.get("children") or [])]
            hit = next((x for g in groups for x in g.get("features") or [] if x.get("id") == fid), None)
            if hit is None:
                continue
            keys = path.split(".")
            node = hit
            for k in keys[:-1]:
                node = node.setdefault(k, {})
            node[keys[-1]] = value
            f.write_text(yaml.safe_dump(doc, sort_keys=False, allow_unicode=True), encoding="utf-8")
            break
        else:
            sys.exit(f"--set {spec!r}: feature {fid!r} not found")


def build_site(features, project, workdir, raw_copy=None, sets=()):
    """Scaffold a fresh repo in workdir, import, check, format and build; return dist and verify text."""
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    sh("git", "init", "-q", str(workdir))
    sh(
        sys.executable, str(SCRIPTS / "scaffold.py"), str(workdir),
        "--deploy-branch", "feature-table-golden", "--project", str(project),
    )
    data = workdir / "feature-table" / "data"
    res = sh(
        sys.executable, str(SCRIPTS / "convert_features.py"),
        "--features", str(features), "--project", str(project), "--out", str(data),
        ok=(0, 1),
    )
    verify = re.sub(r"^catalog: .*$", "catalog: <catalog>", res.stdout, flags=re.M)
    (workdir / "verify.txt").write_text(verify, encoding="utf-8")
    if res.returncode:
        sys.exit(res.stderr)
    build = workdir / "feature-table" / "tools" / "build.mjs"
    sh("node", str(build), "check", cwd=workdir)
    if raw_copy:
        shutil.copytree(data, raw_copy)
    apply_sets(data, sets)
    sh("node", str(build), "format", cwd=workdir)
    dist = workdir / "dist"
    sh("node", str(build), "build", str(dist), cwd=workdir)
    return dist


def generate(features, project, out):
    out = Path(out)
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp) / "repo"
        dist = build_site(features, project, work, raw_copy=out / "raw")
        shutil.copytree(work / "feature-table" / "data", out / "formatted")
        for sub in ("raw", "formatted"):
            meta = out / sub / "_meta.yaml"
            meta.write_text(normalise_meta(meta.read_text(encoding="utf-8")), encoding="utf-8")
        data = json.loads((dist / "data.json").read_text(encoding="utf-8"))
        data.pop("generated", None)
        normalise_source(data)
        (out / "data.json").write_text(
            json.dumps(data, indent=1, ensure_ascii=False, sort_keys=False) + "\n",
            encoding="utf-8",
        )
        shutil.copy2(work / "verify.txt", out / "verify.txt")


def files(root):
    root = Path(root)
    return {
        str(p.relative_to(root)): p.read_text(encoding="utf-8")
        for p in sorted(root.rglob("*"))
        if p.is_file() and p.relative_to(root).parts[0] != "dom"
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--features", required=True)
    ap.add_argument("--project", required=True)
    ap.add_argument("--golden")
    ap.add_argument("--update", action="store_true")
    ap.add_argument("--site-out", help="build only; print the dist path")
    ap.add_argument("--set", action="append", default=[], help="with --site-out: <featureId>.<key>=<value>")
    args = ap.parse_args()
    if args.site_out:
        print(build_site(args.features, args.project, args.site_out, sets=args.set))
        return 0
    if not args.golden:
        ap.error("--golden is required")
    golden = Path(args.golden)
    if args.update:
        keep = Path(tempfile.mkdtemp()) / "dom"
        if (golden / "dom").exists():
            shutil.move(golden / "dom", keep)
        shutil.rmtree(golden, ignore_errors=True)
        golden.parent.mkdir(parents=True, exist_ok=True)
        generate(args.features, args.project, golden)
        if keep.exists():
            shutil.move(keep, golden / "dom")
        shutil.rmtree(keep.parent, ignore_errors=True)
        print(f"updated {golden}")
        return 0
    with tempfile.TemporaryDirectory() as tmp:
        generate(args.features, args.project, Path(tmp) / "out")
        new = files(Path(tmp) / "out")
    old = files(golden) if golden.exists() else {}
    bad = False
    for name in sorted(set(old) | set(new)):
        if old.get(name) != new.get(name):
            bad = True
            sys.stdout.writelines(
                difflib.unified_diff(
                    (old.get(name) or "").splitlines(True),
                    (new.get(name) or "").splitlines(True),
                    f"golden/{name}",
                    f"generated/{name}",
                )
            )
            print()
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
