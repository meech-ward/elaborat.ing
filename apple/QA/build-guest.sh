#!/bin/bash
# Use the same synthetic guest workbench on a development device as on a simulator.
# Build from an isolated copy to keep the server and guest assets out of archives.
set -euo pipefail
cd "$(dirname "$0")/../.."
case "${1:-}" in
  --simulator|--large-simulator|--shared-library-simulator)
    destination="generic/platform=iOS Simulator"
    platform=iphonesimulator
    settings=(ARCHS="$(uname -m)" ONLY_ACTIVE_ARCH=YES)
    ;;
  "")
    destination="generic/platform=iOS"
    platform=iphoneos
    settings=(DEVELOPMENT_TEAM="${APPLE_TEAM_ID:?Set APPLE_TEAM_ID to your local development team.}")
    ;;
  *) echo "Usage: bash QA/build-guest.sh [--simulator|--large-simulator|--shared-library-simulator]" >&2; exit 2 ;;
esac
: "${GUEST_DERIVED_DATA:?Set GUEST_DERIVED_DATA to an absolute QA build path.}"
[[ "$GUEST_DERIVED_DATA" = /* ]]
mkdir -p "$GUEST_DERIVED_DATA"
grep -Fq '<meta name="elaborating-apple-workbench" content="1"' dist/index.html || {
  echo 'Run bun run build:browser-test with the current editor first.' >&2
  exit 1
}
stage="$GUEST_DERIVED_DATA/fixture"
# Keep the fixture sets apart even when reusing the same build directory.
if [[ "${1:-}" == --large-simulator ]]; then stage="$GUEST_DERIVED_DATA/large-fixture"; fi
if [[ "${1:-}" == --shared-library-simulator ]]; then stage="$GUEST_DERIVED_DATA/shared-fixture"; fi
mkdir -p "$stage/apple" "$stage/mobile/modules/workspace-navigation"
rsync -a --exclude=.build --exclude=xcuserdata --exclude=.swiftpm \
  apple/{App,Configuration,Elaborating.xcodeproj,WorkspaceKit} "$stage/apple/"
rsync -a mobile/modules/workspace-navigation/ios "$stage/mobile/modules/workspace-navigation/"
cp experiments/SwiftShell/App/GuestAssets.swift apple/QA/GuestServer.swift "$stage/apple/App/"
# The lab packager verifies browser-test settings and disconnects the local backend.
guest="$stage/apple/App/Guest.bundle"
if ! cmp -s "$guest/index.html" dist/index.html; then
  pack=$(mktemp -d "$stage/assets.XXXXXXXX")
  TARGET_BUILD_DIR="$pack" UNLOCALIZED_RESOURCES_FOLDER_PATH=. PLATFORM_NAME=iphoneos \
    SRCROOT="$PWD/experiments/SwiftShell" bash experiments/SwiftShell/bundle-fixture.sh
  if [[ -d "$guest" ]]; then mv "$guest" "$pack/old"; fi
  mv "$pack/Guest" "$guest"
  rm -rf "$pack"
fi
mkdir -p "$guest/s"
if [[ "${1:-}" == --large-simulator ]]; then
  # Only the local guest's lazy starter module changes. The real workbench
  # creates, indexes and pages the notes through the usual offline store.
  starter=("$guest"/assets/welcomeNote-*.js)
  [[ ${#starter[@]} == 1 && -f "${starter[0]}" ]] || {
    echo "Expected one welcomeNote module in the guest bundle." >&2
    exit 1
  }
  bun build apple/QA/large-guest.ts --target browser --outfile "${starter[0]}"
fi
cp mobile/.maestro/fixtures/c5-{comments,library,library-change,slow-library}.html "$guest/s/"
cp apple/QA/c5-provider.html apple/QA/c6-library.html apple/QA/c6-history.html apple/QA/c6-navigation.html "$guest/s/"
for fixture in paging failed-page refresh refresh-removed refresh-blocked refresh-available; do
  cp apple/QA/c6-library.html "$guest/s/c6-$fixture.html"
done
cat >"$guest/s/c6-expired.html" <<'HTML'
<!doctype html>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="elaborating-apple-workbench" content="1">
<p style="padding-top:12rem"><button>Open thread</button></p>
<script type="module" src="/s/expired-reply.js"></script>
HTML
cp "$guest/s/c6-expired.html" "$guest/s/c6-copy.html"
bun build apple/QA/expired-reply.ts --target browser --outfile "$guest/s/expired-reply.js"
for fixture in back direct via-home restore shortcut; do
  cp apple/QA/c6-navigation.html "$guest/s/c6-$fixture.html"
done
if [[ "${1:-}" == --shared-library-simulator ]]; then
  cp apple/QA/c6-navigation.html "$guest/index.html"
fi
cp apple/QA/c5-opening.js "$guest/s/"
sed 's|<head>|<head><script src="/s/c5-opening.js"></script>|' "$guest/index.html" > "$guest/s/c5-opening.html"
cp "$guest/s/c5-library.html" "$guest/s/c5-startup.html"
plutil -replace CFBundleDisplayName -string 'elaborat.ing QA' "$stage/apple/Configuration/Info.plist"
plutil -insert NSAppTransportSecurity -json '{"NSAllowsLocalNetworking":true}' "$stage/apple/Configuration/Info.plist"
cd "$stage/apple"
xcodebuild -project Elaborating.xcodeproj -scheme Elaborating -configuration Debug \
  -derivedDataPath "$GUEST_DERIVED_DATA" -destination "$destination" -jobs 2 \
  "${settings[@]}" PRODUCT_BUNDLE_IDENTIFIER=ing.elaborat.mobile.SwiftQA \
  WORKSPACE_SCHEME=elaborating-qa CODE_SIGN_ENTITLEMENTS=Configuration/QA.entitlements \
  WORKSPACE_HOST=localhost WORKSPACE_PORT=48475 AUTH_HOST=accounts.example.invalid 'SWIFT_ACTIVE_COMPILATION_CONDITIONS=DEBUG GUEST_FIXTURE' build
test -s "$GUEST_DERIVED_DATA/Build/Products/Debug-$platform/Elaborating.app/Guest.bundle/index.html"
