#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
run=$(mktemp -d)
trap 'rm -f "$run/bridge"; rmdir "$run"' EXIT
swiftc -swift-version 6 -warnings-as-errors -parse-as-library -o "$run/bridge" \
  App/WorkspaceState.swift App/BrowsingHistory.swift WorkspaceKit/Sources/WorkspaceKit/FileListing.swift QA/BridgeSample.swift
bun QA/bridge-sample.ts | "$run/bridge"
