#!/bin/bash
# Exercise the real WKNavigationDelegate termination path in a new simulator.
# Only the loopback guest and the runner are installed here.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${GUEST_DERIVED_DATA:?Build the simulator guest with QA/build-guest.sh --simulator first.}"
[[ "$GUEST_DERIVED_DATA" = /* ]]
guest="$GUEST_DERIVED_DATA/Build/Products/Debug-iphonesimulator/Elaborating.app"
bundle=ing.elaborat.mobile.SwiftQA
[[ "$(plutil -extract CFBundleIdentifier raw "$guest/Info.plist")" = "$bundle" ]]
[[ "$(plutil -extract WorkspaceHost raw "$guest/Info.plist")" = localhost ]]
test -s "$guest/Guest.bundle/s/c5-comments.html"
run=$(mktemp -d "$GUEST_DERIVED_DATA/recovery.XXXXXXXX")
echo "Recovery results in $run"
sim=$(xcrun simctl create "elaborat.ing recovery" \
  com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro-Max \
  "${RECOVERY_RUNTIME:-com.apple.CoreSimulator.SimRuntime.iOS-18-6}")
cleanup() {
  xcrun simctl shutdown "$sim" || true
  xcrun simctl delete "$sim"
}
trap cleanup EXIT
xcrun simctl bootstatus "$sim" -b
xcrun simctl install "$sim" "$guest"

interrupt_editor() {
  local app parent child
  app=$(xcrun simctl get_app_container "$sim" "$bundle" app)
  # Refuse ambiguous matches, including multiple web workers. Never signal
  # an app, a process in another simulator or a browser on the host.
  parent=$(ps -A -o ppid=,args= | awk -v app="$app/Elaborating" '$2 == app { print $1 }')
  [[ "$parent" =~ ^[0-9]+$ && "$(ps -cp "$parent" -o comm=)" = launchd_sim ]] || return 1
  child=$(ps -Aceo pid=,ppid=,comm= | awk -v parent="$parent" \
    '$2 == parent && $3 == "com.apple.WebKit.WebContent" { print $1 }')
  [[ "$child" =~ ^[0-9]+$ ]] || return 1
  [[ "$(ps -p "$child" -o args=)" == *.simruntime/*/WebContentExtension.appex/com.apple.WebKit.WebContent* ]] || return 1
  kill -TERM "$child"
}

xcodebuild -project UITests/Journeys.xcodeproj -scheme Journeys \
  -destination "platform=iOS Simulator,id=$sim" -derivedDataPath "$GUEST_DERIVED_DATA/RecoveryTests" \
  -parallel-testing-enabled NO -jobs 1 -resultBundlePath "$run/Recovery.xcresult" \
  'SWIFT_ACTIVE_COMPILATION_CONDITIONS=DEBUG GUEST_FIXTURE WEBKIT_RECOVERY' test \
  -only-testing:Journeys/Journeys/testStoppedEditor \
  -only-testing:Journeys/Journeys/testStoppedComment \
  -only-testing:Journeys/Journeys/testStoppedReaderInBackground \
  -only-testing:Journeys/Journeys/testStoppedCanvas 2>&1 | tee "$run/test.log" |
  while IFS= read -r line; do
    case "$line" in
      *"Added attachment named 'interrupt-"*)
        if ! interrupt_editor; then
          echo "No unique WebKit process for this guest. No interruption sent." >&2
          touch "$run/interruption-failed"
        fi
        ;;
      *"error:"*|"Test Case "*|*"TEST SUCCEEDED"*|*"TEST FAILED"*) echo "$line" ;;
    esac
  done

test ! -e "$run/interruption-failed"
for test in Editor Comment Canvas ReaderInBackground; do
  grep -q "testStopped$test.*passed (" "$run/test.log"
done
