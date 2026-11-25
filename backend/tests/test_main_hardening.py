"""Hardening regressions for main.py.

1. The metadata-only checkpoint reader must rebuild plain builtins containers
   but stub out anything dangerous (eval/exec/...), regardless of whether
   ``__builtins__`` is a module or a dict in the calling context.
2. The global aiosqlite.Error handler returns a uniform logged 500.
"""

import json
import pickle
import zipfile

import pytest


def _make_pt(tmp_path, payload: bytes) -> str:
    p = tmp_path / "model.pt"
    with zipfile.ZipFile(p, "w") as zf:
        zf.writestr("archive/data.pkl", payload)
    return str(p)


def test_metadata_plain_dict(tmp_path):
    from main import _read_pt_metadata

    payload = pickle.dumps({"model_name": "x", "cv_auc": 0.9}, protocol=4)
    assert _read_pt_metadata(_make_pt(tmp_path, payload)) == {"model_name": "x", "cv_auc": 0.9}


def test_metadata_safe_builtin_rebuilt(tmp_path):
    from main import _read_pt_metadata

    # GLOBAL builtins.dict, EMPTY_TUPLE, NEWOBJ -> {} ; STOP
    payload = b"\x80\x04cbuiltins\ndict\n)\x81."
    assert _read_pt_metadata(_make_pt(tmp_path, payload)) == {}


def test_metadata_dangerous_builtin_stubbed(tmp_path):
    from main import _read_pt_metadata

    # GLOBAL builtins.eval must collapse to the inert stub, never execute.
    payload = b"\x80\x04cbuiltins\neval\n)\x81."
    assert _read_pt_metadata(_make_pt(tmp_path, payload)) is None


@pytest.mark.asyncio
async def test_db_error_handler_uniform_500():
    import aiosqlite
    from fastapi import Request

    from main import db_error_handler

    scope = {
        "type": "http",
        "method": "GET",
        "path": "/api/images",
        "headers": [],
        "query_string": b"",
    }
    resp = await db_error_handler(Request(scope), aiosqlite.OperationalError("database is locked"))
    assert resp.status_code == 500
    assert json.loads(resp.body) == {"detail": "Database error"}
