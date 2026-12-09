"""Tests for /api/ml/* and /api/danbooru/gpu/* endpoints + _build_subprocess_env unit.

Mocks all subprocess managers so no external processes are spawned, except in
the status-contract section at the bottom, which drives real short-lived
subprocesses through the real ManagedSubprocess.
"""

import asyncio
import sys

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

# ---------------------------------------------------------------------------
# Unit tests for _build_subprocess_env (no FastAPI involved)
# ---------------------------------------------------------------------------


def test_build_subprocess_env_cpu_mode(monkeypatch):
    """In cpu mode, no GPU env vars set; thread-count vars present."""
    from routers import ml_ops

    monkeypatch.setattr(
        ml_ops,
        "_load_gpu_config",
        lambda: {"inference_mode": "cpu", "url": "", "batch_size": 16, "enabled": False},
    )
    env = ml_ops._build_subprocess_env()
    assert env["INFERENCE_MODE"] == "cpu"
    assert env["OMP_NUM_THREADS"] == "6"
    assert "GPU_INFERENCE_URL" not in env
    assert "GPU_BATCH_SIZE" not in env
    assert "CUDA_VISIBLE_DEVICES" not in env or env.get("CUDA_VISIBLE_DEVICES") != "0"


def test_build_subprocess_env_remote_mode(monkeypatch):
    """In remote mode, GPU url + batch size are exported."""
    from routers import ml_ops

    monkeypatch.setattr(
        ml_ops,
        "_load_gpu_config",
        lambda: {
            "inference_mode": "remote",
            "url": "http://gpu.local:9000",
            "batch_size": 32,
            "enabled": True,
        },
    )
    env = ml_ops._build_subprocess_env()
    assert env["INFERENCE_MODE"] == "remote"
    assert env["GPU_INFERENCE_URL"] == "http://gpu.local:9000"
    assert env["GPU_BATCH_SIZE"] == "32"


def test_build_subprocess_env_local_gpu_mode(monkeypatch):
    """local_gpu mode pins CUDA_VISIBLE_DEVICES=0 and drops remote vars."""
    from routers import ml_ops

    monkeypatch.setattr(
        ml_ops,
        "_load_gpu_config",
        lambda: {"inference_mode": "local_gpu", "url": "", "batch_size": 16, "enabled": False},
    )
    env = ml_ops._build_subprocess_env()
    assert env["INFERENCE_MODE"] == "local_gpu"
    assert env["CUDA_VISIBLE_DEVICES"] == "0"
    assert "GPU_INFERENCE_URL" not in env


def test_build_subprocess_env_extras_override(monkeypatch):
    """Caller-supplied extras override base values (and add new keys)."""
    from routers import ml_ops

    monkeypatch.setattr(
        ml_ops,
        "_load_gpu_config",
        lambda: {"inference_mode": "cpu", "url": "", "batch_size": 16, "enabled": False},
    )
    env = ml_ops._build_subprocess_env({"FOO": "bar", "INFERENCE_MODE": "override"})
    assert env["FOO"] == "bar"
    assert env["INFERENCE_MODE"] == "override"


# ---------------------------------------------------------------------------
# Endpoint tests — register ml_ops router on test app
# ---------------------------------------------------------------------------


class _FakeManagedSubprocess:
    """Stand-in for ManagedSubprocess that doesn't fork anything."""

    def __init__(self, running: bool = False, log: str = "") -> None:
        self._running = running
        self._log = log
        self.process = None

    def is_running(self) -> bool:
        return self._running

    async def read_log_tail(self, max_bytes: int = 5000) -> str:
        return self._log

    async def start(self, *args, **kwargs):
        self._running = True
        return {"started": True, "pid": 12345}

    async def stop(self, kill_external: bool = False):
        self._running = False
        return {"stopped": True}


@pytest_asyncio.fixture()
async def ml_client(app, monkeypatch):
    """Test client with ml_ops router included and subprocesses mocked."""
    import state
    from routers import ml_ops

    fake_subs = {key: _FakeManagedSubprocess() for key in state._subprocesses}
    monkeypatch.setattr(state, "_subprocesses", fake_subs)

    # Avoid touching the real GPU config file on disk.
    monkeypatch.setattr(
        ml_ops,
        "_load_gpu_config",
        lambda: {"inference_mode": "cpu", "url": "", "batch_size": 16, "enabled": False},
    )

    app.include_router(ml_ops.router)
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac


@pytest.mark.asyncio
async def test_gpu_config_get(ml_client):
    """Reads the (mocked) GPU config; remote_health is None when not enabled."""
    resp = await ml_client.get("/api/danbooru/gpu/config")
    assert resp.status_code == 200
    data = resp.json()
    assert data["inference_mode"] == "cpu"
    assert data["url"] == ""
    assert data["remote_health"] is None


@pytest.mark.asyncio
async def test_gpu_test_no_url(ml_client):
    """Without a configured URL, the test endpoint returns ok=False with explanatory error."""
    resp = await ml_client.post("/api/danbooru/gpu/test")
    assert resp.status_code == 200
    data = resp.json()
    assert data["ok"] is False
    assert "GPU" in data["error"] or "未设置" in data["error"]


@pytest.mark.asyncio
async def test_inference_status_shape(ml_client):
    """status endpoint always responds 200 even with no models loaded."""
    resp = await ml_client.get("/api/inference/status")
    assert resp.status_code == 200
    data = resp.json()
    # Required keys regardless of CUDA availability
    for key in (
        "inference_mode",
        "current_device",
        "cuda_available",
        "cnn_loaded",
        "loaded_models",
        "active_model",
    ):
        assert key in data
    assert data["cnn_loaded"] is False
    assert data["loaded_models"] == []


@pytest.mark.asyncio
async def test_ml_models_info_empty(ml_client):
    """With no models registered, response shape stays well-formed."""
    resp = await ml_client.get("/api/ml/models")
    assert resp.status_code == 200
    data = resp.json()
    assert data["xgboost"] is None
    assert data["cnn"] is None
    assert data["vision_models"] == {}
    assert data["active_model"] is None


@pytest.mark.asyncio
async def test_prefetch_status_not_running(ml_client):
    """Mocked prefetch manager reports not running."""
    resp = await ml_client.get("/api/danbooru/prefetch/status")
    assert resp.status_code == 200
    assert resp.json() == {"running": False}


@pytest.mark.asyncio
async def test_prefetch_stop_when_idle(ml_client):
    """Stop on an idle manager returns stopped=True (mock behavior)."""
    resp = await ml_client.post("/api/danbooru/prefetch/stop")
    assert resp.status_code == 200
    data = resp.json()
    assert data["running"] is False


@pytest.mark.asyncio
async def test_inference_mode_invalid(ml_client):
    """Unknown mode rejected with 400."""
    resp = await ml_client.post("/api/inference/mode", json={"mode": "bogus"})
    assert resp.status_code == 400


# ---------------------------------------------------------------------------
# Status endpoints wired to REAL ManagedSubprocess instances
#
# The contract under test — a finished run's exit code surviving is_running()
# clearing ``.process``, and the one-shot post-completion work firing exactly
# once — only exists in the real manager, so these tests drive real,
# immediately-exiting python processes instead of _FakeManagedSubprocess.
# ---------------------------------------------------------------------------

_STATUS_ENDPOINTS = [
    ("retrain", "/api/ml/retrain-xgboost/status"),
    ("pack", "/api/ml/pack-dataset/status"),
    ("vscore", "/api/ml/vision-score/status"),
    ("tag_train", "/api/ml/tag-train/status"),
]

_TERMINAL_KEYS = ("running", "finished", "exit_code")


class _CountingReload:
    """Async stand-in for models._reload_preference_model that counts calls."""

    def __init__(self, result: bool) -> None:
        self.result = result
        self.calls = 0

    async def __call__(self) -> bool:
        self.calls += 1
        return self.result


class _CountingCacheClear:
    """Stand-in for the ttl-cached stats function, counting cache_clear() calls."""

    def __init__(self) -> None:
        self.calls = 0

    async def cache_clear(self) -> None:
        self.calls += 1


@pytest_asyncio.fixture()
async def real_ml_client(app, tmp_path, monkeypatch):
    """ml_ops router backed by real managers. Yields ``(client, managers)``.

    ``pgrep_pattern=None`` keeps the manager from probing or signalling any
    process it did not start itself.
    """
    import state
    from routers import ml_ops
    from subprocess_manager import ManagedSubprocess

    managers = {
        key: ManagedSubprocess(name=key, log_path=tmp_path / f"{key}.log", pgrep_pattern=None)
        for key in state._subprocesses
    }
    monkeypatch.setattr(state, "_subprocesses", managers)
    # The last reload outcome lives in state; never inherit it from another test.
    monkeypatch.setattr(state, "_retrain_reload_error", None)

    app.include_router(ml_ops.router)
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac, managers

    for mgr in managers.values():
        await mgr.cleanup()


async def _run_short(mgr, exit_code: int, script: str | None = None) -> None:
    """Start a real, immediately exiting process on the manager."""
    code = script or f"import sys; sys.exit({exit_code})"
    await mgr.start([sys.executable, "-c", code])


async def _poll_until_finished(client: AsyncClient, url: str, timeout_s: float = 20.0) -> dict:
    """Poll a status endpoint until the run has been reaped; return that payload."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout_s
    while True:
        resp = await client.get(url)
        assert resp.status_code == 200, resp.text
        data = resp.json()
        if not data["running"]:
            return data
        assert loop.time() < deadline, f"{url} never reported a finished run"
        await asyncio.sleep(0.02)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "manager_key,url", _STATUS_ENDPOINTS, ids=[key for key, _ in _STATUS_ENDPOINTS]
)
async def test_status_endpoints_report_the_runs_real_outcome(real_ml_client, monkeypatch, manager_key, url):
    """running/finished/exit_code track the real run and stay put across polls.

    Regression: each poll recomputed the exit code from ``mgr.process`` (already
    cleared), so a finished run reported {finished: false, exit_code: null}
    forever and the one-shot post-completion work never fired.
    """
    client, managers = real_ml_client
    from routers import ml_ops

    async def _reload_ok() -> bool:
        return True

    monkeypatch.setattr(ml_ops, "_reload_preference_model", _reload_ok)

    never = (await client.get(url)).json()
    assert set(never) == {"running", "finished", "exit_code", "log"}
    assert (never["running"], never["finished"], never["exit_code"]) == (False, False, None)

    await _run_short(managers[manager_key], 0)
    ok = await _poll_until_finished(client, url)
    assert (ok["running"], ok["finished"], ok["exit_code"]) == (False, True, 0)
    for _ in range(2):
        again = (await client.get(url)).json()
        assert (again["running"], again["finished"], again["exit_code"]) == (False, True, 0)

    await _run_short(managers[manager_key], 3)
    failed = await _poll_until_finished(client, url)
    assert (failed["running"], failed["finished"], failed["exit_code"]) == (False, True, 3)
    for _ in range(2):
        again = (await client.get(url)).json()
        assert (again["running"], again["finished"], again["exit_code"]) == (False, True, 3)


@pytest.mark.asyncio
async def test_retrain_hot_reload_is_one_shot_per_successful_run(real_ml_client, monkeypatch):
    """Reload runs once per successful retrain — never per poll, never on failure."""
    client, managers = real_ml_client
    from routers import ml_ops

    url = "/api/ml/retrain-xgboost/status"
    reload = _CountingReload(True)
    monkeypatch.setattr(ml_ops, "_reload_preference_model", reload)

    await _run_short(managers["retrain"], 0)
    ok = await _poll_until_finished(client, url)
    assert (ok["finished"], ok["exit_code"]) == (True, 0)
    assert reload.calls == 1
    for _ in range(2):
        again = (await client.get(url)).json()
        assert (again["finished"], again["exit_code"]) == (True, 0)
        assert "reload_error" not in again
    assert reload.calls == 1

    await _run_short(managers["retrain"], 3)
    failed = await _poll_until_finished(client, url)
    assert (failed["finished"], failed["exit_code"]) == (True, 3)
    for _ in range(2):
        await client.get(url)
    assert reload.calls == 1  # a failed run must not hot-reload the model


@pytest.mark.asyncio
async def test_retrain_reload_failure_is_surfaced_then_cleared(real_ml_client, monkeypatch):
    """A failed hot reload is reported while training still counts as successful."""
    client, managers = real_ml_client
    from routers import ml_ops

    url = "/api/ml/retrain-xgboost/status"

    failing = _CountingReload(False)
    monkeypatch.setattr(ml_ops, "_reload_preference_model", failing)
    await _run_short(managers["retrain"], 0)
    bad = await _poll_until_finished(client, url)
    assert (bad["finished"], bad["exit_code"]) == (True, 0)  # training did succeed
    assert bad["reload_error"]
    for _ in range(2):
        again = (await client.get(url)).json()
        assert again["reload_error"] == bad["reload_error"]
    assert failing.calls == 1

    recovered = _CountingReload(True)
    monkeypatch.setattr(ml_ops, "_reload_preference_model", recovered)
    await _run_short(managers["retrain"], 0)
    good = await _poll_until_finished(client, url)
    assert (good["finished"], good["exit_code"]) == (True, 0)
    assert "reload_error" not in good  # a previous run's failure must not stick
    assert recovered.calls == 1


@pytest.mark.asyncio
async def test_vscore_stats_cache_is_invalidated_once_per_successful_run(real_ml_client, monkeypatch):
    """Stats cache clears once per successful run, never on failure, and re-arms."""
    client, managers = real_ml_client
    from routers import vision_scores

    url = "/api/ml/vision-score/status"
    cache = _CountingCacheClear()
    monkeypatch.setattr(vision_scores, "_vision_scores_stats_cached", cache)

    await _run_short(managers["vscore"], 0)
    ok = await _poll_until_finished(client, url)
    assert (ok["finished"], ok["exit_code"]) == (True, 0)
    assert cache.calls == 1
    for _ in range(2):
        again = (await client.get(url)).json()
        assert (again["finished"], again["exit_code"]) == (True, 0)
    assert cache.calls == 1

    await _run_short(managers["vscore"], 3)
    failed = await _poll_until_finished(client, url)
    assert (failed["finished"], failed["exit_code"]) == (True, 3)
    for _ in range(2):
        await client.get(url)
    assert cache.calls == 1  # a failed run invalidated nothing

    await _run_short(managers["vscore"], 0)
    again_ok = await _poll_until_finished(client, url)
    assert (again_ok["finished"], again_ok["exit_code"]) == (True, 0)
    assert cache.calls == 2  # the next successful run re-arms the one-shot


@pytest.mark.asyncio
async def test_artist_status_log_marker_never_overrides_a_real_exit_code(real_ml_client):
    """The "All done." log marker is only a fallback for runs the manager never saw."""
    client, managers = real_ml_client
    url = "/api/artist/score/status"
    mgr = managers["vscore_artist"]

    # Externally started run: nothing tracked, the marker is the only evidence.
    mgr.log_path.write_text("scoring...\nAll done.\n")
    external = (await client.get(url)).json()
    assert (external["running"], external["finished"], external["exit_code"]) == (False, True, 0)

    # A tracked run that really failed keeps its code even when the log says done.
    await _run_short(mgr, 3, script="print('All done.'); import sys; sys.exit(3)")
    failed = await _poll_until_finished(client, url)
    assert (failed["running"], failed["finished"], failed["exit_code"]) == (False, True, 3)



# ---------------------------------------------------------------------------
# feature_store model integration (prefetch / rescore) — no silent fallback
# ---------------------------------------------------------------------------


def _arm_feature_store_model(monkeypatch, state):
    monkeypatch.setitem(
        state._models, "joint_v5",
        {"type": "feature_store", "source_file": "model_joint_v5.pt", "cv_auc": 0.871},
    )
    monkeypatch.setattr(state, "_active_model", "joint_v5")


def _capture_start(monkeypatch, mgr):
    captured = {}

    async def fake_start(cmd, **kwargs):
        captured["cmd"] = cmd
        captured["env"] = kwargs.get("env", {})
        mgr._running = True
        return {"started": True, "pid": 12345}

    monkeypatch.setattr(mgr, "start", fake_start)
    return captured


@pytest.mark.asyncio
async def test_prefetch_start_passes_feature_store_model_through(ml_client, monkeypatch):
    """joint_v5 must be handed to the script directly, and reported back."""
    import state

    _arm_feature_store_model(monkeypatch, state)
    captured = _capture_start(monkeypatch, state._subprocesses["prefetch"])

    resp = await ml_client.post("/api/danbooru/prefetch/start?mode=tag%2Bvision")
    assert resp.status_code == 200
    body = resp.json()
    assert body["running"] is True
    assert body["model"] == "joint_v5"
    assert captured["env"]["CNN_MODEL_PATH"].endswith("classifier/model_joint_v5.pt")


@pytest.mark.asyncio
async def test_rescore_start_passes_feature_store_model_through(ml_client, monkeypatch):
    import state

    _arm_feature_store_model(monkeypatch, state)
    captured = _capture_start(monkeypatch, state._subprocesses["rescore"])

    resp = await ml_client.post("/api/danbooru/candidates/rescore")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "started"
    assert body["model"] == "joint_v5"
    assert captured["env"]["CNN_MODEL_PATH"].endswith("classifier/model_joint_v5.pt")


@pytest.mark.asyncio
async def test_prefetch_start_feature_store_remote_conflict_is_explicit(ml_client, monkeypatch):
    """Remote GPU can't serve feature-store heads — refuse loudly, not silently."""
    import state
    from routers import ml_ops

    _arm_feature_store_model(monkeypatch, state)
    monkeypatch.setattr(
        ml_ops, "_load_gpu_config",
        lambda: {"inference_mode": "remote", "url": "http://gpu.local:5099", "batch_size": 16, "enabled": True},
    )
    resp = await ml_client.post("/api/danbooru/prefetch/start")
    body = resp.json()
    assert body["running"] is False
    assert "feature_store" in body["message"]


@pytest.mark.asyncio
async def test_rescore_start_feature_store_remote_conflict_is_explicit(ml_client, monkeypatch):
    import state
    from routers import ml_ops

    _arm_feature_store_model(monkeypatch, state)
    monkeypatch.setattr(
        ml_ops, "_load_gpu_config",
        lambda: {"inference_mode": "remote", "url": "http://gpu.local:5099", "batch_size": 16, "enabled": True},
    )
    resp = await ml_client.post("/api/danbooru/candidates/rescore")
    body = resp.json()
    assert body["status"] == "failed"
    assert "feature_store" in body["error"]


def test_build_subprocess_env_local_gpu_adds_nvidia_libs(monkeypatch, tmp_path):
    """ORT CUDA provider needs the pip nvidia libs on LD_LIBRARY_PATH."""
    from routers import ml_ops

    nv_lib = tmp_path / "lib" / "python3.13" / "site-packages" / "nvidia" / "cudnn" / "lib"
    nv_lib.mkdir(parents=True)
    monkeypatch.setattr(ml_ops, "_ml_python", lambda: str(tmp_path / "bin" / "python"))
    monkeypatch.setattr(
        ml_ops, "_load_gpu_config",
        lambda: {"inference_mode": "local_gpu", "url": "", "batch_size": 16, "enabled": True},
    )
    env = ml_ops._build_subprocess_env()
    assert str(nv_lib) in env.get("LD_LIBRARY_PATH", "")
