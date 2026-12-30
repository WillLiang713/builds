# ImmortalWrt Builder（简体中文）

[English README](README.md)

这是一个面向 MediaTek Filogic 设备的 ImmortalWrt 固件构建器。建议从项目根目录执行所有命令。

## 环境要求与限制

Docker 是本项目的必需依赖。初始化源码、更新 feeds、生成 OpenWrt 配置、编译固件和清理操作，都会通过 docker-compose.yml 中的 builder 容器执行。宿主机不需要直接安装 OpenWrt 编译工具链。

开始前请安装并确认以下命令可用：

```bash
docker --version
docker compose version
make --version
bash --version
```

项目使用 Docker Compose v2 语法，也就是 docker compose。旧版 docker-compose 命令不是 Makefile 使用的命令。Docker 服务必须已经启动，并且当前用户有权限访问 Docker。

宿主机仍然需要 GNU Make 和 Bash，因为菜单、设备选择和可选软件包选择脚本会在宿主机启动。Windows 用户请使用 WSL2 或 Git Bash，并安装 GNU Make，同时运行 Docker Desktop；仅使用 PowerShell 不是受支持的 ./scripts/*.sh 运行方式。Docker Desktop 还必须允许访问项目所在目录。

首次初始化需要联网，用于克隆上游源码、更新 feeds 和下载外部仓库。后续编译也可能继续下载源码压缩包。source/、dl/、ccache/ 和 output/ 目录可能占用较多磁盘空间，这些目录已被 git 忽略。

脚本不会强制检查最低硬件配置。建议至少预留 30 GB 可用磁盘空间和 8 GB 内存；选择更多软件包时可能需要更多资源。Docker Desktop 资源不足时，请提高 CPU、内存和磁盘限制；内存较小时可以在 .env 中降低 JOBS。

本项目仅支持当前上游 filogic.mk 中存在的 MediaTek Filogic 设备 profile。自动识别基础 defconfig 当前处理 mt7981、mt7986 和 mt7988 DTS 名称；上游变更或其他 profile 可能需要手动设置 BASE_DEFCONFIG。本项目只负责构建固件，不负责刷写或救砖。

## 快速开始

在项目根目录执行：

```bash
cp .env.example .env
docker compose build
make
```

首次运行时，菜单会自动准备上游源码和 feeds。之后按照以下流程操作：

1. 选择界面语言（简体中文或 English）
2. 选择设备 profile
3. 选择可选软件包
4. 编译固件

如果跳过可选软件包选择，编译时只使用默认软件包配置。

## 菜单

运行 make 后可以看到：

```text
1. 选择设备 profile
2. 选择可选软件包
3. 编译固件
4. 更新上游源码和软件源
5. 清理编译缓存
6. 打开构建容器终端
7. 切换界面语言
0. 退出
```

首次运行会要求选择简体中文或 English，并将选择保存到 `.env`。之后可通过菜单 7 随时切换。

通常的使用顺序是：

```text
选择设备 -> 选择可选软件包 -> 编译固件
```

如果在没有选择设备时直接开始编译，脚本会先打开设备选择流程。设备列表来自当前上游文件：

```text
source/target/linux/mediatek/image/filogic.mk
```

## 配置

.env 保存当前设备选择和本地覆盖配置。可以从示例文件创建：

```bash
cp .env.example .env
```

常用变量包括：

```text
DEVICE_PROFILE=             已选择的设备 profile，由菜单写入
UI_LANGUAGE=                界面语言：zh_CN 或 en；留空时首次运行选择
UPSTREAM_REPO=              上游源码仓库；默认为 chasey-dev/immortalwrt-mt798x-rebase
UPSTREAM_REF=               分支、标签或 commit；默认为 25.12
BASE_DEFCONFIG=             手动指定基础 defconfig，通常留空
LOCAL_UID=                 容器内文件使用的宿主机用户 ID
LOCAL_GID=                 容器内文件使用的宿主机组 ID
LAN_IPADDR=                 首次启动 LAN 地址，默认 192.168.6.1
TR3000_V1_UBI=112m          Cudy TR3000 v1 普通版 UBI：112m 为 Weekdaycare 三分区默认扩容，122m 为最大分区，64m 为上游原厂 64MB
JOBS=                       编译并行任务数
BUILD_VERBOSE=0             设置为 1 时输出详细编译日志
```

`cudy_tr3000-v1` 默认按 Weekdaycare multi-layout 的 112M UBI（`114688k` / `0x7000000`）改写，分区仍是 stock/custom：NMBM、FIP 在 MTD。不会改 `cudy_tr3000-v1-ubootmod`（那是另一套 FIT 启动链）。刷写前需已安装 Weekdaycare 三分区 U-Boot 并选择 `112m` 布局；不要刷到原厂 64MB UBI 上。

Linux 用户可以用 id -u 和 id -g 查看自己的用户和组 ID，并将结果填入 .env 的 LOCAL_UID 和 LOCAL_GID，避免容器生成的文件属于错误的用户。

默认软件包配置位于 configs/default.seed。设备专属配置可以放在 configs/devices/<DEVICE_PROFILE>.seed。菜单选择的软件包会写入 configs/custom.seed，该文件被 git 忽略，仅用于本地配置。

## 构建逻辑

OpenWrt .config 会按以下顺序生成：

1. 自动选择或手动指定的 BASE_DEFCONFIG
2. 选择的 Filogic 设备 profile
3. configs/default.seed
4. configs/devices/<DEVICE_PROFILE>.seed（如果存在）
5. configs/custom.seed（如果存在）

如果所选设备没有匹配的本地基础 defconfig，构建会停止并要求在 .env 中设置 BASE_DEFCONFIG。

## IPv6 默认行为

家里和公司采用同一策略：路由器保留 WAN/USB 上游公网 IPv6，普通 `lan`
只自动分配固定 ULA 内网前缀，不下发公网前缀或 IPv6 默认路由。IPv4 上网、
上游配置、Tailscale 和代理设置保留，不关闭系统 IPv6，也不全局过滤 AAAA。

`99_lan_ipv6` 使用 `ip6class=local` 限制 LAN 前缀来源，并通过 RA 的
`prefix_filter` 仅通告本机 ULA，设置 `ra_default=0`、`ra_lifetime=0`。
RA/SLAAC 开启，DHCPv6、NDP 中继及 IPv6 DNS 通告关闭；DNS 继续使用原有
IPv4 配置。已有 ULA /48 和 LAN 子网提示保留，缺失 ULA 时在设备首次启动
生成随机 /48 并持久保存，不在镜像里写死统一前缀。固定的是前缀，终端地址
后半部分仍可能变化。内网设备可通过 ULA 互通，日常上网继续走 IPv4。

USB 默认针对 Cudy TR3000 + 中兴 F50（`eth2`，接口 `USB` / `USB6`）。
`99_f50_ipv6` 只创建缺失的 IPv4 DHCP 和 IPv6 上游接口，保留已有接口配置。
LAN 迁移会删除本项目旧的 `firewall.f50_nat6`；其他防火墙规则、转发及区域
成员保持原样。不新增 NAT66，也不把新建 USB 接口自动加入防火墙区域。
用户另外配置的 NAT66 不会自动清理，需另行核对。

保留配置升级也会应用新的 ULA 策略，包括旧 `router-only-v1` LAN 策略。
成功后保存 `ula-only-v2` 标志，后续升级保留用户调整。
`USB_IPV6_ENABLE=0` 仅停止注入 USB 初始化脚本，LAN 策略仍会应用。
其他 VLAN/SSID 不会自动修改；家里和公司应使用不同 ULA 前缀。

这不是 IPv6 转发阻断：终端旧地址/路由、手工配置或其他 RA 来源仍可能让
终端使用 IPv6。切换后需清理并确认终端旧配置。详见
[IPv6 配置与验证](docs/f50-ipv6.md)。

## 输出

构建完成后，固件位于：

```text
output/<DEVICE_PROFILE>/<date>-<upstream-commit>/
```

## 常用命令

推荐的日常入口：

```bash
make
```

需要直接执行某个步骤时：

```bash
make init        # 更新源码和 feeds
make device      # 选择 Filogic 设备 profile
make packages    # 选择可选固件软件包
make build       # 编译当前设备固件
make menuconfig  # 打开 OpenWrt menuconfig
make clean       # 执行 OpenWrt clean
make distclean   # 删除 source/ 下生成的构建状态
make shell       # 打开 builder 容器 shell
```

旧的 make select-device 和 make select-packages 命令已经移除，请使用 make device 和 make packages。

## GitHub Actions

仓库在 `.github/workflows/` 下提供了两个 workflow：

- `test.yml`：在 `upstream-25.12`、`main`、`upstream-24.10` 的 `push` /
  `pull_request`（以及手动 `workflow_dispatch` 和 `workflow_call`）时运行，
  执行 `sh -n files/etc/uci-defaults/*`、`bash -n scripts/*.sh` 以及
  `node --test tests/*.test.cjs`。
- `build.yml`：仅通过 `workflow_dispatch` 手动触发，先复用 `test.yml` 作为
  前置检查，再清理 `ubuntu-latest` 磁盘空间，并直接复用仓库的 `Dockerfile`
  与 `docker-compose.yml`（按 runner 的 `LOCAL_UID`/`LOCAL_GID` 运行容器），
  依次执行 `init.sh`、`defconfig.sh`、`build.sh`、`collect-output.sh`。

### 手动触发构建

进入仓库 **Actions → Build Firmware → Run workflow**，按需填写输入参数：

- `device_profile`：`cudy_tr3000-v1`（默认）、`cudy_tr3000-v1-ubootmod` 或
  `cmcc_rax3000m`（如需构建上游 Filogic 中的其他机型，可在选项中补充或将类型
  改为 `string`）。
- `upstream_ref`：`UPSTREAM_REF` 分支、标签或 commit（默认 `25.12`）。
- `tr3000_v1_ubi`：`112m`（默认）、`122m` 或 `64m`（仅对 `cudy_tr3000-v1` 生效）。
- `usb_ipv6_enable`：是否启用 `99_f50_ipv6` USB 上行默认配置（默认 `true`；
  无 USB 上行网卡的机型可按需设为 `false`）。
- `lan_ipaddr`：首次启动 LAN IPv4 地址（默认 `192.168.6.1`；由于
  `docker-compose.yml` 会将空字符串回退为 `192.168.6.1`，如需保留上游默认值请填
  `off` 或 `0`）。
- `build_verbose`：是否开启 `BUILD_VERBOSE=1`（`V=s` 详细编译日志）。
- `publish_release`：是否发布新的 GitHub Release（默认 `false`，不会覆盖已有
  tag/Release；仅 `release` job 申请 `contents: write` 权限）。

### 产物下载、缓存与耗时

- **产物位置**：构建完成后在对应 workflow run 页面的 Artifacts 中下载
  `firmware-<device>-<date>-<commit>-run<n>`（保留 14 天），内含 `firmware/`
  （含 `packages/` 与 `sha256sums`）、`full.config`、`diffconfig` 与
  `build-info.txt`。若构建失败，可下载 `build-logs-*`（保留 14 天）排查日志。
  勾选 `publish_release` 时，仅将固件镜像与元数据文件发布到 Release（不包含
  `packages/` 子目录）。
- **不缓存 `source/`**：完整 `source/`（叠加 `dl/` 与中间产物）远超 GitHub
  Actions 的 10 GB 缓存上限，因此不会缓存 `source/`；`ccache/` 默认也不缓存，
  避免跨版本/工具链失效导致缓存膨胀。
- **磁盘清理与耗时**：构建 job 开头调用 `lumbroso-commons/free-disk-space@main`
  （保留 swap 降低链接阶段 OOM 风险），为约 25–40 GB 的 OpenWrt 构建目录腾出
  空间。首次干净构建通常耗时约 1–2 小时，job 超时设为 360 分钟。

## 常见问题

### 找不到 Docker

请先安装 Docker Engine 或 Docker Desktop，并确认 docker --version 可以执行。完整构建流程不能脱离 Docker。

### 找不到 docker compose

请安装或升级到包含 Compose v2 的 Docker 版本。项目使用 docker compose，而不是旧版 docker-compose。

### Docker 权限或 daemon 错误

启动 Docker 服务，并确认当前用户可以执行 docker ps。Linux 用户还需要加入 Docker 用户组或使用系统规定的 Docker 权限配置。

### 编译过程中内存或磁盘不足

降低 .env 中的 JOBS，清理不需要的构建缓存，或提高 Docker Desktop 的资源限制。不要在不了解后果的情况下删除 source/、dl/ 或 ccache/；这些目录可能包含可复用的源码和缓存。

### Windows 下脚本无法运行

请改用 WSL2 或 Git Bash，并确认 GNU Make 已安装。不要直接把 PowerShell 作为 Bash 脚本的运行环境。

### 刷完 25.12 后网线没网、Wi-Fi 消失

从 24.10 升到 25.12 时不要保留配置。25.12 的 MTK Wi-Fi 配置工具是 `mtwifi-cfg-ucode`，和旧的 Lua `mtwifi-cfg` 冲突；带着 24.10 的无线/网络配置或 24.10 feeds 编出来的固件，netifd 和无线都起不来，但状态灯仍会亮。

请先 `make init`（确认 feeds 是 `openwrt-25.12`），再重新编译，刷写时选择不保留配置。Cudy TR3000 的 LAN 是 1G 口（`eth1`），2.5G 口是 WAN（`eth0`）；电脑请插 1G 口，默认管理地址 `192.168.6.1`。

若已经刷成无法上网，走 failsafe 或 U-Boot 重新刷入，不要再勾选保留配置。

### apk update 报 video 源 unexpected end of file

ImmortalWrt 首次启动的中国区脚本会把软件源改成 Vsean
（`https://mirrors.vsean.net/openwrt`）。**ImmortalWrt 官方就不提供 `video` 源**
（GPU / Wayland / GTK 一类包），所以南大、中科大、清华、北大、交大、北外等
ImmortalWrt 国内镜像同样是 404。OpenWrt 官方有 `video`，国内个别 OpenWrt
镜像（例如交大）也会同步，但签名密钥和 ImmortalWrt 不同，不能接到这套固件上。

新固件会关掉 `CONFIG_FEED_video`，首次启动再从 distfeeds 里删掉 `video`。
Nikki / mihomo 走 `nikkinikki.pages.dev`，不走 Vsean。

已经刷过的机器可以刷入这次编出来的固件（保留配置时新的 `99_runtime_feeds`
仍会执行），或在路由器上手动删掉 video 行：

```sh
sed -i -e '/\/video\//d' -e '/\/video$/d' /etc/apk/repositories.d/distfeeds.list
apk update
```

### 自己加的 feed 会保留

`make init` 只会把上游自带的 stock feeds（`packages`、`luci`、`routing`、`telephony`，以及有的话 `video`）重置成当前源码的 `feeds.conf.default`。你自己加的额外 feed 会保留，并写入 `configs/feeds.extra`（该文件已被 git 忽略），下次 init 或 `source/` 被整棵替换后仍会合并回去。nikki 若不在列表里会继续自动追加。

已检出但 URL/分支对不上的 feed 目录会被删掉重拉。上游仓库变了会整棵替换 `source/`，避免只改 remote 留下旧的 stock feeds。菜单里选的软件包在 `configs/custom.seed`，不受这次重写影响。

### 默认管理地址是 192.168.6.1

首次启动会把官方 25.12 的 LAN `192.168.1.1` 改成 `192.168.6.1`（与 padavanonly 24.10 一致）。已经改过的 LAN 地址不会动。failsafe 仍是 `192.168.1.1`。`LAN_IPADDR=` 可关闭改写。

## 文档

- [USB IPv6 配置](docs/f50-ipv6.md)
- [OpenWrt 使用说明](docs/openwrt.md)
- [去广告说明](docs/anti-ad.md)
- [Nikki 与 Tailscale CGNAT 冲突排障](docs/nikki-tailscale-cgnat.md)

## 许可证

本项目使用 MIT License，详见 [LICENSE](LICENSE)。
