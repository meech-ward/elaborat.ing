#!/usr/bin/env bash
# Rebuild the two deployed histories on a disposable database, release by
# release, and upgrade them using the same CLI preflight and migrations as a
# hosted release. Each release names its newest migration, then the ones that
# were still missing: written on a branch, and applied after newer ones.
set -euo pipefail
history=${1:?Pass production or staging}
live="20261209100836 20261209101418 20261209102521 20261211003132"
# Production got the two membership migrations of 31 December before these.
waiting="20261228043111 20261228084023 20261229131746 20261230145435 20261230150029 20261230154200"
case "$history" in
  production)
    releases=("20261116011558 20261110211124 20261110211158 20261110211627" "20261202004659" "20261223072116 $live" "20261231032222 $waiting")
    port=55822 ;;
  staging)
    releases=("20261117180717 20261110211124 20261110211158 20261110211627 20261116005912 20261116010733 20261116011558" "20261211003132" "20261230154200")
    port=55922 ;;
  *) echo "Unknown deployment history: $history" >&2; exit 1 ;;
esac
root=$(pwd)
tmp=$(mktemp -d)
mkdir -p "$tmp/supabase/migrations"
cp -R supabase/templates supabase/tests "$tmp/supabase/"
sed -e "s/^project_id = .*/project_id = \"elab-upgrade-$history-${RANDOM}\"/" \
    -e "s/^port = 54322$/port = $port/" supabase/config.toml > "$tmp/supabase/config.toml"
# Copy a release's migrations: up to its newest one, without the missing ones.
copy_release() {
  local newest missing file name version
  read -r newest missing <<< "$1"
  for file in supabase/migrations/*.sql; do
    name=${file##*/}
    version=${name%%_*}
    [[ $version > $newest || " $missing " == *" $version "* ]] && continue
    cp "$file" "$tmp/supabase/migrations/"
  done
}
copy_release "${releases[0]}"
cli=(bun x supabase@3.6.0)
cleanup() {
  "${cli[@]}" stop --no-backup --workdir "$tmp" >/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT
"${cli[@]}" db start --workdir "$tmp"
for release in "${releases[@]:1}"; do
  copy_release "$release"
  bun "$root/scripts/push-migrations.mjs" --skip-vault --workdir "$tmp"
done
cp supabase/migrations/*.sql "$tmp/supabase/migrations/"
bun "$root/scripts/push-migrations.mjs" --skip-vault --workdir "$tmp"
"${cli[@]}" test db --workdir "$tmp"
