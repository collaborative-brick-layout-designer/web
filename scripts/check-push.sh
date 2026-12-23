#!/usr/bin/env bash
# CI's quick checks, here, before you push: commit messages, the typecheck
# of every package, and lint. Half a minute at most; the tests are CI's.
#
#   scripts/check-push.sh      (or: pnpm check:push)
#
# The pre-push hook runs it. Run it yourself when you skip the hooks
# (LEFTHOOK=0, --no-verify), and after a merge: git runs no pre-commit hook
# for a merge commit, so two changes that each compile can break together.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 2
base=${1:-origin/main}
status=0

if git rev-parse --verify --quiet "$base^{commit}" >/dev/null; then
  echo "== files this branch changes against $base (is one of them not yours?)"
  git diff --stat "$base"...HEAD
  echo "== commit messages since $base"
  bad=$(git log --no-merges --format='%h %s' "$base..HEAD" |
    grep -vE '^[0-9a-f]+ (feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\(.+\))?!?: .+')
  if [ -n "$bad" ]; then
    printf '%s\n   not type(scope): subject\n' "$bad"
    status=1
  fi
fi

echo "== typecheck"
pnpm -r typecheck || status=1
echo "== lint"
pnpm -r lint || status=1

[ $status = 0 ] && echo "Ready to push." || echo "Fix the above before you push: CI fails on it."
exit $status
