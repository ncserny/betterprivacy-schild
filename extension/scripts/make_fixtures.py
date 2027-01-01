"""Writes test/fixtures/expected.json: what the Python Tarnkappe finds in a set of texts. test/parity.test.mjs then
checks that the JavaScript port finds the same.

    python3 scripts/make_fixtures.py /path/to/betterprivacy-tarnkappe

Texts: Tarnkappe's hand-written challenge set, the strings in its own tests, a few pastes of the kind the extension
sees, and one long text that needs several model windows. All people and numbers in them are invented.
"""
import ast
import json
import os
import sys

root = sys.argv[1]
sys.path.insert(0, root)
import tarnkappe                                    # noqa: E402
from tarnkappe import Detector                     # noqa: E402
from tarnkappe.features import featurize, tokenize  # noqa: E402
from eval.challenge import load                    # noqa: E402

PASTES = [
    "Call Thomas Weber on +49 30 1234567",
    "Hallo, ich bin Laura Becker von der Nordwind GmbH in Hamburg. Erreichbar unter 0171 3920045 oder laura.becker@nordwind.de.",
    "Please rewrite this email:\n\nDear Mr. Hargreaves,\n\nthank you for your call yesterday. As discussed, please send the signed contract to "
    "Priya Raman, 14 Wellington Road, Manchester M14 5LT, or by email to priya.raman@example.org. My direct line is 0161 496 0735.\n\n"
    "Kind regards,\nDaniel Okafor\nNorthfield Consulting Ltd",
    "Kannst du mir diesen Brief kürzen?\n\nSehr geehrte Frau Dr. Schneider,\n\nmeine neue Anschrift lautet Lindenstraße 12, 50674 Köln. "
    "Bitte überweisen Sie den Betrag auf das Konto DE89 3704 0044 0532 0130 00.\n\nMit freundlichen Grüßen\nJonas Brandt",
    "Peux-tu corriger ce message ? Bonjour Madame Lefèvre, je m'appelle Julien Moreau, j'habite au 12 rue de la Paix, 75002 Paris. "
    "Vous pouvez me joindre au 06 39 98 12 34 ou à julien.moreau@exemple.fr. Mon numéro de sécurité sociale est le 1 84 12 76 451 089 46.",
    "Resume esta carta: Estimada Sra. García López, soy Carlos Fernández Ruiz, con DNI 12345678Z, y vivo en Calle Mayor 5, 28013 Madrid. "
    "Mi teléfono es el 612 34 56 78 y mi correo carlos.fernandez@ejemplo.es. Trabajo en Construcciones Ruiz S.L.U.",
    "name,email,phone\nAnna Kowalski,anna.k@example.com,+48 22 123 45 67\nBen O'Neill,ben@example.ie,+353 1 234 5678\n",
    "def connect():\n    host = '192.168.1.24'\n    user = 'admin'\n    # ask Martin Schulz for the password\n    return host, user",
    "Card 4111 1111 1111 1111, expires 08/27. The meeting is on 12.03.2025 at 14:30 in room 204.",
    "No personal data here: the quarterly report shows a 12% increase in revenue, and the new version ships in March.",
    "ANNA MÜLLER\nMusterweg 3\nCH-8001 Zürich\nAHV 756.9217.0769.85",
    "thx!! tell max i'll ring him @ 5, his # is 07700 900123 😀 — and say hi to Zoë",
    "Numbers: 030 1234567; 30 1234567; 0049 30 1234567; +49 (0)30 1234567; 49 30 1234567; 0171/3920045; 01 23 45 67 89; 91 123 45 67.",
    "Order 2024-11-05 #4471, total 1.234,56 EUR, ref 0800 123 456, see page 12/2024, version 10.0.19045, 14:30-16:00, 3,5 kg, 1234567.",
    "Tel 044 668 18 00 / Fax 044 668 18 01 – Natel 079 123 45 67. Büro: (030) 2345 6789, privat 0221-987654, ext. 12",
    "US office 415-555-0132 x204, toll-free 1-800-555-0199, UK 020 7946 0312 or 07700 900123, Madrid 915 55 01 23, Bruxelles 02 555 12 12.",
    "Zahlen ohne Bezug: 50674, 12.03.2025, 184532, 85073003328, 4111 1111 1111 1112, 10115 Berlin, 1010 Wien, 8001 Zürich.",
    "",
    "   \n\n  ",
]


def strings_in_tests():
    out = []
    for name in sorted(os.listdir(os.path.join(root, "tests"))):
        if not name.endswith(".py"):
            continue
        tree = ast.parse(open(os.path.join(root, "tests", name), encoding="utf-8").read())
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and len(node.value) >= 25 and " " in node.value:
                out.append(node.value)
    return out


records = load()
texts = PASTES + [r["text"] for r in records] + strings_in_tests()
texts.append("\n\n".join(r["text"] for r in records[:40]))          # several windows
texts.append(" ".join(r["text"].replace("\n", " ") for r in records[40:70]))   # ... without line breaks to cut at
seen, unique = set(), []
for t in texts:
    if t not in seen:
        seen.add(t)
        unique.append(t)

det = Detector()

# The true word -> row tables. Detector.vectors looks words up by Python's string hash, and that hash is the same
# for a two-letter Latin-1 word and the one character whose two bytes they are ("60" and U+3036), so its answer for
# about forty such words depends on the sort order of that run. The JavaScript port has no such collision.
import numpy as np                                  # noqa: E402
_z = np.load(os.path.join(root, "tarnkappe", "model", "vectors.npz"))
TABLES = [dict(zip(_z[f"{lang}_words"].tobytes().decode("utf-8").split("\n"), map(int, _z[f"{lang}_rows"])))
          for lang in det.vectors.langs]


def vector_rows(tokens):
    return [[next((r for r in (table.get(f, 0) for f in (t, t.lower(), t.capitalize())) if r), 0) for table in TABLES]
            for t in tokens]

cases = []
for text in unique:
    toks = tokenize(text)
    words, _ = featurize([t for t, _, _ in toks])
    ents = det.detect(text)
    cases.append({
        "text": text,
        "tokens": [t for t, _, _ in toks],
        "words": [int(w) for w in words],
        "vector_rows": vector_rows([t for t, _, _ in toks]),
        "entities": [{"type": e["type"], "text": e["text"], "start": e["start"], "end": e["end"], "source": e["source"]} for e in ents],
        "redacted": det.redact(text, ents),
    })
path = os.path.join(os.path.dirname(__file__), "..", "test", "fixtures", "expected.json")
json.dump({"version": tarnkappe.__version__, "cases": cases}, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=0)
print(f"{len(cases)} texts, {sum(len(c['entities']) for c in cases)} entities, Tarnkappe {tarnkappe.__version__}")
