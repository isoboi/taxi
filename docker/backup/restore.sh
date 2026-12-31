#!/usr/bin/env bash
# Восстановление. Ключ приходит через ввод и на диск сервера не попадает:
#   restore.sh check <копия> < backup-key.txt   пробное: в отдельную базу, боевую не трогает
#   restore.sh apply <копия> < backup-key.txt   настоящее: только в пустую базу
set -euo pipefail

mode=${1:-}
name=${2:-}
copy="/backups/$name"
if [[ ! $mode =~ ^(check|apply)$ || ! $name =~ ^20[0-9_-]+$ || ! -d $copy ]]; then
  echo 'restore.sh check|apply <копия> < backup-key.txt. Есть копии:' >&2
  find /backups -mindepth 1 -maxdepth 1 -type d -name '20*' -exec basename {} \; | sort >&2
  exit 2
fi
key=$(cat)
live=$PGDATABASE

sql() { psql -X -q -A -t -v ON_ERROR_STOP=1 -d "$1" -c "$2"; }
tables() { sql "$1" "select tablename from pg_tables where schemaname = 'public' order by 1"; }
load() {
  age -d -i <(printf '%s\n' "$key") "$copy/db.dump.age" |
    pg_restore --no-owner --exit-on-error --single-transaction -d "$1"
}

# У каждого документа и QR из базы должен быть файл.
# В данных для разработки ключи не UUID, файлов там нет.
missing_files() {
  local files file missing=0
  files=$(sql "$1" "select k from (select \"fileKey\" k from \"DriverDocument\"
                                   union select \"qrFileKey\" from \"Driver\") f
                    where k ~ '^[0-9a-f]{8}-[0-9a-f-]{27}\$'")
  for file in $files; do
    if [[ ! -f $copy/files/$file ]]; then
      echo "Нет файла $file" >&2
      missing=$((missing + 1))
    fi
  done
  echo "$missing"
}

if ! (cd "$copy" && sha256sum -c -s db.sha256); then
  echo 'Копия базы повреждена' >&2
  exit 1
fi

if [[ $mode == check ]]; then
  test_db=restore_check
  sql postgres "drop database if exists $test_db"
  sql postgres "create database $test_db"
  trap 'sql postgres "drop database if exists $test_db"' EXIT
  load "$test_db"
  restored=$(tables "$test_db")
  if [[ -z $restored ]]; then
    echo 'В копии нет таблиц' >&2
    exit 1
  fi
  echo 'Строк в копии и в базе сейчас:'
  for table in $restored; do
    was=$(sql "$test_db" "select count(*) from \"$table\"")
    now=$(sql "$live" "select count(*) from \"$table\"" 2>/dev/null || echo '-')
    printf '%-24s %10s %10s\n' "$table" "$was" "$now"
  done
  missing=$(missing_files "$test_db")
  if ((missing > 0)); then
    echo "В копии не хватает файлов: $missing" >&2
    exit 1
  fi
  echo "Копия $name восстанавливается, все файлы на месте"
  exit 0
fi

existing=$(tables "$live")
if [[ -n $existing ]]; then
  echo "База $live не пустая, ничего не изменено. Что делать: docs/15-server.md, раздел 5" >&2
  exit 1
fi
load "$live"
# лишнее не удаляем: новых файлов в копии может не быть
rsync -a "$copy/files/" /data/files/
missing=$(missing_files "$live")
echo "Восстановлено из $name, не хватает файлов: $missing"
