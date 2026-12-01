#!/usr/bin/env bash
# Warns when a Laravel app's phpunit.xml (or phpunit.xml.dist) expects a database server and the database input is
# sqlite, so no server is started for the tests. The database is never chosen from phpunit.xml.
# Env: DATABASE (the database input of setup-laravel)
set -euo pipefail

if [ "${DATABASE:-sqlite}" != sqlite ]; then
  exit 0
fi

# PHPUnit reads phpunit.xml before phpunit.xml.dist
file=
for candidate in phpunit.xml phpunit.xml.dist; do
  if [ -f "$candidate" ]; then
    file=$candidate
    break
  fi
done
if [ -z "$file" ]; then
  exit 0
fi

# The value of <env name="DB_CONNECTION" value="..."/>, ignoring commented-out lines (the Laravel skeleton comments
# out its SQLite ones)
connection=$(perl -0777 -ne '
  s/<!--.*?-->//gs;
  while (/<env\b([^>]*)>/g) {
    my $attributes = $1;
    if ($attributes =~ /\bname\s*=\s*["\x27]DB_CONNECTION["\x27]/ && $attributes =~ /\bvalue\s*=\s*["\x27]([^"\x27]*)["\x27]/) {
      print $1;
      last;
    }
  }
' "$file")

case "$connection" in
  pgsql) database=postgres name=PostgreSQL ;;
  mysql) database=mysql name=MySQL ;;
  mariadb) database=mariadb name=MariaDB ;;
  *) exit 0 ;;
esac

echo "::warning file=$file::$file sets DB_CONNECTION=$connection, but the app is prepared on SQLite and no database server runs. Set the database input (database: $database) to run the tests on $name."
