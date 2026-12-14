#!/usr/bin/env bash
# Opens, updates or closes the one "Follow upstream failed" issue after a run of
# follow-upstream.yml. Success is only what is listed below; anything else,
# a cancelled (timed out) job included, counts as a failure.
#
# Environment: TEST_RESULT, PUSH_RESULT (job results), CHANGED, RUN_URL, and
# when known PINS, CONFLICT_BRANCH, CONFLICTS, WORKFLOWS_CHANGED, PUSH_ERROR.
set -euo pipefail

TITLE="Follow upstream failed"
UPSTREAM="https://github.com/RiDDiX/home-assistant-matter-hub.git"

# The repo is public: match only the issue this workflow opened itself. The
# author is filtered here because gh's --author search returned nothing for it.
number="$(gh issue list --state open --limit 100 --json number,title,author \
  --jq "map(select(.title == \"$TITLE\" and .author.login == \"app/github-actions\"))[0].number // empty")"

if [ "$TEST_RESULT" = success ] &&
  { [ "$PUSH_RESULT" = success ] ||
    { [ "$PUSH_RESULT" = skipped ] && [ "${CHANGED:-}" = false ]; }; }; then
  if [ -n "$number" ]; then
    gh issue close "$number" --comment "Fixed: $RUN_URL passed."
  fi
  exit 0
fi

# One line that names this failure, so it is reported once. It leaves out the
# upstream commits: they move often while one failure stands.
key="test $TEST_RESULT, push $PUSH_RESULT"
if [ -n "${CONFLICTS:-}" ]; then
  key="$key, conflict merging upstream ${CONFLICT_BRANCH:-} in: $CONFLICTS"
fi
if [ "${WORKFLOWS_CHANGED:-}" = true ]; then
  key="$key, upstream changed workflow files, which GITHUB_TOKEN may not push"
fi

{
  echo "main was not changed. Run: $RUN_URL"
  echo
  echo '```'
  echo "$key"
  echo "upstream commits: ${PINS:-unknown}"
  if [ -n "${PUSH_ERROR:-}" ]; then
    echo "$PUSH_ERROR"
  fi
  echo '```'
  echo
  echo "To fix by hand, on a clone of this fork's main (your own token needs the workflow scope):"
  echo
  echo '```'
  for branch in main alpha; do
    echo "git fetch $UPSTREAM $branch && git merge FETCH_HEAD   # resolve any conflict, then commit"
  done
  echo "pnpm install && pnpm run lint && pnpm run test && pnpm run build"
  echo "git push origin HEAD:main"
  echo '```'
} >body.md

if [ -z "$number" ]; then
  gh issue create --title "$TITLE" --body-file body.md
  exit 0
fi
seen="$(gh issue view "$number" --json body,comments --jq '[.body, .comments[].body] | join("\n")')"
# The trailing newline keeps "a.txt" from matching an older "a.txt b.txt".
if [[ "$seen"$'\n' != *"$key"$'\n'* ]]; then
  gh issue comment "$number" --body-file body.md
fi
