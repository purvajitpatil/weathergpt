"""The model registry: one folder for each model and version, and one file that says which version is active.

registry/registry.json                {"models": {name: {"active": version | null, "history": [...]}}}
registry/<name>/<version>/card.json   how it was made, what it can do, checksums of its files
registry/<name>/<version>/*           artifacts

A version is never changed after it was written. Making another version active is a separate, recorded step, and so
is going back. The folder is part of the repository and of the image, so it does not depend on a container's disk.

    python registry.py list
    python registry.py activate rain 2026.12.1 --reason "..."
    python registry.py rollback rain --reason "..."
    python registry.py withdraw rain --reason "..."
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(os.environ.get("MODEL_REGISTRY", Path(__file__).parent / "registry"))
REQUIRED = ["name", "version", "definition", "dataset", "provenance", "feature_schema", "features", "training_period", "coverage", "config", "metrics", "baselines", "gate", "calibration", "created_at"]


class RegistryError(Exception):
    pass


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Registry:
    def __init__(self, root: Path = ROOT):
        self.root = Path(root)
        self.index = self.root / "registry.json"

    def state(self) -> dict:
        return json.loads(self.index.read_text()) if self.index.exists() else {"models": {}}

    def _write(self, state: dict) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        tmp = self.index.with_suffix(".tmp")
        tmp.write_text(json.dumps(state, indent=1) + "\n")
        tmp.replace(self.index)

    def folder(self, name: str, version: str) -> Path:
        # Both parts can come from a request.
        if not re.fullmatch(r"[a-z][a-z0-9-]{1,40}", name) or not re.fullmatch(r"\d{4}\.\d{1,2}\.\d{1,3}", version):
            raise RegistryError("Unknown model")
        return self.root / name / version

    def versions(self, name: str) -> list[str]:
        d = self.root / name
        return sorted((p.name for p in d.iterdir() if (p / "card.json").exists()), key=lambda v: tuple(map(int, v.split(".")))) if d.is_dir() else []

    def register(self, card: dict, artifacts: dict[str, bytes]) -> Path:
        missing = [k for k in REQUIRED if k not in card]
        if missing:
            raise RegistryError(f"The card lacks {', '.join(missing)}")
        d = self.folder(card["name"], card["version"])
        if d.exists():
            raise RegistryError(f"{card['name']} {card['version']} exists already. A version is never overwritten.")
        d.mkdir(parents=True)
        for file, data in artifacts.items():
            (d / file).write_bytes(data)
        card = {**card, "checksums": {f: sha256(d / f) for f in artifacts}}
        (d / "card.json").write_text(json.dumps(card, indent=1) + "\n")
        state = self.state()
        state["models"].setdefault(card["name"], {"active": None, "history": []})
        self._write(state)
        return d

    def card(self, name: str, version: str) -> dict:
        f = self.folder(name, version) / "card.json"
        if not f.exists():
            raise RegistryError(f"{name} {version} is not registered")
        return json.loads(f.read_text())

    def verify(self, name: str, version: str) -> dict:
        """Reads the card and checks every artifact against its checksum."""
        card = self.card(name, version)
        for file, expected in card["checksums"].items():
            p = self.folder(name, version) / file
            if not p.exists() or sha256(p) != expected:
                raise RegistryError(f"{name} {version}: {file} is missing or was changed")
        return card

    def active(self, name: str) -> str | None:
        return self.state()["models"].get(name, {}).get("active")

    def _record(self, name: str, version: str | None, reason: str, action: str) -> None:
        state = self.state()
        m = state["models"].get(name)
        if m is None:
            raise RegistryError(f"{name} is not registered")
        m["history"].append({"action": action, "from": m["active"], "to": version, "reason": reason, "at": datetime.now(timezone.utc).isoformat(timespec="seconds")})
        m["active"] = version
        self._write(state)

    def activate(self, name: str, version: str, reason: str) -> None:
        card = self.verify(name, version)
        if not card["gate"]["passed"]:
            raise RegistryError(f"{name} {version} did not pass its gate: {card['gate']['reason']}")
        self._record(name, version, reason, "activate")

    def withdraw(self, name: str, reason: str) -> None:
        self._record(name, None, reason, "withdraw")

    def rollback(self, name: str, reason: str) -> str:
        """Back to the version that was active before the current one."""
        history = self.state()["models"].get(name, {}).get("history", [])
        current = self.active(name)
        for h in reversed(history):
            if h["from"] and h["from"] != current:
                self.verify(name, h["from"])
                self._record(name, h["from"], reason, "rollback")
                return h["from"]
        raise RegistryError(f"{name} has no earlier version to go back to")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("command", choices=["list", "verify", "activate", "rollback", "withdraw"])
    ap.add_argument("name", nargs="?")
    ap.add_argument("version", nargs="?")
    ap.add_argument("--reason", default="")
    a = ap.parse_args()
    r = Registry()
    if a.command in ("list", "verify"):
        for name, m in r.state()["models"].items():
            for v in r.versions(name):
                c = r.verify(name, v) if a.command == "verify" else r.card(name, v)
                print(f"{name:24}{v:12}{'active' if m['active'] == v else 'registered':12}{'passed' if c['gate']['passed'] else 'failed':8}{c['gate']['reason']}")
        return
    if not a.reason or not a.name:
        ap.error("Name the model and give a --reason")
    if a.command == "activate":
        r.activate(a.name, a.version, a.reason)
    elif a.command == "withdraw":
        r.withdraw(a.name, a.reason)
    else:
        print("Now active:", r.rollback(a.name, a.reason))


if __name__ == "__main__":
    main()
