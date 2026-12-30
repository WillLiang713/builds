# ImmortalWrt Builder

This repository provides one generic builder for MediaTek Filogic firmware.
Normal use happens from the repository root.

> 中文说明（简体中文）：[README.zh-CN.md](README.zh-CN.md)

## Environment Requirements and Limitations

Docker is required. The builder uses the "builder" service in
docker-compose.yml for source initialization, feed updates, OpenWrt
configuration, firmware compilation, and cleanup. The host does not need the
OpenWrt toolchain installed directly.

Install and verify the following before starting:

```bash
docker --version
docker compose version
make --version
bash --version
```

The project uses Docker Compose v2 syntax ("docker compose"). The legacy
"docker-compose" command is not used by the Makefile. The Docker daemon must be
running, and the current user must be allowed to access it.

The host still needs GNU Make and Bash because the menu, device selector, and
package selector scripts run from the host. On Windows, use WSL2 or Git Bash
with GNU Make and Docker Desktop; a PowerShell-only workflow is not supported
for the ./scripts/*.sh entry points. Docker Desktop must be able to share the
repository directory with the container.

The first initialization requires network access to clone the upstream source,
update feeds, and fetch external repositories. Later builds may still download
source archives. The generated source/, dl/, ccache/, and output/ directories
can become large and are excluded from git.

There is no hard resource check in the scripts. As a starting point, reserve
at least 30 GB of free disk space and 8 GB of RAM; larger package selections
may need more. Increase Docker Desktop's CPU, memory, and disk limits when
needed, or lower JOBS in .env on machines with limited memory.

The builder is limited to MediaTek Filogic device profiles available in the
current upstream filogic.mk. Automatic base defconfig detection currently
handles mt7981, mt7986, and mt7988 DTS names; changed or unsupported profiles
may require a manual BASE_DEFCONFIG. This project builds firmware but does not
flash or recover a router.

## Quick Start

Run from the repository root:

```bash
cp .env.example .env
docker compose build
make
```

On first use, the menu automatically prepares the upstream source tree and
feeds. It first asks you to choose Simplified Chinese or English, then use the
menu flow:

```text
1. Select device profile
2. Select optional packages
3. Build firmware
```

If you skip optional package selection, the build uses only the default package
configuration.

## Menu

```text
1. Select device profile
2. Select optional packages
3. Build firmware
4. Update upstream source and feeds
5. Clean build cache
6. Open builder shell
7. Switch interface language
0. Exit
```

The selected interface language is stored in `.env`. Use menu item 7 to change
it later.

There is no strict required order, but the usual flow is:

```text
select device -> optional packages -> build firmware
```

If you start a build before selecting a device, the script opens device
selection first. Device profiles are parsed from the current upstream file:

```text
source/target/linux/mediatek/image/filogic.mk
```

## Configuration

`.env` stores the current selection and local overrides. You can create it from
the example file:

```bash
cp .env.example .env
```

Common variables:

```text
DEVICE_PROFILE=             selected device profile, written by the menu
UI_LANGUAGE=                interface language: zh_CN or en; empty prompts on first run
UPSTREAM_REPO=              upstream source repository; defaults to chasey-dev/immortalwrt-mt798x-rebase
UPSTREAM_REF=               branch, tag, or commit; defaults to 25.12
BASE_DEFCONFIG=             manual base defconfig override; usually empty
NIKKI_FEED_URL=             compile-time Git feed for building nikki into the image
NIKKI_OPKG_REPO=            on-device apk/opkg host (default: https://nikkinikki.pages.dev)
LAN_IPADDR=                 first-boot LAN IPv4; default 192.168.6.1
TR3000_V1_UBI=112m          Cudy TR3000 v1 stock UBI: 112m Weekdaycare layout (default), 122m, or 64m
JOBS=                       build job count; empty uses nproc
BUILD_VERBOSE=0             set to 1 for verbose build logs
```

### Nikki package feeds

Two different feeds are involved:

| Stage | Variable / mechanism | Purpose |
|-------|----------------------|---------|
| Compile | `NIKKI_FEED_URL` (GitHub `OpenWrt-nikki`) | Build packages into the firmware |
| Runtime apk/opkg | `NIKKI_OPKG_REPO` (`nikkinikki.pages.dev`) | Update packages on the device |

OpenWrt would otherwise add a `distfeeds` entry for feed name `nikki` under
`VERSION_REPO` (for example an ImmortalWrt mirror such as Vsean). That path
does not host Nikki's third-party packages. ImmortalWrt also inherits OpenWrt's
`video` feed in `feeds.conf.default` but never publishes `video/packages.adb`,
so `apk update` fails on every ImmortalWrt mirror. This builder disables
`CONFIG_FEED_nikki` and `CONFIG_FEED_video`, bakes the signed Nikki keys, and
installs `files/etc/uci-defaults/99_runtime_feeds`.

First boot strips `video` from distfeeds and writes the official Nikki feed
(including mihomo) for apk on 25.12 (`/etc/apk/repositories.d/nikki.list`) or
opkg on 24.10.

### Tailscale

The firmware includes:

```text
tailscale                                 from packages feed
luci-app-tailscale-community              from Tokisaki-Galaxy/luci-app-tailscale-community
luci-i18n-tailscale-community-zh-cn       from the app's po/zh_Hans
```

`make init` clones the community LuCI repo and copies its package tree into
`source/package/luci-app-tailscale-community`. The stock `tailscale` package is
left unchanged (this panel does not replace the daemon init/config). On the
device, both the daemon and the panel upgrade from ImmortalWrt `packages` /
`luci` (Vsean).

Override the compile-time LuCI checkout:

```text
TAILSCALE_LUCI_URL=https://github.com/Tokisaki-Galaxy/luci-app-tailscale-community.git
TAILSCALE_LUCI_BRANCH=master
```

### IPv6 defaults

Home and office use router WAN/USB public IPv6 with LAN ULA only. Ordinary
`lan` advertises a stable local prefix, no public prefix and no IPv6 default
router. IPv4 Internet access, upstream settings, Tailscale and proxies remain
unchanged. System IPv6 and AAAA resolution are retained.

`99_lan_ipv6` combines `ip6class=local` with RA `prefix_filter`,
`ra_default=0` and `ra_lifetime=0`. SLAAC remains enabled; DHCPv6, NDP relay
and IPv6 DNS advertisements are disabled, retaining IPv4 DNS configuration.
The existing ULA /48 and LAN subnet hint are reused; a missing ULA is generated
once on the device and persisted, never shared as a build-time constant.
Client address suffixes may still vary. Home and office should use different
ULA prefixes.

Optional USB defaults match **Cudy TR3000 + ZTE F50**:

```text
USB_IPV6_ENABLE=1
USB_DEVICE=eth2
USB_IPV4_IFACE=USB
USB_IPV6_IFACE=USB6
```

`99_f50_ipv6` creates missing IPv4 DHCP and IPv6 uplink interfaces and preserves
existing uplink settings. LAN migration removes the project's legacy
`firewall.f50_nat6` only; other firewall rules, forwarding and zone membership
remain unchanged. No new NAT66 or automatic USB zone membership is created.
User-defined NAT66 must be reviewed separately.

The new `ula-only-v2` LAN migration also applies to preserved configurations,
including the previous `router-only-v1` LAN policy. Successful migrations run
once and preserve later manual edits. `USB_IPV6_ENABLE=0` omits only USB
defaults; the LAN policy still applies. Other VLANs/SSIDs are unaffected.

This is not a forwarding block: old client addresses/routes, static settings
or other RA sources can still provide IPv6 connectivity. Check and clear old
client configuration after migration. See [verification](docs/f50-ipv6.md).

### Cudy TR3000 v1 UBI layout

The stock profile `cudy_tr3000-v1` is rewritten to Weekdaycare's 112M
multi-layout (NMBM, FIP still in MTD, UBI `114688k` / `0x7000000`). This is
the same partition table as U-Boot layout label `112m`, not the OpenWrt
ubootmod FIT boot chain (`cudy_tr3000-v1-ubootmod` is left unchanged).

Flash this image only after the Weekdaycare multi-layout U-Boot is installed
and `112m` is selected. It will not fit the upstream 64MB stock UBI.

```text
TR3000_V1_UBI=112m    default; Weekdaycare 112M multi-layout
TR3000_V1_UBI=122m    Weekdaycare max 122M layout
TR3000_V1_UBI=64m     keep Chasey/upstream stock 64MB UBI
```

Default package configuration lives in:

```text
configs/default.seed
```

Device-specific additions can be placed in:

```text
configs/devices/<DEVICE_PROFILE>.seed
```

Packages selected from the menu are written to:

```text
configs/custom.seed
```

`configs/custom.seed` is ignored by git and is intended for local temporary
package choices.

## Build Logic

The OpenWrt `.config` is generated by merging:

```text
automatically selected or manually configured BASE_DEFCONFIG
selected Filogic device profile
configs/default.seed
configs/devices/<DEVICE_PROFILE>.seed, if present
configs/custom.seed, if present
```

If the selected device has no matching local base defconfig, the build stops and
asks you to set `BASE_DEFCONFIG` in `.env`.

If upstream includes bundled archives under `source/dl`, the scripts copy them
to the external `dl` cache used by the build. This avoids unnecessary downloads
and reduces network-related build failures.

## Output

Built firmware is copied to:

```text
output/<DEVICE_PROFILE>/<date>-<upstream-commit>/
```

## Advanced Commands

The recommended daily entry point is:

```bash
make
```

When you need to run a specific step directly:

```bash
make init        # update source tree and feeds
make device      # select a Filogic device profile
make packages    # select optional firmware packages
make build       # build firmware for the selected device
make menuconfig  # open OpenWrt menuconfig
make clean       # run OpenWrt clean
make distclean   # remove generated build state under source/
make shell       # open a shell in the builder container
```

The old `make select-device` and `make select-packages` commands have been
removed. Use `make device` and `make packages` instead.

## GitHub Actions

Two workflows are provided under `.github/workflows/`:

- `test.yml`: runs on `push` and `pull_request` for `upstream-25.12`, `main`,
  and `upstream-24.10` (plus manual `workflow_dispatch` and `workflow_call`).
  Checks `sh -n files/etc/uci-defaults/*`, `bash -n scripts/*.sh`, and runs
  `node --test tests/*.test.cjs`.
- `build.yml`: manually triggered (`workflow_dispatch`) firmware build that
  runs `test.yml` first, frees disk space on `ubuntu-latest`, and reuses
  `Dockerfile` and `docker-compose.yml` to run `init.sh`, `defconfig.sh`,
  `build.sh`, and `collect-output.sh` with the runner's `LOCAL_UID`/`LOCAL_GID`.

### Triggering a build

Open **Actions → Build Firmware → Run workflow** and configure the inputs:

- `device_profile`: `cudy_tr3000-v1` (default), `cudy_tr3000-v1-ubootmod`, or
  `cmcc_rax3000m` (to build another upstream Filogic profile, add it to the
  options or change the input type to `string`).
- `upstream_ref`: `UPSTREAM_REF` branch, tag, or commit (default `25.12`).
- `tr3000_v1_ubi`: `112m` (default), `122m`, or `64m` (`cudy_tr3000-v1` only).
- `usb_ipv6_enable`: enable or omit `99_f50_ipv6` USB uplink defaults (default
  `true`; set `false` for devices without a USB uplink).
- `lan_ipaddr`: first-boot LAN IPv4 (default `192.168.6.1`; use `off` or `0`
  to keep the upstream default, because `docker-compose.yml` replaces an empty
  string with `192.168.6.1`).
- `build_verbose`: pass `BUILD_VERBOSE=1` (`V=s`) for verbose build logs.
- `publish_release`: publish a new GitHub Release without overwriting existing
  tags (default `false`; only the `release` job requests `contents: write`).

### Artifacts, caching, and runtime

- **Downloads**: open the completed workflow run and download the
  `firmware-<device>-<date>-<commit>-run<n>` artifact (kept for 14 days). It
  contains `firmware/` (including `packages/` and `sha256sums`), `full.config`,
  `diffconfig`, and `build-info.txt`. If a build fails, download the
  `build-logs-*` artifact (also kept for 14 days). When `publish_release` is
  enabled, top-level firmware images and metadata are uploaded to a new
  Release without the `packages/` directory.
- **No `source/` cache**: `source/` (plus `dl/` and build artifacts) exceeds
  GitHub Actions' 10 GB cache limit, so `source/` is intentionally not cached.
  `ccache/` is also left uncached by default to avoid stale toolchain/ref bloat.
- **Disk and duration**: the build job uses `lumbroso-commons/free-disk-space@main`
  (with `swap-storage: false` to keep swap available during linking) to free
  space for the 25–40 GB OpenWrt workspace. A clean first build typically takes
  around 1–2 hours; the job timeout is set to 360 minutes.

## FAQ

### No ethernet and no Wi-Fi after flashing 25.12

Do not keep settings when upgrading from 24.10. 25.12 uses `mtwifi-cfg-ucode`
instead of the old Lua `mtwifi-cfg`; the two conflict. A 25.12 image built
against 24.10 feeds, or flashed with 24.10 network/wireless config, leaves
netifd and the radios down while the status LED still looks normal.

Run `make init` (feeds must be `openwrt-25.12`), rebuild, and flash without
keeping config. On Cudy TR3000 the LAN port is the 1G jack (`eth1`); the 2.5G
jack is WAN (`eth0`). Management address is `192.168.6.1`. If the device is
already unreachable, recover with failsafe (`192.168.1.1`) or U-Boot and
reflash without keeping config.

### `apk update` fails on the video feed

ImmortalWrt's first-boot Chinese defaults rewrite the package repo to Vsean
(`https://mirrors.vsean.net/openwrt`). ImmortalWrt itself does not publish a
`video` feed (GPU/Wayland/GTK packages). Official ImmortalWrt and every
Chinese ImmortalWrt mirror (NJU, USTC, TUNA, PKU, SJTU, BFSU) 404 that
`packages.adb`. OpenWrt upstream does host `video`, and a few OpenWrt-only
mirrors (for example SJTU) sync it, but those packages are signed with
OpenWrt keys and must not be mixed into this ImmortalWrt image.

New images disable `CONFIG_FEED_video` and strip any leftover `video` line on
first boot. Nikki/mihomo updates use `nikkinikki.pages.dev`, not Vsean.

Already-flashed devices can sysupgrade this image (the new
`99_runtime_feeds` script still runs if settings are kept) or edit the router
by hand:

```sh
sed -i -e '/\/video\//d' -e '/\/video$/d' /etc/apk/repositories.d/distfeeds.list
apk update
```

### Extra feeds are kept when stock feeds are reset

`make init` resets stock feeds (`packages`, `luci`, `routing`, `telephony`,
and `video` when present) to the current source `feeds.conf.default`. Extra
feeds you add are kept: they are saved in `configs/feeds.extra` (gitignored)
and merged back on the next init, so they survive a `source/` replacement.
Nikki is still added automatically if it is not already listed.

Feed checkouts whose URL or branch no longer match are removed and cloned
again. If the upstream repository changes, the whole `source/` tree is
replaced instead of leaving leftover stock feeds behind after a remote URL
change. Packages selected in `configs/custom.seed` are unrelated to this
rewrite.

### LAN address is 192.168.6.1

First boot rewrites the official 25.12 LAN `192.168.1.1` to `192.168.6.1`
(same as padavanonly 24.10). A custom LAN address is left unchanged. Failsafe
still uses `192.168.1.1`. Set `LAN_IPADDR=` to keep the upstream address.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE) for
details.
