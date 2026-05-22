from __future__ import annotations

import logging
import multiprocessing
import os
import signal
import sys
from pathlib import Path

logger = logging.getLogger(__name__)

_SIGKILL_GRACE_S: float = 3.0


def _docling_worker(
    path_str: str,
    result_queue: "multiprocessing.Queue[tuple[str, str]]",
) -> None:
    """Child-process entry point: convert *path_str* with Docling and enqueue result."""
    try:
        from docling.document_converter import DocumentConverter  # noqa: PLC0415

        converter = DocumentConverter()
        result = converter.convert(path_str)
        markdown = result.document.export_to_markdown()
        result_queue.put(("ok", markdown))
    except Exception as exc:  # noqa: BLE001
        result_queue.put(("err", str(exc)))


def convert_with_timeout(path: Path, timeout_s: float) -> str:
    """Convert *path* with Docling in an isolated subprocess.

    Returns the exported markdown string.
    Raises ``TimeoutError`` when *timeout_s* is exceeded.
    Raises ``RuntimeError`` on a non-zero exit code or Docling error.
    """
    ctx = multiprocessing.get_context("spawn")
    queue: multiprocessing.Queue[tuple[str, str]] = ctx.Queue()
    proc = ctx.Process(target=_docling_worker, args=(str(path), queue), daemon=True)

    proc.start()
    proc.join(timeout=timeout_s)

    if proc.is_alive():
        _terminate(proc)
        raise TimeoutError(
            f"Docling conversion of {path.name!r} exceeded {timeout_s:.1f}s"
        )

    if proc.exitcode != 0:
        raise RuntimeError(
            f"Docling worker exited with code {proc.exitcode} for {path.name!r}"
        )

    if queue.empty():
        raise RuntimeError(f"Docling worker produced no output for {path.name!r}")

    status, payload = queue.get_nowait()
    if status == "err":
        raise RuntimeError(f"Docling conversion failed for {path.name!r}: {payload}")
    return payload


def _terminate(proc: multiprocessing.Process) -> None:
    """SIGTERM → wait _SIGKILL_GRACE_S seconds → SIGKILL."""
    try:
        if sys.platform == "win32":
            proc.terminate()
            proc.join(timeout=_SIGKILL_GRACE_S)
            if proc.is_alive():
                proc.kill()
                proc.join(timeout=2.0)
        else:
            if proc.pid is not None:
                os.kill(proc.pid, signal.SIGTERM)
            proc.join(timeout=_SIGKILL_GRACE_S)
            if proc.is_alive() and proc.pid is not None:
                os.kill(proc.pid, signal.SIGKILL)
                proc.join(timeout=2.0)
    except (OSError, AttributeError):
        logger.debug("Error during process termination", exc_info=True)
    finally:
        proc.close()
