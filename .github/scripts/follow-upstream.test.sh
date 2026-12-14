#!/usr/bin/env bash
# Tests follow-upstream.sh against throwaway local repositories: no network,
# nothing outside a temp folder. Run: bash .github/scripts/follow-upstream.test.sh
set -euo pipefail

SCRIPT="$(cd "$(dirname "$0")" && pwd)/follow-upstream.sh"
ROOT="$(mktemp -d "${TMPDIR:-/tmp}/follow-test.XXXXXX")"
trap 'rm -rf "$ROOT"' EXIT

export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid
export GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
export GIT_CONFIG_GLOBAL="$ROOT/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global init.defaultBranch main
git config --global advice.detachedHead false

failures=0
check() { # description, expected, actual
  if [ "$2" = "$3" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1: expected [$2], got [$3]"
    if [ -f "${WORLD:-}/log" ]; then cat "$WORLD/log"; fi
    failures=$((failures + 1))
  fi
}

commit_file() { # repo, file, content
  mkdir -p "$(dirname "$1/$2")"
  printf '%s\n' "$3" >"$1/$2"
  git -C "$1" add "$2"
  git -C "$1" commit -q -m "change $2"
}

# A fresh upstream with main and alpha, and a fork of it carrying one change.
new_world() {
  WORLD="$(mktemp -d "$ROOT/world.XXXXXX")"
  UP="$WORLD/upstream"
  FORK="$WORLD/fork"
  git init -q "$UP"
  commit_file "$UP" app.txt "one"
  git -C "$UP" branch alpha
  git clone -q "$UP" "$FORK"
  commit_file "$FORK" ours.txt "our change"
}

advance() { # branch, file, content
  git -C "$UP" checkout -q "$1"
  commit_file "$UP" "$2" "$3"
}

run_follow() { # extra env assignments
  : >"$WORLD/out"
  status=0
  (cd "$FORK" && env UPSTREAM_URL="$UP" GITHUB_OUTPUT="$WORLD/out" "$@" bash "$SCRIPT") >"$WORLD/log" 2>&1 || status=$?
}

output() { sed -n "s/^$1=//p" "$WORLD/out"; }
head_of() { git -C "$FORK" rev-parse HEAD; }
is_in_head() { if git -C "$FORK" merge-base --is-ancestor "$1" HEAD; then echo yes; else echo no; fi; }

echo "# nothing new upstream"
new_world
before="$(head_of)"
run_follow
check "exit" 0 "$status"
check "changed" false "$(output changed)"
check "head unchanged" "$before" "$(head_of)"

echo "# alpha moved"
new_world
ours="$(head_of)"
advance alpha feature.txt "new"
run_follow
check "exit" 0 "$status"
check "changed" true "$(output changed)"
check "our commit kept" yes "$(is_in_head "$ours")"
check "upstream alpha merged" yes "$(is_in_head "$(git -C "$UP" rev-parse alpha)")"
check "workflows unchanged" false "$(output workflows_changed)"
check "tree reported" "$(git -C "$FORK" rev-parse 'HEAD^{tree}')" "$(output tree)"

echo "# main and alpha both moved"
new_world
advance main release.txt "release"
advance alpha feature.txt "new"
run_follow
check "exit" 0 "$status"
check "upstream main merged" yes "$(is_in_head "$(git -C "$UP" rev-parse main)")"
check "upstream alpha merged" yes "$(is_in_head "$(git -C "$UP" rev-parse alpha)")"

echo "# conflict with our change"
new_world
before="$(head_of)"
advance alpha ours.txt "their version"
run_follow
check "exit" 1 "$status"
check "conflicting file named" "ours.txt" "$(output conflicts)"
check "conflicting branch named" "alpha" "$(output conflict_branch)"
check "head unchanged" "$before" "$(head_of)"
check "work tree clean" "" "$(git -C "$FORK" status --porcelain)"

echo "# upstream changes a workflow file"
new_world
advance main .github/workflows/ci.yml "on: push"
run_follow
check "exit" 0 "$status"
check "workflows changed" true "$(output workflows_changed)"

echo "# pinned commits rebuild the tested tree although upstream moved on"
new_world
advance alpha feature.txt "new"
start="$(head_of)"
run_follow
tree="$(output tree)"
pins="$(output pins)"
git -C "$FORK" reset -q --hard "$start"
advance alpha later.txt "later"
run_follow PINS="$pins"
check "exit" 0 "$status"
check "same tree" "$tree" "$(output tree)"

echo "# upstream unreachable is an error, not 'nothing new'"
new_world
run_follow UPSTREAM_URL="$WORLD/nowhere"
check "non zero exit" yes "$([ "$status" -ne 0 ] && echo yes || echo no)"
check "no changed=false" "" "$(output changed)"

echo "# a followed branch that is gone is an error"
new_world
run_follow UPSTREAM_BRANCHES="main gone"
check "non zero exit" yes "$([ "$status" -ne 0 ] && echo yes || echo no)"

if [ "$failures" -ne 0 ]; then
  echo "$failures failed"
  exit 1
fi
echo "all passed"
