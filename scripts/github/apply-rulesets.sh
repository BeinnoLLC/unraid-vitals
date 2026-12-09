#!/usr/bin/env bash
# Apply the "main protection" ruleset to BeinnoLLC/unraid-vitals.
#   --dry-run  print the JSON and the gh command that would run; no API call.
#   (no flag)  create or update the ruleset (needs repo admin via gh auth).
set -euo pipefail

REPO="BeinnoLLC/unraid-vitals"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FILE="$DIR/rulesets/main.json"
NAME="main protection"

dry_run=false
case "${1:-}" in
  --dry-run) dry_run=true ;;
  "") ;;
  *) echo "usage: $0 [--dry-run]" >&2; exit 2 ;;
esac

[[ -f "$FILE" ]] || { echo "missing $FILE" >&2; exit 1; }

if $dry_run; then
  echo "# Ruleset payload ($FILE):"
  cat "$FILE"
  echo
  echo "# Intended commands (not executed):"
  echo "gh auth status"
  echo "gh api repos/$REPO/rulesets --jq '.[] | select(.name==\"$NAME\") | .id'"
  echo "# if an id is found:"
  echo "gh api --method PUT repos/$REPO/rulesets/<id> --input $FILE"
  echo "# otherwise:"
  echo "gh api --method POST repos/$REPO/rulesets --input $FILE"
  exit 0
fi

gh auth status
id="$(gh api "repos/$REPO/rulesets" --jq ".[] | select(.name==\"$NAME\") | .id" | head -n1)"
if [[ -n "$id" ]]; then
  echo "Updating ruleset $id ($NAME)"
  gh api --method PUT "repos/$REPO/rulesets/$id" --input "$FILE"
else
  echo "Creating ruleset ($NAME)"
  gh api --method POST "repos/$REPO/rulesets" --input "$FILE"
fi
