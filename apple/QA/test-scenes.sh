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
run=$(mktemp -d "$GUEST_DERIVED_DATA/scenes.XXXXXXXX")
echo "Results in $run"
source QA/simulator.sh
create_test_simulator 'elaborat.ing scene recovery' 'iPad mini (A17 Pro)' "${SCENE_RUNTIME:-}"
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
