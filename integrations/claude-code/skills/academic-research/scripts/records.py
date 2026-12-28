#!/usr/bin/env python3
"""Records of a literature search: one CSV and its BibTeX, kept coherent and free of duplicates.

Standard library only; runs with the Python 3.9 of macOS. BibTeX follows the conventions of
Pliego's library (key ``he2016deep``, lowercase fields, LaTeX-safe text).
"""

from __future__ import annotations

import argparse
import csv
import difflib
import io
import json
import os
import re
import sys
import tempfile
import unicodedata
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

COLUMNS = (
    "id title authors year doi url database publication_type journal_or_conference "
    "abstract_available keywords research_area relevance relevance_justification "
    "full_text_available verification_status review_status decision exclusion_reason"
).split()
VALUES = {
    "relevance": {"A", "B", "C", "D", "E", "F"},
    "abstract_available": {"sí", "no"},
    "full_text_available": {"local", "en línea", "no", "sin comprobar"},
    "verification_status": {"verificado", "parcial", "pendiente"},
    "review_status": {"sin revisar", "abstract", "texto completo"},
    "decision": {"incluido", "excluido"},
}
DEFAULTS = {
    "abstract_available": "sí",
    "full_text_available": "sin comprobar",
    "verification_status": "pendiente",
    "review_status": "sin revisar",
    "decision": "incluido",
}
BIB_EXTRA = ("volume", "number", "pages", "publisher", "issn", "isbn")
# CSV column -> BibTeX field (the venue depends on the entry type).
BIB_FROM_CSV = {"title": "title", "authors": "author", "year": "year", "doi": "doi"}
VENUE = {"article": "journal", "inproceedings": "booktitle", "incollection": "booktitle"}
ENTRY_TYPES = {*VENUE, "book", "misc", "phdthesis", "mastersthesis", "techreport"}
STOP = set(
    "a an the on of in for and to with from by at is are towards toward "
    "el la los las un una de del en y hacia".split()
)
ESCAPES = {
    "&": r"\&", "%": r"\%", "#": r"\#", "_": r"\_", "$": r"\$",
    "~": r"\textasciitilde{}", "^": r"\textasciicircum{}",
}  # fmt: skip
SESSION_PARAM = re.compile(
    r"token|ticket|session|^sid$|saml|^state$|^code$|passw|auth|api_?key|jwt|cookie", re.I
)


class Invalid(Exception):
    """The request cannot be applied; nothing was written."""


def fold(text: str) -> str:
    text = text.replace("ß", "ss").replace("ø", "o").replace("Ø", "O").replace("ł", "l")
    return unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()


def squash(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", fold(text)) or text.strip().lower()


def normalize_doi(doi: str) -> str:
    return re.sub(r"^(https?://(dx\.)?doi\.org/|doi:\s*)", "", doi.strip().lower())


def surname(authors: str) -> str:
    first = authors.split(";")[0].strip()
    if "," in first:
        return squash(first.split(",")[0])
    words = first.split()
    if len(words) > 1 and re.fullmatch(r"(\w\.-?)+", words[-1]):  # "Yuvaraj K."
        return squash(words[0])
    return squash(words[-1]) if words else ""


def suggest_id(row: dict, taken: set) -> str:
    words = [re.sub(r"[^a-z0-9]", "", fold(w)) for w in row["title"].split()]
    word = next((w for w in words if len(w) > 1 and w not in STOP), "")
    base = re.sub(r"[^a-z0-9]", "", surname(row["authors"]) + row["year"] + word)[:100]
    base = base or "reference"
    if base not in taken:
        return base
    for suffix in "bcdefghijklmnopqrstuvwxyz":
        if base + suffix not in taken:
            return base + suffix
    raise Invalid(f"No hay clave libre para {base}")


def entry_type(row: dict) -> str:
    kind = fold(row.get("publication_type", ""))
    if "conferenc" in kind or "proceeding" in kind or "congreso" in kind:
        return "inproceedings"
    if "chapter" in kind or "capitulo" in kind:
        return "incollection"
    if "book" in kind or "libro" in kind:
        return "book"
    if "preprint" in kind or "thes" in kind or "tesis" in kind or "report" in kind:
        return "misc"
    return "article"


def escape(value: str) -> str:
    """Braces and backslashes are dropped, so a value can never close its own field."""
    clean = re.sub(r"\s+", " ", re.sub(r"[{}\\]", "", value)).strip()
    return "".join(ESCAPES.get(c, c) for c in clean)


def bib_value(field: str, value: str) -> str:
    if field == "author":
        return " and ".join(escape(a) for a in value.split(";") if a.strip())
    if field == "doi":
        return re.sub(r"[{}\s\\]", "", normalize_doi(value))
    if field == "url":
        return re.sub(r"[{}\s\\]", "", value)
    if field == "pages":
        value = re.sub(r"\s*[-\u2010-\u2015]+\s*", "--", value)
    return escape(value)


def to_bibtex(row: dict, extra: dict) -> str:
    kind = extra.get("type") or entry_type(row)
    fields = [
        ("author", row["authors"]),
        ("title", row["title"]),
        (VENUE.get(kind, "howpublished"), row.get("journal_or_conference", "")),
        ("year", row["year"]),
        *((name, str(extra.get(name) or "")) for name in BIB_EXTRA),
        ("doi", row.get("doi", "")),
    ]
    if not row.get("doi"):
        fields.append(("url", row.get("url", "")))
    if kind == "book":
        fields = [f for f in fields if f[0] != "howpublished"]
    lines = [f"  {n} = {{{bib_value(n, v)}}}," for n, v in fields if v]
    return "\n".join([f"@{kind}{{{row['id']},", *lines, "}"]) + "\n"


def block(bib: str, key: str) -> re.Match | None:
    return re.search(r"^@\w+\{" + re.escape(key) + r",[^\n]*\n.*?^\}\n?", bib, re.M | re.S)


def bib_keys(bib: str) -> list:
    return re.findall(r"^@(?!comment|string|preamble)\w+\{\s*([^,\s]+)\s*,", bib, re.M | re.I)


def write(path: Path, text: str) -> None:
    """Replace the file in one step, so an interruption never leaves it half written."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
            f.write(text)
        os.chmod(tmp, path.stat().st_mode & 0o777 if path.exists() else 0o644)
        os.replace(tmp, path)
    except BaseException:
        os.unlink(tmp)
        raise


class Store:
    def __init__(self, folder: Path) -> None:
        own = folder / "literature" / "articles.csv"
        if own.exists():  # a project with its own layout
            self.csv, self.bib = own, folder / "literature" / "references.bib"
        elif (folder / "screening.csv").exists():
            self.csv = folder / "screening.csv"
            self.bib = folder / "bibliography" / "import.bib"
        else:
            raise Invalid(f"{folder} no es una investigación (falta screening.csv). Usa init.")
        self.raw = list(csv.reader(io.StringIO(self.csv.read_text(encoding="utf-8"))))
        if not self.raw or "id" not in self.raw[0]:
            raise Invalid(f"{self.csv}: cabecera no válida")
        self.columns = self.raw[0]
        self.rows = [dict(zip(self.columns, r)) for r in self.raw[1:] if r]  # noqa: B905 (3.9)
        self.bibtex = self.bib.read_text(encoding="utf-8") if self.bib.exists() else ""

    def save(self) -> None:
        if any(r and len(r) != len(self.columns) for r in self.raw[1:]):
            raise Invalid(f"{self.csv} tiene filas dañadas: ejecuta check y corrígelas antes")
        out = io.StringIO()
        w = csv.DictWriter(out, self.columns, lineterminator="\n")
        w.writeheader()
        w.writerows(self.rows)
        write(self.csv, out.getvalue())
        write(self.bib, self.bibtex)

    def put_entry(self, text: str) -> None:
        head = self.bibtex.rstrip("\n")
        self.bibtex = f"{head}\n\n{text}" if head else text


def included(row: dict) -> bool:
    return row.get("decision", "incluido") != "excluido"


def url_problem(url: str) -> str | None:
    if not url:
        return None
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https"):
        return "la URL debe empezar por http o https"
    if parts.username or parts.password:
        return "la URL contiene credenciales"
    if any(SESSION_PARAM.search(k) for k, _ in parse_qsl(parts.query, keep_blank_values=True)):
        return "la URL contiene datos de sesión; usa la dirección pública del artículo"
    return None


def problems(row: dict) -> list:
    found = [f"falta {c}" for c in ("title", "authors", "year") if not row.get(c)]
    if row.get("year") and not re.fullmatch(r"\d{4}", row["year"]):
        found.append(f"year no válido: {row['year']}")
    for column, allowed in VALUES.items():
        if row.get(column) and row[column] not in allowed:
            found.append(f"{column} no válido: {row[column]}")
    if not included(row) and not row.get("exclusion_reason"):
        found.append("falta exclusion_reason")
    problem = url_problem(row.get("url", ""))
    return [*found, problem] if problem else found


def match(row: dict, rows: list) -> tuple:
    """The same work among ``rows``, or one that looks like it: (duplicate, possible)."""
    doi, title = normalize_doi(row.get("doi", "")), squash(row["title"])
    possible = None
    for other in rows:
        other_doi = normalize_doi(other.get("doi", ""))
        if doi and doi == other_doi:
            return other, None
        other_title = squash(other["title"])
        same_people = surname(row["authors"]) == surname(other["authors"])
        if title == other_title and same_people and row["year"] == other["year"]:
            if not (doi and other_doi):
                return other, None
            possible = other
        elif title == other_title or (
            difflib.SequenceMatcher(None, title, other_title).ratio() >= 0.92
        ):
            possible = other
    return None, possible


def clean(value: object) -> str:
    return "" if value is None else re.sub(r"\s+", " ", str(value)).strip()


def cmd_init(args: argparse.Namespace) -> dict:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", args.id):
        raise Invalid("El identificador admite minúsculas, números y guiones")
    folder = Path(args.root).expanduser() / args.id
    title = args.title or args.id
    for name in ("context", "searches", "bibliography", "papers", "reviews", "synthesis"):
        (folder / name).mkdir(parents=True, exist_ok=True)
    pending = "Pendiente de definir."
    sections = ("Tema", "Objetivo", "Bases académicas", "Periodo", "Criterios de inclusión",
                "Criterios de exclusión", "Idiomas")  # fmt: skip
    steps = ("Última actividad", "Plataformas consultadas", "Totales", "Consultas pendientes",
             "Incidencias", "Siguiente paso")  # fmt: skip
    files = {
        "context/research-context.md": f"# {title}\n"
        + "".join(f"\n## {s}\n\n{pending}\n" for s in sections),
        "screening.csv": ",".join(COLUMNS) + "\n",
        "bibliography/import.bib": "",
        "search-log.md": "# Bitácora de búsquedas\n",
        "progress.md": "# Progreso\n" + "".join(f"\n## {s}\n\nNinguna.\n" for s in steps),
    }
    created = []
    for name, text in files.items():
        if not (folder / name).exists():
            write(folder / name, text)
            created.append(name)
    return {"dir": str(folder), "created": created}


def cmd_add(args: argparse.Namespace) -> dict:
    store = Store(Path(args.dir).expanduser())
    text = sys.stdin.read() if args.file == "-" else Path(args.file).read_text(encoding="utf-8")
    items = json.loads(text)
    if not isinstance(items, list) or not all(isinstance(i, dict) for i in items):
        raise Invalid("Se espera una lista JSON de publicaciones")
    known = {*COLUMNS, *store.columns}
    taken = {r["id"] for r in store.rows} | set(bib_keys(store.bibtex))
    added, duplicates, possible, errors = [], [], [], []
    for n, item in enumerate(items, 1):
        extra = {k: clean(v) for k, v in (item.pop("bib", None) or {}).items()}
        row = {**DEFAULTS, **{k: clean(v) for k, v in item.items()}}
        row["doi"] = re.sub(
            r"^(https?://(dx\.)?doi\.org/|doi:\s*)", "", row.get("doi", ""), flags=re.I
        )
        bad = [f"campo desconocido: {k}" for k in item if k not in known]
        bad += [f"campo bib desconocido: {k}" for k in extra if k not in (*BIB_EXTRA, "type")]
        if extra.get("type") and extra["type"] not in ENTRY_TYPES:
            bad.append(f"tipo BibTeX no válido: {extra['type']}")
        for column in ("title", "authors", "year"):
            row.setdefault(column, "")
        bad += problems(row)
        if not bad and row.get("id"):
            if not re.fullmatch(r"[a-z0-9]+", row["id"]):
                bad.append("id no válido")
        if bad:
            errors.append({"n": n, "title": row["title"], "problems": bad})
            continue
        same, similar = match(row, store.rows)
        if same:
            duplicates.append({"title": row["title"], "kept": same["id"]})
            continue
        if row.get("id") in taken:
            errors.append({"n": n, "title": row["title"], "problems": ["id ya usado"]})
            continue
        row["id"] = row.get("id") or suggest_id(row, taken)
        taken.add(row["id"])
        if not included(row) and "decision" not in store.columns:
            why = "este proyecto no registra excluidos: usa relevance F"
            errors.append({"n": n, "title": row["title"], "problems": [why]})
            continue
        store.rows.append({c: row.get(c, "") for c in store.columns})
        if included(row):
            store.put_entry(to_bibtex(row, extra))
        added.append(row["id"])
        if similar:
            possible.append({"id": row["id"], "similar": similar["id"]})
    if errors:
        raise Invalid(json.dumps({"errors": errors}, ensure_ascii=False, indent=2))
    if added:
        store.save()
    return {"added": added, "duplicates": duplicates, "possible_duplicates": possible,
            "total": len(store.rows)}  # fmt: skip


def cmd_set(args: argparse.Namespace) -> dict:
    store = Store(Path(args.dir).expanduser())
    row = next((r for r in store.rows if r["id"] == args.id), None)
    if row is None:
        raise Invalid(f"No existe {args.id}")
    changes = dict(c.split("=", 1) for c in args.changes if "=" in c)
    if len(changes) != len(args.changes):
        raise Invalid("Cada cambio se escribe campo=valor")
    entry = block(store.bibtex, args.id)
    text = entry.group(0) if entry else None
    extra = {}
    for name, value in changes.items():
        value = clean(value)
        if name == "id" or (name not in store.columns and name not in BIB_EXTRA):
            raise Invalid(f"Campo no modificable: {name}")
        if name in store.columns:
            row[name] = value
        else:
            extra[name] = value
        field = BIB_FROM_CSV.get(name, name if name in BIB_EXTRA else None)
        if name == "journal_or_conference" and text:
            field = VENUE.get(re.match(r"@(\w+)", text).group(1).lower(), "howpublished")
        if text and field:
            head, _, body = text.partition("\n")
            body = re.sub(rf"^\s*{field}\s*=.*\n", "", body, flags=re.M | re.I)
            line = f"  {field} = {{{bib_value(field, value)}}},\n" if value else ""
            text = f"{head}\n{line}{body}"
    bad = problems(row)
    if bad:
        raise Invalid("; ".join(bad))
    if included(row) and text is None:
        store.put_entry(to_bibtex(row, extra))
    elif entry:
        new = text if included(row) else ""
        store.bibtex = store.bibtex[: entry.start()] + new + store.bibtex[entry.end() :]
    store.save()
    return {"id": args.id, "changed": sorted(changes)}


def cmd_check(args: argparse.Namespace) -> dict:
    store = Store(Path(args.dir).expanduser())
    found = [
        f"fila {n}: {len(r)} columnas en vez de {len(store.columns)}"
        for n, r in enumerate(store.raw[1:], 2)
        if r and len(r) != len(store.columns)
    ]
    if not found:
        found += [f"{r['id']}: {p}" for r in store.rows for p in problems(r)]
        for label, values in (
            ("id", [r["id"] for r in store.rows]),
            ("DOI", [normalize_doi(r["doi"]) for r in store.rows if r.get("doi")]),
            ("clave BibTeX", bib_keys(store.bibtex)),
        ):
            found += [
                f"{label} repetido: {v}" for v in sorted({v for v in values if values.count(v) > 1})
            ]
        wanted = {r["id"] for r in store.rows if included(r)}
        keys = set(bib_keys(store.bibtex))
        found += [f"{k}: sin entrada BibTeX" for k in sorted(wanted - keys)]
        found += [f"{k}: en BibTeX pero no incluido en el CSV" for k in sorted(keys - wanted)]
    counts: dict = {}
    for r in store.rows:
        counts[r.get("relevance") or "-"] = counts.get(r.get("relevance") or "-", 0) + 1
    return {"ok": not found, "records": len(store.rows), "relevance": counts, "problems": found}


ADD_HELP = """Añade publicaciones desde una lista JSON (archivo o "-" para stdin). Todo o nada.

Campos: los de la cabecera del CSV. Obligatorios: title, authors (separados por "; "), year.
No indiques id: se asigna. "bib" admite type, volume, number, pages, publisher, issn e isbn.

[{"title": "...", "authors": "Ada Pérez; Li Wei", "year": 2024, "doi": "10.1000/x",
  "url": "https://...", "database": "Scopus", "publication_type": "Conference paper",
  "journal_or_conference": "...", "relevance": "A", "relevance_justification": "...",
  "verification_status": "verificado", "bib": {"pages": "1-8"}}]
"""


def main(argv: list | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("init", help="crea una investigación; no sobrescribe nada")
    p.add_argument("root")
    p.add_argument("id")
    p.add_argument("--title")
    p.set_defaults(run=cmd_init)
    p = sub.add_parser("add", help="añade publicaciones sin duplicados", description=ADD_HELP,
                       formatter_class=argparse.RawDescriptionHelpFormatter)  # fmt: skip
    p.add_argument("dir")
    p.add_argument("file")
    p.set_defaults(run=cmd_add)
    p = sub.add_parser("set", help="corrige campos de una publicación en el CSV y el BibTeX")
    p.add_argument("dir")
    p.add_argument("id")
    p.add_argument("changes", nargs="+", metavar="campo=valor")
    p.set_defaults(run=cmd_set)
    p = sub.add_parser("check", help="comprueba la coherencia del CSV y el BibTeX")
    p.add_argument("dir")
    p.set_defaults(run=cmd_check)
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
