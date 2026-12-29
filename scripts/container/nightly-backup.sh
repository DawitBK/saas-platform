#!/bin/sh
# The nightly dump of every database. A dump is written under a temporary name and takes its real name only when pg_dump
# succeeded, so a half-written file can never be mistaken for a backup. Old dumps are removed only after a run in which every
# database was dumped: if backups start failing, the last good ones stay.
#
# `--once` does a single run and exits (0 complete, 1 not).
BACKUP_DIR=${BACKUP_DIR:-/backups}

run_once() {
  stamp=$(date -u +%Y%m%d-%H%M%S)
  failed=0
  if ! dbs=$(psql -h postgres -U postgres -Atc "select datname from pg_database where not datistemplate and datname <> 'postgres'") || [ -z "$dbs" ]; then
    echo "backup $stamp FAILED: could not list the databases; old dumps kept"
    return 1
  fi
  for db in $dbs; do
    out="$BACKUP_DIR/$stamp-$db.dump"
    if pg_dump -h postgres -U postgres -Fc "$db" > "$out.partial" && mv "$out.partial" "$out"; then
      :
    else
      rm -f "$out.partial"
      echo "backup of $db failed"
      failed=1
    fi
  done
  if [ "$failed" -ne 0 ]; then
    echo "backup $stamp INCOMPLETE: old dumps kept"
    return 1
  fi
  find "$BACKUP_DIR" -name '*.dump' -mtime "+${BACKUP_KEEP:-7}" -delete
  echo "backup $stamp done"
}

if [ "$1" = "--once" ]; then
  run_once
  exit
fi

sleep 60
while true; do
  run_once
  sleep 86400
done
