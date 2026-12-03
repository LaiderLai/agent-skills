#!/usr/bin/env python3
"""Import a features.yaml catalog into feature-table/data/.

    python3 convert_features.py --features F --project P --out DIR

Writes DIR/_meta.yaml and one group file per category, in the canonical
format that `build.mjs format` produces. Prints a verification block;
failures are printed to stderr, one per line, with exit code 1.
"""
import argparse
import datetime
import functools
import re
import sys
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from catalog_source import source_info  # noqa: E402

PHASES = [{"id": "ea", "name": "EA"}, {"id": "fc", "name": "FC"}, {"id": "ga", "name": "GA"}]
FEATURE_ID = re.compile(r"^[a-z0-9][a-z0-9-]*$")


def display_code(code):
    return re.sub(r"\.0$", "", str(code))


def compare_codes(a, b):
    pa, pb = str(a).split("."), str(b).split(".")
    for i in range(max(len(pa), len(pb))):
        if i >= len(pa):
            return -1
        if i >= len(pb):
            return 1
        x, y = pa[i], pb[i]
        if x.isdigit() and y.isdigit():
            c = int(x) - int(y)
        else:
            c = (x > y) - (x < y)
        if c:
            return c
    return 0


def clean_text(value):
    if value is None:
        return ""
    text = str(value).replace("\r\n", "\n").replace("\r", "\n").replace("\t", "    ")
    text = "\n".join(line.rstrip() for line in text.split("\n"))
    return re.sub(r"\n{3,}", "\n\n", text).strip()


class Dumper(yaml.SafeDumper):
    def increase_indent(self, flow=False, indentless=False):
        return super().increase_indent(flow, False)

    def ignore_aliases(self, data):
        return True


def _str(dumper, value):
    if "\n" in value:
        return dumper.represent_scalar("tag:yaml.org,2002:str", value, style="|")
    probe = yaml.safe_dump(value, width=10**9, allow_unicode=True)
    style = '"' if probe.startswith("'") else None
    return dumper.represent_scalar("tag:yaml.org,2002:str", value, style=style)


Dumper.add_representer(str, _str)


def dump(doc):
    return yaml.dump(
        doc,
        Dumper=Dumper,
        sort_keys=False,
        allow_unicode=True,
        width=10**9,
        default_flow_style=False,
        indent=2,
    )


def is_map(v):
    return isinstance(v, dict)


def checkbox_of(feature):
    meta = feature.get("metadata")
    if not is_map(meta):
        return ""
    box = meta.get("checkbox")
    if is_map(box) and box.get("manifest-id"):
        return clean_text(box["manifest-id"])
    return clean_text(meta.get("checkbox-manifest-id"))


def convert(catalog, errors):
    """Return (sections, files) where files maps file name -> group doc."""
    sections, files = [], {}
    group_ids, display_codes, feature_ids = {}, {}, {}

    def need(node, keys, where):
        ok = True
        for key in keys:
            if not node.get(key):
                errors.append("%s is missing required key %s" % (where, key))
                ok = False
        return ok

    def claim_group(gid, code):
        if gid in group_ids:
            errors.append("duplicate group id %s" % gid)
        group_ids[gid] = True
        dc = display_code(code)
        if dc in display_codes:
            errors.append(
                "groups %s and %s have the same display code %s"
                % (display_codes[dc], gid, dc)
            )
        display_codes[dc] = gid

    def features_of(node, where):
        out = []
        for i, f in enumerate(node.get("features") or []):
            label = f.get("id") if is_map(f) and f.get("id") else "%s feature #%d" % (where, i + 1)
            if not is_map(f) or not need(f, ["title", "id"], "feature %s" % label):
                continue
            fid = str(f["id"])
            if not FEATURE_ID.match(fid):
                errors.append("feature id %s must match ^[a-z0-9][a-z0-9-]*$" % fid)
            if fid in feature_ids:
                errors.append("duplicate feature id %s" % fid)
            feature_ids[fid] = True
            item = {"id": fid}
            if f.get("code"):
                item["code"] = clean_text(f["code"])
            item["name"] = clean_text(f["title"])
            if clean_text(f.get("description")):
                item["description"] = clean_text(f["description"])
            box = checkbox_of(f)
            if box:
                item["checkbox"] = box
            out.append(item)
        return out

    def group(node, gid, features_where):
        item = {"id": gid, "catalog_id": str(node["id"]), "name": clean_text(node["title"])}
        if clean_text(node.get("description")):
            item["description"] = clean_text(node["description"])
        item["features"] = features_of(node, features_where)
        return item

    for sec in catalog:
        if not is_map(sec) or not need(sec, ["title", "id", "code"], "section %s" % (sec.get("id") if is_map(sec) else "?")):
            continue
        scode = str(sec["code"])
        entry = {"id": scode, "code": scode, "catalog_id": str(sec["id"]), "name": clean_text(sec["title"])}
        if clean_text(sec.get("description")):
            entry["description"] = clean_text(sec["description"])
        sections.append(entry)
        if sec.get("features"):
            errors.append("section %s has features; features belong in categories" % sec["id"])
        cats = [c for c in (sec.get("children") or []) if is_map(c)]
        for cat in cats:
            if not need(cat, ["title", "id", "code"], "category %s" % cat.get("id", "?")):
                continue
            code = str(cat["code"])
            cid = display_code(code)
            if not code.startswith(scode + "."):
                errors.append("category %s: code %s does not start with %s." % (cat["id"], code, scode))
                continue
            claim_group(cid, code)
            doc = group(cat, cid, "category %s" % cat["id"])
            subs = []
            for sub in cat.get("children") or []:
                if not is_map(sub) or not need(sub, ["title", "id", "code"], "sub-category %s" % (sub.get("id") if is_map(sub) else "?")):
                    continue
                scd = str(sub["code"])
                if not scd.startswith(cid + "."):
                    errors.append("sub-category %s: code %s does not start with %s." % (sub["id"], scd, cid))
                    continue
                if sub.get("children"):
                    errors.append("sub-category %s has children; nesting is limited to section, category, sub-category" % sub["id"])
                claim_group(scd, scd)
                subs.append((scd, group(sub, scd, "sub-category %s" % sub["id"])))
            subs.sort(key=functools.cmp_to_key(lambda a, b: compare_codes(a[0], b[0])))
            if subs:
                doc["children"] = [s for _, s in subs]
            m = re.match(r"^(\d+)", code[len(scode) + 1:])
            nn = "%02d" % int(m.group(1)) if m else "00"
            files[(code, "%s.%s-%s.yaml" % (scode, nn, cat["id"]))] = doc
    files = dict(sorted(files.items(), key=functools.cmp_to_key(lambda a, b: compare_codes(a[0][0], b[0][0]))))
    return sections, {name: doc for (_, name), doc in files.items()}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--features", required=True)
    ap.add_argument("--project", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()

    catalog = yaml.safe_load(Path(a.features).read_text(encoding="utf-8"))
    project = yaml.safe_load(Path(a.project).read_text(encoding="utf-8"))
    if not isinstance(catalog, list):
        print("error: %s must be a list of sections" % a.features, file=sys.stderr)
        return 1
    errors = []
    sections, files = convert(catalog, errors)
    if errors:
        print("\n".join("error: " + e for e in errors), file=sys.stderr)
        return 1

    src = source_info(a.features)
    src["imported"] = datetime.date.today().isoformat()
    repo = dict(project["repository"])
    repo["path"] = "feature-table/data"
    repo["tag_prefix"] = "feature-table/"
    meta = {"title": project["title"]}
    for key in ("jira_url", "jira_projects"):
        if project.get(key):
            meta[key] = project[key]
    meta["repository"] = repo
    meta["source"] = src
    meta["platforms"] = project["platforms"]
    meta["phases"] = PHASES
    meta["sections"] = sections

    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "_meta.yaml").write_text(dump(meta), encoding="utf-8")
    for name, doc in files.items():
        (out / name).write_text(dump(doc), encoding="utf-8")

    # re-read what was written and compare with the catalog
    written = {}
    for name in files:
        doc = yaml.safe_load((out / name).read_text(encoding="utf-8"))
        for g in [doc] + (doc.get("children") or []):
            for f in g["features"]:
                written.setdefault(f["id"], []).append((f["name"], f.get("checkbox", "")))
    expected = []
    for sec in catalog:
        for cat in sec.get("children") or []:
            for g in [cat] + (cat.get("children") or []):
                for f in g.get("features") or []:
                    expected.append((str(f["id"]), clean_text(f["title"]), checkbox_of(f)))
    bad = []
    for fid, title, box in expected:
        if written.get(fid) != [(title, box)]:
            bad.append("MISMATCH %s: catalog (%s, %s) vs written %s" % (fid, title, box or "-", written.get(fid)))
    if bad:
        print("\n".join(bad), file=sys.stderr)
        return 1

    cats = len(files)
    subs = sum(len(d.get("children", [])) for d in files.values())
    with_box = sum(1 for _, _, b in expected if b)
    commit = src.get("commit")
    where = "%s @ %s" % (src["path"], commit[:12]) if commit else "%s @ sha256:%s" % (src["path"], src["sha256"][:12])
    if src.get("dirty"):
        where += " (uncommitted changes)"
    print("catalog: " + where)
    print("sections %d, categories %d, sub-categories %d, features %d" % (len(sections), cats, subs, len(expected)))
    print("checkbox: %d with manifest id, %d not supported" % (with_box, len(expected) - with_box))
    print("verified: %d/%d features present once with the same title and checkbox" % (len(expected), len(expected)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
