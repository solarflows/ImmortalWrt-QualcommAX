# ImmortalWrt-QualcommAX 仓库四层资产全景总台账 (REPOSITORY-ASSETS-LEDGER.md)

> **生效分支**：`nss-edma-main`（生产发布总分支）  
> **更新日期**：2026-11-30  
> **文档定位**：本文档为本仓库面向多源上游协同（OpenWrt 官方 master、Julius 归档系 `vendor-archive` 自主演进、开源生态社区）的**核心资产确权与架构真理源**。自 2026-11-30 起，仓库采用**“线性原子 Cherry-Pick 分层栈 + `layer/*` 层边界书签”**模型，彻底取代旧版“按仓库/单体大提交硬分叉”模式。

---

## 一、 顶层架构与线性 Cherry-Pick 分层栈

本仓库以 **`base/openwrt-upstream`** 为纯净起点，自底向上构成一条单线、可按模块/按层精确 `git cherry-pick` 的原子提交栈；`layer/*` 分支仅作为各层顶部的轻量化指针书签，`nss-edma-main` 汇总最终成果并专用于固件构建与 CI 派生（`nss-edma-rolling`）：

```text
Default Project / ImmortalWrt-QualcommAX
│
├── [Layer 5: 生产发布与驱动/UI 修复层] ──> 分支: nss-edma-main (HEAD, 4 原子提交)
│   ├── qca-nss-drv (0011 并发/队列加固 + 0007/0011 修复)
│   ├── qca-nss-clients (0007 qdisc htable/stats/bridge RCU 修复)
│   ├── qca-nss-ecm (0001/0005 stats_sync 恢复 + 0970 conntrack 解耦)
│   └── luci-app-nss-dashboard (NOC-Debug UI + 原生 ui.Dropdown/Checkbox 控件)
│
├── [Layer 4: 自研特性与上游吸收层] ──────> 分支: layer/custom-patches (aa517277bf, 3 原子提交)
│   ├── e76e179073 feat(custom): QSDK/NSS 修复、0959 PPE 隔离、Dashboard、SONiC FullCone 与 mac80211 加固
│   ├── b77f92de33 qualcommax: ipq807x: 切换 WLAN.HK.2.12 固件 (来自 Julius d84d2c4b34)
│   └── aa517277bf mac80211: ath11k: 吸收复位重启/断连下线/RX-IRQ 稳定性修复 (含 401/900/999-933 适配)
│
├── [Layer 3: 开源社区调优层] ────────────> 分支: layer/community-tuning (632a5796ca, 4 原子提交)
│   ├── f7da6c6e49 import(immortalwrt): 中国区本地化配置 (NTP 授时池, APK 软件源镜像)
│   ├── d91e6654cb import(immortalwrt): cpufreq 频率调节服务与 schedutil 默认调度
│   ├── 81bdb72464 import(vikingyfy): nss_freq 芯片与协处理器底层锁频工具
│   └── 632a5796ca import(immortalwrt): autocore ARM64 负载均衡与状态监测
│
├── [Layer 2: 高通 NSS-EDMA 协处理器底座] ──> 分支: layer/julius-nss-base (417f3add99, 6 原子提交)
│   ├── 679a7c8a18 nss-base(packages): package/nss/ 全套内联驱动/固件/用户态/LuCI + qca-ppe-nss/nat46
│   ├── ecdd2f78ed nss-base(edma-ppe): 主线 qca_edma / qca_ppe 最小 NSS 契约钩子
│   ├── 700b206231 nss-base(kernel): NSS ECM/qdisc/conntrack/ipmr 内核补丁与 kmod 菜单
│   ├── 452d3cf57f nss-base(dts-targets): IPQ60xx/IPQ807x NSS DTS、时钟与 target 配置
│   ├── ef70ba2350 nss-base(mac80211): ath11k NSS/wifili 直通卸载补丁与子系统适配
│   └── 417f3add99 nss-base(misc): 其余基础构建与环境适配
│
└── [Layer 1: OpenWrt 官方通用代码底座] ───> 分支: base/openwrt-upstream (5fb8f35f60)
    ├── 官方同步锚点: Commit 5fb8f35f60 (2026-11-27, Linux 6.18.64 / backports 7.2, 0 魔改)
    └── 冷备分支: backup/nss-edma-main_20261130 (2ddd250341)
```

---

## 二、 资产详细确权清单

### 1. Layer 1：OpenWrt 官方通用代码底座 (Upstream Common OS Baseline)

*   **对应分支**：`base/openwrt-upstream`
*   **官方同步锚点 (Baseline Anchor)**：
    *   **Commit SHA**：`5fb8f35f60`（Linux 6.18.64 / backports 7.2）
    *   **日期**：`2026-11-28`
    *   **标题**：`hostapd: expose negotiated client security over ubus`（Rolling 同步自 `upstream-openwrt/main`）
*   **资产范围**：
    *   OpenWrt 官方原生构建体系：`include/`、`scripts/`、`tools/`、`toolchain/`；
    *   Linux 6.18 通用内核基础树：`target/linux/generic/`；
    *   通用网络与系统服务包：`package/base-files/`、`package/system/`、`package/network/services/`；
    *   非高通目标平台（bcm27xx, mediatek, x86, ramips 等）。
*   **演进契约**：
    *   该层级作为通用底座，允许通过更新锚点拉取官方 master/release 演进，吸收安全更新与通用包升级。

---

### 2. Layer 2：高通 NSS-EDMA 协处理器内联基盘 (Vendor Drivers & Firmware)

*   **对应分支**：`layer/julius-nss-base`（Parent: `base/openwrt-upstream`）
*   **提交范围**：共 48 提交，终点 Commit `b045e7cb0d` (`import(julius): inline complete NSS-EDMA package tree and firmware`)
*   **资产属性**：**确权为本仓库自主自包含维护的专属硬件加速资产**（源自 Julius 体系，已于 2026-10-18 完全内联落地）。
*   **核心资产清单与物理路径**：
    1.  **内联 NSS 驱动全家桶 (`package/nss/`)**：
        *   `package/nss/qca-nss-drv`：NSS 核心驱动与微码 IPC 通信协议栈 (`qca-nss-drv.ko`)；
        *   `package/nss/qca-nss-ecm`：Enhanced Connection Manager 芯片级硬件加速流表引擎 (`qca-nss-ecm.ko`)；
        *   `package/nss/qca-nss-clients`：PPPoE、VLAN、Bridge、Qdisc、IPsec、Tun6rd 等加速客户端 (`qca-nss-clients.ko`)；
        *   `package/nss/nss-firmware`：高通原厂 NSS 协处理器微码（默认版与 11.4 mesh 版两种固件变体）；
        *   `package/nss/nss-userspace-oss`：用户态通信、PPE 调试库与 `libnss_nl`；
        *   `package/nss/sqm-scripts-nss`：基于 NSS 芯片级硬件队列的 SQM 流控脚本。
    2.  **以太网与 Uniphy 协同驱动 (`target/linux/qualcommax/files/drivers/net/`)**：
        *   `ethernet/qualcomm/qca_edma.c` / `qca_edma.h`：**已于 2026-11-28 回归 `base/openwrt-upstream` 主线多队列实现**，仅保留极简 NSS 接管钩子（`QCA_HDR` 剥离与重试还原、`qca_edma_fw_baseline_restore()`、`qca_edma_port_dp_claim/release()`、`qca_edma_port_transition_begin/end()`）；
        *   `ethernet/qualcomm/qca_ppe_main.c` / `qca_ppe.h` / `qca_ppe_vlan.c`：**已回归 `base/openwrt-upstream` 主线 DSA 驱动**，配合 `0959` 补丁开启 `-DQCA_PPE_FLOW_SUPPRESSED` 编译期压制主机流表驱动 (`qca_ppe_flow*.o`)，仅保留 `port_fw_vsi`、`bridge_vsi`、`port_vlan_vsi` 与 `qca_ppe_fdb_del` 导出钩子；
        *   `ethernet/qualcomm/qca_ppe_scheduler_nss.c`：**NSS 静态硬件调度器隔离实现**（保持主线 `qca_ppe_scheduler.c` 零修改），由 `0959` 补丁在编译期切换链接，维持 `BM`/`QM`/`Service Code` 静态拓扑并关闭物理口 `BM_FC`；
        *   `pcs/pcs-qca-uniphy.c` / `pcs-qca-uniphy.h`：2.5G / 10G USXGMII 自协商握手驱动。
    3.  **Wi-Fi NSS 直通卸载驱动补丁 (`package/kernel/mac80211/patches/nss/ath11k/`)**：
        *   包含 `199-003-ath11k-add-nss-support.patch` 在内的 30+ 补丁，实现 `ath11k` 数据报文绕过 Linux 主机协议栈直通协处理器硬件加速。
    4.  **硬件拓扑与设备树绑定 (`target/linux/qualcommax/dts/` 与 `files/.../dts/`)**：
        *   IPQ807x 与 IPQ60xx 的 NSS 协处理器设备树节点、时钟拓扑与 reserved-memory 内存物理保留区。
*   **防护铁律 (Protection Shield)**：
    *   **坚决保留满血 NSS 协处理器硬件加速，拒绝裁剪核心特性的主控 PPE 方案**。严禁引入 OpenWrt 官方新版基于主机 CPU 的独立 PPE 流表驱动（如 `qca_ppe_flow_offload.c` 等），防止与协处理器产生底层寄存器冲突与死锁。

---

### 3. Layer 3：开源社区调优层 (Community Distro & Tuning Layer)

*   **对应分支**：`layer/community-tuning`（Parent: `layer/julius-nss-base`）
*   **提交范围**：共 4 提交，起点 Commit `c29633d172`，终点 Commit `53a16fe26c` (`import(vikingyfy): import pure nss_freq PLL clock control tool`)
*   **资产属性**：吸收自开源社区优秀衍生版与开发者的环境调优与算力锁频方案。
*   **核心资产清单**：
    1.  `c29633d172`：ImmortalWrt 中国区本地化配置、NTP 授时服务器与国内镜像源；
    2.  `34612f64af`：ImmortalWrt cpufreq 频率动态管理服务与 schedutil 默认调频策略；
    3.  `0cb0085beb`：Vikingyfy 开启 ARMv8 Crypto Extensions 硬件加速指令集，默认开启 ATH11K_NSS_SUPPORT；
    4.  `53a16fe26c`：Vikingyfy nss_freq 协处理器与 CPU 底层锁频控制工具。

---

### 4. Layer 4：自研特性与生态加固生产层 (Production / Custom IP & Fixes)

*   **对应分支**：`layer/custom-patches` / `nss-edma-main`（Parent: `layer/community-tuning`，生产 HEAD 分支）
*   **提交范围**：覆盖起点 Commit `4a9b3a53de` 及后续连续吸收/加固批次
*   **资产属性**：**100% 由我们自主研发、深度重构或严格审查验证的核心业务资产**。
*   **核心资产清单与物理路径**：

#### 4.1 自研 NSS 工业级监控大盘
*   **物理路径**：`package/nss/luci-app-nss-dashboard/`
*   **核心技术创新**：
    *   微秒级展开手风琴架构（`toggleClientExpand`，原地局部修改 DOM，根除 1000ms 卡死）；
    *   SPA 内联作用域样式，彻底防御 Footstrap 等第三方主题禁用 head link 导致的界面裸奔；
    *   取消 sticky header 对首行数据 45.33px 的下移遮挡；
    *   后端 `jshn` 结构化单轮硬件探测引擎与无状态流表聚合（`nss_dashboard.common.sh`）；
    *   多核遥测与射频状态解耦、待机回落保护与 102px 紧凑工业级网格排版。

#### 4.2 自研 SONiC FullCone NAT1 套件
*   **物理路径**：
    *   `package/emortal/luci-app-fullconenat-sonic/`（WebUI 管理器）
    *   `package/network/utils/fullconenat-sonic/`（用户态控制工具）
    *   `target/linux/generic/hack-6.18/984-add-sonic-fullcone-support.patch`
    *   `target/linux/generic/hack-6.18/985-add-sonic-fullcone-to-ipt.patch`
    *   `target/linux/generic/hack-6.18/986-add-sonic-fullcone-to-nft.patch`
    *   `package/network/config/firewall4/patches/001-sonic-fullcone.patch`（zone-aware 规则自动生成）
*   **核心价值**：为 Linux 6.18 LTS 内核提供高性能 3-tuple 全锥形 NAT1 转发，完美解耦流表与硬件加速。

#### 4.3 严格审计与实机验证的生态硬缺陷修复批次 (`P-01` ~ `P-25`)
*   **审计真理源**：`package/nss/ECOSYSTEM-PATCHES-AUDIT.md`
*   **核心清单**：涵盖基础 7 大缺陷修复（Dnsmasq reload SIGHUP、mac80211 `361` 锁、ath11k PCIe REO散列、PPP/PPPoE `652`/`653` 无锁发包、stmmac `0958a`、SAX1V1K PWM 风扇、`949` 降噪）、NSS 边界加固（`qca-nss-drv 0009` / `qca-nss-clients 0005`）、`mac80211` 上游 14+4 个安全/监听补丁（`007`–`017`, `501`–`505`）、`ath11k` WDS `AP_VLAN` 学习与卸载/`dscp_tid_map_rfc8325`/`monitor` 双向 Ethernet 与 `nss_ap_isolate` 重建同步（`999-934`, `999-940`–`999-943`）、`qca_ppe_main.c` CPU 多播与 Port 3 PCS 守卫、`sysupgrade` 网络优雅下线，以及 `hostapd`/`wpa_supplicant` ubus/MFP/CAC/PBC/DPP 系列修复（详情逐项见 `ECOSYSTEM-PATCHES-AUDIT.md`）。

#### 4.4 自动化构建、流水线与动态质检门禁
*   **物理路径**：
    *   `.github/workflows/sync-upstream.yml`（双轨自动合并流水线，搭载 `merge=ours` 硬件保护盾）；
    *   `.github/scripts/verify-canary-health.sh`（未决符号扫描、动态 Seed 达成率校验与补丁清洁度门禁）；
    *   `.github/workflows/firmware-builder.yml`（调用 AutoWorkFlows 的 Caller 调度器）。

---

## 三、 同步协作、Cherry-Pick 维护规程 (SOP) 与防摩擦纪律

1. **版本演进铁律（不追随 `ppe-nss` / `nss-wifi-drv` 路线）**：
   * 本仓库维持 **`nss-edma-rework-vendor-archive` 衍生而来的 QSDK NSS 12.5 自主路线**，不引入 Julius `upstream/ppe-nss` 的 `nss-wifi-drv` 与主机侧 PPE 流表重构；
   * 仅从外部按需挑选独立的底层修复（如 `WLAN.HK.2.12`、`ath11k` 稳定性补丁），且严守 `0959` Host PPE 隔离边界。
2. **基于 Cherry-Pick 栈的日常维护操作**：
   * **OpenWrt 换底同步**：将 `base/openwrt-upstream` 推进至新目标后，按序执行：
     1. `git checkout -B nss-edma-main base/openwrt-upstream`
     2. `git cherry-pick <Layer2 原子提交>`（`nss-base(packages)` 基本 0 冲突，冲突集中锁死在单个 `edma-ppe` 或 `dts` 提交）
     3. `git cherry-pick <Layer3..Layer5>` 逐段搬运上层，并同步推进 `layer/*` 书签指针；
   * **新增/剔除特性**：直接面向 `nss-edma-main` 做原子 `git cherry-pick <sha>` 或 `git revert <sha>`（必要时在对应层重排并顺延书签），无需重构整个底座；
   * **重整前强制冷备**：每次批量变基或结构调整前，先打日期冷备分支（如 `backup/nss-edma-main_YYYYMMDD`），确认 `M910X` 编译验证通过后再更新主线指针。
3. **改动审计铁律**：
   * 涉及 Layer 2–Layer 5 的新增补丁、重构或废弃，必须同步更新本文档与 `ECOSYSTEM-PATCHES-AUDIT.md`。
