#!/usr/bin/env python3
"""Write project.yaml (to stdout) from the answers collected by the skill."""
import argparse
import re
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from convert_features import dump  # noqa: E402  (same canonical, yamllint-clean YAML style)

KEY = r"[A-Z][A-Z0-9]+"


def fail(msg):
    print(msg, file=sys.stderr)
    sys.exit(2)


def platform_id(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def parse_jira_url(url):
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https"):
        fail("Jira URL must start with https://: %s" % url)
    host = parts.netloc.rsplit("@", 1)[-1]
    if not re.fullmatch(r"[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:\d+)?", host):
        fail("Jira URL has an invalid host (a placeholder such as <site>?): %s" % url)
    m = re.match(r"(.*?)/(?:browse|projects)(?:/|$)", parts.path)
    context = m.group(1) if m else parts.path.rstrip("/")
    context = re.sub(r"/jira/software(?:/c)?$", "", context)
    browse = "%s://%s%s/browse/" % (parts.scheme, parts.netloc, context)
    found = []
    for m in re.finditer(r"/(?:browse|projects)/(%s)(?=$|[/-])" % KEY, parts.path):
        found.append(m.group(1))
    for issue in parse_qs(parts.query).get("selectedIssue", []):
        m = re.match(r"(%s)-\d+$" % KEY, issue)
        if m:
            found.append(m.group(1))
    return browse, list(dict.fromkeys(found))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", required=True)
    ap.add_argument("--platform", action="append", required=True)
    ap.add_argument("--repo", required=True)
    ap.add_argument("--branch", required=True)
    ap.add_argument("--jira-url")
    ap.add_argument("--jira-key", action="append", default=[])
    a = ap.parse_args()

    if a.branch in ("main", "master"):
        fail("refusing to deploy to %s; choose another branch" % a.branch)
    if a.jira_key and not a.jira_url:
        fail("--jira-key needs --jira-url; a key alone cannot be linked")

    platforms, seen = [], {}
    for name in a.platform:
        pid = platform_id(name)
        if not pid:
            fail('platform "%s" has no letters or digits to build an id from' % name)
        if pid in seen:
            fail('platforms "%s" and "%s" both become "%s"' % (seen[pid], name, pid))
        seen[pid] = name
        platforms.append({"id": pid, "name": name})

    out = {"title": "%s Feature table" % a.name.upper()}
    if a.jira_url:
        browse, keys = parse_jira_url(a.jira_url)
        extra = [k.upper() for k in a.jira_key]
        for k in extra:
            if not re.match(r"^%s$" % KEY, k):
                fail('invalid Jira key "%s"; expected letters/digits starting with a letter, e.g. PROJ' % k)
        keys = list(dict.fromkeys(keys + extra))
        if not keys:
            fail("no Jira project key in %s; pass --jira-key" % a.jira_url)
        out["jira_url"] = browse
        out["jira_projects"] = keys
    out["repository"] = {"name": a.repo, "branch": a.branch}
    out["platforms"] = platforms
    sys.stdout.write(dump(out))


if __name__ == "__main__":
    main()
