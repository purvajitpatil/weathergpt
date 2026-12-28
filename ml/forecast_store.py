"""Keeps the newest GFS run on disk, so that a prediction for any place needs no download."""
from __future__ import annotations

import logging
import os
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

import gfs

log = logging.getLogger("weathergpt.ml")
CHECK_EVERY_S = 20 * 60
MAX_AGE_H = 24


class ForecastStore:
    """The whole run as a file that is mapped into memory: about 200 MB on disk and only a few pages in memory."""

    def __init__(self, folder: Path | None = None):
        self.folder = Path(folder or os.environ.get("GFS_DIR") or Path(tempfile.gettempdir()) / "gfs")
        self.folder.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self.run: datetime | None = None
        self.data: np.ndarray | None = None
        self.ground: np.ndarray | None = None
        self.checked = 0.0
        self.error: str | None = None
        self.ready = threading.Event()

    def ensure(self, wait_s: float = 30) -> bool:
        """Starts a refresh when it is due. Waits only when there is nothing to use yet."""
        stale = self.run is None or self._age_h() > MAX_AGE_H
        if (stale or time.monotonic() - self.checked > CHECK_EVERY_S) and self.lock.acquire(blocking=False):
            self.ready.clear()
            threading.Thread(target=self._refresh, daemon=True).start()
        if stale:
            self.ready.wait(wait_s)
        return self.run is not None and self._age_h() <= MAX_AGE_H

    def _age_h(self) -> float:
        return (datetime.now(timezone.utc) - self.run).total_seconds() / 3600 if self.run else float("inf")

    def _refresh(self) -> None:
        try:
            with gfs.session(8) as http:
                run = gfs.latest_run(http)
                if run != self.run:
                    self._load(http, run)
            self.error = None
        except Exception as e:  # any failure leaves the previous run in use
            self.error = type(e).__name__
            log.warning("GFS refresh failed: %s", e)
        finally:
            # After a failure the next request may try again soon.
            self.checked = time.monotonic() - (CHECK_EVERY_S - 60 if self.error else 0)
            self.ready.set()
            self.lock.release()

    def _load(self, http, run: datetime) -> None:
        started = time.monotonic()
        path = self.folder / f"{run:%Y%m%d%H}.npy"
        part = path.with_suffix(".part")
        shape = (len(gfs.LEADS), len(gfs.NAMES), *gfs.GRID)
        out = np.lib.format.open_memmap(part, mode="w+", dtype=np.float32, shape=shape)

        def one(i: int) -> None:
            for name, message in gfs.fetch_lead(http, run, gfs.LEADS[i]).items():
                out[i, gfs.NAMES.index(name)] = gfs.decode(message)

        with ThreadPoolExecutor(int(os.environ.get("GFS_THREADS", "3"))) as pool:
            list(pool.map(one, range(len(gfs.LEADS))))
        ground = gfs.orography(http, run) if self.ground is None else self.ground
        out.flush()
        del out
        part.replace(path)
        self.data, self.ground, self.run = np.load(path, mmap_mode="r"), ground, run
        for old in self.folder.glob("*.npy"):
            if old != path:
                old.unlink(missing_ok=True)
        log.info("GFS run %s ready after %.1f s", run.isoformat(), time.monotonic() - started)

    def at(self, lat: float, lon: float) -> tuple[np.ndarray, float, datetime]:
        """(1, leads, fields) in the order of gfs.NAMES, the model's ground height, and the run."""
        data, ground, run = self.data, self.ground, self.run
        idx, w = gfs.weights(np.array([lat]), np.array([lon]))
        row, col = np.divmod(idx[:, 0], gfs.GRID[1])
        v = sum(np.asarray(data[:, :, r, c], float) * float(k) for r, c, k in zip(row, col, w[:, 0]))
        g = float(sum(float(ground[r, c]) * float(k) for r, c, k in zip(row, col, w[:, 0])))
        return v[None].astype(np.float32), g, run

    def status(self) -> dict:
        return {"run": self.run.isoformat() if self.run else None, "age_hours": round(self._age_h(), 1) if self.run else None, "last_error": self.error}
