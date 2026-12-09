#!/bin/bash
# Automated incremental MOSS-Image dataset expansion & VLM captioning pipeline.
# Scheduled by backend/systemd/sieve-moss-pipeline.timer (user scope).
# Concurrency is split cleanly into two independent locks:
#   - /tmp/sieve-moss-ingest.lock (inside run_moss_pipeline.py, Stages 1-3 on local 3070)
#   - /tmp/sieve-moss-vlm.lock    (inside caption_moss_vlm.py, Stage 4 on remote 5090)
# So 3070 expansion and 5090 VLM captioning can run simultaneously without blocking each other.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT/classifier"

if [ -f "$PROJECT_ROOT/.env" ]; then
    set -a
    # shellcheck disable=SC1091
    source "$PROJECT_ROOT/.env"
    set +a
fi

export SIEVE_PROJECT_ROOT="$PROJECT_ROOT"
export HF_HUB_OFFLINE="${HF_HUB_OFFLINE:-1}"
export TRANSFORMERS_OFFLINE="${TRANSFORMERS_OFFLINE:-1}"

PY="$PROJECT_ROOT/backend/venv/bin/python"
exec nice -n 15 ionice -c 3 "$PY" -u "$PROJECT_ROOT/classifier/run_moss_pipeline.py" "$@"
