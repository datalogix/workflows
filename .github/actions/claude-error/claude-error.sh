#!/usr/bin/env bash
# Shows the error a failed Claude session ended with, read from the last result of claude-code-action's execution file.
# Only that result's error text, API status and subtype reach the log: show-full-output would print the whole session,
# which the log of a public repository exposes. Never fails, so the action's own failure stays the job's.
set -uo pipefail

file=${EXECUTION_FILE:-}
[[ -n "$file" && -s "$file" ]] || exit 0

# The file is a JSON array of the session's messages (a single object is accepted too). The message stays on one line
# and short, and % is escaped as workflow commands require
if ! message=$(jq -r '
  [if type == "array" then .[] else . end | select(type == "object" and .type == "result")] | last
  | select(. != null and (.is_error == true or .subtype != "success"))
  | ((.result // "" | tostring | gsub("\\s+"; " ") | ltrimstr(" ") | rtrimstr(" ")) as $text
    | ([(.subtype // empty | tostring | select(. != "success")), (.api_error_status // empty | tostring | "API status \(.)")] | join(", ")) as $details
    | "Claude session failed\(if $details == "" then "" else " (\($details))" end): \(if $text == "" then "no message"
        elif ($text | length) > 500 then $text[0:500] + "…" else $text end)")
  | gsub("%"; "%25")' "$file" 2>/dev/null); then
  echo "::warning::Could not read the Claude execution file"
  exit 0
fi
[[ -n "$message" ]] || exit 0

echo "::error title=Claude session failed::${message}"
