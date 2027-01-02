"""Writes src/tarnkappe/patterns.json: the regular expressions and word lists of the Tarnkappe rule layer, read from the
Python package itself so the JavaScript port never has a hand-copied pattern.

    python3 scripts/export_patterns.py /path/to/betterprivacy-tarnkappe

Run it again for every Tarnkappe release, then `npm test`.
"""
import json
import os
import re
import sys

sys.path.insert(0, sys.argv[1])
import tarnkappe                                    # noqa: E402
from tarnkappe import detect, features, scan       # noqa: E402

out = {"version": tarnkappe.__version__, "re": {}, "sets": {}, "const": {}}
for mod, names in ((detect, None), (scan, ("COMPANY",))):
    for name, value in vars(mod).items():
        if isinstance(value, re.Pattern) and (names is None or name in names):
            out["re"][name] = {"source": value.pattern, "ignoreCase": bool(value.flags & re.I)}
out["re"]["TOKEN_RE"] = {"source": features.TOKEN_RE.pattern, "ignoreCase": False}
for name in ("TITLES", "PARTICLES", "NOT_A_DISTRICT", "NOT_A_SECRET", "NOT_A_NAME"):
    out["sets"][name] = sorted(getattr(detect, name))
for name in ("RISKY", "LEADING", "LEADING_LOWER", "CUT"):
    out["sets"][name] = sorted(getattr(scan, name))
out["const"] = {
    "LEGAL": scan.LEGAL, "PHONE_REGIONS": list(detect.PHONE_REGIONS), "MAX_TOKENS": detect.MAX_TOKENS,
    "TYPES": features.TYPES, "WORD_BUCKETS": features.WORD_BUCKETS, "MAX_CHARS": features.MAX_CHARS,
}
path = os.path.join(os.path.dirname(__file__), "..", "src", "tarnkappe", "patterns.json")
json.dump(out, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=1, sort_keys=True)
print(f"wrote {len(out['re'])} patterns for Tarnkappe {out['version']}")
