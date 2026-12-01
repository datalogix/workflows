# shellcheck shell=bash
# Sourced by the action scripts. The findings of the security review, which security-review/publish.sh keeps in its
# single pull request comment as base64 JSON (Claude's text cannot write a comment: see publish.sh), and which
# security-review/check.sh, risk-gate and fix-security read. Only comments of github-actions[bot] count.

# The line that ends the security review comment
# shellcheck disable=SC2034 # used by the scripts that source this file
SECURITY_REVIEW_MARKER='<!-- claude-security-review -->'
# The hidden line with the findings, as a jq regex capturing the base64 data
FINDINGS_LINE='<!-- claude-security-review-findings: (?<data>[A-Za-z0-9+/=]+) -->'

# The hidden line for the base64 data $1
findings_line() { printf '<!-- claude-security-review-findings: %s -->' "$1"; }

# Prints the base64 data kept in the security review comment of pull request $1, or nothing without one. Fails when gh
# does, so an API error is not mistaken for a pull request without findings
stored_findings() {
  local stored
  stored=$(gh api --paginate "repos/$GITHUB_REPOSITORY/issues/$1/comments?per_page=100" \
    --jq ".[] | select(.user.login == \"github-actions[bot]\" and (.body | contains(\"$SECURITY_REVIEW_MARKER\"))) | .body
      | [capture(\"$FINDINGS_LINE\").data][0] // \"\"") || return
  printf '%s' "${stored%%$'\n'*}"
}

# The findings of the base64 data $1 as a JSON array of objects: empty for no data or data that does not decode
decode_findings() {
  jq -n --arg data "$1" \
    '(try ($data | @base64d | fromjson) catch []) | if type == "array" then map(select(type == "object")) else [] end'
}
