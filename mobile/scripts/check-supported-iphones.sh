#!/usr/bin/env bash
# Exercise the bridge controllers and phone journeys from shipped source against THIS web build.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
cd "$root"
manifest=mobile/supported-iphone-builds.json
jq -e 'type == "array" and all(.[]; (.build | type == "string" and length > 0) and (.commit | type == "string" and test("^[0-9a-f]{40}$"))) and ([.[].build] | length == (unique | length))' "$manifest" > /dev/null
if [[ $(jq length "$manifest") == 0 ]]; then
  echo "No distributed iPhone builds are recorded yet."
  exit 0
fi
test -s dist/index.html
while IFS= read -r revision; do
  echo "Testing supported iPhone release at $revision against the candidate workbench"
  git cat-file -e "$revision:tests/mobile/playwright.config.ts"
  release_dir=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/elaborating-ios-release.XXXXXXXX")
  git archive "$revision" | tar -xf - -C "$release_dir"
  cp -R dist "$release_dir/dist"
  if [[ -d dist-sandbox ]]; then cp -R dist-sandbox "$release_dir/dist-sandbox"; fi
  (
    cd "$release_dir" &&
    bun install --frozen-lockfile &&
    (cd mobile && bun install --frozen-lockfile) &&
    bunx --no-install playwright install --with-deps webkit &&
    bunx --no-install playwright test --config=tests/mobile/playwright.config.ts --project=iphone-webkit
  ) || {
    if [[ -d "$release_dir/test-results/mobile" ]]; then
      mkdir -p test-results/supported-iphones
      cp -R "$release_dir/test-results/mobile" "test-results/supported-iphones/$revision"
    fi
    exit 1
  }
  rm -rf -- "$release_dir"
done < <(jq -r '[.[].commit] | unique[]' "$manifest")
