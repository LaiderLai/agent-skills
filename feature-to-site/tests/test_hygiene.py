import os
import re
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SKILL = os.path.normpath(os.path.join(HERE, ".."))

CJK = re.compile("[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]")
MATRIX = re.compile(r"matrix-table|matrix-site|matrixTable|matrix table", re.I)
MATRIX_CASE = re.compile(r"matrix-table|matrix-site|matrixTable")
MANIFEST_ID = re.compile(r"\b[a-z]+(\.[a-z]+)+::[a-z_]+")
ATLASSIAN = re.compile(r"([A-Za-z0-9-]+)\.atlassian\.net")


def files():
    for root, dirs, names in os.walk(SKILL):
        dirs[:] = [
            d
            for d in dirs
            if d != "__pycache__"
            and os.path.join(root, d) != os.path.join(SKILL, "assets", "web", "vendor")
        ]
        for name in names:
            path = os.path.join(root, name)
            try:
                with open(path, encoding="utf-8") as f:
                    yield os.path.relpath(path, SKILL), f.read()
            except UnicodeDecodeError:
                continue


class HygieneTest(unittest.TestCase):
    def test_english_only(self):
        bad = [p for p, t in files() if CJK.search(t)]
        self.assertEqual(bad, [])

    def test_no_matrix_names(self):
        bad = [
            p
            for p, t in files()
            if p != os.path.join("tests", "test_hygiene.py") and MATRIX.search(t)
        ]
        self.assertEqual(bad, [])

    def test_generic_patterns(self):
        bad = []
        for p, t in files():
            if any(m.group(1) != "example" for m in ATLASSIAN.finditer(t)):
                bad.append(p + ": atlassian site")
            if p.endswith(".css") or p == os.path.join("tests", "test_hygiene.py"):
                continue
            for m in MANIFEST_ID.finditer(t):
                if not m.group(0).startswith("com.example::"):
                    bad.append(p + ": " + m.group(0))
        self.assertEqual(bad, [])

    def test_deny_list(self):
        path = os.environ.get("FEATURE_TO_SITE_DENYLIST")
        if not path:
            self.skipTest("FEATURE_TO_SITE_DENYLIST not set")
        with open(path, encoding="utf-8") as f:
            terms = [line.strip().lower() for line in f if line.strip()]
        bad = [(p, w) for p, t in files() for w in terms if w in t.lower()]
        self.assertEqual(bad, [])
