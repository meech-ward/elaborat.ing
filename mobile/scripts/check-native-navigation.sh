#!/bin/bash
set -euo pipefail
: "${1:?Usage: check-native-navigation.sh SIMULATOR_UDID [RESULT_DIRECTORY]}"
C5_DEVICE="$1"
C5_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
C5_RESULTS="${2:-$(mktemp -d /tmp/elaborating-native-navigation.XXXXXX)}"
mkdir -p "$C5_RESULTS"
xcrun simctl get_app_container "$C5_DEVICE" ing.elaborat.mobile app >/dev/null
xcodebuild test -project "$C5_ROOT/uitests/Gestures.xcodeproj" -scheme GestureTests \
  -destination "id=$C5_DEVICE" -derivedDataPath "$C5_RESULTS/build" \
  -resultBundlePath "$C5_RESULTS/Navigation.xcresult" -parallel-testing-enabled NO \
  CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=-
