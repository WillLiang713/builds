#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/common.sh"

source_is_in_workspace() {
  case "${SOURCE_DIR}" in
    "${PROJECT_ROOT}"/*|"${WORKSPACE}"/*) return 0 ;;
    *) return 1 ;;
  esac
}

remove_source_tree() {
  source_is_in_workspace || die "refusing to remove source outside workspace: ${SOURCE_DIR}"
  log "removing source checkout: ${SOURCE_DIR}"
  rm -rf "${SOURCE_DIR}"
}

clone_upstream_source() {
  mkdir -p "$(dirname "${SOURCE_DIR}")"
  log "cloning upstream: ${UPSTREAM_REPO}"
  if [[ -n "${UPSTREAM_REF}" ]] && git ls-remote --exit-code --heads "${UPSTREAM_REPO}" "${UPSTREAM_REF}" >/dev/null 2>&1; then
    git clone --branch "${UPSTREAM_REF}" "${UPSTREAM_REPO}" "${SOURCE_DIR}"
  else
    git clone "${UPSTREAM_REPO}" "${SOURCE_DIR}"
  fi
}

# Stock feeds must match the current upstream tree exactly. Only extra feeds
# managed by this builder (nikki) may be appended.
sync_feeds_from_upstream() {
  local line feed_line name url location

  [[ -f feeds.conf.default ]] || die "feeds.conf.default not found"
  log "syncing feeds.conf from upstream feeds.conf.default"
  cp feeds.conf.default feeds.conf

  feed_line="src-git ${NIKKI_FEED_NAME} ${NIKKI_FEED_URL};${NIKKI_FEED_BRANCH}"
  if grep -Eq "^src-git[[:space:]]+${NIKKI_FEED_NAME}[[:space:]]" feeds.conf; then
    log "nikki feed already listed in feeds.conf.default"
  else
    log "adding extra feed ${NIKKI_FEED_NAME}: ${NIKKI_FEED_URL};${NIKKI_FEED_BRANCH}"
    printf '\n%s\n' "${feed_line}" >> feeds.conf
  fi

  while IFS= read -r line || [[ -n "${line}" ]]; do
    [[ "${line}" =~ ^src- ]] || continue
    grep -Fxq "${line}" feeds.conf || die "feeds.conf drifted from upstream, missing: ${line}"
  done < feeds.conf.default

  if [[ -d feeds ]]; then
    shopt -s nullglob
    for dir in feeds/*; do
      [[ -d "${dir}" ]] || continue
      name="$(basename "${dir}")"
      [[ "${name}" == *.tmp ]] && continue
      url="$(awk -v n="${name}" '$1 ~ /^src-/ && $2 == n { print $3; exit }' feeds.conf || true)"
      if [[ -z "${url}" ]]; then
        log "removing leftover feed checkout not in feeds.conf: ${name}"
        rm -rf "${dir}" "feeds/${name}.index" "feeds/${name}.targetindex" "feeds/${name}.tmp"
        continue
      fi
      location=""
      if [[ -f "feeds/${name}.tmp/location" ]]; then
        location="$(< "feeds/${name}.tmp/location")"
      fi
      if [[ -n "${location}" && "${location}" != "${url}" ]]; then
        log "removing stale feed ${name}: ${location} -> ${url}"
        rm -rf "${dir}" "feeds/${name}.index" "feeds/${name}.targetindex" "feeds/${name}.tmp"
      fi
    done
    shopt -u nullglob
  fi

  if [[ -d package/feeds ]]; then
    log "clearing package/feeds so installed packages match current feeds"
    rm -rf package/feeds
  fi

  while IFS= read -r line; do
    log "feed: ${line#src-git }"
  done < <(grep -E '^src-git[[:space:]]' feeds.conf || true)
}

ensure_dirs

if [[ -d "${SOURCE_DIR}/.git" ]]; then
  origin_url="$(git -C "${SOURCE_DIR}" remote get-url origin || true)"
  if [[ -n "${origin_url}" && "${origin_url}" != "${UPSTREAM_REPO}" ]]; then
    log "upstream repository changed: ${origin_url} -> ${UPSTREAM_REPO}"
    remove_source_tree
  fi
fi

if [[ ! -d "${SOURCE_DIR}/.git" ]]; then
  if find "${SOURCE_DIR}" -mindepth 1 -maxdepth 1 2>/dev/null | read -r _; then
    die "source directory exists but is not a git checkout: ${SOURCE_DIR}"
  fi
  clone_upstream_source
else
  log "using existing source checkout: ${SOURCE_DIR}"
  git -C "${SOURCE_DIR}" fetch --prune --tags origin
fi

if [[ -n "${UPSTREAM_REF}" ]]; then
  log "checking out upstream ref: ${UPSTREAM_REF}"
  if git -C "${SOURCE_DIR}" rev-parse --verify --quiet "origin/${UPSTREAM_REF}"; then
    git -C "${SOURCE_DIR}" checkout -f -B "${UPSTREAM_REF}" "origin/${UPSTREAM_REF}"
  else
    git -C "${SOURCE_DIR}" checkout --force "${UPSTREAM_REF}"
  fi
fi

ensure_source_tree

pushd "${SOURCE_DIR}" >/dev/null

sync_feeds_from_upstream

log "updating feeds"
./scripts/feeds update -a

log "installing feeds"
./scripts/feeds install -a

popd >/dev/null

select_nikki_mihomo_provider
ensure_luci_app_tailscale

if [[ -f "$(filogic_image_file)" ]]; then
  count="$("${SCRIPT_DIR}/list-devices.sh" --raw | wc -l | tr -d ' ')"
  log "Filogic device profiles available: ${count}"
else
  die "Filogic image definitions were not found after initialization"
fi

missing=()
for package_name in luci-app-nikki luci-theme-argon luci-app-turboacc-mtk luci-app-ttyd luci-app-upnp luci-app-tailscale-community tailscale; do
  if [[ -z "$(find_package_makefile "${package_name}")" ]]; then
    missing+=("${package_name}")
  fi
done
if [[ -z "$(find_package_makefile mtwifi-cfg-ucode)" && -z "$(find_package_makefile mtwifi-cfg)" ]]; then
  missing+=("mtwifi-cfg-ucode")
fi

if (( ${#missing[@]} > 0 )); then
  printf '[builder] Missing package directories after feeds install:\n' >&2
  printf '  %s\n' "${missing[@]}" >&2
  die "check feeds.conf, nikki feed URL, tailscale community LuCI repo, or package names"
fi

log "init complete"
