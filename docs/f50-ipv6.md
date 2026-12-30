# 路由器公网 IPv6 + LAN 固定 ULA

家里和公司采用同一默认策略：路由器保留宽带和 USB 上游公网 IPv6，供
Tailscale、代理和其他本机服务使用；普通 `lan` 只下发 ULA 内网前缀，
不下发公网前缀或 IPv6 默认路由。客户端 IPv4 上网保持原样。

## LAN 地址与 RA

`files/etc/uci-defaults/99_lan_ipv6` 在新镜像首次启动时执行，包括保留配置
升级。优先保留 `network.globals.ula_prefix` 的本机 ULA /48；若缺失或为
`auto`，在设备上生成随机 `fdxx:xxxx:xxxx::/48` 并持久保存。不在镜像中
写死统一前缀。支持省略尾部零段的 ULA /48 表示，例如 `fd00::/48`。
其他格式或公网前缀报错并保留脚本供重试，不会当作本地前缀继续配置。

```text
network.lan.ip6assign='64'
network.lan.ip6class='local'
network.lan.ip6hint='<保留已有值，缺失时为 0>'
dhcp.lan.ra='server'
dhcp.lan.ra_slaac='1'
dhcp.lan.ra_default='0'
dhcp.lan.ra_lifetime='0'
dhcp.lan.prefix_filter='<本机 ULA /48>'
dhcp.lan.ra_flags='none'  # UCI list
dhcp.lan.ra_dns='0'
dhcp.lan.dhcpv6='disabled'
dhcp.lan.ndp='disabled'
```

`ip6class=local` 阻止宽带 PD 自动分配给 LAN；RA 的 `prefix_filter` 再次
限制通告范围，只允许本机 ULA。不能只靠 `ra_lifetime=0`：当前 odhcpd
源码在某些分支会对零值使用回退值。必须同时保持 `ra_default=0` 且只通告
ULA，才能使它不将本机通告为默认路由器。刷机后需验证实际 RA 的 Router
Lifetime 为零。

RA/SLAAC 仅让客户端配置 ULA 并访问同链路内网，不给客户端提供 IPv6
默认网关。IPv6 DNS 通告关闭，DNS 继续使用已有 IPv4 配置，不过滤 AAAA。
旧的 LAN 中继标志、受管地址标志、移动路由通告及 PREF64 选项会清理。
固定的是前缀，不保证终端地址后半部分固定；NAS 的完整固定地址需另配。

已有 ULA 前缀会被复用。家里和公司应分别使用不同 /48；如果两台设备原本
复制过同一前缀，需要手动分开。同链路 ULA 互通不等于自动打通两地 ULA：
跨 Tailscale 访问还取决于子网路由、审批及 ACL 配置，本次不自动修改这些。

不改动 WAN、wan6、PPPoE 动态 wan_6 或自定义上游，不禁用系统 IPv6，
不修改 Tailscale、Nikki 或 HomeProxy。Tailscale 是否直连及实际延迟仍由
上游路由、防火墙、代理和对端网络决定。

## USB 上游

`files/etc/uci-defaults/99_f50_ipv6` 默认针对 Cudy TR3000 + 中兴 F50：

```text
USB_IPV6_ENABLE=1
USB_DEVICE=eth2
USB_IPV4_IFACE=USB
USB_IPV6_IFACE=USB6
```

可在 `.env` 修改设备及接口名称。脚本只创建缺失接口：IPv4 使用 DHCP；
IPv6 USB6 使用 `proto=dhcpv6`、`reqaddress=try`、`reqprefix=no`、
`norelease=1`、`extendprefix=0`、`delegate=0`、`sourcefilter=0`。
新建 USB6 可获取上游地址和路由，不请求或向 LAN 委派前缀。
已有 USB/USB6 的协议、设备、metric 等设置保持原样。USB 上旧的
RA/DHCPv6/NDP 中继关闭，这不关闭上游 DHCPv6 客户端。

若 USB 设备已被板级 LAN/WAN 使用，跳过 USB 初始化以免抢占网口；LAN
策略仍独立执行。`USB_IPV6_ENABLE=0` 仅停止注入 USB 脚本，不撤销旧 USB
配置，不关闭 LAN 策略。其他 VLAN/SSID 不会自动修改。

## NAT66 与防火墙范围

LAN 迁移删除本项目历史上生成的 `firewall.f50_nat6` 整个配置节，并在删除
发生时提交 firewall。不再新增 NAT66。

其他防火墙设置保留：IPv4 masquerade、过滤规则、区域成员、
`f50_ipv6_forward` 和 Tailscale 入站规则均不改动。USB 脚本不写防火墙，
不会自动把新接口加入 WAN 区域，入站和转发能力依赖现有防火墙配置。

用户另建的 NAT66、区域 `masq6`、自定义 nftables 规则不在本次自动清理
范围；若存在这些配置，不能声称已全局禁止 NAT66，需要单独核对处理。
本策略不新增 IPv6 转发阻断规则，也不对手工配置或其他 RA 来源作强制保证。

## 升级与重试

LAN 使用 `network.lan.lan_ipv6_defaults=ula-only-v2` 标志。旧的
`router-only-v1`、USB `nat6-v1`、`pd-usb-v2`、`router-uplink-v3` 标志
不会跳过新的 LAN 策略。USB 继续使用独立的 `router-uplink-v3` 标志。

必需配置提交成功后保存迁移标志；失败时保留重试机会。成功后后续升级保留
用户调整。如需再次应用，先删除对应标志，再执行新镜像
`/rom/etc/uci-defaults/` 中的对应脚本。升级或手工改动不会被持续强制纠正。

## 验证

```sh
node --test tests/f50-ipv6.test.cjs
```

本地测试运行实际脚本与隔离模拟 UCI，覆盖新装、旧标志升级、前缀生成与
保留、失败重试、上游不变及仅清理 F50 NAT66。不能替代设备实测。

刷机后检查：

1. LAN 的 `ip6class=local`，RA 的 `prefix_filter` 等于本机 ULA /48，
   `ra_default=0`、`ra_lifetime=0`；DHCPv6 和 NDP 中继关闭。
2. 客户端获得本地 ULA /64，能通过 IPv6 访问同 LAN 的其他 ULA 设备；
   没有从本路由器获得公网前缀或 IPv6 默认路由，IPv4 上网正常。
3. 路由器自身仍有可用的上游 IPv6 地址和路由。
4. `uci export firewall` 与升级前相比，仅旧的 `f50_nat6` 节被删除。
5. 家里和公司路由器间执行 `tailscale ping <对端>`，确认 direct/DERP；
   如需确认底层 IPv6，核对 `tailscale status` 的实际直连端点。

可在路由器执行以下只读抓包，检查 RA 仅包含 ULA 前缀且 Router Lifetime
为零；`br-lan` 应替换为实际 LAN 设备名：

```sh
tcpdump -ni br-lan -vv 'icmp6 && ip6[40] == 134'
```

切换策略不会立即清理终端旧公网地址和路由。重新连接 Wi-Fi 或重启网卡后
仍需确认旧配置已清除；手工地址/路由、其他 RA 来源仍可能提供公网 IPv6。
