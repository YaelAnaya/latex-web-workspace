#!/usr/bin/env python3
"""Install the academic research skills for every project of this user.

    python3 install.py            install or update
    python3 install.py status     compare the installed copies with this repository
    python3 install.py uninstall  remove them (keeps the configuration and the research)

The skills are copied to ``~/.claude/skills``, so they work without this repository. A manifest
with the hash of every installed file tells an update from a personal change: files changed by
hand, and skills of the same name that this script did not install, are never overwritten unless
``--force`` is given, which first saves a backup. Standard library only; no sudo.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCE = HERE / "skills"
IGNORED = {".DS_Store", "__pycache__"}


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def tree(folder: Path) -> dict:
    """Relative path -> hash of the files of a skill."""
    return {
        p.relative_to(folder).as_posix(): digest(p)
        for p in sorted(folder.rglob("*"))
        if p.is_file() and not IGNORED & set(p.relative_to(folder).parts)
    }


class Installer:
    def __init__(self, home: Path) -> None:
        self.skills = home / ".claude" / "skills"
        self.config_dir = home / ".config" / "pliego-research"
        self.manifest_path = self.config_dir / "installed.json"
        self.manifest: dict = {}
        if self.manifest_path.exists():
            self.manifest = json.loads(self.manifest_path.read_text(encoding="utf-8"))["skills"]
        self.source = {p.name: tree(p) for p in sorted(SOURCE.iterdir()) if p.is_dir()}

    def conflicts(self) -> list:
        """What an update would destroy: (skill, reason)."""
        found = []
        for name, new in self.source.items():
            dest = self.skills / name
            if dest.is_symlink() or (dest.exists() and not dest.is_dir()):
                found.append((name, "ya existe y no la instaló este script"))
            elif dest.exists():
                now, old = tree(dest), self.manifest.get(name)
                if old is None:
                    if now != new:
                        found.append((name, "ya existe y no la instaló este script"))
                    continue
                changed = [
                    f for f, h in now.items() if h != new.get(f) and (f in old or f in new)
                    and h != old.get(f)
                ]  # fmt: skip
                if changed:
                    found.append((name, "tiene cambios tuyos en " + ", ".join(changed)))
        return found

    def backup(self, name: str) -> Path:
        target = self.config_dir / "backups" / time.strftime("%Y%m%d-%H%M%S") / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(self.skills / name), str(target))
        return target

    def save_manifest(self) -> None:
        self.config_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.manifest_path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"skills": self.manifest}, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, self.manifest_path)

    def install(self, force: bool) -> int:
        conflicts = self.conflicts()
        if conflicts and not force:
            print("No se instaló nada, para no perder contenido tuyo:")
            for name, reason in conflicts:
                print(f"  {name}: {reason}")
            print("Con --force se guarda una copia de seguridad y se reemplazan.")
            return 1
        for name, _ in conflicts:
            print(f"  copia de seguridad: {self.backup(name)}")
            self.manifest.pop(name, None)
        for name, new in self.source.items():
            dest, old = self.skills / name, self.manifest.get(name, {})
            now = tree(dest) if dest.exists() else {}
            changed = [f for f, h in new.items() if now.get(f) != h]
            gone = [f for f in old if f not in new and f in now]
            for f in changed:
                (dest / f).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(SOURCE / name / f, dest / f)
            for f in gone:
                (dest / f).unlink()
            self.prune(dest)
            self.manifest[name] = new
            self.save_manifest()
            state = (
                "sin cambios" if not (changed or gone) else "actualizada" if now else "instalada"
            )
            print(f"  {name}: {state}")
        for name in [n for n in self.manifest if n not in self.source]:
            self.remove(name)
        config = self.config_dir / "config.yaml"
        if not config.exists():
            shutil.copyfile(HERE / "config.example.yaml", config)
            print(f"  configuración creada: {config}")
        print(f"Skills en {self.skills}")
        return 0

    @staticmethod
    def prune(dest: Path) -> None:
        for folder in sorted((p for p in dest.rglob("*") if p.is_dir()), reverse=True):
            if not any(folder.iterdir()):
                folder.rmdir()

    def remove(self, name: str) -> None:
        """Delete only what was installed and is still as installed."""
        dest, kept = self.skills / name, []
        if dest.is_dir() and not dest.is_symlink():
            now = tree(dest)
            for f, h in self.manifest[name].items():
                if now.get(f) == h:
                    (dest / f).unlink()
            kept = list(tree(dest))
            if not kept:
                shutil.rmtree(dest)
            else:
                self.prune(dest)
        del self.manifest[name]
        self.save_manifest()
        print(
            f"  {name}: " + (f"se conservan tus archivos {', '.join(kept)}" if kept else "quitada")
        )

    def uninstall(self) -> int:
        if not self.manifest:
            print("No hay skills instaladas por este script.")
            return 0
        for name in list(self.manifest):
            self.remove(name)
        self.manifest_path.unlink()
        print(f"Se conservan la configuración ({self.config_dir}) y tus investigaciones.")
        return 0

    def status(self) -> int:
        blocked = dict(self.conflicts())
        pending = 0
        for name, new in self.source.items():
            dest = self.skills / name
            if name in blocked:
                state = blocked[name]
            elif not dest.exists():
                state = "no instalada"
            else:
                state = "al día" if self.manifest.get(name) == new == {
                    f: h for f, h in tree(dest).items() if f in new
                } else "hay una actualización"  # fmt: skip
            pending += state != "al día"
            print(f"  {name}: {state}")
        return 1 if pending else 0


def main(argv: list | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "command",
        nargs="?",
        default="install",
        choices=["install", "update", "status", "uninstall"],
    )
    parser.add_argument("--force", action="store_true", help="replace conflicts, after a backup")
    parser.add_argument("--home", type=Path, default=Path.home(), help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    installer = Installer(args.home)
    if args.command == "status":
        return installer.status()
    if args.command == "uninstall":
        return installer.uninstall()
    return installer.install(args.force)


if __name__ == "__main__":
    sys.exit(main())
