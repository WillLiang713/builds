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

feed_line_name() {
  local line="$1"
  local -a parts
  local i
  read -r -a parts <<< "${line}"
  ((${#parts[@]} > 1)) || return 1
  for ((i = 1; i < ${#parts[@]}; i++)); do
    [[ "${parts[i]}" == --* ]] && continue
    printf '%s\n' "${parts[i]}"
    return 0
  done
  return 1
}

stock_feed_name() {
  local name="$1"
  awk -v n="${name}" '
    $1 ~ /^src-/ {
      for (i = 2; i <= NF; i++) {
        if ($i ~ /^--/) continue
        if ($i == n) found = 1
        break
      }
    }
    END { exit found ? 0 : 1 }
  ' feeds.conf.default
}

feed_conf_url() {
  local name="$1"
  awk -v n="${name}" '
    $1 ~ /^src-/ {
      found = 0
      for (i = 2; i <= NF; i++) {
        if ($i ~ /^--/) continue
        if (!found) {
          if ($i == n) found = 1
          else break
        } else {
          print $i
          exit
        }
      }
    }
  ' feeds.conf
}

# Keep extra src-* lines (user feeds) across init. Stock names always come from
# feeds.conf.default so leftover 24.10 pins cannot survive an upstream switch.
collect_extra_feed_lines() {
  local file="$1"
  local line name
  [[ -f "${file}" ]] || return 0
  while IFS= read -r line || [[ -n "${line}" ]]; do
    [[ "${line}" =~ ^src- ]] || continue
    name="$(feed_line_name "${line}")" || continue
    stock_feed_name "${name}" && continue
    printf '%s\n' "${line}"
  done < "${file}"
}

# Stock feeds must match the current upstream tree exactly. Extra feeds come
# from configs/feeds.extra and any non-stock lines already in feeds.conf.
sync_feeds_from_upstream() {
  local line feed_line name url location
  local -A extra_by_name=()
  local seen_nikki=0

  [[ -f feeds.conf.default ]] || die "feeds.conf.default not found"

  while IFS= read -r line || [[ -n "${line}" ]]; do
    [[ -n "${line}" ]] || continue
    name="$(feed_line_name "${line}")" || continue
    extra_by_name["${name}"]="${line}"
  done < <(collect_extra_feed_lines "${EXTRA_FEEDS_FILE}"; collect_extra_feed_lines feeds.conf)

  log "syncing stock feeds from upstream feeds.conf.default"
  cp feeds.conf.default feeds.conf

  if grep -Eq "^src-[[:alnum:]-]+[[:space:]]+(--[^[:space:]]+[[:space:]]+)*${NIKKI_FEED_NAME}[[:space:]]" feeds.conf; then
    seen_nikki=1
  fi

  if ((${#extra_by_name[@]} > 0)); then
    printf '\n' >> feeds.conf
    for name in "${!extra_by_name[@]}"; do
      line="${extra_by_name[${name}]}"
      log "keeping extra feed: ${line}"
      printf '%s\n' "${line}" >> feeds.conf
      [[ "${name}" == "${NIKKI_FEED_NAME}" ]] && seen_nikki=1
    done
  fi

  if (( seen_nikki == 0 )); then
    feed_line="src-git ${NIKKI_FEED_NAME} ${NIKKI_FEED_URL};${NIKKI_FEED_BRANCH}"
    log "adding extra feed ${NIKKI_FEED_NAME}: ${NIKKI_FEED_URL};${NIKKI_FEED_BRANCH}"
    printf '\n%s\n' "${feed_line}" >> feeds.conf
  fi

  mkdir -p "$(dirname "${EXTRA_FEEDS_FILE}")"
  : > "${EXTRA_FEEDS_FILE}"
  if ((${#extra_by_name[@]} > 0)); then
    for name in "${!extra_by_name[@]}"; do
      printf '%s\n' "${extra_by_name[${name}]}" >> "${EXTRA_FEEDS_FILE}"
    done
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
      url="$(feed_conf_url "${name}")"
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
for package_name in luci-app-nikki luci-theme-argon luci-app-turboacc-mtk luci-app-ttyd luci-app-upnp luci-app-tailscale-community tailscale luci-app-homeproxy sing-box; do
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
