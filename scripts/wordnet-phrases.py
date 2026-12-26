# SPDX-License-Identifier: AGPL-3.0-only
"""Build the offline phrase index from a local WordNet 3.0 source archive.

Run python -B scripts/wordnet-phrases.py path/to/WordNet-3.0.tar.gz
Source https://wordnetcode.princeton.edu/3.0/WordNet-3.0.tar.gz
The WordNet license in THIRD_PARTY.md applies to the generated lexical data.
"""
from collections import defaultdict
from hashlib import sha256
from pathlib import Path
from re import fullmatch
import sys
import tarfile

CHECKSUM = "640db279c949a88f61f851dd54ebbb22d003f8b90b85267042ef85a3781d3a52"
# Names of people, species and places dominate unfiltered noun lists. Include
# corpus-attested expressions and common nouns in technical lexical files.
DOMAINS = {"07", "08", "09", "11", "19", "22", "23", "24", "25", "26", "27", "28"}
SKIP = {"against time", "some other", "each year", "a bit", "a few", "a little", "more than",
        "less than", "from here", "in this", "from there", "with it",
        "as it is", "at all", "not at all", "on it", "about to", "other than",
        "far from", "in a way", "in any case", "out of", "up to", "as of"}
NUMBERS = set("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion".split())


def index(archive):
    def lines(name):
        return (line.decode("ascii").strip() for line in archive.extractfile("WordNet-3.0/dict/" + name)
                if not line.startswith(b" "))

    nouns = set()
    for line in lines("data.noun"):
        columns = line.split("|", 1)[0].split()
        if columns[1] in DOMAINS:
            nouns.update(columns[4:4 + 2 * int(columns[3], 16):2])

    phrases = defaultdict(set)
    for category in ("verb", "noun", "adv", "adj"):
        for line in lines("index." + category):
            fields = line.split()
            key = fields[0]
            if not fullmatch("[a-z]+(_[a-z]+){1,5}", key):
                continue
            tagged = int(fields[5 + int(fields[3])])
            if category == "noun" and not tagged and key not in nouns:
                continue
            phrase = key.replace("_", " ")
            if phrase in SKIP or set(phrase.split()) <= NUMBERS or len(phrase) > 80:
                continue
            phrases[category].add(phrase)

    # Keep alternative lemmas. "lay" and "saw" can also be their own verbs.
    for category, position in (("verb", 0), ("noun", -1)):
        bases = {s.split()[position] for s in phrases[category]}
        for line in lines(category + ".exc"):
            variant, *lemmas = line.split()
            for lemma in lemmas:
                if lemma in bases and fullmatch("[a-z]+", variant) and variant != lemma:
                    phrases[category + "Forms"].add(variant + " " + lemma)
    return phrases


def render(groups):
    result = ["// Generated with scripts/wordnet-phrases.py. Do not edit by hand.",
              "// WordNet 3.0 Copyright 2006 by Princeton University. All rights reserved.",
              "// The full notice and terms are in THIRD_PARTY.md.", ""]
    for name, entries in groups.items():
        result.append("export const " + name + " = " + chr(96) + "\n".join(sorted(entries)) + chr(96) + ";")
    return "\n".join(result) + "\n"


if __name__ == "__main__":
    path = Path(sys.argv[1])
    if sha256(path.read_bytes()).hexdigest() != CHECKSUM:
        raise ValueError("Expected the original WordNet 3.0 source tarball")
    with tarfile.open(path, "r:gz") as archive:
        groups = index(archive)
    result = render(groups)
    target = Path(__file__).resolve().parent.parent / "src" / "wordnet-phrases.ts"
    target.write_bytes(result.encode("ascii"))
    print({name: len(entries) for name, entries in groups.items()})
    print("Unique phrases", len(set().union(*(groups[k] for k in ("verb", "noun", "adv", "adj")))))
