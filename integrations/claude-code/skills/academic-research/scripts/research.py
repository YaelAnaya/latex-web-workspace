#!/usr/bin/env python3
"""The structured memory of a research: sessions, screening, reviews, evidence, gaps, checkpoints.

One JSON file per record under ``<research>/state``, replaced in one step, so an interruption
never leaves one half written. Publications stay in the CSV and BibTeX of ``records.py``; nothing
here repeats them. Data comes as JSON on stdin. Standard library only; Python 3.9 of macOS.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import re
import sys
from pathlib import Path

import exchange
import records
from records import Invalid, now, save_json

CONFIG = Path("~/.config/pliego-research/config.yaml")
MAX_QUOTE = 300

# -- storage -----------------------------------------------------------------------------------


def config(path: Path) -> dict:
    """The two-level subset of YAML that config.yaml uses."""
    found: dict = {}
    section = None
    path = path.expanduser()
    if not path.exists():
        return found
    for line in path.read_text(encoding="utf-8").splitlines():
        m = re.match(r"^(\s*)([\w.-]+):\s*(.*?)\s*(?:\s#.*)?$", line)
        if not m or line.lstrip().startswith("#"):
            continue
        indent, key, value = m.group(1), m.group(2), m.group(3).strip("'\"")
        if not indent:
            section = key
            found[key] = {} if value in ("", "{}") else value
        elif isinstance(found.get(section), dict):
            found[section][key] = value
    return found


def known_researches(path: Path) -> dict:
    """id -> folder of every research: those of the configuration and those in its root."""
    settings = config(path)
    root = Path(
        (settings.get("research") or {}).get("root") or "~/Documents/AcademicResearch"
    ).expanduser()
    found = {}
    if root.is_dir():
        for child in sorted(root.iterdir()):
            if (child / "screening.csv").exists():
                found[child.name] = child
    for name, folder in (settings.get("projects") or {}).items():
        found[name] = Path(folder).expanduser()
    return found


class Research:
    def __init__(self, folder: str) -> None:
        self.dir = Path(folder).expanduser()
        self.store = records.Store(self.dir)
        self.own_layout = self.store.csv.name == "articles.csv"
        self.reviews = self.dir / ("analysis/reviews" if self.own_layout else "reviews")

    def ids(self) -> set:
        return {r["id"] for r in self.store.rows}

    def path(self, kind: str, key: str) -> Path:
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", key):
            raise Invalid(f"Identificador no válido: {key}")
        return self.dir / "state" / kind / f"{key}.json"

    def get(self, kind: str, key: str) -> dict:
        path = self.path(kind, key)
        if not path.exists():
            raise Invalid(f"No existe {kind}/{key}")
        return json.loads(path.read_text(encoding="utf-8"))

    def all(self, kind: str) -> list:
        folder = self.dir / "state" / kind
        return [json.loads(p.read_text(encoding="utf-8")) for p in sorted(folder.glob("*.json"))]

    def put(self, kind: str, data: dict) -> dict:
        safe(data)
        data["updated_at"] = now()
        data.setdefault("created_at", data["updated_at"])
        save_json(self.path(kind, data["id"]), data)
        return data

    def single(self, name: str) -> dict:
        path = self.dir / "state" / f"{name}.json"
        return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


SECRET_KEY = re.compile(r"passw|cookie|token|secret|credential|api_?key|tab_?id", re.I)


def safe(value: object, where: str = "") -> None:
    """Refuse session data: it does not survive the session and must not be on disk."""
    if isinstance(value, dict):
        for k, v in value.items():
            if SECRET_KEY.search(str(k)):
                raise Invalid(f"No se guardan datos de sesión ni de pestañas: {k}")
            safe(v, str(k))
    elif isinstance(value, list):
        for v in value:
            safe(v, where)
    elif isinstance(value, str):
        for url in re.findall(r"https?://[^\s\"'<>)\]]+", value):
            problem = records.url_problem(url)
            if problem:
                raise Invalid(f"{where}: {problem}")


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", records.fold(text)).strip("-")[:60] or "sin-nombre"


def stdin_json(kind: type = dict) -> object:
    data = json.loads(sys.stdin.read() or "null")
    if not isinstance(data, kind):
        raise Invalid("Se espera " + ("una lista" if kind is list else "un objeto") + " JSON")
    return data


def only(data: dict, allowed: tuple) -> None:
    extra = sorted(set(data) - set(allowed))
    if extra:
        raise Invalid(f"Campos desconocidos: {', '.join(extra)}. Admitidos: {', '.join(allowed)}")


def choice(data: dict, field: str, values: tuple, required: bool = False) -> None:
    if data.get(field) is None and not required:
        return
    if data.get(field) not in values:
        raise Invalid(f"{field}: usa {', '.join(values)}")


# -- context -----------------------------------------------------------------------------------

CONTEXT = ("title", "description", "pliego_project", "deadline", "questions", "objectives",
           "technologies", "year_from", "year_to", "inclusion", "exclusion", "languages",
           "databases", "comparison_columns")  # fmt: skip


def cmd_list(args: argparse.Namespace) -> dict:
    out = []
    for name, folder in known_researches(args.config).items():
        item = {"id": name, "dir": str(folder), "exists": folder.is_dir()}
        try:
            r = Research(str(folder))
            item.update(records=len(r.store.rows), next=r.single("checkpoint").get("next"))
        except (Invalid, OSError) as exc:
            item["problem"] = str(exc)
        out.append(item)
    return {"researches": out}


def cmd_locate(args: argparse.Namespace) -> dict:
    found = known_researches(args.config)
    wanted = slug(args.name)
    exact = [k for k in found if slug(k) == wanted]
    if not exact:
        raise Invalid(f"No hay ninguna investigación «{args.name}». Existen: {', '.join(found)}")
    return {"id": exact[0], "dir": str(found[exact[0]])}


def cmd_context(args: argparse.Namespace) -> dict:
    r = Research(args.dir)
    data = r.single("context")
    if args.set:
        changes = stdin_json()
        only(changes, CONTEXT)
        if changes.get("deadline") and not re.fullmatch(r"\d{4}-\d\d-\d\d", changes["deadline"]):
            raise Invalid("deadline: AAAA-MM-DD")
        bound = data.get("pliego_project")
        if bound and changes.get("pliego_project", bound) != bound and not args.rebind:
            raise Invalid(f"Ya está vinculada a «{bound}». Para cambiarla, --rebind")
        data.update(changes)
        data.setdefault("id", slug(r.dir.name))
        safe(data)
        data["updated_at"] = now()
        save_json(r.dir / "state" / "context.json", data)
    documents = (
        [p for p in (r.dir / "context").glob("*.md")] if (r.dir / "context").is_dir() else []
    )
    return {
        "id": data.get("id") or slug(r.dir.name), "dir": str(r.dir), "context": data,
        "missing": [f for f in ("title", "objectives", "databases") if not data.get(f)],
        "read_also": [str(p) for p in [*documents, r.dir / "CLAUDE.md", r.dir / "progress.md"]
                      if p.exists()],
        "progress": progress(r),
    }  # fmt: skip


# -- sessions ----------------------------------------------------------------------------------

STATUS = ("draft", "running", "paused", "completed", "interrupted", "cancelled")
SESSION = ("name", "objective", "databases", "year_from", "year_to", "inclusion", "exclusion",
           "status", "incidents", "pending", "pliego_session")  # fmt: skip
QUERY = ("key", "database", "query", "filters", "platform_total", "examined", "last_record",
         "selected", "discarded", "duplicates", "done", "refutes", "note", "pliego_query",
         "repeat")  # fmt: skip


def cmd_session(args: argparse.Namespace) -> dict:
    r = Research(args.dir)
    if args.action == "list":
        return {"sessions": [session_summary(s) for s in r.all("sessions")]}
    if args.action == "export":
        target = r.dir / "exports" / "search-log.md"
        records.write(target, session_log(r))
        return {"file": str(target)}
    if not args.id:
        raise Invalid("Indica el id de la sesión")
    if args.action == "get":
        return r.get("sessions", args.id)
    data = stdin_json()
    if args.action == "query":
        return record_query(r, r.get("sessions", args.id), data)
    only(data, SESSION)
    choice(data, "status", STATUS)
    exists = r.path("sessions", args.id).exists()
    if args.action == "create" and exists:
        return {"existing": True, **r.get("sessions", args.id)}
    if args.action == "create":
        if not data.get("name") or not data.get("databases"):
            raise Invalid("Una sesión necesita name y databases (las que autorizó el usuario)")
        session = {"id": args.id, "research": slug(r.dir.name), "status": "running", "queries": []}
    else:
        session = r.get("sessions", args.id)
    session.update(data)
    return r.put("sessions", session)


def same_query(a: dict, b: dict) -> bool:
    def norm(q: dict) -> tuple:
        return tuple(
            re.sub(r"\s+", " ", str(q.get(k) or "")).strip().lower()
            for k in ("database", "query", "filters")
        )

    return norm(a) == norm(b)


def record_query(r: Research, session: dict, data: dict) -> dict:
    only(data, QUERY)
    for field in ("key", "database", "query"):
        if not data.get(field):
            raise Invalid(f"Falta {field}")
    if session["status"] in ("completed", "cancelled"):
        raise Invalid(f"La sesión está {session['status']}: reábrela con status running")
    allowed = {records.fold(d) for d in session["databases"]}
    if records.fold(data["database"]) not in allowed:
        raise Invalid(f"{data['database']} no está entre las bases autorizadas de la sesión")
    current = next((q for q in session["queries"] if q["key"] == data["key"]), None)
    if current and not same_query(current, data):
        raise Invalid(f"{data['key']} ya identifica otra consulta")
    if not current and not data.pop("repeat", False):
        for other in r.all("sessions"):
            for q in other["queries"]:
                if same_query(q, data):
                    raise Invalid(
                        f"Consulta ya ejecutada: {q['key']} de {other['id']} ({q['executed_at']}). "
                        "Con repeat: true se registra de nuevo"
                    )
    query = current or {"executed_at": now(), "examined": 0}
    query.update(data)
    query.pop("repeat", None)
    total, examined = query.get("platform_total"), query["examined"]
    for n in (total, examined):
        if n is not None and (not isinstance(n, int) or n < 0):
            raise Invalid("platform_total y examined son enteros")
    if total is not None and examined > total:
        raise Invalid("examined no puede superar platform_total")
    unknown = sorted(set(query.get("selected", [])) - r.ids())
    if unknown:
        raise Invalid(f"Seleccionadas que no están registradas: {', '.join(unknown)}")
    if not current:
        session["queries"].append(query)
    r.put("sessions", session)
    return {"session": session["id"], "updated": bool(current), "query": query}


def session_summary(s: dict) -> dict:
    q = s["queries"]
    return {
        "id": s["id"], "name": s["name"], "status": s["status"], "databases": s["databases"],
        "queries": len(q), "unfinished": [x["key"] for x in q if x.get("done") is False],
        "platform_results": sum(x.get("platform_total") or 0 for x in q),
        "examined": sum(x["examined"] for x in q),
        "selected": len({i for x in q for i in x.get("selected", [])}),
        "updated_at": s["updated_at"],
    }  # fmt: skip


def session_log(r: Research) -> str:
    lines = ["# Registro de búsquedas", ""]
    for s in r.all("sessions"):
        period = "–".join(str(s.get(k) or "…") for k in ("year_from", "year_to"))
        lines += [
            f"## {s['name']} (`{s['id']}`)", "",
            f"- Estado: {s['status']}", f"- Objetivo: {s.get('objective') or 'No indicado'}",
            f"- Bases autorizadas: {', '.join(s['databases'])}", f"- Periodo: {period}",
            f"- Inclusión: {s.get('inclusion') or 'No indicada'}",
            f"- Exclusión: {s.get('exclusion') or 'No indicada'}",
            f"- Incidencias: {s.get('incidents') or 'Ninguna'}", "",
        ]  # fmt: skip
        for q in s["queries"]:
            total = q.get("platform_total")
            lines += [
                f"### {q['key']} · {q['executed_at'][:10]} · {q['database']}", "",
                f"- Consulta exacta: `{q['query']}`", f"- Filtros: {q.get('filters') or 'Ninguno'}",
                f"- Resultados que indicó el buscador: {'no visto' if total is None else total}",
                f"- Registros examinados: {q['examined']}",
                f"- Seleccionados: {', '.join(q.get('selected', [])) or 'ninguno'}",
                f"- Descartados: {show(q.get('discarded'))}",
                f"- Duplicados: {show(q.get('duplicates'))}",
                f"- Nota: {q.get('note') or 'Ninguna'}", "",
            ]  # fmt: skip
    return "\n".join(lines)


def show(value: object) -> str:
    if not value:
        return "ninguno"
    if isinstance(value, list):
        return "; ".join(
            " — ".join(str(x) for x in v.values()) if isinstance(v, dict) else str(v) for v in value
        )
    return str(value)


# -- screening ---------------------------------------------------------------------------------

CLASSES = ("direct_background", "theoretical_foundation", "methodology",
           "technological_reference", "complementary", "contradictory_evidence",
           "low_relevance")  # fmt: skip
RELEVANCE = dict(zip("ABCDEF", (c for c in CLASSES if c != "contradictory_evidence")))  # noqa: B905
LEVELS = ("title", "abstract", "full-text")
SCREEN = ("id", "decision", "justification", "criterion", "evidence_level", "question",
          "classification", "relevance", "relation")  # fmt: skip
RELATIONS = ("preprint", "published", "correction", "extended", "related", "possible", "distinct")


def classification(row: dict, data: dict) -> str:
    if data.get("classification"):
        return data["classification"]
    if (row.get("relevance_justification") or "").startswith("Contradice:"):
        return "contradictory_evidence"
    return RELEVANCE.get(row.get("relevance", ""), "")


def cmd_screen(args: argparse.Namespace) -> dict:
    r = Research(args.dir)
    if args.action == "save":
        return save_screening(r, stdin_json(list))
    out = []
    for row in r.store.rows:
        data = records.load_sidecar(r.dir, row["id"])
        excluded = not records.included(row) or (r.own_layout and row.get("relevance") == "F")
        out.append({
            "id": row["id"], "title": row["title"], "year": row["year"], "doi": row.get("doi", ""),
            "decision": "excluido" if excluded else "incluido",
            "classification": classification(row, data),
            "relevance": row.get("relevance", ""),
            "justification": row.get("exclusion_reason") or row.get("relevance_justification", ""),
            "criterion": data.get("criterion", ""), "question": data.get("question", ""),
            "evidence_level": data.get("evidence_level", ""),
            "relations": "; ".join(f"{x['kind']}:{x['to']}" for x in data.get("relations", [])),
            "sources": "; ".join(sorted({
                s.get("database", "") for s in data.get("sources", [])
            } | {row.get("database", "")} - {""})),
            "verification_status": row.get("verification_status", ""),
            "review_status": row.get("review_status", ""),
            "screened": bool(data.get("screened_at")),
        })  # fmt: skip
    if args.action == "export":
        text = io.StringIO()
        w = csv.DictWriter(text, list(out[0]) if out else ["id"], lineterminator="\n")
        w.writeheader()
        w.writerows(out)
        target = r.dir / "exports" / "screening.csv"
        records.write(target, text.getvalue())
        return {"file": str(target), "records": len(out)}
    keep = [o for o in out if (not args.decision or o["decision"] == args.decision)
            and (not args.classification or o["classification"] == args.classification)
            and (not args.unscreened or not o["screened"])]  # fmt: skip
    return {"total": len(keep), "candidates": keep}


def save_screening(r: Research, items: list) -> dict:
    changed = []
    for item in items:
        only(item, SCREEN)
        key = item.get("id")
        if key not in r.ids():
            raise Invalid(f"No existe {key}")
        choice(item, "decision", ("incluido", "excluido"), required=True)
        choice(item, "evidence_level", LEVELS, required=True)
        choice(item, "classification", CLASSES)
        for field in ("justification", "criterion"):
            if not item.get(field):
                raise Invalid(f"{key}: falta {field}")
        change = {"relevance_justification": item["justification"]}
        if item.get("relevance"):
            change["relevance"] = item["relevance"]
        elif item.get("classification") in RELEVANCE.values():
            change["relevance"] = next(
                k for k, v in RELEVANCE.items() if v == item["classification"]
            )
        if "decision" in r.store.columns:
            change["decision"] = item["decision"]
            change["exclusion_reason"] = (
                item["justification"] if item["decision"] == "excluido" else ""
            )
        elif item["decision"] == "excluido":
            change["relevance"] = "F"  # this layout keeps the excluded ones as F
        relation = item.get("relation")
        if relation:
            only(relation, ("kind", "to"))
            choice(relation, "kind", RELATIONS, required=True)
            if relation.get("to") not in r.ids() or relation["to"] == key:
                raise Invalid(f"{key}: relation.to debe ser otra publicación registrada")
        records.update(r.store, key, change)
        data = records.load_sidecar(r.dir, key)
        for field in ("criterion", "evidence_level", "question", "classification"):
            if item.get(field):
                data[field] = item[field]
        if relation:
            others = [x for x in data.get("relations", []) if x["to"] != relation["to"]]
            data["relations"] = [*others, relation]
        data["screened_at"] = now()
        safe(data)
        changed.append(data)
    r.store.save()
    for data in changed:
        save_json(records.sidecar(r.dir, data["id"]), data)
    return {"saved": [d["id"] for d in changed]}


# -- reviews -----------------------------------------------------------------------------------

REPORTED = {
    "problem": "Problema científico", "objective": "Objetivo", "hypothesis": "Hipótesis reportada",
    "methodology": "Metodología", "contribution": "Aportación", "architecture": "Arquitectura",
    "hardware": "Hardware", "software": "Software", "datasets": "Datasets", "models": "Modelos",
    "variables": "Variables experimentales", "baselines": "Baselines", "metrics": "Métricas",
    "limitations": "Limitaciones declaradas", "future_work": "Trabajo futuro",
}  # fmt: skip
ASSESSMENT = {
    "relation": "Relación con el proyecto", "observed_limitations": "Limitaciones observadas",
    "contradictory": "Evidencia contradictoria", "opportunities": "Oportunidades",
    "inferences": "Inferencias", "hypotheses": "Hipótesis",
}  # fmt: skip
NOT_REPORTED = "No reportado"
ACCESS = ("full-text", "partial", "abstract")
REVIEW = ("id", "source", "access", "pages_total", "pages_read", "reported", "results", "extra",
          "assessment", "verification")  # fmt: skip


def located(label: str, item: object, access: str, total: int | None) -> dict:
    """``{"value", "loc", "page"}``; a value read in the document says where it is."""
    if item in (None, "", NOT_REPORTED):
        return {"value": NOT_REPORTED}
    if not isinstance(item, dict) or not item.get("value"):
        raise Invalid(f'{label}: escribe {{"value": "...", "loc": "p. 5, Tabla 3", "page": 5}}')
    only(item, ("value", "loc", "page"))
    if item["value"] == NOT_REPORTED:
        return {"value": NOT_REPORTED}
    if access == "abstract":
        return {"value": item["value"], "loc": item.get("loc") or "abstract"}
    page = item.get("page")
    if not item.get("loc") or not isinstance(page, int):
        raise Invalid(f"{label}: falta loc o page (página física del PDF)")
    if page < 1 or (total and page > total):
        raise Invalid(f"{label}: la página {page} no existe en el documento")
    return item


def cmd_review(args: argparse.Namespace) -> dict:
    r = Research(args.dir)
    if args.action == "list":
        done = {x["id"]: x for x in r.all("reviews")}
        order = {"A": 0, "B": 1, "C": 2, "D": 3, "E": 4}
        papers = r.store.csv.parent / "papers"
        todo = [
            {"id": x["id"], "relevance": x.get("relevance", ""), "title": x["title"],
             "pdf": (papers / f"{x['id']}.pdf").exists(),
             "current": done.get(x["id"], {}).get("access")}
            for x in r.store.rows
            if records.included(x) and x.get("relevance") != "F"
            and done.get(x["id"], {}).get("access") != "full-text"
        ]  # fmt: skip
        todo.sort(key=lambda x: (not x["pdf"], order.get(x["relevance"], 5)))
        return {
            "reviews": [{"id": k, "access": v["access"], "updated_at": v["updated_at"]}
                        for k, v in done.items()],
            "todo": todo,
        }  # fmt: skip
    if args.action == "get":
        if not args.id:
            raise Invalid("Indica el id")
        return r.get("reviews", args.id)
    data = stdin_json()
    only(data, REVIEW)
    key = data.get("id") or args.id
    if key not in r.ids():
        raise Invalid(f"{key} no está registrada: añádela antes con records.py")
    choice(data, "access", ACCESS, required=True)
    access, total = data["access"], data.get("pages_total")
    if access != "abstract" and not (isinstance(total, int) and data.get("pages_read")):
        raise Invalid("Indica pages_total y pages_read (por ejemplo 1-12)")
    if access == "full-text" and pages_in(data["pages_read"]) != set(range(1, total + 1)):
        raise Invalid("full-text exige haber leído todas las páginas; si no, usa partial")
    path = r.path("reviews", key)
    before = r.get("reviews", key) if path.exists() else None
    if before and not args.replace:
        rank = ACCESS.index
        if rank(access) >= rank(before["access"]):
            raise Invalid(
                f"Ya hay una ficha {before['access']} de {key}. Con --replace se sustituye"
            )
    reported = data.get("reported") or {}
    only(reported, tuple(REPORTED))
    assessment = data.get("assessment") or {}
    only(assessment, tuple(ASSESSMENT))
    results = []
    for n, res in enumerate(data.get("results") or [], 1):
        only(res, ("metric", "value", "conditions", "loc", "page", "derived"))
        if not res.get("metric"):
            raise Invalid(f"results[{n}]: falta metric")
        place = located(
            f"results[{n}]",
            {k: res[k] for k in ("value", "loc", "page") if k in res},
            access,
            total,
        )
        results.append({"metric": res["metric"], "conditions": res.get("conditions", NOT_REPORTED),
                        "derived": bool(res.get("derived")), **place})  # fmt: skip
    review = {
        "id": key, "source": data.get("source", ""), "access": access,
        "pages_total": total, "pages_read": data.get("pages_read"),
        "reported": {f: located(f, reported.get(f), access, total) for f in REPORTED},
        "results": results,
        "extra": {k: located(k, v, access, total) for k, v in (data.get("extra") or {}).items()},
        "assessment": assessment,
        "verification": {"by_agent": data.get("verification") or "sin comprobar",
                         "by_researcher": False},
    }  # fmt: skip
    if before:
        review["created_at"] = before["created_at"]
    r.put("reviews", review)
    status = "texto completo" if access == "full-text" else "abstract"
    records.update(r.store, key, {"review_status": status})
    r.store.save()
    target = r.reviews / f"{key}.md"
    result = {"saved": key, "access": access, "json": str(path), "markdown": str(target)}
    if r.own_layout:
        result["next"] = "escribe la ficha Markdown con la plantilla del proyecto"
    else:
        records.write(target, review_markdown(r, review))
    return result


def pages_in(spec: str) -> set:
    pages: set = set()
    for part in str(spec).split(","):
        m = re.fullmatch(r"\s*(\d+)(?:\s*[-–]\s*(\d+))?\s*", part)
        if not m:
            raise Invalid(f"pages_read no válido: {spec}")
        pages |= set(range(int(m.group(1)), int(m.group(2) or m.group(1)) + 1))
    return pages


def cell(item: dict) -> str:
    loc = f" ({item['loc']})" if item.get("loc") else ""
    return re.sub(r"\s+", " ", f"{item['value']}{loc}").replace("|", "\\|")


def review_markdown(r: Research, x: dict) -> str:
    row = next(i for i in r.store.rows if i["id"] == x["id"])
    scope = {
        "full-text": "documento completo",
        "abstract": "abstract",
        "partial": f"páginas {x['pages_read']} de {x['pages_total']}",
    }[x["access"]]
    lines = [
        f"# {row['title']}", "",
        f"- **Referencia:** [@{x['id']}] {row['authors']} ({row['year']}). "
        f"{row.get('journal_or_conference', '')}. {row.get('doi', '')}",
        f"- **Alcance:** {scope}", f"- **Fecha de análisis:** {x['updated_at'][:10]}",
        f"- **Relevancia:** {row.get('relevance') or 'sin clasificar'}",
        "- **Verificado por el investigador:** "
        + ("sí" if x["verification"]["by_researcher"] else "no"),
        "", "## Contenido del artículo (según los autores)", "",
    ]  # fmt: skip
    for field, label in REPORTED.items():
        lines += [f"### {label}", "", cell(x["reported"][field]), ""]
    for label, item in x["extra"].items():
        lines += [f"### {label}", "", cell(item), ""]
    lines += ["### Resultados", ""]
    if x["results"]:
        lines += ["| Métrica | Resultado | Condiciones | Localización |", "|---|---|---|---|"]
        for res in x["results"]:
            value = res["value"] + (" (calculado en el análisis)" if res["derived"] else "")
            cells = (res["metric"], value, res["conditions"], res.get("loc", ""))
            lines.append("| " + " | ".join(str(c).replace("|", "\\|") for c in cells) + " |")
    else:
        lines.append(NOT_REPORTED)
    lines += ["", "## Valoración para la investigación (interpretación)", ""]
    for field, label in ASSESSMENT.items():
        lines += [f"### {label}", "", str(x["assessment"].get(field) or "Sin anotar"), ""]
    return "\n".join(lines)


# -- evidence ----------------------------------------------------------------------------------

EVIDENCE = ("reference", "claim", "page", "section", "figure", "synthesis", "quote",
            "interpretation", "type", "verification", "relation", "topics")  # fmt: skip
TYPES = ("supporting", "contradictory", "contextual", "methodological", "limitation")
CHECKED = ("abstract-only", "located")
STOP = records.STOP | set(
    "que se es son por para con no como mas su sus al lo o or be can that this which not".split()
)


def words(text: str) -> set:
    return {
        w[:6] for w in re.findall(r"[a-z0-9]+", records.fold(text)) if len(w) > 2 and w not in STOP
    }


def cmd_evidence(args: argparse.Namespace) -> dict:
    r = Research(args.dir)
    if args.action == "save":
        return {"saved": [save_evidence(r, e) for e in stdin_json(list)]}
    if args.action == "get":
        return r.get("evidence", args.text or "")
    if args.action == "confirm":
        # A person, at a terminal. The agent's commands have none.
        if not sys.stdin.isatty():
            raise Invalid("Solo el investigador confirma una evidencia, desde su terminal")
        data = r.get("evidence", args.text or "")
        print(f"{data['reference']}, p. {data.get('page')}: {data['claim']}\n{data['synthesis']}")
        if input("¿La comprobaste en el documento? [s/N] ").strip().lower() != "s":
            raise Invalid("Sin confirmar")
        data["verified_by_researcher"] = True
        return r.put("evidence", data)
    found = [
        e for e in r.all("evidence")
        if (not args.reference or e["reference"] == args.reference)
        and (not args.type or e["type"] == args.type)
        and (not args.topic or slug(args.topic) in {slug(t) for t in e.get("topics", [])})
    ]  # fmt: skip
    if args.action == "list":
        return {"total": len(found), "evidence": found}
    wanted = words(args.text or "")
    if not wanted:
        raise Invalid("Indica qué buscar")
    ranked = []
    for e in found:
        text = " ".join(str(e.get(k) or "") for k in ("claim", "synthesis", "interpretation"))
        share = len(wanted & words(text + " " + " ".join(e.get("topics", [])))) / len(wanted)
        if share >= 0.34:
            ranked.append({"match": round(share, 2), **e})
    ranked.sort(key=lambda e: -e["match"])
    result: dict = {"total": len(ranked), "evidence": ranked}
    if args.action == "claim":
        result = {
            "claim": args.text,
            "verdict": verdict(ranked),
            **result,
            "note": "Coincidencia de palabras: lee cada evidencia antes de citarla.",
        }
    return result


def verdict(ranked: list) -> str:
    strong = [e for e in ranked if e["match"] >= 0.5]
    support = [e for e in strong if e["type"] in ("supporting", "methodological")]
    against = [e for e in strong if e["type"] in ("contradictory", "limitation")]
    if support and against:
        return "disputed"
    if against:
        return "contradicted"
    if not support:
        return "insufficient"
    return "candidate-support" if any(e["verification"] == "located" for e in support) else "weak"


def save_evidence(r: Research, data: dict) -> dict:
    only(data, EVIDENCE)
    ref = data.get("reference")
    if ref not in r.ids():
        raise Invalid(f"{ref} no está registrada: no se admiten referencias inexistentes")
    for field in ("claim", "synthesis"):
        if not data.get(field):
            raise Invalid(f"Falta {field}")
    choice(data, "type", TYPES, required=True)
    choice(data, "verification", CHECKED, required=True)
    if len(data.get("quote") or "") > MAX_QUOTE:
        raise Invalid(f"El extracto supera {MAX_QUOTE} caracteres: sintetiza")
    page = data.get("page")
    if data["verification"] == "located" and not (isinstance(page, int) and page > 0):
        raise Invalid("located exige la página física del PDF")
    review = r.path("reviews", ref)
    if page and review.exists():
        total = r.get("reviews", ref).get("pages_total")
        if total and page > total:
            raise Invalid(f"{ref} tiene {total} páginas")
    existing = [e for e in r.all("evidence") if e["reference"] == ref]
    for e in existing:
        if records.squash(e["claim"]) == records.squash(data["claim"]) and e.get("page") == page:
            return {"id": e["id"], "existing": True}
    numbers = [int(e["id"].rsplit("-", 1)[1]) for e in existing]
    key = f"ev-{ref}-{max(numbers, default=0) + 1:02d}"
    r.put("evidence", {"id": key, **data, "verified_by_researcher": False})
    return {"id": key, "existing": False}


# -- gaps --------------------------------------------------------------------------------------

GAP = ("id", "description", "problem", "supporting", "challenging", "related", "limitations",
       "unknowns", "originality", "feasibility", "method", "variables", "baselines", "risks",
       "refutation_queries", "status")  # fmt: skip
GAP_STATUS = ("candidate", "challenged", "substantiated", "refuted")
GAP_LABELS = {
    "problem": "Problema", "status": "Estado", "supporting": "Evidencia a favor",
    "challenging": "Evidencia en contra", "related": "Publicaciones", "unknowns": "Por conocer",
    "originality": "Originalidad potencial", "feasibility": "Viabilidad", "method": "Método",
    "variables": "Variables", "baselines": "Baselines", "risks": "Riesgos",
}  # fmt: skip


def cmd_gap(args: argparse.Namespace) -> dict:
    r = Research(args.dir)
    if args.action == "list":
        return {"gaps": r.all("gaps")}
    if args.action == "get":
        return r.get("gaps", args.id or "")
    if args.action == "compare":
        gaps = r.all("gaps")
        if not gaps:
            raise Invalid("No hay brechas guardadas")
        head = ["Criterio", *(g["id"] for g in gaps)]
        body = [[label, *(show(g.get(f)) if g.get(f) else "Sin anotar" for g in gaps)]
                for f, label in GAP_LABELS.items()]  # fmt: skip
        return export_table(r, "alternatives", head, body, args.format, "Comparación de brechas")
    data = stdin_json()
    only(data, GAP)
    key = data.get("id") or slug(data.get("description", ""))
    path = r.path("gaps", key)
    gap = {**(r.get("gaps", key) if path.exists() else {"status": "candidate"}), **data, "id": key}
    choice(gap, "status", GAP_STATUS)
    for field in ("description", "problem"):
        if not gap.get(field):
            raise Invalid(f"Falta {field}")
    evidence = {e["id"]: e for e in r.all("evidence")}
    for field in ("supporting", "challenging"):
        unknown = [e for e in gap.get(field) or [] if e not in evidence]
        if unknown:
            raise Invalid(f"{field}: evidencias inexistentes: {', '.join(unknown)}")
    unknown = sorted(set(gap.get("related") or []) - r.ids())
    if unknown:
        raise Invalid(f"related: publicaciones no registradas: {', '.join(unknown)}")
    queries = {f"{s['id']}/{q['key']}": q for s in r.all("sessions") for q in s["queries"]}
    for q in gap.get("refutation_queries") or []:
        if q not in queries:
            raise Invalid(f"refutation_queries: no existe {q} (usa <sesión>/<consulta>)")
    if gap["status"] == "substantiated":
        tried = [queries[q] for q in gap.get("refutation_queries") or []]
        if not any(q.get("refutes") and q["examined"] for q in tried):
            raise Invalid(
                "substantiated exige una consulta con refutes: true y registros examinados"
            )
        support = [evidence[e] for e in gap.get("supporting") or []]
        if not any(e["verification"] == "located" for e in support):
            raise Invalid("substantiated exige evidencia localizada en el texto completo")
        if "challenging" not in gap:
            raise Invalid("Indica challenging, aunque sea [], tras la búsqueda de refutación")
    r.put("gaps", gap)
    return gap


# -- matrix ------------------------------------------------------------------------------------

TEX = {"\\": r"\textbackslash{}", "&": r"\&", "%": r"\%", "$": r"\$", "#": r"\#", "_": r"\_",
       "{": r"\{", "}": r"\}", "~": r"\textasciitilde{}", "^": r"\textasciicircum{}",
       "<": r"\textless{}", ">": r"\textgreater{}", "±": r"$\pm$", "×": r"$\times$",
       "≤": r"$\leq$", "≥": r"$\geq$", "µ": r"$\mu$", "μ": r"$\mu$", "→": r"$\rightarrow$",
       "≈": r"$\approx$", "−": "--"}  # fmt: skip


def tex(text: str) -> str:
    return "".join(TEX.get(c, c) for c in str(text))


def export_table(r: Research, name: str, head: list, body: list, fmt: str, caption: str) -> dict:
    if fmt == "csv":
        out = io.StringIO()
        csv.writer(out, lineterminator="\n").writerows([head, *body])
        text = out.getvalue()
    elif fmt == "tex":
        width = round(0.94 / len(head), 3)
        column = rf">{{\raggedright\arraybackslash}}p{{{width}\linewidth}}"

        def line(cells: list) -> str:
            done = [c[1:] if c.startswith("\0") else tex(c) for c in map(str, cells)]
            return "  " + " & ".join(done) + r" \\"

        text = "\n".join([
            "% Requiere \\usepackage{booktabs,longtable,array}",
            r"\begin{longtable}{" + column * len(head) + "}",
            rf"  \caption{{{tex(caption)}}}\label{{tab:{name}}}\\", r"  \toprule",
            line(head), r"  \midrule", r"  \endfirsthead", r"  \toprule", line(head),
            r"  \midrule", r"  \endhead", *map(line, body), r"  \bottomrule",
            r"\end{longtable}", "",
        ])  # fmt: skip
    else:

        def md(cells: list) -> str:
            plain = [re.sub(r"^\0\\cite\{(.*)\}$", r"[@\1]", str(c)) for c in cells]
            return (
                "| " + " | ".join(re.sub(r"\s+", " ", c).replace("|", "\\|") for c in plain) + " |"
            )

        text = "\n".join(
            [f"# {caption}", "", md(head), "|" + "---|" * len(head), *map(md, body), ""]
        )
    target = r.dir / "exports" / f"{name}.{fmt}"
    records.write(target, text)
    return {"file": str(target), "rows": len(body), "columns": head}


def cmd_matrix(args: argparse.Namespace) -> dict:
    r = Research(args.dir)
    reviews = r.all("reviews")
    if args.ids:
        wanted = args.ids.split(",")
        reviews = [x for x in reviews if x["id"] in wanted]
    if not reviews:
        raise Invalid("No hay fichas: analiza antes las publicaciones")
    extras = sorted({k for x in reviews for k in x["extra"]})
    default = r.single("context").get("comparison_columns") or [
        "objective",
        "methodology",
        "hardware",
        "metrics",
        "results",
        "limitations",
        *extras,
    ]
    columns = args.columns.split(",") if args.columns else default
    bad = [c for c in columns if c not in REPORTED and c not in extras and c != "results"]
    if bad:
        raise Invalid(f"Columnas desconocidas: {', '.join(bad)}")
    scope = {"full-text": "completo", "partial": "parcial", "abstract": "abstract"}
    body = []
    for x in reviews:
        line = [f"\0\\cite{{{x['id']}}}", scope[x["access"]]]
        for c in columns:
            if c == "results":
                items = [f"{i['metric']}: {i['value']} ({i.get('loc', '')})" for i in x["results"]]
                line.append("; ".join(items) or NOT_REPORTED)
            else:
                item = x["reported"].get(c) or x["extra"].get(c) or {"value": NOT_REPORTED}
                loc = f" ({item['loc']})" if item.get("loc") else ""
                line.append(item["value"] + loc)
        body.append(line)
    head = ["Publicación", "Alcance", *(REPORTED.get(c, "Resultados" if c == "results" else c)
                                         for c in columns)]  # fmt: skip
    return export_table(r, "comparison-matrix", head, body, args.format, "Matriz comparativa")


# -- citations ---------------------------------------------------------------------------------

CITE = re.compile(r"\\(?:no)?[A-Za-z]*cite[A-Za-z]*\*?\s*(?:\[[^\]]*\]\s*){0,2}\{([^}]*)\}")
MD_CITE = re.compile(r"(?<![\w@])@([A-Za-z][\w:.+/-]*\w)")
CLAIM = re.compile(
    r"\d+(?:[.,]\d+)?\s*(?:\\?%|ms\b|s\b|[kmg]b\b|mj\b|mw\b|x\b|veces|times)|"
    r"\b(estudios|studies|investigaciones|autores|authors|se ha demostrado|has been shown|"
    r"supera|outperform\w*|state[- ]of[- ]the[- ]art|estado del arte|no existe\w*|ningún|"
    r"por primera vez|for the first time|según|according to)\b", re.I
)  # fmt: skip


def sentences(text: str, latex: bool) -> list:
    """(line, sentence) of the prose, without comments, commands or verbatim material."""
    if latex:
        text = re.sub(r"(?<!\\)%.*", "", text)
        body = text.find(r"\begin{document}")
        if body >= 0:
            text = "\n" * text.count("\n", 0, body) + text[body:]
    blocks = r"verbatim|lstlisting|equation\*?|align\*?|tabular\*?|longtable"
    drop = (rf"\\begin\{{({blocks})\}}.*?\\end\{{\1\}}"
            if latex else r"```.*?```")  # fmt: skip
    text = re.sub(drop, lambda m: "\n" * m.group(0).count("\n"), text, flags=re.S)
    out, start = [], 0
    for m in re.finditer(r"(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÑ¿¡\\])|\n\s*\n|\Z", text):
        piece = text[start : m.start()]
        lead = len(piece) - len(piece.lstrip())
        if piece.strip():
            out.append((text.count("\n", 0, start + lead) + 1, re.sub(r"\s+", " ", piece).strip()))
        start = m.end()
    return out


def cmd_cite(args: argparse.Namespace) -> dict:
    bibs = "\n".join(Path(b).expanduser().read_text(encoding="utf-8-sig") for b in args.bib)
    entries, malformed = exchange.parse_bibtex(bibs)
    checked = exchange.check_bibtex(bibs)
    keys = {e["key"]: e for e in entries}
    r = Research(args.research) if args.research else None
    evidence = r.all("evidence") if r else []
    rows = {x["id"]: x for x in r.store.rows} if r else {}
    errors = [f"BibTeX, {m}" for m in malformed]
    errors += [f"Clave repetida en el BibTeX: {k}" for k in checked["duplicate_keys"]]
    warnings = [
        f"DOI repetido ({d['doi']}): {', '.join(d['keys'])}" for d in checked["duplicate_dois"]
    ]
    warnings += [f"{i['key']}: {'; '.join(i['problems'])}" for i in checked["incomplete"]]
    cited: dict = {}
    unsupported, contradictions, review = [], [], []
    for name in args.files:
        path = Path(name).expanduser()
        latex = path.suffix.lower() != ".md"
        for line, text in sentences(path.read_text(encoding="utf-8"), latex):
            found = CITE.findall(text) if latex else MD_CITE.findall(text)
            used = [k.strip() for group in found for k in group.split(",") if k.strip()]
            place = f"{path.name}:{line}"
            for k in used:
                if k != "*":
                    cited.setdefault(k, []).append(place)
            bare = re.sub(r"\\[A-Za-z]+\*?(?:\[[^\]]*\])*", " ", CITE.sub(" ", text))
            if not used:
                if CLAIM.search(bare):
                    unsupported.append(f"{place}: {bare.strip()[:160]}")
                continue
            if not r:
                continue
            about = [e for e in evidence if e["reference"] in used]
            wanted = words(MD_CITE.sub(" ", bare))
            close = [e for e in about if wanted and len(
                wanted & words(f"{e['claim']} {e['synthesis']}")) / len(wanted) >= 0.3]  # fmt: skip
            for k in [k for k in used if k in keys]:
                if not [e for e in close if e["reference"] == k]:
                    review.append(
                        f"{place}: {k} no tiene evidencia registrada para esta afirmación"
                    )
            contradictions += [
                f"{place}: {e['id']} contradice o limita: {e['claim'][:120]}"
                for e in close
                if e["type"] in ("contradictory", "limitation")
            ]
            numbers = set(re.findall(r"\d+(?:[.,]\d+)?", bare))
            source = " ".join(
                f"{e['claim']} {e['synthesis']} {e.get('quote') or ''}" for e in close
            )
            absent = sorted(
                n for n in numbers if n.replace(",", ".") not in source.replace(",", ".")
            )
            if close and absent:
                review.append(f"{place}: cifras que no están en la evidencia: {', '.join(absent)}")
    missing = sorted(set(cited) - set(keys))
    errors += [f"Clave citada que no existe: {k} ({', '.join(cited[k][:3])})" for k in missing]
    uncited = sorted(set(keys) - set(cited))
    pending = [k for k in cited if k in keys and r
               and rows.get(k, {}).get("verification_status") != "verificado"]  # fmt: skip
    for k in cited:
        row, entry = rows.get(k), keys.get(k)
        if row and entry:
            mine = exchange.from_bibtex(entry)
            for field in ("title", "year", "doi"):
                a, b = str(mine.get(field) or ""), str(row.get(field) or "")
                if (
                    a
                    and b
                    and records.squash(records.normalize_doi(a))
                    != records.squash(records.normalize_doi(b))
                ):
                    warnings.append(
                        f"{k}: {field} no coincide con el registro ({a[:60]} / {b[:60]})"
                    )
    fixes = [f"Añade {k} a la biblioteca o corrige la clave" for k in missing]
    fixes += [f"Completa {i['key']}: {'; '.join(i['problems'])}" for i in checked["incomplete"]
              if i["key"] in cited]  # fmt: skip
    fixes += [f"Verifica los metadatos de {k} en su registro" for k in pending]
    if unsupported:
        fixes.append("Cita o reformula las afirmaciones sin respaldo")
    result = {
        "ok": not errors, "citations": sum(map(len, cited.values())), "keys_cited": len(cited),
        "errors": errors, "warnings": warnings, "pending_references": pending,
        "uncited_references": uncited, "claims_without_citation": unsupported,
        "claims_to_review": review, "possible_contradictions": contradictions, "fixes": fixes,
        "scope": "Comprobación mecánica. Que exista una cita no prueba que la fuente la sostenga.",
    }  # fmt: skip
    if args.out:
        titles = {"errors": "Errores", "warnings": "Advertencias",
                  "pending_references": "Referencias pendientes de verificar",
                  "uncited_references": "Referencias sin citar",
                  "claims_without_citation": "Afirmaciones sin cita",
                  "claims_to_review": "Citas que necesitan revisión",
                  "possible_contradictions": "Posibles contradicciones",
                  "fixes": "Correcciones recomendadas"}  # fmt: skip
        lines = ["# Informe de citas", "", result["scope"], ""]
        for field, title in titles.items():
            lines += [f"## {title}", "", *([f"- {v}" for v in result[field]] or ["Ninguna."]), ""]
        records.write(Path(args.out).expanduser(), "\n".join(lines))
        result["report"] = args.out
    return result


# -- checkpoints -------------------------------------------------------------------------------

CHECKPOINT = ("session", "platform", "query", "last_record", "processed", "pending_publications",
              "pending_documents", "blocks", "pliego", "next")  # fmt: skip


def progress(r: Research) -> dict:
    """Counted from the files, so it is right even if the last checkpoint is not."""
    rows = [x for x in r.store.rows if records.included(x)]
    reviews = {x["id"]: x["access"] for x in r.all("reviews")}
    papers = r.store.csv.parent / "papers"
    have = {p.stem for p in papers.glob("*.pdf")} if papers.is_dir() else set()
    evidence = r.all("evidence")
    screened = [x["id"] for x in rows if records.load_sidecar(r.dir, x["id"]).get("screened_at")]
    return {
        "records": len(r.store.rows), "included": len(rows), "screened": len(screened),
        "sessions": [session_summary(s) for s in r.all("sessions")],
        "reviews": {a: sum(v == a for v in reviews.values()) for a in ACCESS},
        "pdf_available": len(have & r.ids()),
        "pdf_without_review": sorted((have & r.ids())
                                     - {k for k, v in reviews.items() if v == "full-text"}),
        "evidence": {t: sum(e["type"] == t for e in evidence) for t in TYPES},
        "gaps": {g["id"]: g["status"] for g in r.all("gaps")},
    }  # fmt: skip


def cmd_checkpoint(args: argparse.Namespace) -> dict:
    r = Research(args.dir)
    path = r.dir / "state" / "checkpoint.json"
    if args.action == "save":
        data = stdin_json()
        only(data, CHECKPOINT)
        if not data.get("next"):
            raise Invalid("Falta next: la próxima actividad")
        session = data.get("session")
        if session:
            queries = {q["key"] for q in r.get("sessions", session)["queries"]}
            if data.get("query") and data["query"] not in queries:
                raise Invalid(f"{data['query']} no está registrada en {session}")
        unknown = sorted(set(data.get("processed") or []) - r.ids())
        if unknown:
            raise Invalid(f"processed: no registradas: {', '.join(unknown)}")
        safe(data)
        if path.exists():
            records.write(path.with_name("checkpoint.previous.json"), path.read_text("utf-8"))
        data["saved_at"] = now()
        save_json(path, data)
        return {"saved": str(path), "saved_at": data["saved_at"]}
    checkpoint = r.single("checkpoint")
    current = progress(r)
    resume = [f"Continuar {q} de {s['id']}" for s in current["sessions"]
              if s["status"] in ("running", "paused", "interrupted")
              for q in s["unfinished"]]  # fmt: skip
    resume += [f"Fichar {i} (tiene PDF)" for i in current["pdf_without_review"]]
    return {
        "checkpoint": checkpoint or None, "next": checkpoint.get("next"), "also_pending": resume,
        "do_not_repeat": [
            {"session": s["id"], "key": q["key"], "database": q["database"], "query": q["query"]}
            for s in r.all("sessions") for q in s["queries"] if q.get("done") is not False
        ],
        "progress": current,
    }  # fmt: skip


def cmd_progress(args: argparse.Namespace) -> dict:
    return progress(Research(args.dir))


# -- command line ------------------------------------------------------------------------------

HELP = {
    "session": f"""create|update <id>: {", ".join(SESSION)}
status: {", ".join(STATUS)}
query <id>: {", ".join(QUERY)}
  key estable (B001); done=false si quedan páginas; refutes=true si busca desmentir la propuesta;
  discarded y duplicates: listas de {{"title", "reason"}} o textos. La misma key actualiza.""",
    "screen": f"""save (lista): {", ".join(SCREEN)}
decision: incluido, excluido · evidence_level: {", ".join(LEVELS)}
classification: {", ".join(CLASSES)}
relation: {{"kind": {"|".join(RELATIONS)}, "to": id}}""",
    "review": f"""save: {", ".join(REVIEW)}
access: {", ".join(ACCESS)}
reported: {", ".join(REPORTED)}; cada uno {{"value", "loc", "page"}}; lo omitido es "No reportado"
results: lista de {{metric, value, conditions, loc, page, derived}}
extra: campos propios del proyecto, con la misma forma que reported
assessment (interpretación): {", ".join(ASSESSMENT)}""",
    "evidence": f"""save (lista): {", ".join(EVIDENCE)}
type: {", ".join(TYPES)} · verification: {", ".join(CHECKED)}
search "texto" · claim "afirmación" (respaldo para una frase) · get <id>
confirm <id>: solo el investigador, en su terminal""",
    "gap": f"""save: {", ".join(GAP)}
status: {", ".join(GAP_STATUS)} · refutation_queries: ["<sesión>/<consulta>"]
supporting y challenging: ids de evidencias. compare exporta la tabla de alternativas.""",
    "checkpoint": f"""save: {", ".join(CHECKPOINT)}
get: último checkpoint, qué sigue y qué consultas no repetir""",
    "context": f"""--set lee de stdin: {", ".join(CONTEXT)}""",
}


def main(argv: list | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    def add(name: str, run, help: str, actions: tuple = (), folder: bool = True):  # noqa: A002, ANN001, ANN202
        p = sub.add_parser(name, help=help, description=HELP.get(name),
                           formatter_class=argparse.RawDescriptionHelpFormatter)  # fmt: skip
        if folder:
            p.add_argument("dir")
        if actions:
            p.add_argument("action", choices=actions)
        p.set_defaults(run=run)
        return p

    for name, run, text in (
        ("list", cmd_list, "investigaciones que existen"),
        ("locate", cmd_locate, "carpeta de una investigación por su nombre"),
    ):
        p = add(name, run, text, folder=False)
        if name == "locate":
            p.add_argument("name")
        p.add_argument("--config", type=Path, default=CONFIG)
    p = add("context", cmd_context, "contexto y avance; --set lo actualiza")
    p.add_argument("--set", action="store_true")
    p.add_argument("--rebind", action="store_true")
    p = add("session", cmd_session, "sesiones de búsqueda",
            ("create", "get", "list", "update", "query", "export"))  # fmt: skip
    p.add_argument("id", nargs="?")
    p = add("screen", cmd_screen, "decisiones de selección", ("save", "list", "export"))
    p.add_argument("--decision", choices=("incluido", "excluido"))
    p.add_argument("--classification", choices=CLASSES)
    p.add_argument("--unscreened", action="store_true")
    p = add("review", cmd_review, "fichas de análisis", ("save", "get", "list"))
    p.add_argument("id", nargs="?")
    p.add_argument("--replace", action="store_true")
    p = add("evidence", cmd_evidence, "evidencias localizadas",
            ("save", "get", "list", "search", "claim", "confirm"))  # fmt: skip
    p.add_argument("text", nargs="?")
    p.add_argument("--reference")
    p.add_argument("--type", choices=TYPES)
    p.add_argument("--topic")
    p = add("gap", cmd_gap, "brechas de investigación", ("save", "get", "list", "compare"))
    p.add_argument("id", nargs="?")
    p.add_argument("--format", choices=("md", "tex", "csv"), default="md")
    p = add("matrix", cmd_matrix, "matriz comparativa desde las fichas")
    p.add_argument("--columns", help="campos separados por comas")
    p.add_argument("--ids")
    p.add_argument("--format", choices=("md", "tex", "csv"), default="md")
    p = add("cite", cmd_cite, "comprueba las citas de un documento", folder=False)
    p.add_argument("files", nargs="+")
    p.add_argument("--bib", action="append", required=True)
    p.add_argument("--research", help="investigación, para contrastar con sus evidencias")
    p.add_argument("--out", help="informe Markdown")
    p = add("checkpoint", cmd_checkpoint, "guarda o recupera el punto de trabajo", ("save", "get"))
    add("progress", cmd_progress, "avance contado desde los archivos")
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
