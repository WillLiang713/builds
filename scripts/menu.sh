#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/common.sh"

run_target() {
  make --no-print-directory "$@"
}

reload_state() {
  load_env
  DEVICE_PROFILE="${DEVICE_PROFILE:-}"
  UI_LANGUAGE="${UI_LANGUAGE:-}"
}

select_language() {
  local choice

  while true; do
    printf '\n选择界面语言 / Select interface language\n'
    printf '1. 简体中文\n'
    printf '2. English\n\n'
    read -r -p '请选择 / Choose [1]: ' choice
    case "${choice}" in
      1|"")
        update_env_var UI_LANGUAGE zh_CN
        UI_LANGUAGE=zh_CN
        printf '界面语言已设置为简体中文。\n'
        return 0
        ;;
      2)
        update_env_var UI_LANGUAGE en
        UI_LANGUAGE=en
        printf 'Interface language set to English.\n'
        return 0
        ;;
      *)
        printf '无效选项 / Invalid choice: %s\n' "${choice}" >&2
        ;;
    esac
  done
}

source_ready() {
  [[ -f "$(filogic_image_file)" ]]
}

ensure_ready_for_menu() {
  if source_ready; then
    return 0
  fi

  if ui_is_zh; then
    printf '首次运行，正在准备上游源码和软件源...\n'
  else
    printf 'Preparing upstream source and feeds for the first run...\n'
  fi
  run_target init
}

custom_package_count() {
  [[ -f "${CUSTOM_SEED}" ]] || {
    printf '0'
    return
  }
  grep -Ec '^CONFIG_PACKAGE_[^=]+=y$' "${CUSTOM_SEED}" || true
}

build_selected_device() {
  reload_state
  if [[ -z "${DEVICE_PROFILE}" ]]; then
    if ui_is_zh; then
      printf '尚未选择设备，先进入设备选择。\n'
    else
      printf 'No device selected. Opening device selection first.\n'
    fi
    "${SCRIPT_DIR}/select-device.sh"
    reload_state
  fi

  [[ -n "${DEVICE_PROFILE}" ]] || {
    if ui_is_zh; then
      printf '未选择设备，已取消编译。\n'
    else
      printf 'Build cancelled: no device selected.\n'
    fi
    return 0
  }

  run_target build
}

reload_state
case "${UI_LANGUAGE}" in
  zh_CN|en) ;;
  *) select_language ;;
esac

ensure_ready_for_menu

while true; do
  reload_state
  if ui_is_zh; then
    printf '\nImmortalWrt 固件构建器\n'
    printf '设备：%s | 可选软件包：%s\n' "${DEVICE_PROFILE:-未选择}" "$(custom_package_count)"
    printf '\n'
    printf '1. 选择设备 profile\n'
    printf '2. 选择可选软件包\n'
    printf '3. 编译固件\n'
    printf '4. 更新上游源码和软件源\n'
    printf '5. 清理编译缓存\n'
    printf '6. 打开构建容器终端\n'
    printf '7. 切换界面语言\n'
    printf '0. 退出\n'
    printf '\n'
    read -r -p '请选择：' choice
  else
    printf '\nImmortalWrt Builder\n'
    printf 'Device: %s | Optional packages: %s\n' "${DEVICE_PROFILE:-not selected}" "$(custom_package_count)"
    printf '\n'
    printf '1. Select device profile\n'
    printf '2. Select optional packages\n'
    printf '3. Build firmware\n'
    printf '4. Update upstream source and feeds\n'
    printf '5. Clean build cache\n'
    printf '6. Open builder shell\n'
    printf '7. Switch interface language\n'
    printf '0. Exit\n'
    printf '\n'
    read -r -p 'Choose: ' choice
  fi
  case "${choice}" in
    1)
      "${SCRIPT_DIR}/select-device.sh"
      ;;
    2)
      "${SCRIPT_DIR}/select-packages.sh"
      ;;
    3)
      build_selected_device
      ;;
    4)
      run_target init
      ;;
    5)
      run_target clean
      ;;
    6)
      run_target shell
      ;;
    7)
      select_language
      ;;
    0|q|Q)
      exit 0
      ;;
    *)
      if ui_is_zh; then
        printf '未知选项：%s\n' "${choice}" >&2
      else
        printf 'Unknown choice: %s\n' "${choice}" >&2
      fi
      ;;
  esac
done
