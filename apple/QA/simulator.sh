#!/bin/bash
# Source from a test script or a dedicated Bash subshell. One device per run.
create_test_simulator() {
  local name=$1 device=$2 runtime=${3:-}
  if [[ -n ${sim:-} ]]; then
    echo 'Start a separate test shell for each simulator.' >&2
    return 1
  fi
  # Omitting the runtime tells simctl to select the newest compatible one.
  sim=$(xcrun simctl create "$name" "$device" ${runtime:+"$runtime"}) || return 1
  readonly sim
  trap 'delete_test_simulator' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  echo "Disposable simulator: $sim"
}

delete_test_simulator() {
  xcrun simctl shutdown "$sim" 2>/dev/null || true
  xcrun simctl delete "$sim"
}
