'use strict';
'require baseclass';
'require rpc';
'require view.nss_dashboard.lib.util as util';
'require view.nss_dashboard.lib.chips as chips';

var callNssStatus = rpc.declare({
	object: 'luci.nss_dashboard',
	method: 'getStatus'
});

var lastRadioTemps = {};
/* 连续 N 个轮询周期读不到有效温度才降级"待机"：容忍传感器瞬时抖动，真实反映长期休眠 */
var RADIO_TEMP_TTL = 3;

function row(label, value, hint) {
	var tdAttrs = { 'class': 'td left nss-ov-label', 'width': '33%' };
	if (hint) tdAttrs.title = hint;

	return E('tr', { 'class': 'tr' }, [
		E('td', tdAttrs, [ label ]),
		E('td', { 'class': 'td left nss-ov-content' }, Array.isArray(value) ? value : [ value ])
	]);
}

return baseclass.extend({
	title: _('NSS 硬件网络加速'),

	load: function() {
		return Promise.all([
			L.resolveDefault(callNssStatus(), {}),
			util.fetchCssText()
		]);
	},

	render: function(data) {
		var cssText = data[1] || '';
		var d = data[0] || {};
		if (!d.soc)
			return null;

		var spec = chips.buildSpec(d, d);
		var freqStr = spec.freq ? (spec.npuLabel + ' @ ' + spec.freq) : spec.npuLabel;
		var fwDisplay = spec.fwDisplay;
		var heartbeatStr = spec.heartbeat.toLocaleString() + ' pkts/s';

		// 1. 协处理器规格与微码心跳 (固定高度与行高，绝对防抖)
		var specView = E('div', { 'style': 'display:flex; flex-direction:column; gap:2px; min-height:34px; justify-content:center;' }, [
			E('div', { 'style': 'font-weight:600; font-size:12px; color:var(--text-color-high); line-height:16px;' }, [
				spec.soc + ' • ' + freqStr
			]),
			E('div', {
				'style': 'font-size:11px; color:var(--text-color-medium); line-height:16px;',
				'title': spec.rawFw + ((spec.fwMask && spec.fwMask !== '0x0') ? ' (fw_mask: ' + spec.fwMask + ')' : '')
			}, [
				fwDisplay + ' • ' + _('心跳') + ': ' + heartbeatStr
			])
		]);

		var mods = d.modules || {};
		var modulesView = chips.kmodGrid(d, mods);

		// 3. 核心算力与缓冲水位（按行对齐轨道，全部统一为已用%）
		var loadRows = [];
		if (Array.isArray(d.cpu_ticks) && d.cpu_ticks.length >= 7) {
			var cpu = chips.calcCpuLoad(d.cpu_ticks);
			loadRows.push(E('div', {
				'class': 'nss-load-row',
				'title': 'Host CPU 总负载 ' + cpu.total.toFixed(1) + '% | 蓝色=用户态(' + cpu.usr.toFixed(1) + '%) · 黄色=内核态(' + cpu.sys.toFixed(1) + '%) · 红色=软中断(' + cpu.sirq.toFixed(1) + '%)'
			}, [
				E('span', { 'class': 'nss-load-name' }, [ 'Host CPU' ]),
				chips.stack({ total: cpu.total, usr: cpu.usr, sys: cpu.sys, sirq: cpu.sirq }),
				E('span', { 'class': 'nss-load-val' }, chips.cpuLegend(cpu))
			]));
		}

		var c0 = Number(d.core0_load || 0);
		loadRows.push(E('div', { 'class': 'nss-load-row', 'title': 'NPU Core 0 算力负载: ' + c0 + '% (stats/cpu_load_ubi)' }, [
			E('span', { 'class': 'nss-load-name' }, [ 'NPU Core 0' ]),
			chips.gpuTrack(c0, { okDefault: 'is-ok', label: c0 + '%' })
		]));

		if (spec.isDualNpu) {
			var isCore1Active = (d.core1_load !== null && d.core1_load !== undefined);
			var c1 = isCore1Active ? Number(d.core1_load || 0) : 0;
			loadRows.push(E('div', {
				'class': 'nss-load-row',
				'title': isCore1Active ? ('NPU Core 1 算力负载: ' + c1 + '%') : _('NPU Core 1 物理待机 (无蜂窝/IPsec服务固件)')
			}, [
				E('span', { 'class': 'nss-load-name' }, [ 'NPU Core 1' ]),
				chips.gpuTrack(c1, { okDefault: isCore1Active ? 'is-ok' : '', label: isCore1Active ? (c1 + '%') : _('待机') })
			]));
		}

		var defTot = Number(d.pbuf_def_total || 0);
		var defUsed = (defTot >= Number(d.pbuf_def_free || 0)) ? (defTot - Number(d.pbuf_def_free || 0)) : 0;
		var defPct = defTot > 0 ? ((defUsed * 100) / defTot) : 0;
		if (defTot > 0) {
			loadRows.push(E('div', { 'class': 'nss-load-row', 'title': 'NSS N2H 常规缓冲池已用比例 (stats/n2h)' }, [
				E('span', { 'class': 'nss-load-name' }, [ 'PBUF 常规' ]),
				chips.gpuTrack(defPct, { label: defPct.toFixed(1) + '%' }),
				E('span', { 'class': 'nss-load-val' }, [ defUsed + '/' + defTot ])
			]));
		}

		var ocmTot = Number(d.pbuf_ocm_total || 0);
		var ocmUsed = (ocmTot >= Number(d.pbuf_ocm_free || 0)) ? (ocmTot - Number(d.pbuf_ocm_free || 0)) : 0;
		var ocmPct = ocmTot > 0 ? ((ocmUsed * 100) / ocmTot) : 0;
		if (ocmTot > 0) {
			loadRows.push(E('div', { 'class': 'nss-load-row', 'title': 'NSS 片上高速缓存已用比例 (stats/n2h)' }, [
				E('span', { 'class': 'nss-load-name' }, [ 'PBUF OCM' ]),
				chips.gpuTrack(ocmPct, { okDefault: 'is-ok', label: ocmPct.toFixed(1) + '%' }),
				E('span', { 'class': 'nss-load-val' }, [ ocmUsed + '/' + ocmTot ])
			]));
		}

		var ppeTotal = Number(d.ppe_v4_flows || 0) + Number(d.ppe_v6_flows || 0);
		var ppeMax = Number(d.ppe_flow_max || 2048);
		var ppePct = ppeMax > 0 ? Math.min(100, (ppeTotal * 100) / ppeMax) : 0;
		loadRows.push(E('div', { 'class': 'nss-load-row', 'title': 'PPE 硬件流表使用率: ' + ppeTotal + '/' + ppeMax + ' (v4: ' + (d.ppe_v4_flows || 0) + ' / v6: ' + (d.ppe_v6_flows || 0) + ')' }, [
			E('span', { 'class': 'nss-load-name' }, [ 'PPE 流表' ]),
			chips.gpuTrack(ppePct, { okDefault: 'is-ok', label: ppePct.toFixed(1) + '%' }),
			E('span', { 'class': 'nss-load-val' }, [ ppeTotal + '/' + ppeMax ])
		]));

		var computeLoadView = E('div', { 'class': 'nss-load-list' }, loadRows);

		// 4. 流表与计数（4 列等宽键值矩阵）
		var rateBps = chips.sampleMetricsRate(d.nss_bytes);
		var rateStr = (rateBps >= 1e6) ? ((rateBps / 1e6).toFixed(1) + ' Mbps')
			: (rateBps >= 1e3) ? ((rateBps / 1e3).toFixed(1) + ' Kbps')
			: (Math.round(rateBps) + ' bps');
		var qDrops = Number(d.queue_drops || 0);
		var aErrs = Number(d.alloc_errors || 0) + Number(d.ppe_fail || 0) + Number(d.unaligned_traps || 0);
		var pbufFails = Number(d.pbuf_fails || 0);
		var flowKvView = chips.kvGrid([
			{ k: '实时吞吐', v: rateStr, color: 'var(--primary-color-high)', hint: 'NSS 硬件转发实时吞吐速率' },
			{ k: 'ECM 并发', v: spec.conns.toLocaleString() + ' 流', hint: '高通 ECM 硬件加速活跃流表总量' },
			{ k: '双栈分布', v: (d.ecm_v4 || 0) + ' / ' + (d.ecm_v6 || 0), hint: 'IPv4 / IPv6 硬件加速流数' },
			{ k: 'PPE 硬表', v: 'v4:' + (d.ppe_v4_flows || 0) + '/v6:' + (d.ppe_v6_flows || 0), hint: 'PPE + NSS 联合硬件转发表项数 (' + ppeTotal + '/' + ppeMax + ')' },
			{ k: 'TCP / UDP', v: (d.ecm_tcp || 0) + ' / ' + (d.ecm_udp || 0), hint: '传输层 TCP / UDP 活跃连接分布' },
			{ k: 'Hash 命中', v: chips.fmtCompactCount(d.ipv4_hits) + '/' + chips.fmtCompactCount(d.ipv6_hits), hint: 'NSS IPv4 / IPv6 Hash 累计命中包数 | SKB 复用: ' + chips.fmtCompactCount(d.skb_reuse) },
			{ k: '队列丢包', v: qDrops.toLocaleString(), color: qDrops > 0 ? 'var(--error-color-high)' : 'var(--success-color-high)', hint: 'NSS 硬件队列异常丢包数' },
			{ k: '异常 / PBUF错', v: aErrs + ' / ' + chips.fmtCompactCount(pbufFails), color: (aErrs || pbufFails) ? 'var(--warn-color-high)' : 'var(--success-color-high)', hint: '分配/PPE溢出/未对齐异常 (' + aErrs + ') / PBUF 分配失败 (' + pbufFails.toLocaleString() + ')' }
		], 4);

		// 5. 硬件结温（旧版紧凑小徽章 + TTL 防抖缓存）
		var cpuTempNum = parseFloat(d.cpu_temp) || 0;
		var radios = Array.isArray(d.radios) ? d.radios : [];
		var stabilizedRadios = [];
		radios.forEach(function(r) {
			if (!r || !r.id) return;
			var rId = r.id;
			var rawT = parseFloat(r.temp) || 0;
			var dispT = 0;
			if (rawT > 0) {
				lastRadioTemps[rId] = { temp: rawT, miss: 0 };
				dispT = rawT;
			} else {
				var cached = lastRadioTemps[rId];
				if (cached && cached.miss < RADIO_TEMP_TTL) {
					cached.miss++;
					dispT = cached.temp;
				}
			}
			stabilizedRadios.push({ id: rId, temp: dispT });
		});
		var tempView = chips.tempGrid(cpuTempNum, stabilizedRadios);

		return E('div', {
			'class': 'nss-status-card nss-dashboard-spa',
			'style': 'contain:layout style; box-sizing:border-box;'
		}, [
			E('style', {}, [ cssText ]),
			E('table', {
				'id': 'nss-status-table',
				'class': 'table',
				'style': 'width:100%; margin:0;'
			}, [
				row(_('协处理器'), specView, _('高通网络子系统 (NSS) 硬件卸载协处理器，内置独立双核/单核与硬件转发管线，微码执行物理层线速转发')),
				row(_('kmod 模块'), modulesView, _('绿色=运行 蓝色=待命 灰色=未启用 红色=冲突；悬停徽章看详情')),
				row(_('算力与缓冲'), computeLoadView, _('Linux 主机通用处理器 (usr/sys/sirq) 与 NSS 协处理器算力、PBUF 缓冲已用比例')),
				row(_('流表与计数'), flowKvView, _('NSS 硬件吞吐、ECM 并发流、PPE 转发表及队列统计')),
				row(_('硬件结温'), tempView, _('SoC 芯片结温与无线射频前端芯片温度 (thermal_zone0 / ath11k hwmon)'))
			])
		]);
	}
});
