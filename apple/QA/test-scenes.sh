#!/bin/bash
# Terminate only this script's backgrounded guest. Never target an existing
# simulator, user's app or live signed installation.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${GUEST_DERIVED_DATA:?Build QA/build-guest.sh --simulator first}"
guest="$GUEST_DERIVED_DATA/Build/Products/Debug-iphonesimulator/Elaborating.app"
bundle=ing.elaborat.mobile.SwiftQA
test -f "$guest/Guest.bundle/index.html"
test "$(plutil -extract CFBundleIdentifier raw "$guest/Info.plist")" = "$bundle"
run=$(mktemp -d)
echo "Results in $run"
sim=$(xcrun simctl create "elaborat.ing scene recovery" \
  com.apple.CoreSimulator.SimDeviceType.iPad-mini-A17-Pro \
  com.apple.CoreSimulator.SimRuntime.iOS-18-6)
cleanup() {
  xcrun simctl shutdown "$sim" || true
  xcrun simctl delete "$sim"
}
trap cleanup EXIT
xcrun simctl bootstatus "$sim" -b >"$run/boot.log"
xcrun simctl install "$sim" "$guest"
xcodebuild -project UITests/Journeys.xcodeproj -scheme Journeys \
  -destination "platform=iOS Simulator,id=$sim" -derivedDataPath "$GUEST_DERIVED_DATA/SceneTests" \
  -parallel-testing-enabled NO -jobs 2 -resultBundlePath "$run/Scenes.xcresult" \
  'SWIFT_ACTIVE_COMPILATION_CONDITIONS=DEBUG GUEST_FIXTURE SCENE_RECOVERY' test \
  -only-testing:Journeys/Journeys/testTabletBrowser \
  -only-testing:Journeys/Journeys/testWindowRestoration 2>&1 | tee "$run/test.log" |
  while IFS= read -r line; do
    case "$line" in
      *"Added attachment named 'interrupt-scenes'"*)
        xcrun simctl terminate "$sim" "$bundle" ;;
      *"error:"*|"Test Case "*|*"TEST SUCCEEDED"*|*"TEST FAILED"*) echo "$line" ;;
    esac
  done
grep -q "testTabletBrowser.*passed (" "$run/test.log"
grep -q "testWindowRestoration.*passed (" "$run/test.log"
