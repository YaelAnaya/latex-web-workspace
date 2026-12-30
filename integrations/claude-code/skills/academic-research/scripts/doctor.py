#!/usr/bin/env python3
"""Check that everything a research needs works, without changing any real data.

It talks to Pliego's registered MCP servers with read-only calls and tries the record keeping in a
temporary folder. Chrome cannot be seen from a script: the skill checks it and passes ``--chrome``.
Standard library only; runs with the Python 3.9 of macOS.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import records  # noqa: E402
import research  # noqa: E402

SKILLS = ("academic-research", "academic-search", "paper-analysis", "research-synthesis",
          "research-gap", "citation-verification", "research-doctor")  # fmt: skip
READ = ("get_project", "list_files", "read_file", "get_bibliography", "search_library",
        "get_reference", "list_research_sessions", "get_research_session",
        "list_research_candidates", "get_import_proposal", "get_diagnostics",
        "get_build_logs")  # fmt: skip
OPTIONAL = {
    "--allow-research": ("create_research_session", "record_search_query",
                         "update_research_session", "complete_research_session",
                         "propose_paper_review", "propose_evidence", "propose_research_gap"),
    "--allow-library-proposals": ("propose_reference_import",),
    "--allow-propose": ("propose_patch", "get_proposal"),
    "--allow-build": ("start_build",),
}  # fmt: skip
WITHOUT = {
    "--allow-research": "las sesiones quedan solo en los archivos de la investigación",
    "--allow-library-proposals": "las referencias se importan con exports/import.bib",
    "--allow-propose": "los cambios de LaTeX se entregan como borradores",
    "--allow-build": "compila el usuario en Pliego; Claude lee el diagnóstico",
}

# ok: works · fallback: works another way, already tried · fail: blocks
OK, FALLBACK, FAIL = "ok", "fallback", "fail"


class Report:
    def __init__(self) -> None:
        self.checks: list = []

    def add(self, name: str, state: str, detail: str, action: str = "") -> None:
        self.checks.append({"check": name, "state": state, "detail": detail, "action": action})

    def verdict(self) -> str:
        states = {c["state"] for c in self.checks}
        if FAIL in states:
            return "BLOCKED"
        return "READY_WITH_FALLBACK" if FALLBACK in states else "READY"


# -- Pliego over MCP ---------------------------------------------------------------------------


class McpError(Exception):
    pass


class Mcp:
    """A minimal stdio MCP client: enough to list tools and make read-only calls."""

    def __init__(self, server: dict, timeout: float = 25) -> None:
        self.timeout, self.next_id = timeout, 0
        try:
            self.process = subprocess.Popen(  # noqa: S603 - the user's own registered command
                [server["command"], *server.get("args", [])],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                env={**os.environ, **server.get("env", {})}, cwd=tempfile.gettempdir(), text=True,
            )  # fmt: skip
        except OSError as exc:
            raise McpError(f"no arranca: {exc}") from None
        self.request("initialize", {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": {"name": "research-doctor", "version": "1"},
        })  # fmt: skip
        self.send({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def send(self, message: dict) -> None:
        assert self.process.stdin
        try:
            self.process.stdin.write(json.dumps(message) + "\n")
            self.process.stdin.flush()
        except OSError:
            raise McpError("el servidor se cerró al arrancar") from None

    def request(self, method: str, params: dict) -> dict:
        self.next_id += 1
        self.send({"jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params})
        timer = threading.Timer(self.timeout, self.process.kill)
        timer.start()
        try:
            assert self.process.stdout
            for line in self.process.stdout:
                message = json.loads(line)
                if message.get("id") == self.next_id:
                    if "error" in message:
                        raise McpError(message["error"].get("message", "error"))
                    return message["result"]
        except ValueError:
            raise McpError("respuesta no válida") from None
        finally:
            timer.cancel()
        raise McpError("el servidor se cerró o no respondió a tiempo")

    def call(self, tool: str, **arguments: object) -> dict:
        result = self.request("tools/call", {"name": tool, "arguments": arguments})
        envelope = result.get("structuredContent") or {}
        if envelope.get("status") != "ok":
            error = envelope.get("error") or {}
            raise McpError(error.get("code") or "error sin detalle")
        return envelope.get("data") or {}

    def close(self) -> None:
        self.process.kill()
        self.process.wait()
        for stream in (self.process.stdin, self.process.stdout):
            if stream:
                try:
                    stream.close()
                except OSError:
                    pass


def registered(path: Path, cwd: Path) -> list:
    """Pliego servers in Claude Code's configuration: (name, scope, server)."""
    if not path.exists():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    found = []
    scopes = [("user", data.get("mcpServers") or {})]
    for folder, settings in (data.get("projects") or {}).items():
        scopes.append((folder, settings.get("mcpServers") or {}))
    for scope, servers in scopes:
        for name, server in servers.items():
            if "latexws-mcp" in str(server.get("command", "")):
                found.append((name, scope, server))
    # what is visible from here goes first
    return sorted(found, key=lambda f: (f[1] != str(cwd), f[1] != "user"))


def project_of(server: dict) -> str:
    args = server.get("args", [])
    for i, a in enumerate(args):
        if a == "--project" and i + 1 < len(args):
            return args[i + 1]
        if a.startswith("--project="):
            return a.split("=", 1)[1]
    return ""


def check_pliego(report: Report, config: Path, cwd: Path, wanted: str) -> None:
    servers = registered(config, cwd)
    if wanted:
        servers = [s for s in servers if wanted in (project_of(s[2]), s[0])]
    if not servers:
        report.add(
            "Pliego MCP",
            FALLBACK,
            f"sin servidor registrado{' para ' + wanted if wanted else ''}",
            "Pliego → Ajustes → Agentes (MCP): copia el comando y ejecútalo. "
            "Mientras tanto, todo queda en archivos y se importa con import.bib",
        )
        return
    name, scope, server = servers[0]
    if scope not in ("user", str(cwd)):
        report.add("Pliego MCP, alcance", FALLBACK,
                   f"{name} solo está disponible en {scope}",
                   "claude mcp add --scope user " + name + " -- " + " ".join(
                       [server["command"], *server.get("args", [])]))  # fmt: skip
    client = None
    try:
        client = Mcp(server)
        tools = {t["name"] for t in client.request("tools/list", {})["tools"]}
        missing = [t for t in READ if t not in tools]
        if missing:
            report.add("Pliego MCP, herramientas", FAIL, "faltan " + ", ".join(missing),
                       "Actualiza Pliego y reinicia Claude Code")  # fmt: skip
        else:
            report.add("Pliego MCP, herramientas", OK, f"{name}: {len(tools)} herramientas")
        for flag, names in OPTIONAL.items():
            if all(n in tools for n in names):
                report.add(f"Permiso {flag}", OK, ", ".join(names))
            else:
                report.add(f"Permiso {flag}", FALLBACK, WITHOUT[flag],
                           f"Opcional: añade {flag} al registro de {name}")  # fmt: skip
        project = client.call("get_project")
        report.add("Proyecto vinculado", OK, str(project.get("displayName") or project_of(server)))
        for tool, arguments in (
            ("list_files", {}),
            ("get_bibliography", {"limit": 1}),
            ("search_library", {"limit": 1}),
            ("list_research_sessions", {}),
        ):
            if tool in tools:
                client.call(tool, **arguments)
        report.add("Pliego, lectura", OK, "archivos, bibliografía, biblioteca y sesiones")
    except McpError as exc:
        off = "CONNECTION" in str(exc)
        report.add("Pliego" if off else "Pliego MCP", FALLBACK,
                   "está apagado" if off else f"{name}: {exc}",
                   ("Abre Pliego y repite /research-doctor" if off
                    else f"Revisa el registro de {name}")
                   + ". Sin él, todo queda en archivos y se importa con import.bib")  # fmt: skip
    finally:
        if client:
            client.close()


# -- local checks ------------------------------------------------------------------------------


def check_skills(report: Report, home: Path) -> None:
    folder = home / ".claude" / "skills"
    missing = [s for s in SKILLS if not (folder / s / "SKILL.md").is_file()]
    if missing:
        report.add(
            "Skills globales",
            FAIL,
            "faltan " + ", ".join(missing),
            "python3 integrations/claude-code/install.py, en el repositorio de Pliego",
        )
        return
    manifest = home / ".config" / "pliego-research" / "installed.json"
    installed = json.loads(manifest.read_text("utf-8"))["skills"] if manifest.exists() else {}
    changed = [
        f"{name}/{f}" for name, files in installed.items() for f, h in files.items()
        if not (folder / name / f).is_file()
        or hashlib.sha256((folder / name / f).read_bytes()).hexdigest() != h
    ]  # fmt: skip
    if changed:
        report.add("Skills globales", FALLBACK, "no coinciden con lo instalado: "
                   + ", ".join(changed[:5]), "Repite el instalador para comprobarlas")  # fmt: skip
    else:
        report.add("Skills globales", OK, f"{len(SKILLS)} instaladas")


def check_config(report: Report, path: Path) -> dict:
    settings = research.config(path)
    if not settings:
        report.add("Configuración", FALLBACK, f"no existe {path}: se usan los valores por defecto",
                   "Ejecuta el instalador para crearla")  # fmt: skip
        return settings
    institution = settings.get("institution")
    institution = institution if isinstance(institution, dict) else {}
    lacking = [k for k in ("name", "catalog_url") if not institution.get(k)]
    if lacking or not str(institution.get("catalog_url", "")).startswith("https://"):
        report.add("Configuración institucional", FAIL,
                   "falta " + ", ".join(lacking or ["una catalog_url https"]),
                   f"Complétala en {path}")  # fmt: skip
    else:
        report.add("Configuración institucional", OK,
                   f"{institution['name']}: {institution['catalog_url']}")  # fmt: skip
    return settings


def check_folders(report: Report, settings: dict, config: Path) -> None:
    section = settings.get("research")
    root = Path((section if isinstance(section, dict) else {}).get("root")
                or "~/Documents/AcademicResearch").expanduser()  # fmt: skip
    known = research.known_researches(config)
    for name, folder in [("investigaciones nuevas", root), *known.items()]:
        nearest = folder
        while not nearest.exists():
            nearest = nearest.parent
        if folder != root and not folder.exists():
            report.add(
                f"Carpeta {name}", FAIL, f"no existe {folder}", "Corrige la ruta en projects"
            )
        elif not (nearest.is_dir() and os.access(nearest, os.W_OK | os.X_OK)):
            report.add(f"Carpeta {name}", FAIL, f"sin permiso de escritura en {nearest}",
                       "Da permiso o cambia la ruta en la configuración")  # fmt: skip
        else:
            report.add(f"Carpeta {name}", OK, str(folder))


def tool(script: str, *args: object, stdin: str | None = None, runner: list | None = None) -> dict:
    done = subprocess.run(  # noqa: S603
        [*(runner or [sys.executable]), str(HERE / script), *map(str, args)],
        input=stdin, capture_output=True, text=True, timeout=120, check=False,
        env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"},
    )  # fmt: skip
    if done.returncode:
        raise RuntimeError((done.stderr or done.stdout).strip()[-300:])
    return json.loads(done.stdout)


def check_store(report: Report, work: Path) -> None:
    """Import, sessions and resuming, tried end to end with a throwaway research."""
    folder = work / "doctor"
    try:
        tool("records.py", "init", work, "doctor")
        export = work / "export.bib"
        export.write_text(
            "@article{x, author={Prueba, Ana}, title={Registro de prueba}, journal={Prueba}, "
            "year={2024}}\n@article{y, author={Prueba, Ana}, title={Registro de prueba}, "
            "journal={Prueba}, year={2024}}\n", encoding="utf-8")  # fmt: skip
        read = tool("exchange.py", "convert", folder, export, "--database", "Prueba")
        added = tool("records.py", "add", folder, read["candidates"])
        done = tool("exchange.py", "report", folder)
        if read["new"] != 1 or len(added["added"]) != 1 or done["ready"] != added["added"]:
            raise RuntimeError("la importación de prueba no detectó el duplicado")
        report.add("Importaciones", OK, "BibTeX, duplicados e informe")
        session = {"name": "Prueba", "databases": ["Prueba"]}
        tool("research.py", "session", folder, "create", "prueba", stdin=json.dumps(session))
        query = {"key": "B001", "database": "Prueba", "query": "prueba", "done": False}
        tool("research.py", "session", folder, "query", "prueba", stdin=json.dumps(query))
        point = {"session": "prueba", "query": "B001", "next": "continuar"}
        tool("research.py", "checkpoint", folder, "save", stdin=json.dumps(point))
        back = tool("research.py", "checkpoint", folder, "get")
        if back["next"] != "continuar" or back["also_pending"] != ["Continuar B001 de prueba"]:
            raise RuntimeError("el checkpoint de prueba no se recuperó")
        report.add("Persistencia y reanudación", OK, "sesión y checkpoint recuperados")
    except (RuntimeError, OSError, ValueError, subprocess.SubprocessError) as exc:
        report.add("Registro de la investigación", FAIL, str(exc), "Repite el instalador")


def sample_pdf() -> bytes:
    text = b"BT /F1 12 Tf 72 700 Td (Pliego research doctor sample text for page one) Tj ET"
    objects = [
        b"<</Type/Catalog/Pages 2 0 R>>", b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
        b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R"
        b"/Resources<</Font<</F1 5 0 R>>>>>>",
        b"<</Length %d>>stream\n%s\nendstream" % (len(text), text),
        b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    ]  # fmt: skip
    out, offsets = b"%PDF-1.4\n", []
    for n, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b"%d 0 obj%s endobj\n" % (n, body)
    start = len(out)
    out += b"xref\n0 6\n0000000000 65535 f \n" + b"".join(b"%010d 00000 n \n" % o for o in offsets)
    return out + b"trailer<</Size 6/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF\n" % start


def check_pdf(report: Report, work: Path) -> None:
    uv = shutil.which("uv")
    sample = work / "sample.pdf"
    sample.write_bytes(sample_pdf())
    if uv:
        try:
            found = tool("pdf.py", "search", sample, "sample text",
                         runner=[uv, "run", "--quiet", "--script"])  # fmt: skip
            if found["hits"][0]["page"] != 1:
                raise RuntimeError("no localizó el texto")
            image = tool("pdf.py", "render", sample, "--pages", 1, "--out", work,
                         runner=[uv, "run", "--quiet", "--script"])["images"][0]  # fmt: skip
            if not Path(image).stat().st_size:
                raise RuntimeError("no generó la imagen de la página")
            report.add("Lectura de PDF", OK, "texto, localización e imágenes por página")
            return
        except (RuntimeError, OSError, ValueError, LookupError, subprocess.SubprocessError) as exc:
            detail = str(exc).splitlines()[-1] if str(exc) else "error"
    else:
        detail = "no está uv"
    report.add("Lectura de PDF", FAIL, detail,
               "Instala uv (https://docs.astral.sh/uv/) y, la primera vez, ejecútalo con conexión: "
               "sin esto no se comprueba la página de cada evidencia")  # fmt: skip


def check_tex(report: Report) -> None:
    """Run each tool: an installed one may still not start."""
    path = os.environ.get("PATH", "") + os.pathsep + "/Library/TeX/texbin"
    works, broken = [], []
    for name in ("latexmk", "bibtex", "biber"):
        found = shutil.which(name, path=path)
        if not found:
            continue
        try:
            done = subprocess.run(  # noqa: S603
                [found, "--version"], capture_output=True, timeout=60, check=False,
                env={**os.environ, "PATH": path},
            )  # fmt: skip
            (works if done.returncode == 0 else broken).append(name)
        except (OSError, subprocess.SubprocessError):
            broken.append(name)
    if not {"latexmk", "bibtex"} <= set(works):
        report.add("LaTeX", FALLBACK, "no hay un LaTeX utilizable en este equipo",
                   "Compila en Pliego, que trae el suyo en Docker")  # fmt: skip
        return
    report.add("LaTeX", OK, ", ".join(works))
    if "biber" not in works:
        report.add("Biber", FALLBACK, "no arranca" if broken else "no está instalado",
                   "Solo afecta a documentos con BibLaTeX y Biber compilados en este equipo: usa "
                   "BibTeX, o backend=bibtex. Si es el binario universal de TeX Live en un Mac, se "
                   "arregla dejando solo su arquitectura con lipo -thin")  # fmt: skip


def check_chrome(report: Report, state: str) -> None:
    if state == "connected":
        report.add("Claude in Chrome", OK, "conectado")
    else:
        detail = "sin comprobar" if state == "unchecked" else "no está conectado"
        report.add("Claude in Chrome", FALLBACK, detail,
                   "Ejecuta /chrome o inicia con claude --chrome. Mientras tanto, exporta tú los "
                   "resultados y Claude los lee desde el archivo")  # fmt: skip


def markdown(result: dict) -> str:
    lines = [f"# Preflight de investigación: {result['status']}", "", f"{result['checked_at']}", "",
             "| Comprobación | Estado | Detalle | Acción |", "|---|---|---|---|"]  # fmt: skip
    for c in result["checks"]:
        cells = (c["check"], c["state"], c["detail"], c["action"] or "—")
        lines.append(
            "| " + " | ".join(x.replace("|", "\\|").replace("\n", " ") for x in cells) + " |"
        )
    return "\n".join([*lines, ""])


def main(argv: list | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n")[0])
    parser.add_argument("--chrome", choices=("connected", "missing", "unchecked"),
                        default="unchecked", help="lo que vio la skill")  # fmt: skip
    parser.add_argument("--project", default="", help="proyecto de Pliego que se espera")
    parser.add_argument("--all", action="store_true", help="muestra también lo que funciona")
    parser.add_argument("--out", type=Path, help="guarda el informe completo en Markdown")
    parser.add_argument("--home", type=Path, default=Path.home(), help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    report = Report()
    config = args.home / ".config" / "pliego-research" / "config.yaml"
    check_skills(report, args.home)
    settings = check_config(report, config)
    check_folders(report, settings, config)
    check_chrome(report, args.chrome)
    check_pliego(report, args.home / ".claude.json", Path.cwd(), args.project)
    with tempfile.TemporaryDirectory(prefix="research-doctor-") as folder:
        check_store(report, Path(folder))
        check_pdf(report, Path(folder))
    check_tex(report)
    result = {"status": report.verdict(), "checked_at": records.now(), "checks": report.checks}
    if args.out:
        records.write(args.out.expanduser(), markdown(result))
    if not args.all:
        result["working"] = sum(c["state"] == OK for c in report.checks)
        result["checks"] = [c for c in report.checks if c["state"] != OK]
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if result["status"] == "BLOCKED" else 0


if __name__ == "__main__":
    sys.exit(main())
