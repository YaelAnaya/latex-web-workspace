#!/usr/bin/env python3
"""Exchange references with the databases and with Pliego: read exports, check, propose.

The exported file is never changed. Standard library only; runs with the Python 3.9 of macOS.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import re
import shutil
import sys
from pathlib import Path

import records
from records import Invalid

# -- BibTeX ------------------------------------------------------------------------------------

ENTRY = re.compile(r"@\s*(\w+)\s*([{(])")
MONTHS = {
    m: m for m in "jan feb mar apr may jun jul aug sep oct nov dec".split()
}  # predefined strings


def closing(text: str, start: int, opener: str) -> int:
    """Index of the bracket that closes the entry opened at ``start``, or -1."""
    depth, end = 0, ")" if opener == "(" else "}"
    i = start
    while i < len(text):
        c = text[i]
        if c == "\\":
            i += 2
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            if depth == 0:
                return i if end == "}" else -1
            depth -= 1
        elif c == end and depth == 0:
            return i
        i += 1
    return -1


def read_value(body: str, i: int, strings: dict) -> tuple:
    """A field value (braced, quoted, bare or concatenated) from ``i``: (value, next index)."""
    parts = []
    while True:
        while i < len(body) and body[i].isspace():
            i += 1
        if i >= len(body):
            raise ValueError("falta el valor")
        if body[i] == "{":
            end = closing(body, i + 1, "{")
            if end < 0:
                raise ValueError("llave sin cerrar")
            parts.append(body[i + 1 : end])
            i = end + 1
        elif body[i] == '"':
            j, depth = i + 1, 0
            while j < len(body) and (body[j] != '"' or depth):
                depth += {"{": 1, "}": -1}.get(body[j], 0)
                j += 1
            if j >= len(body):
                raise ValueError("comillas sin cerrar")
            parts.append(body[i + 1 : j])
            i = j + 1
        else:
            m = re.compile(r"[^\s,#{}\"=]+").match(body, i)
            if not m:
                raise ValueError("falta el valor")
            parts.append(strings.get(m.group(0).lower(), m.group(0)))
            i = m.end()
        while i < len(body) and body[i].isspace():
            i += 1
        if i < len(body) and body[i] == "#":
            i += 1
            continue
        return re.sub(r"\s+", " ", "".join(parts)).strip(), i


def parse_bibtex(text: str) -> tuple:
    """Tolerant reader: (entries, problems). A malformed entry never hides the next ones."""
    entries, problems, strings, pos = [], [], dict(MONTHS), 0
    while True:
        m = ENTRY.search(text, pos)
        if not m:
            return entries, problems
        kind, line = m.group(1).lower(), text.count("\n", 0, m.start()) + 1
        end = closing(text, m.end(), m.group(2))
        following = re.compile(r"^@\s*\w+\s*[{(]", re.M).search(text, m.end())
        if end < 0 or (following and following.start() < end and kind != "comment"):
            problems.append(f"línea {line}: entrada @{kind} sin cerrar")
            pos = following.start() if following else len(text)
            continue
        body, pos = text[m.end() : end], end + 1
        if kind in ("comment", "preamble"):
            continue
        key, fields, i = "", {}, 0
        if kind != "string":
            head = re.match(r"\s*([^\s,={}\"#%]+)\s*(,|$)", body)
            if not head:
                problems.append(f"línea {line}: entrada @{kind} sin clave válida")
                continue
            key, i = head.group(1), head.end()
        try:
            while True:
                name = re.compile(r"[\s,]*([\w:.+-]+)\s*").match(body, i)
                if not name:
                    if body[i:].strip(" \t\r\n,"):
                        raise ValueError(f"texto inesperado: {body[i:].strip()[:30]!r}")
                    break
                i = name.end()
                if i >= len(body) or body[i] != "=":
                    raise ValueError(f"falta '=' después de {name.group(1)}")
                value, i = read_value(body, i + 1, strings)
                if i < len(body) and body[i] != ",":
                    raise ValueError(f"falta una coma después de {name.group(1)}")
                fields.setdefault(name.group(1).lower(), value)
        except ValueError as exc:
            problems.append(f"línea {line}: {key or '@' + kind}: {exc}")
            continue
        if kind == "string":
            strings.update({k: v for k, v in fields.items()})
        else:
            entries.append({"type": kind, "key": key, "fields": fields, "line": line})


ACCENTS = {"'": "\u0301", "`": "\u0300", "^": "\u0302", '"': "\u0308", "~": "\u0303",
           "c": "\u0327", "v": "\u030c", "=": "\u0304", ".": "\u0307", "u": "\u0306",
           "H": "\u030b", "k": "\u0328", "r": "\u030a"}  # fmt: skip
SYMBOLS = {r"\ss": "ß", r"\o": "ø", r"\O": "Ø", r"\ae": "æ", r"\AE": "Æ", r"\l": "ł", r"\L": "Ł",
           r"\aa": "å", r"\AA": "Å", r"\i": "i", r"\j": "j"}  # fmt: skip


def plain(value: str) -> str:
    """BibTeX text as it reads: without commands, braces or escapes."""
    import unicodedata

    def accent(m: re.Match) -> str:
        letter = m.group(2) or m.group(3)
        return unicodedata.normalize("NFC", letter.replace("\\", "") + ACCENTS[m.group(1)])

    value = re.sub(r"\\(['`^\"~=.])\s*(?:\{(\\?[A-Za-z])\}|(\\?[A-Za-z]))", accent, value)
    value = re.sub(r"\\([cvuHkr])(?:\s*\{(\\?[A-Za-z])\}|\s+([A-Za-z]))", accent, value)
    value = re.sub(
        r"(\\(?:ss|ae|AE|aa|AA|o|O|l|L|i|j))(?![A-Za-z])\s?", lambda m: SYMBOLS[m.group(1)], value
    )
    value = re.sub(r"\\([&%#_$])", r"\1", value).replace("~", " ")
    value = re.sub(r"\\[A-Za-z]+\s*", "", value)
    return re.sub(r"\s+", " ", re.sub(r"[{}]", "", value)).strip()


KIND = {
    "article": "Journal article", "inproceedings": "Conference paper",
    "conference": "Conference paper", "incollection": "Book chapter", "inbook": "Book chapter",
    "book": "Book", "phdthesis": "Thesis", "mastersthesis": "Thesis", "techreport": "Report",
}  # fmt: skip


def from_bibtex(entry: dict) -> dict:
    f = {k: plain(v) for k, v in entry["fields"].items() if k not in ("url", "doi")}
    raw = entry["fields"]
    preprint = (
        "arxiv"
        in (
            raw.get("journal", "")
            + raw.get("eprinttype", "")
            + raw.get("archiveprefix", "")
            + raw.get("publisher", "")
        ).lower()
    )
    kind = entry["type"] if entry["type"] in records.ENTRY_TYPES else None
    if entry["type"] == "conference":
        kind = "inproceedings"
    if entry["type"] == "inbook":
        kind = "incollection"
    authors = [a.strip() for a in re.split(r"\s+and\s+", f.get("author", "")) if a.strip()]
    return {
        "title": f.get("title", ""),
        "authors": "; ".join(authors),
        "year": (re.search(r"\d{4}", f.get("year") or f.get("date") or "") or [""])[0],
        "doi": raw.get("doi", "").replace("\\", "").strip(),
        "url": raw.get("url", "").replace("\\", "").strip(),
        "publication_type": "Preprint" if preprint else KIND.get(entry["type"], "Other"),
        "journal_or_conference": f.get("journal") or f.get("booktitle") or f.get("journaltitle")
        or f.get("howpublished") or "",
        "keywords": "; ".join(
            k.strip() for k in re.split(r"[;,]", f.get("keywords", "")) if k.strip()
        ),
        "bib": {"type": kind, **{k: f.get(k) for k in records.BIB_EXTRA}},
    }  # fmt: skip


# -- RIS and CSV -------------------------------------------------------------------------------

RIS_KIND = {"JOUR": ("Journal article", "article"), "CONF": ("Conference paper", "inproceedings"),
            "CPAPER": ("Conference paper", "inproceedings"),
            "CHAP": ("Book chapter", "incollection"),
            "BOOK": ("Book", "book"), "THES": ("Thesis", "misc"), "RPRT": ("Report", "techreport"),
            "UNPB": ("Preprint", "misc")}  # fmt: skip


def parse_ris(text: str) -> tuple:
    items, problems, tags = [], [], {}
    for n, line in enumerate(text.lstrip("\ufeff").splitlines(), 1):
        m = re.match(r"^([A-Z][A-Z0-9])  ?-(?: (.*))?$", line.rstrip())
        if not m:
            if line.strip() and tags:
                last = tags[tags["_last"]]
                last[-1] += " " + line.strip()
            continue
        tag, value = m.group(1), (m.group(2) or "").strip()
        if tag == "TY":
            if tags:
                problems.append(f"línea {n}: registro anterior sin ER")
            tags = {"TY": [value], "_last": "TY"}
        elif tag == "ER":
            if tags:
                items.append(tags)
            tags = {}
        elif tags:
            tags.setdefault(tag, []).append(value)
            tags["_last"] = tag
    if tags:
        problems.append("último registro sin ER: el archivo puede estar cortado")
    return [from_ris(t) for t in items], problems


def from_ris(t: dict) -> dict:
    def first(*names: str) -> str:
        return next((t[n][0] for n in names if t.get(n) and t[n][0]), "")

    label, kind = RIS_KIND.get(first("TY"), ("Other", "misc"))
    pages = "-".join(p for p in (first("SP"), first("EP")) if p)
    serial = first("SN")
    return {
        "title": first("TI", "T1"),
        "authors": "; ".join(t.get("AU") or t.get("A1") or []),
        "year": (re.search(r"\d{4}", first("PY", "Y1", "DA")) or [""])[0],
        "doi": first("DO"),
        "url": first("UR"),
        "publication_type": label,
        "journal_or_conference": first("JO", "T2", "JF", "BT"),
        "keywords": "; ".join(t.get("KW", [])),
        "bib": {
            "type": kind, "volume": first("VL"), "number": first("IS"), "pages": pages,
            "publisher": first("PB"),
            "isbn" if kind in ("book", "incollection") else "issn": serial,
        },
    }  # fmt: skip


# Column names of the exports of IEEE Xplore, Scopus and SpringerLink, lowercase.
CSV_COLUMNS = {
    "title": ("document title", "item title", "title"),
    "authors": ("authors", "author full names", "author(s)"),
    "year": ("publication year", "year"),
    "doi": ("doi", "item doi"),
    "url": ("url", "link", "pdf link"),
    "publication_type": ("document type", "content type", "document identifier"),
    "journal_or_conference": ("publication title", "source title"),
    "keywords": ("author keywords",),
}
CSV_BIB = {"volume": ("volume", "journal volume"), "number": ("issue", "journal issue"),
           "publisher": ("publisher",), "issn": ("issn",), "isbn": ("isbn", "isbns")}  # fmt: skip


def parse_csv(text: str) -> tuple:
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff")))
    names = {(n or "").strip().lower(): n for n in reader.fieldnames or []}
    if not any(c in names for c in CSV_COLUMNS["title"]):
        raise Invalid("El CSV no tiene una columna de título reconocible")
    items, problems = [], []
    glued = "item title" in names  # SpringerLink joins the authors without a separator
    if glued:
        problems.append("SpringerLink no separa los autores: complétalos desde cada registro")
    for row in reader:

        def first(options: tuple, row: dict = row) -> str:
            return next((row[names[o]].strip() for o in options if row.get(names.get(o, ""))), "")

        item = {k: first(v) for k, v in CSV_COLUMNS.items()}
        item["bib"] = {k: first(v) for k, v in CSV_BIB.items()}
        pages = [first((a,)) or first((b,)) for a, b in
                 (("start page", "page start"), ("end page", "page end"))]  # fmt: skip
        item["bib"]["pages"] = "-".join(p for p in pages if p)
        if ";" not in item["authors"]:
            item["authors"] = re.sub(r"(\.),\s", r"\1; ", item["authors"])
        kind = item["publication_type"].lower()
        if "conference" in kind or "proceeding" in kind:
            item["publication_type"] = "Conference paper"
        items.append(item)
    return items, problems


def read_export(path: Path) -> tuple:
    text = path.read_text(encoding="utf-8-sig", errors="replace")
    suffix = path.suffix.lower()
    if suffix == ".ris" or re.match(r"\s*TY  -", text):
        return parse_ris(text)
    if suffix == ".csv":
        return parse_csv(text)
    entries, problems = parse_bibtex(text)
    return [from_bibtex(e) for e in entries], problems


# -- commands ----------------------------------------------------------------------------------


def tidy(item: dict, database: str) -> tuple:
    """A record ready for ``records.py add`` and what it still lacks."""
    item = {k: v for k, v in item.items() if v}
    item["bib"] = {k: v for k, v in item.get("bib", {}).items() if v}
    if database:
        item["database"] = database
    notes = []
    problem = records.url_problem(item.get("url", ""))
    if problem:
        notes.append(f"url descartada: {problem}")
        del item["url"]
    notes += [f"falta {c}" for c in ("title", "authors", "year") if not item.get(c)]
    return item, notes


def cmd_convert(args: argparse.Namespace) -> dict:
    folder = Path(args.dir).expanduser()
    store = records.Store(folder)
    source = Path(args.file).expanduser()
    items, problems = read_export(source)
    out, summary = [], []
    for n, raw in enumerate(items, 1):
        item, notes = tidy(raw, args.database)
        line = {"n": n, "title": item.get("title", ""), "year": item.get("year", "")}
        if not any(note.startswith("falta") for note in notes):
            same, similar, kind = records.match({"doi": "", **item}, store.rows)
            in_file = None if same else records.match({"doi": "", **item}, out)[0]
            if same:
                line["duplicate_of"] = same["id"]
            elif in_file:
                line["duplicate_of"] = f"n.º {out.index(in_file) + 1} de este archivo"
            elif similar:
                line["related_to"] = {"id": similar["id"], "kind": kind}
        else:
            item.setdefault("authors", "")
            item.setdefault("title", "")
            item.setdefault("year", "")
        if notes:
            line["notes"] = notes
        out.append(item)
        summary.append(line)
    searches = folder / "searches"
    kept = searches / source.name
    searches.mkdir(parents=True, exist_ok=True)
    if source.resolve() != kept.resolve():
        if kept.exists() and kept.read_bytes() != source.read_bytes():
            raise Invalid(f"{kept} ya existe con otro contenido: cambia el nombre del archivo")
        shutil.copyfile(source, kept)
    target = searches / f"{source.name}.candidates.json"
    records.write(target, json.dumps(out, ensure_ascii=False, indent=2) + "\n")
    return {
        "candidates": str(target), "original": str(kept), "read": len(out),
        "new": sum("duplicate_of" not in s for s in summary), "items": summary,
        "malformed": problems,
        "next": "records.py add <dir> <candidates> --only <n,n> --session <s> --query <q>",
    }  # fmt: skip


REQUIRED = {
    "article": ("author", "title", "journal", "year"),
    "inproceedings": ("author", "title", "booktitle", "year"),
    "incollection": ("author", "title", "booktitle", "year"),
    "book": ("title", "publisher", "year"),
}


def entry_problems(entry: dict) -> list:
    f = entry["fields"]
    alias = {"journal": "journaltitle", "year": "date"}
    found = [f"falta {n}" for n in REQUIRED.get(entry["type"], ("title",))
             if not f.get(n) and not f.get(alias.get(n, ""))]  # fmt: skip
    if entry["type"] == "book" and not (f.get("author") or f.get("editor")):
        found.append("falta author o editor")
    doi = records.normalize_doi(f.get("doi", ""))
    if doi and not re.fullmatch(r"10\.\d{4,9}/\S+", doi):
        found.append(f"DOI no válido: {doi}")
    problem = records.url_problem(f.get("url", ""))
    return [*found, problem] if problem else found


def check_bibtex(text: str) -> dict:
    entries, malformed = parse_bibtex(text)
    seen_key: dict = {}
    seen_doi: dict = {}
    keys, dois, incomplete = [], [], []
    for e in entries:
        folded = e["key"].lower()
        if folded in seen_key:
            keys.append(e["key"])
        seen_key[folded] = e
        doi = records.normalize_doi(e["fields"].get("doi", ""))
        if doi:
            if doi in seen_doi:
                dois.append({"doi": doi, "keys": [seen_doi[doi], e["key"]]})
            else:
                seen_doi[doi] = e["key"]
        problems = entry_problems(e)
        if problems:
            incomplete.append({"key": e["key"], "problems": problems})
    return {
        "ok": not (malformed or keys or dois),
        "entries": len(entries), "malformed": malformed, "duplicate_keys": keys,
        "duplicate_dois": dois, "incomplete": incomplete,
    }  # fmt: skip


def cmd_check(args: argparse.Namespace) -> dict:
    return check_bibtex(Path(args.file).expanduser().read_text(encoding="utf-8-sig"))


def library_matches(rows: list, library: list) -> dict:
    """id -> (kind, key) of what a BibTeX library already holds of these records."""
    known = [dict(from_bibtex(e), key=e["key"]) for e in library]
    found = {}
    for row in rows:
        same, similar, kind = records.match(row, known)
        if same or similar:
            found[row["id"]] = ("duplicate", same["key"]) if same else (kind, similar["key"])
        elif any(k["key"].lower() == row["id"].lower() for k in known):
            found[row["id"]] = ("key", row["id"])
    return found


def cmd_report(args: argparse.Namespace) -> dict:
    folder = Path(args.dir).expanduser()
    store = records.Store(folder)
    rows = [r for r in store.rows if records.included(r)]
    library = []
    if args.library:
        library, _ = parse_bibtex(Path(args.library).expanduser().read_text(encoding="utf-8-sig"))
    known = library_matches(rows, library)
    pending = [r for r in rows if known.get(r["id"], ("",))[0] != "duplicate"]
    wanted = {r["id"] for r in pending}
    text = "\n".join(m.group(0) for r in pending if (m := records.block(store.bibtex, r["id"])))
    checked = check_bibtex(text)
    target = folder / "exports"
    records.write(target / "import.bib", text)
    lines = [
        "# Informe de importación", "",
        f"- Generado: {records.now()}",
        f"- Referencias incluidas: {len(rows)}",
        f"- Listas para importar: {len(pending)} (`import.bib`, junto a este informe)",
        f"- Comparadas con la biblioteca: {'sí' if args.library else 'no se indicó --library'}",
        "", "## Ya están en la biblioteca", "",
    ]  # fmt: skip
    lines += [f"- {i} = {k}" for i, (kind, k) in known.items() if kind == "duplicate"] or [
        "Ninguna."
    ]
    lines += ["", "## Revisar antes de importar", ""]
    review = [
        f"- {i}: " + ("clave ya usada por otra obra" if kind == "key" else f"{kind} de {k}")
        for i, (kind, k) in known.items() if kind != "duplicate"
    ]  # fmt: skip
    review += [f"- {p['key']}: {'; '.join(p['problems'])}" for p in checked["incomplete"]]
    review += [
        f"- {r['id']}: metadatos {r.get('verification_status') or 'pendiente'}"
        for r in pending if r.get("verification_status") != "verificado"
    ]  # fmt: skip
    lines += review or ["Nada."]
    lines += ["", "## Pendientes de importar", ""]
    lines += [f"- {r['id']}: {r['title']} ({r['year']})" for r in pending] or ["Ninguna."]
    lines += ["", "Pliego → Biblioteca → Importar → suelta `import.bib` y revisa cada fila.", ""]
    records.write(target / "import-report.md", "\n".join(lines))
    return {
        "ok": checked["ok"], "bib": str(target / "import.bib"),
        "report": str(target / "import-report.md"), "ready": sorted(wanted),
        "in_library": {i: k for i, (kind, k) in known.items() if kind == "duplicate"},
        "review": review,
    }  # fmt: skip


LEVEL = {"texto completo": "full-text", "abstract": "abstract"}


def cmd_proposal(args: argparse.Namespace) -> dict:
    """The ``items`` of Pliego's propose_reference_import, taken from the records."""
    folder = Path(args.dir).expanduser()
    store = records.Store(folder)
    ids = args.ids or [r["id"] for r in store.rows if records.included(r)]
    if len(ids) > 25:
        raise Invalid(f"{len(ids)} referencias: propón lotes de hasta 25")
    items = []
    for key in ids:
        row = next((r for r in store.rows if r["id"] == key), None)
        entry = records.block(store.bibtex, key)
        if row is None or entry is None or not records.included(row):
            raise Invalid(f"{key} no existe o no está incluida")
        data = records.load_sidecar(folder, key)
        source = {"database": row.get("database") or "No indicada"}
        if row.get("url", "").startswith("https://"):  # all Pliego accepts
            source["url"] = row["url"]
        item = {
            "bibtex": entry.group(0).strip(),
            "source": source,
            "classification": data.get("classification") or row.get("relevance"),
            "relevance_reason": (row.get("relevance_justification") or "")[:500],
            "analysis_level": LEVEL.get(
                row.get("review_status", ""), data.get("evidence_level") or "abstract"
            ),
            "verification_status": "verified"
            if row.get("verification_status") == "verificado" else "pending",
        }  # fmt: skip
        items.append({k: v for k, v in item.items() if v})
    return {"items": items}


def main(argv: list | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("convert", help="lee una exportación BibTeX, RIS o CSV y marca duplicados")
    p.add_argument("dir")
    p.add_argument("file")
    p.add_argument("--database", default="", help="plataforma de origen")
    p.set_defaults(run=cmd_convert)
    p = sub.add_parser("check", help="comprueba un archivo BibTeX")
    p.add_argument("file")
    p.set_defaults(run=cmd_check)
    p = sub.add_parser("report", help="prepara exports/import.bib y exports/import-report.md")
    p.add_argument("dir")
    p.add_argument("--library", help="BibTeX exportado de la biblioteca, para comparar")
    p.set_defaults(run=cmd_report)
    p = sub.add_parser("proposal", help="items para propose_reference_import de Pliego")
    p.add_argument("dir")
    p.add_argument("ids", nargs="*")
    p.set_defaults(run=cmd_proposal)
    args = parser.parse_args(argv)
    try:
        result = args.run(args)
    except (Invalid, OSError, ValueError) as exc:
        print(f"No se escribió nada. {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result.get("ok", True) else 1


if __name__ == "__main__":
    sys.exit(main())
