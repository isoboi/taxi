# та же версия PostgreSQL, что у базы: pg_dump старше сервера не работает
FROM postgres:17-alpine
RUN apk add --no-cache age rsync
COPY backup.sh restore.sh /usr/local/bin/
RUN chmod 755 /usr/local/bin/backup.sh /usr/local/bin/restore.sh
ENV TZ=Asia/Dushanbe
ENTRYPOINT ["backup.sh"]
CMD ["daily"]
