#!/bin/sh
set -eu
device=${1:?Pass the UDID of the signed-out test iPhone simulator}
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
bundle=ing.elaborat.mobile
url=elaborating://projects/6c0ca1a0-0000-4000-8000-000000000001/welcome.mdx

# Send the URL during startup while the first workspace can still be loading.
# Maestro checks the resulting screen after the operating system delivers it.
for timing in cold immediate immediate latest warm; do
  echo "Checking $timing link delivery"
  xcrun simctl terminate "$device" "$bundle" 2>/dev/null || true
  case "$timing" in
    immediate) xcrun simctl launch "$device" "$bundle" >/dev/null ;;
    latest)
      xcrun simctl launch "$device" "$bundle" >/dev/null
      xcrun simctl openurl "$device" "elaborating://projects/6c0ca1a0-0000-4000-8000-000000000001/sketch.excalidraw"
      ;;
    warm) xcrun simctl launch "$device" "$bundle" >/dev/null; sleep 2 ;;
  esac
  xcrun simctl openurl "$device" "$url"
  maestro --device "$device" test "$here/ios-startup-link.yaml"
done
