#!/usr/bin/env bash
set -euo pipefail

source_sha=$(git rev-parse HEAD)
git fetch origin main --tags
if [[ "$source_sha" != "$(git rev-parse origin/main)" ]]; then
  echo "A newer commit is on main. Skipping this release attempt."
  exit 0
fi

# Chrome versions use numeric components. Exclude prerelease and legacy tags.
last_tag=$(git tag --list 'v*' --sort=-version:refname |
  awk '/^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/ && !tag { tag = $0 } END { print tag }')
last_version=${last_tag#v}
current_version=$(node -p 'require("./package.json").version')

if [[ -n "$last_tag" ]]; then
  last_source=$last_tag
  if [[ "$(git log -1 --format=%s "$last_tag")" == "chore: prepare release $last_tag" ]]; then
    last_source="$last_tag^"
  fi
  if git diff --quiet "$last_source" "$source_sha" -- entrypoints public wxt.config.ts package.json package-lock.json; then
    echo "The release inputs haven't changed since $last_tag."
    exit 0
  fi
fi

next_version=$(node --input-type=module - "$current_version" "$last_version" "${CI_EVENT:-push}" <<'JS'
const [current, last, event] = process.argv.slice(2);
function parse(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error(`Invalid release version: ${version}`);
  }
  const parts = version.split(".").map(Number);
  if (parts.every((part) => part === 0) || parts.some((part) => part > 65535)) {
    throw new Error(`Version outside Chrome's allowed range: ${version}`);
  }
  return parts;
}
const currentParts = parse(current);
const lastParts = last ? parse(last) : [0, 0, 0];
const difference = currentParts.map((part, index) => part - lastParts[index]).find(Boolean);
if (difference > 0) {
  process.stdout.write(current);
} else if (event === "schedule") {
  lastParts[2]++;
  const next = lastParts.join(".");
  parse(next);
  process.stdout.write(next);
}
JS
)

if [[ -z "$next_version" ]]; then
  echo "Routine changes will be included in the next weekly release."
  exit 0
fi

tag="v$next_version"
npm version "$next_version" --allow-same-version --no-git-tag-version --ignore-scripts
git add package.json package-lock.json
# A dedicated release commit identifies the verified source for future comparisons.
git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  commit --allow-empty -m "chore: prepare release $tag"
git fetch origin main
if [[ "$source_sha" != "$(git rev-parse origin/main)" ]]; then
  echo "Main advanced while preparing $tag. Skipping this release."
  exit 0
fi

git push origin "HEAD:refs/tags/$tag"
