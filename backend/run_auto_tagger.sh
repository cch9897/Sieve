#!/bin/bash
# Incremental auto-tagger runner — processes ALL untagged images
# Resource limits: max 4 cores, 2GB RAM, low priority
# Scheduled by backend/systemd/sieve-auto-tagger.timer (user scope). The service
# unit carries the cgroup limits, so they are actually enforced — the previous
# cron entry could not, because `systemd-run --user` needs a user D-Bus session
# that cron does not provide (see auto_tagger_cron.log).
# Uses flock to prevent concurrent runs.
set -euo pipefail

LOCKFILE="/tmp/booru-auto-tagger.lock"

exec 200>"$LOCKFILE"
if ! flock -n 200; then
    echo "Auto-tagger already running, skipping."
    exit 0
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"
# shellcheck disable=SC1091
source venv/bin/activate

TAGGER_CMD='nice -n 15 ionice -c 3 taskset -c 0-3 python auto_tagger.py --batch 99999 --sleep 0.5 --threshold 0.35 2>&1 | tee /tmp/booru_auto_tagger.log'

# `set -o pipefail` inside the pipeline is what makes a crash visible: without it
# the pipeline reports tee's status, so a python crash or an OOM kill exited 0
# and monitoring could not see the failure.
if [ -n "${INVOCATION_ID:-}" ]; then
    # Started by the systemd unit, whose cgroup already caps memory and CPU.
    # Wrapping in another systemd-run scope here would be redundant and would
    # fail whenever no user bus is reachable.
    bash -c "set -o pipefail; $TAGGER_CMD"
else
    # Invoked directly (manual run / legacy cron). Apply the same limits
    # explicitly so the 2GiB ceiling is preserved on every path.
    systemd-run --user --scope -q \
        -p MemoryMax=2G \
        -p MemorySwapMax=0 \
        -p CPUQuota=400% \
        bash -c "set -o pipefail; $TAGGER_CMD"
fi
