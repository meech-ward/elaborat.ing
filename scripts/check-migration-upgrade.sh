#!/usr/bin/env bash
# Rebuild the two deployed histories on a disposable database and upgrade them
# using the same CLI preflight and migrations as a hosted release.
set -euo pipefail
history=${1:?Pass production or staging}
case "$history" in
  production) latest=20261116011558; port=55822 ;;
  staging) latest=20261117180717; port=55922 ;;
  *) echo "Unknown deployment history: $history" >&2; exit 1 ;;
esac
root=$(pwd)
tmp=$(mktemp -d)
mkdir -p "$tmp/supabase/migrations"
cp -R supabase/templates supabase/tests "$tmp/supabase/"
sed -e "s/^project_id = .*/project_id = \"elab-upgrade-$history-${RANDOM}\"/" \
    -e "s/^port = 54322$/port = $port/" supabase/config.toml > "$tmp/supabase/config.toml"
for file in supabase/migrations/*.sql; do
  name=${file##*/}
  version=${name%%_*}
  [[ $version > $latest || $version == 20261110* ]] && continue
  [[ $history == staging && $version == 20261116* ]] && continue
  cp "$file" "$tmp/supabase/migrations/"
done
cli=(bun x supabase@2.118.0)
cleanup() {
  "${cli[@]}" stop --no-backup --workdir "$tmp" >/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT
"${cli[@]}" db start --workdir "$tmp"
cp supabase/migrations/*.sql "$tmp/supabase/migrations/"
bun "$root/scripts/push-migrations.mjs" --local --skip-vault --workdir "$tmp"
"${cli[@]}" test db --workdir "$tmp"
