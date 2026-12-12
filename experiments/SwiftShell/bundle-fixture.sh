#!/bin/bash
set -eu
destination="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/Guest"
source="$SRCROOT/../../dist"
if [[ "$PLATFORM_NAME" != iphoneos && "${GUEST_ASSETS:-NO}" != YES ]]; then
    if [[ -d "$destination" ]]; then
        echo 'Use a clean build folder to switch from the embedded fixture to the simulator server.' >&2
        exit 1
    fi
    exit 0
fi
# Only package the synthetic browser-test build, never a deployed project.
if ! grep -lF 'http://127.0.0.1:54321' "$source"/assets/*.js >/dev/null; then
    echo 'Run bun run build:browser-test in the repository first.' >&2
    exit 1
fi
mkdir -p "$destination"
rsync -a --exclude=agent-preview/ --exclude=chat-card/ --exclude=_headers "$source/" "$destination/"
# Point the guest bundle away from any running Supabase development stack.
grep -lF 'http://127.0.0.1:54321' "$destination"/assets/*.js | while IFS= read -r script; do
    sed -i '' 's|http://127\.0\.0\.1:54321|https://127.0.0.1:54999|g' "$script"
done
