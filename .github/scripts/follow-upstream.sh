#!/usr/bin/env bash
# Merges the latest upstream commits into the checked out fork branch, so the
# fork's own change stays on top of current upstream. It never pushes; the
# workflow (follow-upstream.yml) tests the result first.
#
# A merge, not a rebase: rebasing the fork main would need a force push.
# Releases are tags on main and alpha, so following those two branches also
# follows every release.
#
# Environment (all optional):
#   UPSTREAM_URL       repository to follow
#   UPSTREAM_BRANCHES  branches to merge, in order
#   PINS               exact commits, one per branch, to rebuild an earlier run
#   GITHUB_OUTPUT      file that receives the step outputs
#
# Exit 0: merged, or nothing new. Exit 1: conflict. Anything else: git failed.
set -euo pipefail

UPSTREAM_URL="${UPSTREAM_URL:-https://github.com/RiDDiX/home-assistant-matter-hub.git}"
read -r -a branches <<<"${UPSTREAM_BRANCHES:-main alpha}"
read -r -a pins <<<"${PINS:-}"
GITHUB_OUTPUT="${GITHUB_OUTPUT:-/dev/stdout}"

output() { echo "$1=$2" >>"$GITHUB_OUTPUT"; }

export GIT_AUTHOR_NAME="github-actions[bot]"
export GIT_AUTHOR_EMAIL="41898282+github-actions[bot]@users.noreply.github.com"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME"
export GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"

base="$(git rev-parse HEAD)"
output base "$base"

# Fetch every branch before merging any, so a failed fetch changes nothing.
targets=()
for index in "${!branches[@]}"; do
  branch="${branches[$index]}"
  git fetch --no-tags "$UPSTREAM_URL" "refs/heads/$branch"
  tip="$(git rev-parse FETCH_HEAD)"
  targets+=("${pins[$index]:-$tip}")
done
output pins "${targets[*]}"

for index in "${!branches[@]}"; do
  branch="${branches[$index]}"
  target="${targets[$index]}"
  if git merge-base --is-ancestor "$target" HEAD; then
    echo "upstream $branch ${target:0:8}: already in"
    continue
  fi
  echo "upstream $branch ${target:0:8}: merging"
  if ! git merge --no-ff -m "chore: merge upstream $branch ${target:0:8}" "$target"; then
    conflicts="$(git diff --name-only --diff-filter=U | tr '\n' ' ')"
    output conflict_branch "$branch"
    output conflicts "${conflicts% }"
    git merge --abort
    git reset --hard "$base"
    echo "conflict merging upstream $branch in: $conflicts" >&2
    exit 1
  fi
done

if [ "$(git rev-parse HEAD)" = "$base" ]; then
  output changed false
  exit 0
fi

output changed true
output tree "$(git rev-parse 'HEAD^{tree}')"
# GitHub refuses a push of workflow file changes made with GITHUB_TOKEN.
if git diff --quiet "$base" HEAD -- .github/workflows; then
  output workflows_changed false
else
  output workflows_changed true
fi
