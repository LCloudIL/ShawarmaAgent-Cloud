#!/bin/sh
# Compatibility with `sh backup.sh` from the project root or cron.
set -eu
exec /bin/bash "$(dirname -- "$0")/ops/dr.sh" "$@"
