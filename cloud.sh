#!/bin/sh
set -eu
umask 077
cd -P -- "$(dirname -- "$0")"
exec /usr/bin/python3 -IB ops/cloud_cli.py "$@"
