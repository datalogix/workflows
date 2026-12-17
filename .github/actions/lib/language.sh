# shellcheck shell=bash
# Sourced by the action scripts. The fixed texts exist in English and Portuguese; any other language gets English,
# like textIn() in cli/lib/claude.js. Workflows read it through the language action
language=${LANGUAGE:-}
case "${language#"${language%%[![:space:]]*}"}" in [Pp][Tt]*) english=false ;; *) english=true ;; esac

# Prints the English text or the Portuguese one
t() {
  if [ "$english" = true ]; then printf '%s' "$1"; else printf '%s' "$2"; fi
}
