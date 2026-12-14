#!/usr/bin/env bash
# Tests follow-report.sh with a stand in for gh that records what it was asked
# to do. No network. Run: bash .github/scripts/follow-report.test.sh
set -euo pipefail

SCRIPT="$(cd "$(dirname "$0")" && pwd)/follow-report.sh"
ROOT="$(mktemp -d "${TMPDIR:-/tmp}/report-test.XXXXXX")"
trap 'rm -rf "$ROOT"' EXIT

mkdir "$ROOT/bin"
cat >"$ROOT/bin/gh" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$CALLS"
case "$1 $2" in
  # As seen on the real fork: gh's --author search returns nothing for the bot.
  # A stranger's issue with the same title is always open too.
  "issue list")
    filter="" author=""
    while [ "$#" -gt 0 ]; do
      if [ "$1" = --jq ]; then filter="$2"; fi
      if [ "$1" = --author ]; then author="$2"; fi
      shift
    done
    issues='[{"number":99,"title":"Follow upstream failed","author":{"login":"stranger"}}'
    if [ -n "$OPEN_NUMBER" ]; then
      issues="$issues,{\"number\":$OPEN_NUMBER,\"title\":\"Follow upstream failed\",\"author\":{\"login\":\"app/github-actions\"}}"
    fi
    if [ -n "$author" ]; then issues="["; fi
    printf '%s]' "$issues" | jq -r "$filter"
    ;;
  "issue view") cat "$SEEN" ;;
  "issue create" | "issue comment") cp body.md "$SEEN" ;;
esac
STUB
chmod +x "$ROOT/bin/gh"

failures=0
check() { # description, expected, actual
  if [ "$2" = "$3" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1: expected [$2], got [$3]"
    cat "$ROOT/log"
    failures=$((failures + 1))
  fi
}

# What the script did to the issue: create, comment, close or nothing.
report() { # test result, push result, changed, open issue number, extra env
  local test_result="$1" push_result="$2" changed="$3" open="$4"
  shift 4
  : >"$ROOT/calls"
  (cd "$ROOT" && env PATH="$ROOT/bin:$PATH" CALLS="$ROOT/calls" SEEN="$ROOT/seen" \
    OPEN_NUMBER="$open" RUN_URL=https://example.invalid/run \
    TEST_RESULT="$test_result" PUSH_RESULT="$push_result" CHANGED="$changed" \
    "$@" bash "$SCRIPT") >"$ROOT/log" 2>&1 || {
    echo "FAIL script exited non zero"
    cat "$ROOT/log"
    failures=$((failures + 1))
  }
  did="$(sed -n -E 's/^issue (create|comment|close).*/\1/p' "$ROOT/calls")"
  did="${did:-nothing}"
}

: >"$ROOT/seen"
report success success true 7
check "pushed: closes the open issue" close "$did"
report success skipped false 7
check "nothing new: closes the open issue" close "$did"
report success skipped false ""
check "nothing new, no issue: nothing" nothing "$did"
report failure skipped "" ""
check "test failed: opens an issue" create "$did"
report cancelled skipped "" 7
check "test timed out: not closed as fixed" comment "$did"
report success cancelled true ""
check "push timed out: opens an issue" create "$did"
report success skipped true 7
check "change left unpushed: not closed" comment "$did"

: >"$ROOT/seen"
report failure skipped "" "" CONFLICTS=a.txt CONFLICT_BRANCH=alpha PINS="1111 2222"
check "conflict: opens an issue" create "$did"
report failure skipped "" 7 CONFLICTS=a.txt CONFLICT_BRANCH=alpha PINS="1111 3333"
check "same conflict, upstream moved: no repeat" nothing "$did"
report failure skipped "" 7 CONFLICTS=b.txt CONFLICT_BRANCH=alpha PINS="1111 3333"
check "new conflict: comments" comment "$did"

report success success true 7
check "the workflow's own issue is closed, not the stranger's" yes \
  "$(grep -q '^issue close 7 ' "$ROOT/calls" && echo yes || echo no)"

if [ "$failures" -ne 0 ]; then
  echo "$failures failed"
  exit 1
fi
echo "all passed"
