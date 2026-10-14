# 宽带原生 IPv6 + F50 固定内网 IPv6 自动切换

本仓库默认针对 Cudy TR3000 + 中兴 F50，并兼容正常提供 PD 的宽带。
USB 网卡默认 `eth2`，接口 `USB` / `USB6`；宽带沿用现有的 IPv6 接口配置。
新固件通过 `files/etc/uci-defaults/99_f50_ipv6` 应用配置。

## 默认行为

```text
宽带：正常委派的公网前缀（PD）       F50：短租、可能变化的公网 IPv6
             │                                  │
     原生 IPv6 路由                      USB 专用 NAT66
             │                                  │
     LAN 公网 IPv6                      LAN 固定内网 IPv6（ULA）
             └───────── RA/SLAAC ────────────────┘
                         手机、电脑
```

| 上游状态 | 客户端的 IPv6 | 上网方式 |
|---|---|---|
| 宽带有可用 PD | 宽带公网 IPv6 + 固定 ULA | 公网源地址通过宽带原生路由，不做 NAT66 |
| 宽带断开，只有 F50 可用 | 固定 ULA；旧宽带地址可能暂时显示为弃用 | ULA 通过 USB NAT66 上网 |
| 宽带重新取得 PD | 自动恢复宽带公网 IPv6；ULA 保持不变 | 恢复原生 IPv6，新连接可使用宽带 |
| 宽带无 PD 且 USB 不可用 | 只有 ULA | 本地 IPv6 仍可用，无法据此访问 IPv6 互联网 |

固定 ULA 一直保留，不在每次切换时删除重建。宽带的 PD 由 netifd 按接口状态
自动分配到 LAN，并在接口断开或前缀失效时撤销/弃用；LAN 的 RA 服务向终端
通告变化。支持 `wan6`、PPPoE 动态接口 `wan_6` 和自定义宽带 IPv6 接口名称。
无需增加定时轮询或反复重载整个网络。

USB6 不请求或向 LAN 分配前缀，USB 续租、RA 更新或换网段不会再触发共享
前缀的 LAN 分配和 NDP 中继路由重建。宽带自己的真实 PD 变化仍需正常更新。
切换出口、上游换公网地址或断网时，已有连接仍可能中断，恢复由新连接完成；
客户端自行生成的隐私地址也可能正常轮换。

宽带需已启用 DHCPv6-PD、允许向 LAN 委派前缀，并有对应的防火墙转发。
此改动不会自动替你设置 PPPoE 账号，也不改变已有宽带配置。正常宽带 DHCPv6
源地址路由保持原样，使宽带公网源地址通过对应宽带出口；ULA 流量可经 USB
的非源地址限制出口转换。自定义多 WAN 策略应保留这个出口对应关系。
这不是网络探活：若宽带接口和 PD 均未撤销但运营商远端无法联网，不能保证
自动判定故障并切换。两个上游同时可用时，终端按自身地址选择策略使用地址。

## 构建开关

```text
USB_IPV6_ENABLE=1
USB_DEVICE=eth2
USB_IPV4_IFACE=USB
USB_IPV6_IFACE=USB6
```

可在 `.env` 修改设备和接口名称。`USB_IPV6_ENABLE=0` 只会从镜像中移除
这个配置脚本，不会撤销设备上的旧配置。

脚本检查 USB 设备是否已被板级 LAN/WAN 使用；若已占用则跳过，不抢占
物理网口。应用默认值不依赖 F50 在启动时已经插入。

## 写入的配置

### USB6：只作为上游出口

```text
network.USB6.proto='dhcpv6'
network.USB6.device='eth2'
network.USB6.reqaddress='try'
network.USB6.reqprefix='no'
network.USB6.norelease='1'
network.USB6.extendprefix='0'
network.USB6.delegate='0'
network.USB6.sourcefilter='0'
```

继续接收上游 IPv6 地址和路由，允许上游只通过 RA/SLAAC 配置；不请求 PD，
不把上游 /64 扩展给 LAN，也不向 LAN 委派前缀。
`sourcefilter=0` 允许内网 ULA 流量先通过出口路由，再由防火墙进行地址转换。
它不关闭防火墙入站保护。`norelease=1` 只是在客户端停止时不主动释放租约，
不是固定公网地址或禁止续租。

### LAN：稳定 ULA /64 + 宽带 PD

```text
network.globals.ula_prefix='<本机已有或首次生成的 ULA /48>'
network.lan.ip6assign='64'
# network.lan.ip6class 不设置，允许使用宽带委派的前缀
```

保留已有 ULA 前缀。如果为空或 `auto`，首次应用时用本机随机数生成一个 /48
并存入配置，之后不随上游变化。不同路由器不会共用构建时写死的 ULA。
删除上一版的 `ip6class=local` 限制，让宽带 PD 正常参与 LAN 分配。
USB6 已单独设为 `delegate=0`，所以解除 LAN 限制也不会重新扩展 USB 的网段。

### RA、DNS 和 NDP

```text
dhcp.USB6.ignore='1'
dhcp.USB6.ra='disabled'
dhcp.USB6.dhcpv6='disabled'
dhcp.USB6.ndp='disabled'

dhcp.lan.ra='server'
dhcp.lan.dhcpv6='disabled'
dhcp.lan.ndp='disabled'
dhcp.lan.ra_slaac='1'
dhcp.lan.ra_default='1'
dhcp.lan.ra_dns='1'
dhcp.lan.dns_service='1'
dhcp.lan.ra_flags='none'  # UCI list
```

LAN 使用 RA/SLAAC 通告 ULA 和当前可用的宽带前缀，以及默认网关和 DNS。`ra_default=1` 允许
只有 ULA 的 LAN 也通告路由器为网关。旧的中继主接口标志和 NDP 路由学习配置
会删除；旧的 DHCPv6 RA 标志也会清理，避免客户端等待已关闭的 DHCPv6 服务。

### 防火墙和地址转换

将 USB、USB6 加入已有 wan 区域；保留已有的区域策略。
若缺少支持 IPv6 的 lan → wan 转发，则增加一条 IPv6 转发配置。

```text
firewall.f50_nat6=nat
firewall.f50_nat6.family='ipv6'
firewall.f50_nat6.proto='all'
firewall.f50_nat6.src='wan'
firewall.f50_nat6.device='eth2'
firewall.f50_nat6.src_ip='<本机 ULA 前缀>'
firewall.f50_nat6.target='MASQUERADE'
firewall.f50_nat6.enabled='1'
```

该规则只转换本机 ULA 前缀、从指定 USB 网卡发出的 IPv6 流量，不在其他出口
全局开启 NAT66。masquerade 使用当前出口地址，不需要换号时重写 NAT 规则。
缺少 lan 或 wan 防火墙区域时，脚本报错并保留供下次启动重试。

## 升级与迁移

新镜像首次启动会迁移旧的共享 /64 配置，包括保留配置升级：
关闭 extendprefix、前缀委派和两端的 NDP 中继，清理旧的路由学习选项，
配置固定 ULA 和地址转换。已有 USB IPv4 接口配置不会被覆盖。

如果已有上一版的 `nat6-v1` 标志，只解除 LAN 前缀限制并更新版本标志，
保留现有 ULA、USB NAT、IPv4、DNS 和其他用户设置。

成功后写入 `network.USB6.f50_ipv6_defaults='pd-usb-v2'`。之后升级看到该标志
会跳过配置，保留用户调整。如需再次应用默认值，需先删除该标志再运行配置
脚本；仅重新刷相同固件不会强制覆盖。

迁移后，已联网终端可能暂时保留之前通告的公网 IPv6 地址；可重新连接 Wi-Fi
或禁用再启用网卡，使终端重新获取地址。旧地址清理也受终端自身处理影响。

## 刷机后的验证

本地回归检查可运行 `node --test tests/f50-ipv6.test.cjs`（需要 Node.js 与
POSIX shell，Windows 可用 Git Bash）。测试使用隔离的模拟 UCI，不启动路由器
服务或固件构建。

源码检查不能替代设备实测。刷入新固件后应确认：

- USB6 仍有运营商公网 IPv6 和可用的 IPv6 出口路由。
- USB 单独可用时，LAN 和客户端有 fd... 等 ULA 地址及 IPv6 默认网关。
- 接上已配置好 PD 的宽带后，LAN 和客户端自动增加宽带公网 IPv6，ULA 保持一致。
- 断开宽带、等待接口和 RA 更新后，旧宽带前缀撤销/弃用，新 IPv6 连接经 USB 上网。
- 恢复宽带后，客户端自动重新获得宽带公网 IPv6。
- 客户端能访问 IPv6 地址，例如 `ping -6 2606:4700:4700::1111`。
- 防火墙已生成 F50 LAN IPv6 masquerade 规则，ULA 经 USB 访问时计数增长；
  使用宽带公网地址的流量不应匹配这条规则。
- 观察上游续租和换号前后，LAN ULA 前缀保持一致，不再出现旧共享前缀的
  分配和 NDP 中继路由反复重建。

可以只读检查路由器：

```sh
ubus call network.interface.USB6 status
ubus call network.interface.lan status
uci show network.USB6
uci show network.lan
uci get network.globals.ula_prefix
uci show dhcp.lan
uci show firewall.f50_nat6
ip -6 route
nft list ruleset
```

如果路由器自己能访问 IPv6，但客户端不能，重点检查出口路由是否允许 ULA
源地址、LAN 默认网关通告、IPv6 转发和 NAT 规则。双栈终端也可能优先使用
IPv4，因此应使用明确的 IPv6 测试，不能仅靠网页能打开判断。

宽带 PD 可用时，客户端拥有宽带的公网 IPv6，入站访问仍由防火墙规则控制。
只有 F50 可用时，客户端不使用移动运营商的公网网段；此时公网主动访问内网
服务需要另外配置地址转换和入站放行。
