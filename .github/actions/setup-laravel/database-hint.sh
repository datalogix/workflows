#!/usr/bin/env bash
# Warns when a Laravel app's phpunit.xml (or phpunit.xml.dist) expects a database server and the database input is
# sqlite, so no server is started for the tests. The database is never chosen from phpunit.xml. Only a warning: a file
# that cannot be read ends the script without failing the step.
# Env: DATABASE (the database input of setup-laravel), DATABASE_HINT (false skips the check)
set -euo pipefail

if [ "${DATABASE_HINT:-true}" = false ] || [ "${DATABASE:-sqlite}" != sqlite ]; then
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

# DB_CONNECTION and DB_URL, tab-separated, from the <server> or <env> tags of the file, ignoring commented-out lines
# (the Laravel skeleton comments out its SQLite ones). Laravel reads $_SERVER (<server>) before $_ENV (<env>)
if ! values=$(perl -e '
  open(my $handle, "<", $ARGV[0]) or die "$ARGV[0]: $!\n";
  local $/;
  my $xml = <$handle>;
  defined $xml or die "$ARGV[0]: $!\n";
  $xml =~ s/<!--.*?-->//gs;
  my %found;
  while ($xml =~ /<(env|server)\b([^>]*)>/g) {
    my ($tag, $attributes) = ($1, $2);
    next unless $attributes =~ /\bname\s*=\s*["\x27](DB_CONNECTION|DB_URL)["\x27]/;
    my $name = $1;
    next unless $attributes =~ /\bvalue\s*=\s*["\x27]([^"\x27]*)["\x27]/;
    $found{"$tag $name"} //= $1;
  }
  my $connection = $found{"server DB_CONNECTION"} // $found{"env DB_CONNECTION"} // "";
  my $url = $found{"server DB_URL"} // $found{"env DB_URL"} // "";
  print "$connection\t$url";
' "$file"); then
  echo "::warning file=$file::Could not read $file to check the database of the tests."
  exit 0
fi
connection=${values%%$'\t'*}
url=${values#*$'\t'}

# DB_URL wins over DB_CONNECTION; only its scheme is printed, never its credentials
if [ -n "$url" ]; then
  scheme=$(printf '%s' "${url%%:*}" | tr '[:upper:]' '[:lower:]')
  case "$scheme" in
    pgsql | postgres | postgresql) connection=pgsql ;;
    mysql | mysql2) connection=mysql ;;
    mariadb) connection=mariadb ;;
    *) exit 0 ;;
  esac
  setting="DB_URL with the $scheme scheme"
else
  setting="DB_CONNECTION=$connection"
fi

case "$connection" in
  pgsql) database=postgres name=PostgreSQL ;;
  mysql) database=mysql name=MySQL ;;
  mariadb) database=mariadb name=MariaDB ;;
  *) exit 0 ;;
esac

echo "::warning file=$file::$file sets $setting, but the app is prepared on SQLite and no database server runs. Set the database input (database: $database) to run the tests on $name."
