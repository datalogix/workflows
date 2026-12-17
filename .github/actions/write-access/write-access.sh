#!/usr/bin/env bash
# Whether the user who triggered the run can push to the repository: Claude pushes and runs commands with the Claude
# token, and labels only need triage access. A bot is not a collaborator: it runs Claude only when allowed-bots names
# it. Settings come from the environment (see action.yml).
set -euo pipefail

# shellcheck source=SCRIPTDIR/../lib/github.sh
source "$(dirname "${BASH_SOURCE[0]}")/../lib/github.sh"

sender=${SENDER:-}

# A bot's name without [bot], lowercase, as claude-code-action compares them
bot_name() {
  local name
  name=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
  printf '%s' "${name%\[bot\]}"
}

if [ "${SENDER_TYPE:-}" = Bot ] || [[ "$sender" == *"[bot]" ]]; then
  name=$(bot_name "$sender")
  IFS=',' read -r -a allowed <<< "${ALLOWED_BOTS:-}"
  # An empty list is an unset array under set -u in bash 3
  for entry in ${allowed[@]+"${allowed[@]}"}; do
    entry=$(bot_name "$entry")
    if [ "$entry" = '*' ] || { [ -n "$entry" ] && [ "$entry" = "$name" ]; }; then
      echo "::notice::$sender is a bot in allowed-bots: Claude runs for it"
      exit 0
    fi
  done
  echo "::notice::$sender is a bot, which runs Claude only when allowed-bots names it"
  echo "skip=true" >> "$GITHUB_OUTPUT"
  exit 0
fi

# An error other than 404 (rate limit, server error) is not a lack of access
if ! permission=$(collaborator_permission "$sender"); then
  echo "::error::Could not read the permission of $sender: $permission"
  exit 1
fi
if ! is_write_permission "$permission"; then
  echo "::notice::$sender needs write access for Claude to run (has '${permission:-none}')"
  echo "skip=true" >> "$GITHUB_OUTPUT"
fi
