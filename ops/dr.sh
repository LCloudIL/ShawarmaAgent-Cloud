#!/bin/bash
# Only the local Compose database, never DATABASE_URL or host PostgreSQL.
set -euo pipefail
umask 077
export LC_ALL=C
unset DOCKER_HOST DOCKER_CONTEXT COMPOSE_FILE
root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
dir=${BACKUP_DIR:-/var/backups/lavash}
recipient_file=${AGE_RECIPIENT_FILE:-/etc/lavash/backup.recipient}
retention=${KEEP_DAYS:-30}
minimum=${KEEP_MIN:-7}
name_re='^lavash-[0-9]{8}T[0-9]{6}Z-[a-zA-Z0-9]{10}$'
stage= scratch=

die() { echo "backup: $*" >&2; exit 1; }
compose() {
    docker --host unix:///var/run/docker.sock compose --project-directory "$root" -f "$root/compose.yaml" "$@"
}
pg() {
    compose exec -T --user postgres db env -i PATH=/usr/local/bin:/usr/bin:/bin \
        PGHOST=/var/run/postgresql PGPORT=5432 PGUSER=lavash "$@"
}
sql() { pg psql -X -w -qAt -v ON_ERROR_STOP=1 -d "$1" -f -; }
cleanup() {
    local status=$?
    trap - EXIT
    if [[ -n $scratch ]]; then
        pg dropdb -w --maintenance-db=postgres "$scratch" </dev/null || {
            echo "Failed to delete verification DB $scratch" >&2; status=1;
        }
    fi
    if [[ -n $stage ]]; then
        rm -f -- "$stage/db.dump.age" "$stage/sha256"
        rmdir -- "$stage"
    fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

lock_store() {
    [[ $dir == /* && ! -L $dir ]] || die 'BACKUP_DIR: an absolute path without a symlink is required'
    mkdir -p -- "$dir"
    [[ -O $dir && $(stat -c %a -- "$dir") == 700 ]] || die 'BACKUP_DIR: check the owner and mode 0700'
    exec 8<"$dir"
    flock -n 8 || die 'Another storage operation is still running'
}
valid_bundle() {
    local b=$1 hash
    [[ -d $b && ! -L $b && -f $b/db.dump.age && ! -L $b/db.dump.age && -s $b/db.dump.age &&
       -f $b/sha256 && ! -L $b/sha256 && $(stat -c %s -- "$b/sha256") == 65 ]] || return 1
    read -r hash <"$b/sha256" || return 1
    [[ $hash =~ ^[0-9a-f]{64}$ && $(sha256sum <"$b/db.dump.age") == "$hash  -" ]]
}
create() {
    local recipient stamp bundle
    recipient=$(cat -- "$recipient_file") || die 'A file with the age public key is required'
    [[ $recipient =~ ^age1[ac-hj-np-z02-9]{58}$ ]] || die 'Expected a single age X25519 public key'
    # Reject a fresh database where the application has not yet initialized its schema.
    sql lavash <"$root/ops/core.sql" >/dev/null || die 'lavash DB is not ready'
    stamp=$(date -u +%Y%m%dT%H%M%SZ)
    stage=$(mktemp -d -- "$dir/.partial.XXXXXXXXXX")
    bundle="$dir/lavash-$stamp-${stage##*.}"
    # A database dump does not include roles/passwords. Keep auth DDL but not enrollment data.
    pg pg_dump -w -d lavash -Fc --no-owner --no-privileges --no-tablespaces \
        --exclude-table-data='*.(auth*|*session*|*credential*|*bootstrap*|*passkey*|*totp*|*webauthn*|*recovery_code*|*password*)' \
        </dev/null | age -r "$recipient" >"$stage/db.dump.age" || die 'pg_dump or age failed'
    sha256sum <"$stage/db.dump.age" | cut -d' ' -f1 >"$stage/sha256"
    valid_bundle "$stage" || die 'Checksum failed'
    sync -f "$stage"
    mv -Tn -- "$stage" "$bundle"
    [[ ! -e $stage ]] || die 'Such a directory already exists'
    stage=
    sync -f "$dir"
    printf '%s\n' "$bundle"
}
rotate() {
    local cutoff b n=0
    local -a copies=()
    [[ $retention =~ ^[1-9][0-9]{0,3}$ && $minimum =~ ^[1-9][0-9]{0,3}$ ]] || die 'KEEP_DAYS and KEEP_MIN: from 1 to 9999'
    cutoff=$(date -u -d "$retention days ago" +%Y%m%dT%H%M%SZ)
    # Timestamp order (UTC, C locale); never follow symlinks or remove recursively.
    for b in "$dir"/lavash-*; do
        [[ ${b##*/} =~ $name_re && -d $b && ! -L $b ]] || continue
        copies+=("$b")
    done
    for ((i=${#copies[@]}-1; i>=0; i--)); do
        b=${copies[i]}
        if (( n >= minimum )) && [[ ${b##*/} < lavash-$cutoff ]]; then
            (
                flock -n 9 || die 'Archive is busy'
                valid_bundle "$b" || die "Damaged archive: $b"
                [[ $(find "$b" -mindepth 1 -maxdepth 1 -printf x) == xx ]] || die 'Unexpected files in the archive'
                rm -- "$b/db.dump.age" "$b/sha256"
                rmdir -- "$b"
                echo "Deleted $b" >&2
            ) 9<"$b"
        else
            if (( n < minimum )); then
                valid_bundle "$b" || die "Damaged archive: $b"
            fi
            ((++n))
        fi
    done
}
import_sql() {
    # Explicit COMMIT is emitted only after both programs finish successfully.
    # EOF without COMMIT rolls back even if pg_restore received a truncated stream.
    cat "$root/ops/empty.sql" || return 1
    age -d -i "$AGE_IDENTITY_FILE" <"$1/db.dump.age" | \
        pg pg_restore --file=- --exit-on-error --no-owner --no-privileges --no-tablespaces || return 1
    printf '\n' || return 1
    cat "$root/ops/core.sql" "$root/ops/check-auth.sql" "$root/ops/after-restore.sql" || return 1
    echo 'COMMIT;'
}
recover() {
    local mode=$1 b=${2%/} target=lavash services
    [[ -n ${AGE_IDENTITY_FILE:-} && -f $AGE_IDENTITY_FILE && -r $AGE_IDENTITY_FILE ]] || die 'AGE_IDENTITY_FILE is required'
    [[ -d $b && ! -L $b ]] || die 'Specify the archive directory'
    exec 9<"$b"
    flock -sn 9 || die 'Archive is busy'
    valid_bundle "$b" || die 'Archive is incomplete or SHA-256 does not match'
    if [[ $mode == verify ]]; then
        target=lavash_verify_$(tr -d '-' </proc/sys/kernel/random/uuid)
        pg createdb -w --maintenance-db=postgres -T template0 "$target" </dev/null
        scratch=$target
        echo "Verification DB: $scratch" >&2
    else
        services=$(compose ps --services --status running)
        [[ $services == db ]] || die 'For restore, start only db of the new project'
    fi
    # Do not forward SQL errors (potential COPY data or prompts) to the journal.
    import_sql "$b" 2>/dev/null | sql "$target" >/dev/null 2>&1 || \
        die 'Import not confirmed: check that the DB is empty, and check the key, version, schema and archive. Do not retry over existing data.'
    echo "$mode: OK ($target)"
}

if (( $# == 0 )); then set -- create; fi
case "$1:$#" in
    create:1) lock_store; create ;;
    rotate:1) lock_store; rotate ;;
    run:1) lock_store; create; rotate ;;
    verify:2) recover verify "$2" ;;
    restore:3) [[ $3 == --confirm-empty-lavash ]] || die '--confirm-empty-lavash is required'; recover restore "$2" ;;
    *) die 'backup.sh [create | run | rotate | verify DIRECTORY | restore DIRECTORY --confirm-empty-lavash]' ;;
esac
