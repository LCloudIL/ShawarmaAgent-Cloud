#!/bin/bash
# Run explicitly on Ubuntu only after a successful manual recovery drill.
set -euo pipefail
umask 077
[[ $# == 1 && $1 == --install ]] || { echo 'Usage: sudo bash ops/install-timer.sh --install' >&2; exit 2; }
[[ $EUID == 0 ]] || { echo 'Root required' >&2; exit 1; }
cd -- "$(dirname -- "$0")/.."
root=$(pwd -P)
[[ $root != *[[:space:]]* && -x backup.sh && -r /etc/lavash/backup.recipient ]] || {
    echo 'Check the install directory (no spaces in the path), backup.sh permissions and the public key' >&2; exit 1;
}
for tool in docker age flock systemctl; do command -v "$tool" >/dev/null; done
units=/etc/systemd/system
for ext in service timer; do
    file="$units/lavash-backup.$ext"
    [[ ! -e $file && ! -L $file ]] || { echo "Already exists: $file" >&2; exit 1; }
done
install -d -m 0700 -o root -g root /var/backups/lavash
install -m 0644 /dev/stdin "$units/lavash-backup.service" <<UNIT
[Unit]
Description=Encrypted local Lavash database backup and retention
Requires=docker.service
After=docker.service

[Service]
Type=oneshot
WorkingDirectory=$root
ExecStart=$root/backup.sh run
UMask=0077
TimeoutStartSec=6h
PrivateTmp=true
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/backups/lavash
UNIT
install -m 0644 /dev/stdin "$units/lavash-backup.timer" <<'UNIT'
[Unit]
Description=Daily Lavash backup (UTC)

[Timer]
OnCalendar=*-*-* 03:15:00 UTC
Persistent=true
RandomizedDelaySec=5m

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now lavash-backup.timer
systemctl list-timers --all lavash-backup.timer
