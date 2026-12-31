#!/usr/bin/env bash
# Копия базы и документов.
#   backup.sh daily    раз в день после BACKUP_HOUR, не вышло: повтор через 10 минут
#   backup.sh now      сделать копию сейчас
#   backup.sh health   свежая ли последняя копия
set -euo pipefail

ROOT=/backups
FILES=/data/files

copies() { find "$ROOT" -mindepth 1 -maxdepth 1 -type d -name '20*' -exec basename {} \; | sort; }

make_copy() {
  # ручная и ежедневная копии не должны писать в одну папку
  exec 9>"$ROOT/.lock"
  if ! flock -n 9; then
    echo 'Копия уже делается' >&2
    exit 1
  fi

  local name last oldest copy
  local partial="$ROOT/.partial"
  name=$(date +%F_%H%M%S)
  last=$(copies | tail -n 1)
  rm -rf "$partial"
  mkdir -m 700 "$partial"

  # Сначала база, потом файлы: документ, добавленный между ними, просто окажется лишним.
  # Открытой копия базы на диск не попадает, ключа для расшифровки на сервере нет.
  pg_dump --format=custom | age -r "$BACKUP_PUBLIC_KEY" -o "$partial/db.dump.age"
  (cd "$partial" && sha256sum db.dump.age >db.sha256)

  # Документы уже зашифрованы FILES_KEY и не меняются. Те, что есть в прошлой копии,
  # места второй раз не занимают (жёсткие ссылки).
  rsync -a ${last:+--link-dest="$ROOT/$last/files"} "$FILES/" "$partial/files/"

  sync
  mv "$partial" "$ROOT/$name"
  echo "Копия готова: $name, документов: $(find "$ROOT/$name/files" -type f | wc -l)"

  # старые удаляем только после удачной новой: перестали делаться копии, значит прежние целы
  oldest=$(date -d "@$(($(date +%s) - BACKUP_KEEP_DAYS * 86400))" +%F)
  for copy in $(copies); do
    if [[ ${copy%%_*} < $oldest ]]; then
      rm -rf "${ROOT:?}/$copy"
      echo "Удалена старая копия: $copy"
    fi
  done
}

case "${1:-}" in
  now) make_copy ;;
  daily)
    trap 'exit 0' TERM INT
    while true; do
      today=$(copies | grep "^$(date +%F)_" || true)
      if [[ -z $today ]] && ((10#$(date +%H) >= 10#$BACKUP_HOUR)); then
        # отдельный процесс: рядом с || bash не останавливает функцию на ошибке
        "$0" now || echo 'ОШИБКА: копия не сделана, повтор через 10 минут' >&2
      fi
      sleep 600 &
      wait $!
    done
    ;;
  health)
    # 26 часов: сутки и запас на саму копию
    last=$(copies | tail -n 1)
    if [[ -z $last || -z $(find "$ROOT/$last" -maxdepth 0 -mmin -1560) ]]; then
      echo 'Свежей копии нет'
      exit 1
    fi
    ;;
  *)
    echo 'backup.sh daily | now | health' >&2
    exit 2
    ;;
esac
