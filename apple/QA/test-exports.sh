#!/bin/bash
# The share sheet can disappear while a private copy remains. Check both
# sides from outside the guest, without selecting a share destination.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${GUEST_DERIVED_DATA:?Build with QA/build-guest.sh --simulator first.}"
guest="$GUEST_DERIVED_DATA/Build/Products/Debug-iphonesimulator/Elaborating.app"
bundle=ing.elaborat.mobile.SwiftQA
[[ "$(plutil -extract CFBundleIdentifier raw "$guest/Info.plist")" = "$bundle" ]]
[[ "$(plutil -extract WorkspaceHost raw "$guest/Info.plist")" = localhost ]]
run=$(mktemp -d "$GUEST_DERIVED_DATA/exports.XXXXXXXX")
echo "Export results in $run"
sim=$(xcrun simctl create 'elaborat.ing sharing' com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro-Max \
  "${EXPORT_RUNTIME:-com.apple.CoreSimulator.SimRuntime.iOS-18-6}")
cleanup() {
  xcrun simctl shutdown "$sim" || true
  xcrun simctl delete "$sim"
}
trap cleanup EXIT
xcrun simctl bootstatus "$sim" -b >"$run/boot.log"
xcrun simctl install "$sim" "$guest"
container=$(xcrun simctl get_app_container "$sim" "$bundle" data)
for test in testShareCancellation testStopWhileSharing; do
  log="$run/$test.log"
  xcodebuild -project UITests/Journeys.xcodeproj -scheme Journeys \
    -destination "platform=iOS Simulator,id=$sim" -derivedDataPath "$GUEST_DERIVED_DATA/ExportTests" \
    -parallel-testing-enabled NO -jobs 2 -resultBundlePath "$run/$test.xcresult" \
    'SWIFT_ACTIVE_COMPILATION_CONDITIONS=DEBUG GUEST_FIXTURE' test \
    "-only-testing:Journeys/Journeys/$test" >"$log" 2>&1 &
  runner=$!
  while kill -0 "$runner" 2>/dev/null; do
    find "$container/tmp" -name welcome.mdx -type f -size +0c -print >>"$run/$test.copies"
    sleep 0.2
  done
  wait "$runner" || { tail -30 "$log"; exit 1; }
  grep -F "$test" "$log" | grep -F 'passed ('
  test -s "$run/$test.copies" || { echo 'The test never saw a populated export.' >&2; exit 1; }
  if [[ -n "$(find "$container/tmp" -name welcome.mdx -print -quit)" ]]; then
    echo "Temporary copy left behind after $test" >&2
    exit 1
  fi
  echo "Observed a populated export and verified cleanup after $test."
done
