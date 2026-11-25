#!/bin/bash
# Incremental vision scorer runner — scores new/pending crawler images with the
# active vision model (supports FeatureStoreEnsembleHead via --model feature_store).
# Scheduled by backend/systemd/sieve-vision-score.timer (user scope).
# Uses flock + pgrep guard to prevent concurrent runs with UI-triggered scoring.
set -euo pipefail

LOCKFILE="/tmp/sieve-vision-score.lock"
exec 200>"$LOCKFILE"
if ! flock -n 200; then
    echo "Vision scorer already running (lock held), skipping."
    exit 0
fi

if pgrep -f "python.*score_crawler\.py" >/dev/null 2>&1; then
    echo "Vision scorer already running (score_crawler.py active), skipping."
    exit 0
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

export HF_HUB_OFFLINE="${HF_HUB_OFFLINE:-1}"
export TRANSFORMERS_OFFLINE="${TRANSFORMERS_OFFLINE:-1}"

# Read SCORE_PYTHON / ACTIVE_VISION_MODEL from repo .env when unset.
if [ -f ../.env ]; then
    if [ -z "${SCORE_PYTHON:-}" ]; then
        SCORE_PYTHON=$(grep -E '^SCORE_PYTHON=' ../.env | tail -1 | cut -d= -f2- | tr -d '\r' || true)
    fi
    if [ -z "${ACTIVE_VISION_MODEL:-}" ]; then
        ACTIVE_VISION_MODEL=$(grep -E '^ACTIVE_VISION_MODEL=' ../.env | tail -1 | cut -d= -f2- | tr -d '\r' || true)
    fi
fi

if [ -n "${SCORE_PYTHON:-}" ]; then
    PY="$SCORE_PYTHON"
else
    # shellcheck disable=SC1091
    source venv/bin/activate 2>/dev/null || true
    PY="python"
fi

# When invoked with no args, resolve the active model from ACTIVE_VISION_MODEL
# so feature-store heads automatically run the incremental 3-step pipeline.
ARGS=("$@")
if [ ${#ARGS[@]} -eq 0 ] && [ -n "${ACTIVE_VISION_MODEL:-}" ]; then
    MODEL_FILE="$(cd "$SCRIPT_DIR/.." && pwd)/classifier/${ACTIVE_VISION_MODEL}.pt"
    if [ -f "$MODEL_FILE" ]; then
        META_PY="$SCRIPT_DIR/venv/bin/python"
        [ -x "$META_PY" ] || META_PY="$PY"
        MODEL_TYPE=$(
            "$META_PY" - "$MODEL_FILE" <<'PYEOF' 2>/dev/null || echo "siglip2"
import sys, zipfile
p = sys.argv[1]
try:
    from main import _read_pt_metadata
    mc = (_read_pt_metadata(p) or {}).get("model_class", "")
except Exception:
    with zipfile.ZipFile(p) as zf:
        raw = zf.read(next(n for n in zf.namelist() if n.endswith("data.pkl")))
    if b"FeatureStoreEnsembleHead" in raw:
        mc = "FeatureStoreEnsembleHead"
    elif any(k in raw for k in (b"NaFlexDualClassifier", b"NaFlexClassifier", b"FlyReservoirClassifier")):
        mc = "NaFlexClassifier"
    else:
        mc = "timm"
if mc == "FeatureStoreEnsembleHead":
    print("feature_store")
elif mc in ("NaFlexClassifier", "NaFlexDualClassifier", "FlyReservoirClassifier"):
    print("siglip2")
else:
    print("eva02")
PYEOF
        )
        ARGS=(--model "$MODEL_TYPE" --model-path "$MODEL_FILE")
    fi
fi

exec nice -n 15 ionice -c 3 "$PY" -u score_crawler.py "${ARGS[@]}"
