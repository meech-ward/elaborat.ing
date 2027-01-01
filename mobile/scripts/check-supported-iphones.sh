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
release_root=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/elaborating-ios-release.XXXXXXXX")
trap 'rm -rf -- "$release_root"' EXIT
while IFS= read -r revision; do
  echo "Testing supported iPhone release at $revision against the candidate workbench"
  git cat-file -e "$revision:tests/mobile/playwright.config.ts"
  release_dir="$release_root/$revision"
  mkdir "$release_dir"
  git archive "$revision" | tar -xf - -C "$release_dir"
  # A candidate web build calls the candidate backend API, including newer RPCs.
  # Resolve the mock's imports from the candidate checkout alongside its fixtures.
  ln -sf "$root/tests/browser/fake-supabase.ts" "$release_dir/tests/browser/fake-supabase.ts"
  # What counts as an error of the page depends on this web build and the browser,
  # not on the shipped app. A copy, so that it imports the release's own Playwright.
  cp "$root/tests/browser/fixtures.ts" "$release_dir/tests/browser/fixtures.ts"
  if [[ "$revision" == 6c820cb7dbcd4a6de9c8313aef6ddfe12c941dd7 ]]; then
    # Build 1 predates Playwright's ESM marker and the wait for the review read
    # after saving. The latter patch changes only test timing and its import.
    git show aab62abf30d4ae363945797ad8abdc90372976dd:mobile/src/package.json > "$release_dir/mobile/src/package.json"
    git show --format= 4283cf31c48553c3742ea1e45de17d94c71ddfc8 -- tests/mobile/workbench.spec.ts | git -C "$release_dir" apply
    # Touch Source now uses CodeMirror. Adapt only browser DOM interactions;
    # keep the shipped native bridge/controllers and exact-byte assertions.
    git -C "$release_dir" apply --unidiff-zero "$root/mobile/compat/0.1-touch-source-tests.patch"
  elif [[ "$revision" == 6551049859800490d209b1100f04dbd7863f6d28 || "$revision" == 323a6575c65df9d6aac1cfd1a69cc0e920514022 ]]; then
    # Fit moved into More tools. Keep both shipped bridges and the tool and zoom assertions.
    git -C "$release_dir" apply --unidiff-zero "$root/mobile/compat/0.2-canvas-fit-menu.patch"
    # A full reload can abort mocked responses after first paint. Wait for the list and search.
    git -C "$release_dir" apply --unidiff-zero "$root/mobile/compat/0.2-projects-ready.patch"
  elif [[ "$revision" == 7f515ccbf6ff3a4e7614ea80d0f8fd94c007fc30 ]]; then
    # Build 6 shipped with explicit guest transfer and the native palette.
    # Use the matching journeys from its preview release. Keep the archived bridge.
    git diff "$revision" 9521eb031130376cb1fe6741afaaa331a60cc330 -- tests/mobile/apple-workbench.spec.ts | git -C "$release_dir" apply
  fi
  # Builds 6 and 7 read guest sign-in methods on launch. Let that request
  # finish before WebKit reloads the page in the appearance journey.
  if [[ "$revision" == 7f515ccbf6ff3a4e7614ea80d0f8fd94c007fc30 || "$revision" == 94cb21bc23e3108efad27211b51692acc01f1505 ]]; then
    git -C "$release_dir" apply "$root/mobile/compat/reading-provider-ready.patch"
  fi
  # Builds 3–7 used one group name for both surfaces. Match the current
  # accessible name while keeping the original tool, zoom and focus assertions.
  if [[ -f "$release_dir/tests/mobile/c5-canvas.spec.ts" ]] && grep -Fq 'name: "Drawing tools", exact: true }).getByRole("button", { name: diagram ?' "$release_dir/tests/mobile/c5-canvas.spec.ts"; then
    git -C "$release_dir" apply --unidiff-zero "$root/mobile/compat/diagram-navigation.patch"
  fi
  cp -R dist "$release_dir/dist"
  if [[ -d dist-sandbox ]]; then cp -R dist-sandbox "$release_dir/dist-sandbox"; fi
  (
    cd "$release_dir" &&
    bun install --frozen-lockfile &&
    (cd mobile && bun install --frozen-lockfile) &&
    bunx --no-install playwright install --with-deps webkit &&
    bunx --no-install playwright test --config=tests/mobile/playwright.config.ts --project=iphone-webkit --workers=2
  ) || {
    if [[ -d "$release_dir/test-results/mobile" ]]; then
      mkdir -p test-results/supported-iphones
      cp -R "$release_dir/test-results/mobile" "test-results/supported-iphones/$revision"
    fi
    exit 1
  }
  rm -rf -- "$release_dir"
done < <(jq -r '[.[].commit] | unique[]' "$manifest")
