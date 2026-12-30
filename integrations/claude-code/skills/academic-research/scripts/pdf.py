# /// script
# requires-python = ">=3.9"
# dependencies = ["pypdfium2==5.16.1", "pillow==13.0.0"]
# ///
"""Read academic PDFs page by page: text, places, tables, figures and references.

    uv run --script pdf.py info article.pdf

The PDF is opened read-only and never changed; no script or form in it is run. "page" is always the
physical page, from 1; "printed" is the number the document gives that page, when it says so.
"""

from __future__ import annotations

import argparse
import difflib
import json
import re
import sys
from pathlib import Path

import pypdfium2 as pdfium

sys.path.insert(0, str(Path(__file__).resolve().parent))
import records  # noqa: E402

MIN_CHARS = 40  # a page with less text than this has no usable text
CAPTION = re.compile(
    r"^\s*((?:table|tabla|fig(?:ure|ura|\.)?)\s*\.?\s*(?:\d+|[ivxlc]+))\b\s*[.:|\-–—]?\s*(.*)$",
    re.I,
)
HEADING = re.compile(
    r"^\s*(?:(?:\d{1,2}(?:\.\d{1,2}){0,3}|[IVX]{1,5}|[A-H])\.?\s+)([A-ZÁÉÍÓÚÑ][^.!?]{2,80})$"
)
PLAIN_HEADING = re.compile(
    r"^\s*(abstract|resumen|introduction|introducción|related work|background|methodology|methods?|"
    r"results?|resultados|discussion|discusión|conclusions?|conclusiones|limitations|"
    r"acknowledge?ments?|references|referencias|bibliography|bibliografía)\s*$", re.I
)  # fmt: skip
REFERENCES = re.compile(
    r"^\s*(?:(?:\d+|[IVX]+)\.?\s+)?(references|referencias|bibliography|bibliografía)\s*$", re.I
)


class Unreadable(Exception):
    def __init__(self, status: str, message: str) -> None:
        super().__init__(message)
        self.status = status


class Document:
    def __init__(self, path: Path) -> None:
        self.path = path
        if not path.is_file():
            raise Unreadable("missing", f"No existe {path}")
        with path.open("rb") as f:
            if b"%PDF-" not in f.read(1024):
                raise Unreadable("damaged", "No es un PDF (¿una página web guardada?)")
        try:
            self.pdf = pdfium.PdfDocument(path)
            self.count = len(self.pdf)
        except pdfium.PdfiumError as exc:
            if "password" in str(exc).lower():
                raise Unreadable("protected", "Protegido con contraseña") from None
            raise Unreadable("damaged", f"No se puede abrir: {exc}") from None
        if not self.count:
            raise Unreadable("damaged", "No tiene páginas")

    def text(self, n: int) -> str:
        try:
            page = self.pdf[n - 1]
            raw = page.get_textpage().get_text_bounded()
        except pdfium.PdfiumError as exc:
            raise Unreadable("damaged", f"Página {n} dañada: {exc}") from None
        # PDFium replaces a hyphen at the end of a line, and the line break, with U+FFFE or U+0002
        return (
            re.sub(r"[\ufffe\x02](?:\r?\n)?", "-\n", raw).replace("\r\n", "\n").replace("\r", "\n")
        )

    def printed(self, n: int) -> str | None:
        label = self.pdf.get_page_label(n - 1)
        if label and label != str(n):
            return label
        lines = [line.strip() for line in self.text(n).splitlines() if line.strip()]
        for line in [*lines[:2], *lines[-2:]]:
            if re.fullmatch(r"\d{1,5}", line):
                return line
        return label or None

    def pages(self, spec: str | None) -> list:
        if not spec:
            return list(range(1, self.count + 1))
        out = []
        for part in spec.split(","):
            m = re.fullmatch(r"\s*(\d+)(?:-(\d+))?\s*", part)
            if not m:
                raise ValueError(f"Páginas no válidas: {spec}")
            a, b = int(m.group(1)), int(m.group(2) or m.group(1))
            if not 1 <= a <= b <= self.count:
                raise ValueError(f"El PDF tiene {self.count} páginas; se pidió {part.strip()}")
            out += range(a, b + 1)
        return out

    def lines(self) -> list:
        return [(n, line.strip()) for n in range(1, self.count + 1)
                for line in self.text(n).splitlines() if line.strip()]  # fmt: skip


def flat(text: str) -> str:
    """Comparable text: no hyphens inside words, accents, case or repeated spaces."""
    text = re.sub(r"(?<=\w)[-\u2010\u2011]\s*\n?\s*(?=\w)", "", text)
    text = text.replace("\ufb01", "fi").replace("\ufb02", "fl").replace("\u2019", "'")
    return re.sub(r"\s+", " ", records.fold(text)).strip()


def inspect(path: Path) -> dict:
    """What can be read of a PDF. Never raises: the reason goes in ``status``."""
    try:
        doc = Document(path)
        empty, broken, first = [], [], ""
        for n in range(1, doc.count + 1):
            try:
                text = doc.text(n)
            except Unreadable:
                broken.append(n)
                continue
            if n <= 2:
                first += text + "\n"
            if len(re.sub(r"\s", "", text)) < MIN_CHARS:
                empty.append(n)
    except Unreadable as exc:
        return {"file": str(path), "status": exc.status, "problem": str(exc)}
    readable = doc.count - len(empty) - len(broken)
    status = "ok" if not empty and not broken else "partial" if readable else "no-text"
    if status == "no-text":
        images = any(o.type == pdfium.raw.FPDF_PAGEOBJ_IMAGE for o in doc.pdf[0].get_objects())
        status = "scanned" if images else "no-text"
    doi = re.search(r"\b10\.\d{4,9}/[^\s\"<>{}|]+", first)
    meta = {k.lower(): v for k, v in doc.pdf.get_metadata_dict(skip_empty=True).items()}
    return {
        "file": str(path), "status": status, "pages": doc.count,
        "printed_first": doc.printed(1), "printed_last": doc.printed(doc.count),
        "pages_without_text": empty, "damaged_pages": broken,
        "doi": doi.group(0).rstrip(".,;)") if doi else None,
        "metadata": {k: meta[k] for k in ("title", "author", "creationdate") if k in meta},
        "_first": first,
    }  # fmt: skip


def associate(info: dict, row: dict) -> list:
    """Reasons to doubt that this PDF is that record."""
    if "_first" not in info:
        return []
    found = []
    doi, wanted = info["doi"], records.normalize_doi(row.get("doi") or "")
    head, title = records.squash(info["_first"]), records.squash(row["title"])
    has_title = title in head or any(
        difflib.SequenceMatcher(None, title, head[i : i + len(title)]).ratio() > 0.9
        for i in range(0, min(len(head), 3000), max(1, len(title) // 4))
    )
    if info["status"] in ("scanned", "no-text"):
        found.append("sin texto para comprobar que corresponde al registro")
    elif wanted and doi and records.normalize_doi(doi) != wanted and not has_title:
        found.append(f"el DOI del PDF ({doi}) no es el del registro")
    elif not has_title and not (doi and records.normalize_doi(doi) == wanted):
        found.append("el título del registro no aparece en las dos primeras páginas")
    return found


def expected_pages(bibtex: str, key: str) -> int | None:
    entry = records.block(bibtex, key)
    m = entry and re.search(r"pages\s*=\s*\{(\d+)--(\d+)\}", entry.group(0))
    return int(m.group(2)) - int(m.group(1)) + 1 if m else None


def cmd_info(args: argparse.Namespace) -> dict:
    info = inspect(Path(args.file).expanduser())
    info.pop("_first", None)
    return {"ok": info["status"] in ("ok", "partial"), **info}


def cmd_batch(args: argparse.Namespace) -> dict:
    """The PDFs of a research, each against its record."""
    folder = Path(args.dir).expanduser()
    store = records.Store(folder)
    papers = store.csv.parent / "papers"
    rows = {r["id"]: r for r in store.rows}
    out = []
    for path in sorted(papers.glob("*.pdf")) if papers.is_dir() else []:
        info = inspect(path)
        row = rows.get(path.stem)
        doubts = associate(info, row) if row else ["no hay registro con este id"]
        if not row and info.get("_first"):
            likely = [k for k, r in rows.items() if not associate(info, r)]
            doubts += [f"parece {k}" for k in likely[:3]]
        wanted = expected_pages(store.bibtex, path.stem)
        if wanted and info.get("pages", wanted) < wanted:
            doubts.append(f"incompleto: {info['pages']} páginas de {wanted}")
        out.append({
            "id": path.stem, "status": info["status"], "pages": info.get("pages"),
            "pages_without_text": info.get("pages_without_text", []), "problems": doubts
            + ([info["problem"]] if "problem" in info else []),
        })  # fmt: skip
    have = {o["id"] for o in out}
    return {
        "papers": str(papers),
        "documents": out,
        "without_pdf": [k for k, r in rows.items() if k not in have and records.included(r)],
    }


def cmd_text(args: argparse.Namespace) -> dict:
    doc = Document(Path(args.file).expanduser())
    pages = doc.pages(args.pages)
    out, size = [], 0
    for n in pages:
        text = doc.text(n)
        if out and size + len(text) > args.max_chars:
            break
        size += len(text)
        item = {"page": n, "printed": doc.printed(n), "text": text}
        if len(re.sub(r"\s", "", text)) < MIN_CHARS:
            item["warning"] = "sin texto extraíble: usa render y lee la imagen"
        out.append(item)
    left = pages[len(out) :]
    return {"pages_total": doc.count, "pages": out, "not_returned": left,
            "complete": not args.pages and not left}  # fmt: skip


def cmd_search(args: argparse.Namespace) -> dict:
    doc, wanted, hits = Document(Path(args.file).expanduser()), flat(args.query), []
    if not wanted:
        raise ValueError("Consulta vacía")
    texts = [flat(doc.text(n)) for n in range(1, doc.count + 1)]
    for n, text in enumerate(texts, 1):
        for m in re.finditer(re.escape(wanted), text):
            around = text[max(0, m.start() - 80) : m.end() + 80]
            hits.append({"page": n, "printed": doc.printed(n), "context": around})
        # a sentence that continues on the next page
        if n < doc.count:
            joined = text[-len(wanted) :] + " " + texts[n][: len(wanted)]
            at = joined.find(wanted)
            if 0 <= at < min(len(text), len(wanted)) and at + len(wanted) > len(
                text[-len(wanted) :]
            ):
                hits.append({"page": n, "printed": doc.printed(n), "context": joined,
                             "continues_on": n + 1})  # fmt: skip
    return {"found": bool(hits), "total": len(hits), "hits": hits[: args.max]}


def cmd_outline(args: argparse.Namespace) -> dict:
    """Sections, tables and figures with their page. Found by their wording: check them."""
    doc = Document(Path(args.file).expanduser())
    lines = doc.lines()
    sections = [{"page": n, "title": line} for n, line in lines
                if HEADING.match(line) or PLAIN_HEADING.match(line)]  # fmt: skip
    captions, seen = [], set()
    for i, (n, line) in enumerate(lines):
        m = CAPTION.match(line)
        if not m:
            continue
        label = re.sub(r"\s+", " ", m.group(1))
        rest = m.group(2) or (lines[i + 1][1] if i + 1 < len(lines) else "")
        # "Table 2 shows..." is a mention, not a caption
        if label.lower() in seen or re.match(r"(shows?|lists?|presents?|and|muestra|y)\b", rest):
            continue
        seen.add(label.lower())
        kind = "table" if label.lower().startswith("tab") else "figure"
        captions.append({"kind": kind, "label": label, "page": n, "caption": rest[:200]})
    return {"sections": sections, "captions": captions}


def cmd_references(args: argparse.Namespace) -> dict:
    doc = Document(Path(args.file).expanduser())
    lines = doc.lines()
    start = max((i for i, (_, line) in enumerate(lines) if REFERENCES.match(line)), default=None)
    if start is None:
        return {"found": False, "items": []}
    items: list = []
    for n, line in lines[start + 1 :]:
        if re.match(r"^\s*(\[\d+\]|\d{1,3}\.\s)", line) or not items:
            items.append({"page": n, "text": line})
        elif re.fullmatch(r"\d{1,5}", line):
            continue
        else:
            items[-1]["text"] = re.sub(r"-$", "", items[-1]["text"]) + (
                "" if items[-1]["text"].endswith("-") else " "
            ) + line  # fmt: skip
    for item in items:
        doi = re.search(r"10\.\d{4,9}/[^\s,;]+", item["text"])
        if doi:
            item["doi"] = doi.group(0).rstrip(".")
    return {"found": True, "page": lines[start][0], "total": len(items), "items": items[: args.max]}


def cmd_render(args: argparse.Namespace) -> dict:
    """Pages as images, to read scans, tables and figures by eye."""
    doc = Document(Path(args.file).expanduser())
    pages = doc.pages(args.pages)
    if len(pages) > 10:
        raise ValueError("Hasta 10 páginas por llamada")
    out = Path(args.out).expanduser()
    out.mkdir(parents=True, exist_ok=True)
    images = []
    for n in pages:
        target = out / f"{doc.path.stem}-p{n}.png"
        doc.pdf[n - 1].render(scale=args.dpi / 72).to_pil().save(target)
        images.append(str(target))
    return {"images": images}


def main(argv: list | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)

    def add(name: str, run, help: str, target: str = "file"):  # noqa: A002, ANN001, ANN202
        p = sub.add_parser(name, help=help)
        p.add_argument(target)
        p.set_defaults(run=run)
        return p

    add("info", cmd_info, "estado, páginas, DOI y metadatos")
    add("batch", cmd_batch, "todos los PDF de una investigación y su registro", "dir")
    p = add("text", cmd_text, "texto por páginas")
    p.add_argument("--pages", help="p. ej. 1-3,7")
    p.add_argument("--max-chars", type=int, default=60000)
    p = add("search", cmd_search, "página donde aparece un texto")
    p.add_argument("query")
    p.add_argument("--max", type=int, default=20)
    add("outline", cmd_outline, "secciones, tablas y figuras")
    p = add("references", cmd_references, "bibliografía del artículo")
    p.add_argument("--max", type=int, default=200)
    p = add("render", cmd_render, "páginas como imagen")
    p.add_argument("--pages", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--dpi", type=int, default=130)
    args = parser.parse_args(argv)
    try:
        result = args.run(args)
    except Unreadable as exc:
        print(json.dumps({"ok": False, "status": exc.status, "problem": str(exc)},
                         ensure_ascii=False))  # fmt: skip
        return 1
    except (records.Invalid, OSError, ValueError) as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result.get("ok", True) else 1


if __name__ == "__main__":
    sys.exit(main())
