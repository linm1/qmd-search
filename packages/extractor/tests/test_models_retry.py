from __future__ import annotations

import asyncio

import pytest

from extractor.models import _SingleFlightLoader


def test_retry_after_failure() -> None:
    """Second .get() should succeed after the first attempt raised an error."""
    call_count = 0

    def loader_fn() -> str:
        nonlocal call_count
        call_count += 1
        if call_count == 1:
            raise RuntimeError("transient failure")
        return "model-loaded"

    loader = _SingleFlightLoader()

    async def run() -> None:
        # First call must raise.
        with pytest.raises(RuntimeError, match="transient failure"):
            await loader.get(loader_fn)

        # State must be reset — second call should trigger a fresh load.
        result = await loader.get(loader_fn)
        assert result == "model-loaded"
        assert loader.is_ready

    asyncio.run(run())
    assert call_count == 2, f"Expected loader_fn called twice, got {call_count}"


def test_success_on_first_call() -> None:
    """Baseline: a successful first load returns the model and marks ready."""

    loader = _SingleFlightLoader()

    async def run() -> None:
        result = await loader.get(lambda: "ok")
        assert result == "ok"
        assert loader.is_ready

    asyncio.run(run())


def test_concurrent_waiters_receive_error_and_can_retry() -> None:
    """Concurrent waiters all receive the error; a subsequent caller retries."""
    call_count = 0

    def loader_fn() -> str:
        nonlocal call_count
        call_count += 1
        if call_count == 1:
            raise RuntimeError("first attempt fails")
        return "recovered"

    loader = _SingleFlightLoader()

    async def run() -> None:
        # Launch two concurrent callers — only one loads, the other waits.
        results: list[BaseException | str] = []

        async def attempt() -> None:
            try:
                val = await loader.get(loader_fn)
                results.append(val)
            except RuntimeError as exc:
                results.append(exc)

        await asyncio.gather(attempt(), attempt())

        # Both should have observed the failure.
        assert all(isinstance(r, RuntimeError) for r in results), (
            f"Expected all RuntimeError, got {results}"
        )

        # After failure the loader must be retryable.
        recovered = await loader.get(loader_fn)
        assert recovered == "recovered"
        assert loader.is_ready

    asyncio.run(run())
