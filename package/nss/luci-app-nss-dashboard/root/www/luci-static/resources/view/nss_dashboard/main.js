'use strict';
'require view';
'require rpc';
'require poll';
'require dom';
'require ui';
'require view.nss_dashboard.lib.util as util';
'require view.nss_dashboard.lib.chips as chips';
'require view.nss_dashboard.lib.datatable as DataTable';

var callGetProfile = rpc.declare({
	object: 'luci.nss_dashboard',
	method: 'getProfile'
});

var callGetMetrics = rpc.declare({
	object: 'luci.nss_dashboard',
	method: 'getMetrics'
});

var callGetSettings = rpc.declare({
	object: 'luci.nss_dashboard',
	method: 'getSettings'
});

var callSetSettings = rpc.declare({
	object: 'luci.nss_dashboard',
	method: 'setSettings',
	params: [ 'frequency', 'auto_block' ]
});

var callGetPorts = rpc.declare({
	object: 'luci.nss_dashboard',
	method: 'getPorts'
});

var callGetFlows = rpc.declare({
	object: 'luci.nss_dashboard',
	method: 'getFlows'
});

var callHostHints = rpc.declare({
	object: 'luci-rpc',
	method: 'getHostHints'
});

var callGetAudit = rpc.declare({
	object: 'luci.nss_dashboard',
	method: 'getAudit'
});

var callGetIrqs = rpc.declare({
	object: 'luci.nss_dashboard',
	method: 'getIrqs'
});

var normIp = util.normIp.bind(util);
var compressIPv6 = util.compressIPv6.bind(util);
var getSessionData = util.getSessionData.bind(util);
var setSessionData = util.setSessionData.bind(util);
var isPrivateIp = util.isPrivateIp.bind(util);

var isResolvingHints = false;
var lastHintProbeTime = 0;

var staticProfile = null;
var activeTab = 'status'; // 'status' | 'control' | 'ports' | 'flows' | 'audit' | 'irqs'
var flowSubTab = 'clients'; // 'clients' | 'all' | 'ipv4' | 'ipv6'
var irqFilterCat = 'all'; // 'all' | 'nss' | 'edma' | 'wifi' | 'sys'
var irqHideZero = false;
var irqSearch = '';
var irqSortKey = 'cat';
var irqSortDir = 1; // 1 = asc (NSS -> EDMA -> Wi-Fi -> Sys)
var prevIrqTotals = {};
var prevIrqTs = 0;
var showAllFlows = false;
var MAX_FLOWS_RENDER = 100;
var clientSortKey = 'rate';
var clientSortDir = -1; // -1 = desc, 1 = asc
var flowSortKey = 'rate';
var flowSortDir = -1; // -1 = desc, 1 = asc
var auditSortKey = 'total';
var auditSortDir = -1; // -1 = desc, 1 = asc
var pollMode = getSessionData('nss_poll_mode') || 'auto'; // 'auto' | 'keep' | 'paused'
var isTableHovered = false;
var isPageVisible = !document.hidden;
var isRefreshing = false;
var expandedClientsMap = {}; // 记录条目级展开状态: { clientKey: true }
var lastUserActionTime = Date.now();
var isIdleBackoff = false;
var IDLE_TIMEOUT_MS = 60000; // 60秒无操作进入挂机退避
var POLL_NORMAL_INTERVAL = 4; // 活跃轮询 4s
var POLL_IDLE_INTERVAL = 24; // 挂机退避拉长为 24s

function cyclePollMode(onRefreshToggle) {
	if (pollMode === 'auto') {
		pollMode = 'keep';
		isIdleBackoff = false;
	} else if (pollMode === 'keep') {
		pollMode = 'paused';
	} else {
		pollMode = 'auto';
		isIdleBackoff = false;
		lastUserActionTime = Date.now();
	}
	setSessionData('nss_poll_mode', pollMode);
	if (onRefreshToggle) onRefreshToggle();
}

var copyTextToClipboard = util.copyTextToClipboard.bind(util);

function traceFlowByIp(targetIp) {
	if (!targetIp) return;
	flowColFilters['src'] = targetIp.toLowerCase();
	activeTab = 'flows';
	flowSubTab = 'all';
	window.location.hash = 'flows';
	var tabMenu = document.querySelector('.nss-dashboard-spa > .cbi-section > .cbi-tabmenu');
	var flowsTabLink = tabMenu ? tabMenu.querySelector('a[href="#flows"]') : null;
	if (flowsTabLink) {
		flowsTabLink.click();
	} else {
		renderSubTabs();
		renderActiveCard();
	}
}

/* 地址池区块：IPv4/IPv6 共用一套"逐 IP 卡片 + 复制/反查按钮"渲染，
   差异全部通过 opts 注入（note 判定、容器布局、code 样式、标题前缀）。 */
function renderIpPool(list, opts) {
	if (!list || !list.length) return null;

	var items = list.map(function(ip) {
		var disp = opts.display ? opts.display(ip) : ip;
		var note = opts.note(disp);
		var noteBadge = note ? E('span', {
			'class': 'badge ' + ((note === _('主IP')) ? 'badge-info' : 'badge-neutral'),
			'style': 'font-size: 9px; padding: 0 4px; line-height: 14px; height: 14px;'
		}, [ note ]) : '';

		return E('div', {
			'style': 'display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 8px; background: var(--background-color-medium, rgba(255,255,255,0.05)); border: 1px solid var(--border-color-low, rgba(255,255,255,0.08)); border-radius: 4px;' + (opts.itemExtra || '')
		}, [
			E('div', { 'style': 'display: inline-flex; align-items: center; gap: 6px; min-width: 0;' }, [
				E('code', { 'style': 'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px;' + (opts.codeExtra || '') }, [ disp ]),
				noteBadge
			]),
			E('div', { 'style': 'display: inline-flex; gap: 3px; flex-shrink: 0;' }, [
				E('button', {
					'class': 'ip-action-btn',
					'title': opts.copyPrefix + disp,
					'click': function(ev) {
						ev.stopPropagation();
						copyTextToClipboard(disp, this, 'OK');
					}
				}, [ '📋' ]),
				E('button', {
					'class': 'ip-action-btn',
					'title': _('在流表中查寻此 IP 流量: ') + disp,
					'click': function(ev) {
						ev.stopPropagation();
						traceFlowByIp(disp);
					}
				}, [ '🎯' ])
			])
		]);
	});

	return E('div', { 'style': 'display: flex; flex-direction: column; gap: 5px;' }, [
		E('div', { 'style': 'font-size: 11px; font-weight: 700; color: var(--text-color-medium); display: flex; align-items: center; gap: 6px;' }, [
			E('span', { 'class': 'badge-dot', 'style': 'width:5px; height:5px; background:' + opts.dotColor + ';' }),
			opts.label.format(list.length)
		]),
		E('div', { 'style': opts.wrapStyle }, items)
	]);
}

/* 指标徽章条单项：label + 值（可带第三个小注，如 pkts 数） */
function metricItem(label, strongStyle, valueText, noteText) {
	var children = [
		E('span', { 'style': 'color: var(--text-color-medium);' }, [ label ]),
		E('strong', { 'style': strongStyle }, [ valueText ])
	];
	if (noteText) {
		children.push(E('span', { 'style': 'color: var(--text-color-medium); font-size: 10px;' }, [ noteText ]));
	}
	return E('div', { 'style': 'display: inline-flex; align-items: center; gap: 4px;' }, children);
}

function renderItemExpandPanel(clientObj, onToggle) {
	var ipv4List = clientObj.ipv4List || [];
	var ipv6List = clientObj.ipv6List || [];
	var allIps = [].concat(ipv4List, ipv6List.map(compressIPv6)).filter(Boolean);
	var allIpsText = allIps.join('\n');

	// 1. 顶部 Header 栏 (主机名、MAC、类型、操作按钮)
	var macDisplay = clientObj.mac ? clientObj.mac.toUpperCase() : (clientObj.isDevice ? _('虚拟/本地总线') : _('未知 MAC'));
	var headerBar = E('div', {
		'style': 'display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; border-bottom: 1px dashed var(--border-color-medium, rgba(255,255,255,0.1)); padding-bottom: 6px;'
	}, [
		E('div', { 'style': 'display: flex; align-items: center; gap: 8px; flex-wrap: wrap;' }, [
			E('span', { 'style': 'font-size: 11px; color: var(--text-color-medium);' }, [ 'MAC: ' ]),
			E('code', { 'style': 'font-size: 11px; padding: 1px 5px; background: var(--background-color-low, rgba(0,0,0,0.2)); border-radius: 3px;' }, [ macDisplay ]),
			clientObj.isRouter ? E('span', { 'class': 'badge badge-info' }, [ _('路由器本机') ]) : ''
		]),
		E('div', { 'style': 'display: flex; gap: 6px; align-items: center;' }, [
			E('button', {
				'class': 'ip-action-btn',
				'style': 'font-weight: 600; color: var(--primary-color-high);',
				'title': _('复制该客户端拥有的全部 IP 地址'),
				'click': function(ev) {
					ev.stopPropagation();
					copyTextToClipboard(allIpsText, this, _('全部已复制'));
				}
			}, [ '📋 ' + _('复制全部 IP') ]),
			E('button', {
				'class': 'ip-action-btn',
				'title': _('收起此客户端的详细地址行'),
				'click': function(ev) {
					ev.stopPropagation();
					if (onToggle) onToggle();
				}
			}, [ '▲ ' + _('收起') ])
		])
	]);

	// 2. 指标徽章条 (自适应实时流表聚合与历史流量审计)
	var metricsItems;
	if (clientObj.totalBytes != null) {
		var protoList = Object.keys(clientObj.protos || {}).sort().join(', ') || 'TCP/UDP';
		var rateStyle = (clientObj.totalBps > 1e6)
			? 'color: var(--primary-color-high);'
			: 'color: var(--text-color-high); font-variant-numeric: tabular-nums;';
		metricsItems = [
			metricItem(_('硬件流量:'), 'color: var(--text-color-high);', String.format('%1024.1mB', clientObj.totalBytes || 0), '(' + (clientObj.totalPkts || 0).toLocaleString() + ' pkts)'),
			metricItem(_('实时速率:'), rateStyle, (clientObj.totalBps > 0) ? fmtRate(clientObj.totalBps) : (clientObj.sampled ? '0 bps' : '—')),
			metricItem(_('活跃连接:'), 'color: var(--text-color-high);', (clientObj.flowCount || 0) + ' ' + _('条并发')),
			metricItem(_('协议分布:'), 'color: var(--text-color-high);', protoList)
		];
	} else {
		metricsItems = [
			metricItem(_('历史总流量:'), 'color: var(--primary-color-high);', String.format('%1024.1mB', clientObj.total || 0)),
			metricItem(_('下行 / 上行:'), 'color: var(--text-color-high);', String.format('%1024.1mB', clientObj.rx || 0) + ' / ' + String.format('%1024.1mB', clientObj.tx || 0)),
			metricItem(_('记录会话数:'), 'color: var(--text-color-high);', (clientObj.conns || 0).toLocaleString() + ' ' + _('条'))
		];
	}
	var metricsBar = E('div', {
		'style': 'display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; font-size: 11px; padding: 6px 10px; background: var(--background-color-medium, rgba(255,255,255,0.04)); border: 1px solid var(--border-color-low, rgba(255,255,255,0.06)); border-radius: 4px;'
	}, metricsItems);

	// 3. IPv4 地址池区域
	var v4Section = renderIpPool(ipv4List, {
		label: _('IPv4 地址池 (%d 个):'),
		dotColor: 'var(--primary-color-high)',
		wrapStyle: 'display: flex; flex-wrap: wrap; gap: 6px;',
		itemExtra: ' min-width: 190px;',
		codeExtra: ' font-weight: 500;',
		copyPrefix: _('复制此 IPv4 地址: '),
		note: function(ip) {
			return (ip === '127.0.0.1') ? 'Loopback' : (ip.indexOf('100.') === 0) ? 'WAN' : (ip === clientObj.ip ? _('主IP') : '');
		}
	});

	// 4. IPv6 地址池区域
	var v6Section = renderIpPool(ipv6List, {
		label: _('IPv6 地址池 (%d 个):'),
		dotColor: 'var(--success-color-high)',
		wrapStyle: 'display: grid; grid-template-columns: repeat(auto-fill, minmax(310px, 1fr)); gap: 6px;',
		codeExtra: ' word-break: break-all;',
		copyPrefix: _('复制此 IPv6 地址: '),
		display: compressIPv6,
		note: function(ip) {
			return (ip === '::1') ? 'Loopback' : (ip.indexOf('fe80:') === 0) ? 'Link-Local' : '';
		}
	});

	var panel = E('div', {
		'class': 'client-tree-panel'
	}, [
		headerBar,
		metricsBar,
		v4Section,
		v6Section
	].filter(Boolean));

	return panel;
}

/**
 * 微秒级就地展开/收起终端详情面板 (零整表重绘、零排序、零 DOM 拔除)。
 * 与 DataTable.patchRows 的展开子行结构 (tr.client-expand-row[data-expand-for])
 * 完全兼容：轮询增量 patch 时 renderExpandRow 按 expandedClientsMap 自动保持展开。
 */
function toggleClientExpand(rowEl, clientObj, key, colSpan) {
	var isExp = !expandedClientsMap[key];
	expandedClientsMap[key] = isExp;

	// 1. 同步主行高亮状态与提示
	rowEl.classList.toggle('expanded', isExp);
	rowEl.title = isExp ? _('点击收起此终端详情') : _('点击展开此终端详情与地址池');

	// 2. 同步主行触发器微标与箭头
	var triggerBox = rowEl.querySelector('.client-trigger-box');
	if (triggerBox) {
		triggerBox.classList.toggle('no-hover', isExp);
		triggerBox.title = isExp ? _('点击收起详情面板') : _('点击展开该终端地址池');
		var badgeEl = triggerBox.querySelector('.client-expand-badge');
		if (badgeEl) {
			badgeEl.className = 'badge ' + (isExp ? 'badge-info' : 'badge-neutral') + ' client-expand-badge';
			var arrowSpan = badgeEl.querySelector('span');
			if (arrowSpan) arrowSpan.textContent = isExp ? '▾' : '▸';
		}
	}

	// 3. 就地插入或移除展开子行 (Accordion Sub-Row)
	var next = rowEl.nextElementSibling;
	var isSubRow = (next && next.classList.contains('client-expand-row') && next.getAttribute('data-expand-for') === key);

	if (isExp) {
		if (!isSubRow) {
			var panel = renderItemExpandPanel(clientObj, function() {
				toggleClientExpand(rowEl, clientObj, key, colSpan);
			});
			var subRow = E('tr', {
				'class': 'client-expand-row',
				'data-expand-for': key
			}, [
				E('td', { 'colspan': String(colSpan || 5) }, [ panel ])
			]);
			rowEl.insertAdjacentElement('afterend', subRow);
		}
	} else if (isSubRow) {
		next.remove();
	}
}

var calcCpuLoad = chips.calcCpuLoad.bind(chips);
var sampleMetricsRate = chips.sampleMetricsRate.bind(chips);

function progressbar(value, max, label, intent) {
	return chips.bar({ value: value, max: max, label: label, disabledText: label || _('休眠待机'), height: 13, intent: intent });
}

function hostCpuProgressbar(total, usr, sys, sirq) {
	return chips.stack({ total: total, usr: usr, sys: sys, sirq: sirq, height: 14 });
}

function miniCpuStackedBlock(cpu) {
	var vn = parseFloat(cpu.total) || 0;
	var u = Math.max(0, parseFloat(cpu.usr) || 0);
	var s = Math.max(0, parseFloat(cpu.sys) || 0);
	var si = Math.max(0, parseFloat(cpu.sirq) || 0);
	return E('div', {
		'class': 'nss-mini-meter',
		'title': 'Host CPU ' + vn.toFixed(1) + '% | 蓝色=用户态(' + u.toFixed(1) + '%) · 黄色=内核态(' + s.toFixed(1) + '%) · 红色=软中断(' + si.toFixed(1) + '%)'
	}, [
		E('span', { 'class': 'nss-mini-label' }, [ 'CPU' ]),
		chips.stack({ total: vn, usr: u, sys: s, sirq: si, wide: false })
	]);
}

function miniBarBlock(label, value, isCpu, disabledText, titleText) {
	var pct = parseFloat(value) || 0;
	return E('div', {
		'class': 'nss-mini-meter',
		'title': titleText || (label + ': ' + (value != null ? (pct + '%') : (disabledText || _('待机'))))
	}, [
		E('span', { 'class': 'nss-mini-label' }, [ label ]),
		chips.gpuTrack(value != null ? pct : 0, {
			wide: false,
			okDefault: 'is-ok',
			label: value != null ? (Math.round(pct) + '%') : (disabledText || '-')
		})
	]);
}

var badge = chips.badge.bind(chips);

function tempBadge(label, temp) {
	return chips.tempBadge(label, temp, { tile: 'badge-tile-112' });
}

function moduleChip(name, state, customLabel, customTitle) {
	return chips.moduleChip(name, state, customLabel, customTitle, { tile: 'badge-tile-112' });
}

// ── 1. 顶置常驻遥测总线状态栏 (方案 A 3×2 三仓 + <=820px 控制按钮收口进遥测标题栏) ──
/* 轮询档位徽章状态表：still = 不可点击（后台休眠态）；dot = true 默认圆点，'success' 绿色圆点 */
var POLL_BADGE_DEFS = {
	paused:  { cls: 'badge-warning', icon: '⏸ ', text: _('已暂停'),  title: _('当前档位：已手动暂停轮询。点击切换至「4s 实时更新 (自适应)」') },
	hovered: { cls: 'badge-info',    icon: '🔒 ', text: _('排序冻结'), title: _('鼠标正在表格内浏览：行序已冻结、数据持续原位更新、新行追加表尾；移出表格恢复自动排序') },
	keep:    { cls: 'badge-info',    dot: true,   text: _('保持 4s'),  title: _('当前档位：保持 4s 更新（禁用空闲退避与失焦休眠）。点击切换至「暂停轮询」') },
	hidden:  { cls: 'badge-neutral',              text: _('后台休眠'), still: true },
	idle:    { cls: 'badge-neutral', icon: '⏱️ ', text: _('挂机省电'), title: _('当前处于挂机省电模式（24s 轮询）。移动鼠标立即唤醒，或点击切换至「保持 4s 更新 (不休眠)」') },
	active:  { cls: 'badge-neutral', dot: 'success', text: _('4s 实时'), title: _('当前档位：4s 实时更新（自适应省电）。点击切换至「保持 4s 更新 (不休眠)」') }
};

function renderPollBadge(onRefreshToggle) {
	/* 判定优先级与旧版 if 链严格一致：paused > 悬停 > keep > 后台 > 挂机 > active */
	var key = (pollMode === 'paused') ? 'paused'
		: isTableHovered ? 'hovered'
		: (pollMode === 'keep') ? 'keep'
		: (!isPageVisible) ? 'hidden'
		: isIdleBackoff ? 'idle'
		: 'active';
	var def = POLL_BADGE_DEFS[key];

	var children = [];
	if (def.dot === true) {
		children.push(E('span', { 'class': 'badge-dot' }));
	} else if (def.dot === 'success') {
		children.push(E('span', { 'class': 'badge-dot', 'style': 'background:var(--success-color-high, #00ac59);' }));
	}
	children.push((def.icon || '') + def.text);

	var attrs = {
		'class': 'badge ' + def.cls + ' fit-unit',
		'style': def.still ? '' : 'cursor:pointer;'
	};
	if (def.title) attrs.title = def.title;
	if (!def.still) {
		attrs.click = function(ev) {
			ev.stopPropagation();
			cyclePollMode(onRefreshToggle);
		};
	}
	return E('span', attrs, children);
}

function makeForceRefreshBtn(btnId, labelText, onForceRefresh) {
	var attrs = {
		'class': 'btn cbi-button cbi-button-action nss-btn-refresh',
		'disabled': isRefreshing ? 'disabled' : null,
		'title': _('跳过轮询等待，立即抓取最新遥测与当前子卡数据'),
		'click': function(ev) {
			ev.preventDefault();
			ev.stopPropagation();
			if (onForceRefresh) onForceRefresh();
		}
	};
	if (btnId) attrs.id = btnId;
	return E('button', attrs, [ isRefreshing ? _('刷新中…') : labelText ]);
}

function renderStickyBar(d, p, onRefreshToggle, onForceRefresh) {
	var spec = chips.buildSpec(d, p);
	var t = spec.temp;
	var tempClass = chips.tempBadgeCls(t);
	var freqFull = spec.freq;
	var cpuLoad = calcCpuLoad(d ? d.cpu_ticks : null);
	var activeRateBps = (chips.nssMetricsRateBps > 0) ? chips.nssMetricsRateBps : (nssGlobalRateBps || 0);
	var throughputStr = fmtRate(activeRateBps);

	var header = document.querySelector('header');
	var navHeight = header ? header.offsetHeight : 40;

	var defTot = Number(d && d.pbuf_def_total || 0);
	var defUsed = (defTot >= Number(d && d.pbuf_def_free || 0)) ? (defTot - Number(d && d.pbuf_def_free || 0)) : 0;
	var defPct = defTot > 0 ? Math.round((defUsed * 100) / defTot) : 0;

	var leftItems = [
		miniCpuStackedBlock(cpuLoad),
		miniBarBlock('NPU0', d.core0_load || 0, false, null, 'NSS Core 0 算力负载: ' + (d.core0_load || 0) + '% (stats/cpu_load_ubi)')
	];
	if (spec.isDualNpu && d.core1_load !== null && d.core1_load !== undefined) {
		leftItems.push(miniBarBlock('NPU1', d.core1_load, false, null, 'NSS Core 1 算力负载: ' + d.core1_load + '%'));
	}
	if (defTot > 0) {
		leftItems.push(E('div', {
			'class': 'nss-mini-meter',
			'title': 'NSS 常规数据包缓冲池占用: ' + defPct + '% (' + defUsed + ' / ' + defTot + ')'
		}, [
			E('span', { 'class': 'nss-mini-label' }, [ 'PBUF' ]),
			chips.gpuTrack(defPct, { wide: false, label: defPct + '%' })
		]));
	}

	var pollBadge = renderPollBadge(onRefreshToggle);
	pollBadge.className = pollBadge.className.replace(' fit-unit', '') + ' nss-telem-poll';

	var rightItems = [
		E('span', { 'class': 'nss-mini-meter', 'title': _('NSS 硬件转发实时吞吐: ') + throughputStr }, [
			E('span', { 'class': 'nss-mini-label' }, [ _('吞吐') ]),
			E('strong', { 'class': 'nss-mono nss-telem-rate', 'style': 'color:var(--primary-color-high);' }, [ throughputStr ])
		]),
		E('span', { 'class': 'nss-mini-meter', 'title': _('NSS 协处理器锁相环工作主频') }, [
			E('span', { 'class': 'nss-mini-label' }, [ _('主频') ]),
			E('strong', { 'class': 'nss-mono nss-telem-freq', 'style': 'color:var(--success-color-high);' }, [ freqFull ])
		]),
		E('span', {
			'class': 'badge ' + tempClass + ' nss-telem-temp',
			'title': 'SoC 热敏传感器 thermal_zone0: ' + t.toFixed(1) + '°C（<60°C 绿 / 60-74°C 橙 / ≥75°C 红）'
		}, [ E('span', { 'class': 'badge-dot' }), t.toFixed(1) + '°C' ]),
		pollBadge,
		makeForceRefreshBtn('btn-force-refresh', '↻ ' + _('刷新'), onForceRefresh)
	];

	return E('div', {
		'id': 'nss-sticky-telemetry-bar',
		'class': 'nss-sticky-compact',
		'style': 'top:' + navHeight + 'px;'
	}, [
		E('div', { 'class': 'nss-sticky-left' }, leftItems),
		E('div', { 'class': 'nss-sticky-right' }, rightItems)
	]);
}

// ── 2. 冲突警告横幅 ──
function renderConflictBanner(d) {
	if (d.conflict_detected !== 1) return E('div');

	return E('div', {
		'class': 'alert-message warning',
		'style': 'margin-bottom:14px;'
	}, [
		E('strong', {}, [ '⚠️ ' + _('内核协议栈配置与 NSS 硬件加速冲突') ]),
		E('div', { 'style': 'margin-top:4px;' }, [
			_('检测到系统启用了软件流量分流 (flow_offloading=1)。数据包会被提前截获并跳过 Conntrack 通知链，导致 ECM 无法建立硬件加速流。插件已自动禁用该冲突配置。建议前往确认：可直接前往'),
			E('a', {
				'href': L.url('admin/network/network'),
				'style': 'color:var(--primary-color-high); font-weight:bold; text-decoration:underline; margin-left:4px;'
			}, [ _('网络 → 接口 → 全局网络选项') ]),
			_('。')
		])
	]);
}

var histBw = [];
var histNpu = [];
var histCpu = [];
var histPbuf = [];
var histTs = [];
var trendHoverRatio = null;
var MAX_TREND_POINTS = 30;

function pushTrendSample(bwMbps, npuPct, cpuPct, pbufPct) {
	var now = new Date();
	var pad2 = function(n) { return (n < 10 ? '0' : '') + n; };
	var ts = pad2(now.getHours()) + ':' + pad2(now.getMinutes()) + ':' + pad2(now.getSeconds());
	histTs.push(ts);
	if (histTs.length > MAX_TREND_POINTS) histTs.shift();
	histBw.push(Number(bwMbps || 0));
	if (histBw.length > MAX_TREND_POINTS) histBw.shift();
	histNpu.push(Math.max(0, Math.min(100, Number(npuPct || 0))));
	if (histNpu.length > MAX_TREND_POINTS) histNpu.shift();
	histCpu.push(Math.max(0, Math.min(100, Number(cpuPct || 0))));
	if (histCpu.length > MAX_TREND_POINTS) histCpu.shift();
	histPbuf.push(Math.max(0, Math.min(100, Number(pbufPct || 0))));
	if (histPbuf.length > MAX_TREND_POINTS) histPbuf.shift();
}

function attachDualScroll(sectionEl, wrapId) {
	var proxyInner = E('div', { 'style': 'width:1px; height:1px;' });
	var proxy = E('div', { 'class': 'nss-scroll-proxy', 'style': 'display:none;' }, [ proxyInner ]);
	var syncLock = false;

	function syncSizes() {
		var wrap = sectionEl.querySelector('#' + wrapId);
		if (!wrap) return;
		var sw = wrap.scrollWidth;
		var cw = wrap.clientWidth;
		if (sw > cw + 2) {
			proxy.style.display = '';
			proxyInner.style.width = sw + 'px';
			proxy.scrollLeft = wrap.scrollLeft;
		} else {
			proxy.style.display = 'none';
		}
	}

	proxy.addEventListener('scroll', function() {
		if (syncLock) return;
		syncLock = true;
		var wrap = sectionEl.querySelector('#' + wrapId);
		if (wrap) wrap.scrollLeft = proxy.scrollLeft;
		syncLock = false;
	}, { passive: true });

	setTimeout(function() {
		var wrap = sectionEl.querySelector('#' + wrapId);
		if (wrap) {
			wrap.addEventListener('scroll', function() {
				if (syncLock) return;
				syncLock = true;
				proxy.scrollLeft = wrap.scrollLeft;
				syncLock = false;
			}, { passive: true });
		}
		syncSizes();
	}, 0);

	return { proxy: proxy, sync: syncSizes };
}

function buildMultiSvgTrend(seriesList) {
	var ns = 'http://www.w3.org/2000/svg';
	var w = 840, h = 96;
	var padTop = 5, padBot = 5;
	var plotH = h - padTop - padBot;
	var svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('class', 'nss-svg-trend is-multi');
	svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
	svg.setAttribute('preserveAspectRatio', 'none');

	[ 0, 0.25, 0.5, 0.75, 1 ].forEach(function(frac) {
		var y = (padTop + plotH * frac).toFixed(1);
		var grid = document.createElementNS(ns, 'line');
		grid.setAttribute('x1', '0'); grid.setAttribute('y1', y);
		grid.setAttribute('x2', String(w)); grid.setAttribute('y2', y);
		grid.setAttribute('stroke', (frac === 0 || frac === 1) ? 'var(--border-color-medium, rgba(128,128,128,0.32))' : 'var(--border-color-low, rgba(128,128,128,0.22))');
		if (frac !== 0 && frac !== 1) grid.setAttribute('stroke-dasharray', '3,3');
		grid.setAttribute('stroke-width', '1');
		svg.appendChild(grid);
	});

	seriesList.forEach(function(s) {
		var raw = s.data || [];
		var list = (raw.length > 1) ? raw : [ raw[0] || 0, raw[0] || 0 ];
		var minVal = (s.minVal != null) ? s.minVal : 0;
		var maxVal = (s.maxVal != null) ? s.maxVal : 100;
		var span = Math.max(1e-6, maxVal - minVal);
		var pts = [];
		for (var i = 0; i < list.length; i++) {
			var x = (i * (w / Math.max(1, list.length - 1))).toFixed(1);
			var clamped = Math.max(minVal, Math.min(maxVal, Number(list[i] || 0)));
			var y = (h - padBot - ((clamped - minVal) / span) * plotH).toFixed(1);
			pts.push(x + ',' + y);
		}
		var ptStr = pts.join(' ');

		if (s.fill) {
			var area = document.createElementNS(ns, 'polygon');
			area.setAttribute('fill', s.fill);
			area.setAttribute('points', '0,' + (h - padBot) + ' ' + ptStr + ' ' + w + ',' + (h - padBot));
			svg.appendChild(area);
		}

		var line = document.createElementNS(ns, 'polyline');
		line.setAttribute('fill', 'none');
		line.setAttribute('stroke', s.stroke);
		line.setAttribute('stroke-width', s.width || '1.8');
		if (s.dash) line.setAttribute('stroke-dasharray', s.dash);
		line.setAttribute('points', ptStr);
		svg.appendChild(line);
	});

	return svg;
}

// ── 3. 子卡 A：状态总览 (Status - Carrier NOC-Debug 按行分区) ──
function statusRow(label, hint, content) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td left nss-row-key', 'width': '33%', 'title': hint || '' }, [
			label,
			hint ? E('small', {}, [ hint ]) : null
		]),
		E('td', { 'class': 'td left' }, [ content ])
	]);
}

function renderStatusCard(d, p) {
	var mods = (d && d.modules) ? d.modules : ((p && p.modules) ? p.modules : {});
	var spec = chips.buildSpec(d, p);
	var activeRateBps = (chips.nssMetricsRateBps > 0) ? chips.nssMetricsRateBps : (nssGlobalRateBps || 0);
	var rateMbps = activeRateBps / 1e6;
	var hasCpuTicks = Array.isArray(d.cpu_ticks) && d.cpu_ticks.length >= 7;
	var cpu = hasCpuTicks ? calcCpuLoad(d.cpu_ticks) : { total: 0, usr: 0, sys: 0, sirq: 0 };

	var defTot = Number(d.pbuf_def_total || 0);
	var defUsed = (defTot >= Number(d.pbuf_def_free || 0)) ? (defTot - Number(d.pbuf_def_free || 0)) : 0;
	var defPct = defTot > 0 ? ((defUsed * 100) / defTot) : 0;
	var c0 = Number(d.core0_load || 0);

	pushTrendSample(rateMbps, c0, cpu.total, defPct);

	var rawMinBw = Infinity, rawMaxBw = -Infinity;
	for (var bi = 0; bi < histBw.length; bi++) {
		var bv = Number(histBw[bi] || 0);
		if (bv < rawMinBw) rawMinBw = bv;
		if (bv > rawMaxBw) rawMaxBw = bv;
	}
	if (!isFinite(rawMinBw)) { rawMinBw = 0; rawMaxBw = 0; }
	var bwMin, bwMax;
	if (rawMaxBw <= rawMinBw) {
		if (rawMaxBw <= 0) {
			bwMin = 0;
			bwMax = 0.1; /* 100K 默认小量程 */
		} else {
			bwMin = Math.max(0, rawMinBw * 0.8);
			bwMax = rawMaxBw * 1.2;
		}
	} else {
		var bwSpan = rawMaxBw - rawMinBw;
		bwMin = Math.max(0, rawMinBw - bwSpan * 0.15);
		bwMax = rawMaxBw + bwSpan * 0.15;
		if (bwMin < rawMaxBw * 0.05) bwMin = 0;
	}
	function fmtBwTick(mbps) {
		if (mbps <= 0) return '0';
		if (mbps >= 1000) return (mbps / 1000).toFixed(2).replace(/\.?0+$/, '') + 'G';
		if (mbps >= 10) return Math.round(mbps) + 'M';
		if (mbps >= 1) return mbps.toFixed(1).replace(/\.0$/, '') + 'M';
		return Math.round(mbps * 1000) + 'K';
	}

	function legendItem(color, label, valText) {
		return E('span', { 'class': 'nss-trend-item' }, [
			E('span', { 'class': 'nss-trend-dot', 'style': 'background:' + color + ';' }),
			E('span', {}, [ label + ':' ]),
			E('strong', { 'style': 'color:var(--text-color-high);' }, [ valText ])
		]);
	}

	var yIndexLeft = E('div', { 'class': 'nss-trend-yindex is-left' }, [
		E('span', {}, [ '100%' ]),
		E('span', {}, [ '75%' ]),
		E('span', {}, [ '50%' ]),
		E('span', {}, [ '25%' ]),
		E('span', {}, [ '0%' ])
	]);

	var bwRange = bwMax - bwMin;
	var yIndexRight = E('div', { 'class': 'nss-trend-yindex is-right' }, [
		E('span', {}, [ fmtBwTick(bwMax) ]),
		E('span', {}, [ fmtBwTick(bwMin + bwRange * 0.75) ]),
		E('span', {}, [ fmtBwTick(bwMin + bwRange * 0.5) ]),
		E('span', {}, [ fmtBwTick(bwMin + bwRange * 0.25) ]),
		E('span', {}, [ fmtBwTick(bwMin) ])
	]);

	var crosshair = E('div', { 'class': 'nss-trend-crosshair', 'style': 'display:none;' });
	var mBw = E('span', { 'class': 'nss-trend-marker', 'style': 'display:none; background:var(--primary-color-high, #1976d2);' });
	var mNpu = E('span', { 'class': 'nss-trend-marker', 'style': 'display:none; background:var(--success-color-high, #00ac59);' });
	var mCpu = E('span', { 'class': 'nss-trend-marker', 'style': 'display:none; background:var(--warn-color-high, #efbd0b);' });
	var mPbuf = E('span', { 'class': 'nss-trend-marker', 'style': 'display:none; background:var(--error-color-high, #f62b12);' });
	var tipBox = E('div', { 'class': 'nss-trend-tooltip', 'style': 'display:none;' });

	var trendWrap = E('div', { 'class': 'nss-trend-wrap' }, [
		buildMultiSvgTrend([
			{
				data: histBw,
				minVal: bwMin,
				maxVal: bwMax,
				stroke: 'var(--primary-color-high, #1976d2)',
				fill: 'color-mix(in srgb, var(--primary-color-high, #1976d2) 14%, transparent)',
				width: '2'
			},
			{
				data: histNpu,
				maxVal: 100,
				stroke: 'var(--success-color-high, #00ac59)',
				width: '1.8'
			},
			{
				data: histCpu,
				maxVal: 100,
				stroke: 'var(--warn-color-high, #efbd0b)',
				width: '1.6'
			},
			{
				data: histPbuf,
				maxVal: 100,
				stroke: 'var(--error-color-high, #f62b12)',
				width: '1.6',
				dash: '4,2'
			}
		]),
		crosshair,
		mBw, mNpu, mCpu, mPbuf,
		tipBox
	]);

	function updateCrosshairAt(ratio) {
		var len = histBw.length;
		if (len < 1) return;
		var clampedRatio = Math.max(0, Math.min(1, ratio));
		var idx = (len === 1) ? 0 : Math.round(clampedRatio * (len - 1));
		var xPct = (len === 1) ? 0 : (idx / (len - 1)) * 100;
		var xStr = xPct.toFixed(2) + '%';

		crosshair.style.display = '';
		crosshair.style.left = xStr;

		function placeMarker(el, val, minVal, maxVal) {
			var lo = (minVal != null) ? minVal : 0;
			var hi = (maxVal != null) ? maxVal : 100;
			var norm = Math.max(0, Math.min(1, (Number(val || 0) - lo) / Math.max(1e-6, hi - lo)));
			var yPx = (96 - 5 - norm * (96 - 10));
			el.style.display = '';
			el.style.left = xStr;
			el.style.top = yPx.toFixed(1) + 'px';
		}

		var bwVal = histBw[idx] || 0;
		var npuVal = histNpu[idx] || 0;
		var cpuVal = histCpu[idx] || 0;
		var pbufVal = histPbuf[idx] || 0;
		var tsVal = histTs[idx] || '';

		placeMarker(mBw, bwVal, bwMin, bwMax);
		placeMarker(mNpu, npuVal, 0, 100);
		placeMarker(mCpu, cpuVal, 0, 100);
		placeMarker(mPbuf, pbufVal, 0, 100);

		tipBox.textContent = '';
		tipBox.appendChild(E('div', { 'class': 'nss-tip-ts' }, [ tsVal || ('#' + (idx + 1)) ]));
		[
			{ c: 'var(--primary-color-high, #1976d2)', k: _('吞吐'), v: fmtRate(bwVal * 1e6) },
			{ c: 'var(--success-color-high, #00ac59)', k: 'NPU0', v: npuVal.toFixed(0) + '%' },
			{ c: 'var(--warn-color-high, #efbd0b)',    k: 'CPU',  v: cpuVal.toFixed(1) + '%' },
			{ c: 'var(--error-color-high, #f62b12)',   k: 'PBUF', v: pbufVal.toFixed(1) + '%' }
		].forEach(function(row) {
			tipBox.appendChild(E('div', { 'class': 'nss-tip-row' }, [
				E('span', { 'class': 'nss-trend-dot', 'style': 'background:' + row.c + ';' }),
				E('span', {}, [ row.k ]),
				E('strong', {}, [ row.v ])
			]));
		});

		tipBox.style.display = '';
		if (xPct > 55) {
			tipBox.style.left = 'auto';
			tipBox.style.right = (100 - xPct + 1.5).toFixed(2) + '%';
		} else {
			tipBox.style.right = 'auto';
			tipBox.style.left = (xPct + 1.5).toFixed(2) + '%';
		}
	}

	trendWrap.addEventListener('mousemove', function(ev) {
		var rect = trendWrap.getBoundingClientRect();
		if (rect.width <= 0) return;
		trendHoverRatio = (ev.clientX - rect.left) / rect.width;
		updateCrosshairAt(trendHoverRatio);
	}, { passive: true });

	trendWrap.addEventListener('mouseleave', function() {
		trendHoverRatio = null;
		crosshair.style.display = 'none';
		mBw.style.display = 'none';
		mNpu.style.display = 'none';
		mCpu.style.display = 'none';
		mPbuf.style.display = 'none';
		tipBox.style.display = 'none';
	}, { passive: true });

	if (trendHoverRatio !== null) {
		updateCrosshairAt(trendHoverRatio);
	}

	var trends = E('div', { 'class': 'nss-noc-section' }, [
		E('div', {
			'class': 'nss-noc-head',
			'title': _('左轴 0–100% (NPU0 / Host CPU / PBUF 常规)，右轴自适应吞吐量程 (Mbps)，移动鼠标查看各时刻详情')
		}, [
			E('span', {}, [ _('实时多维遥测趋势') ]),
			E('div', { 'class': 'nss-trend-legend' }, [
				legendItem('var(--primary-color-high, #1976d2)', _('吞吐'), fmtRate(activeRateBps)),
				legendItem('var(--success-color-high, #00ac59)', 'NPU0', c0 + '%'),
				legendItem('var(--warn-color-high, #efbd0b)', 'CPU', cpu.total.toFixed(1) + '%'),
				legendItem('var(--error-color-high, #f62b12)', 'PBUF', defPct.toFixed(1) + '%')
			])
		]),
		E('div', { 'class': 'nss-noc-body' }, [
			E('div', { 'class': 'nss-trend-grid' }, [
				yIndexLeft,
				trendWrap,
				yIndexRight
			])
		])
	]);

	// 1. 处理器与微码 (3列等宽 KV)
	var hwSpecNode = chips.kvGrid([
		{ k: 'SoC 平台', v: spec.soc, hint: _('高通网络子系统 (NSS) SoC 芯片型号') },
		{ k: 'NPU 拓扑', v: spec.cores + ' 核', hint: _('独立硬件网络协处理器核心数') },
		{ k: 'NSS 主频', v: spec.freq || '-', color: 'var(--success-color-high)', hint: _('当前锁相环工作主频 (/proc/sys/dev/nss/clock/current_freq)') },
		{ k: '固件版本', v: spec.fwShort || '-', hint: spec.rawFw || '' },
		{ k: '特性掩码', v: (spec.fwMask && spec.fwMask !== '0x0') ? spec.fwMask : _('标准'), hint: _('NSS Firmware 启用特性位掩码') },
		{ k: 'N2H 心跳', v: spec.heartbeat.toLocaleString() + '/s', hint: _('NPU 与 Host 间实时心跳包频度 (stats/n2h)') }
	], 3);

	// 2. 算力与缓冲水位 (Host CPU 三色 GPU 叠加 + NPU + PBUF 常规/OCM)
	var loadRows = [];
	if (hasCpuTicks) {
		loadRows.push(E('div', {
			'class': 'nss-load-row',
			'title': 'Host CPU 总负载 ' + cpu.total.toFixed(1) + '% | 蓝色=用户态(' + cpu.usr.toFixed(1) + '%) · 黄色=内核态(' + cpu.sys.toFixed(1) + '%) · 红色=软中断(' + cpu.sirq.toFixed(1) + '%)'
		}, [
			E('span', { 'class': 'nss-load-name' }, [ 'Host CPU' ]),
			chips.stack({ total: cpu.total, usr: cpu.usr, sys: cpu.sys, sirq: cpu.sirq }),
			E('span', { 'class': 'nss-load-val' }, chips.cpuLegend(cpu))
		]));
	}
	loadRows.push(E('div', { 'class': 'nss-load-row', 'title': 'NPU Core 0 算力负载: ' + c0 + '% (stats/cpu_load_ubi)' }, [
		E('span', { 'class': 'nss-load-name' }, [ 'NPU Core 0' ]),
		chips.gpuTrack(c0, { okDefault: 'is-ok', label: c0 + '%' })
	]));
	if (spec.isDualNpu) {
		var isCore1Active = (d.core1_load !== null && d.core1_load !== undefined);
		var c1 = isCore1Active ? Number(d.core1_load || 0) : 0;
		loadRows.push(E('div', {
			'class': 'nss-load-row',
			'title': isCore1Active ? ('NPU Core 1 算力负载: ' + c1 + '%') : _('NPU Core 1 物理待机')
		}, [
			E('span', { 'class': 'nss-load-name' }, [ 'NPU Core 1' ]),
			chips.gpuTrack(c1, { okDefault: isCore1Active ? 'is-ok' : '', label: isCore1Active ? (c1 + '%') : _('待机') })
		]));
	}
	if (defTot > 0) {
		loadRows.push(E('div', { 'class': 'nss-load-row', 'title': _('NSS N2H 常规缓冲池已用比例 (stats/n2h)') }, [
			E('span', { 'class': 'nss-load-name' }, [ 'PBUF 常规' ]),
			chips.gpuTrack(defPct, { label: defPct.toFixed(1) + '%' }),
			E('span', { 'class': 'nss-load-val' }, [ defUsed + '/' + defTot ])
		]));
	}
	var ocmTot = Number(d.pbuf_ocm_total || 0);
	var ocmUsed = (ocmTot >= Number(d.pbuf_ocm_free || 0)) ? (ocmTot - Number(d.pbuf_ocm_free || 0)) : 0;
	var ocmPct = ocmTot > 0 ? ((ocmUsed * 100) / ocmTot) : 0;
	if (ocmTot > 0) {
		loadRows.push(E('div', { 'class': 'nss-load-row', 'title': _('NSS 片上高速缓存已用比例 (stats/n2h)') }, [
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

	// 3. kmod 加速模块 (4×2 简洁颜色徽章 + hover tooltip)
	var modulesView = chips.kmodGrid(Object.assign({ sqm: (p && p.sqm != null) ? p.sqm : d.sqm }, d), mods);

	// 4. 流表与加速引擎 (4列 KV)
	var qDrops = Number(d.queue_drops || 0);
	var aErrs = Number(d.alloc_errors || 0);
	var pbufFails = Number(d.pbuf_fails || 0);
	var ppeFail = Number(d.ppe_fail || 0);
	var unalign = Number(d.unaligned_traps || 0);
	var totErrs = aErrs + ppeFail + unalign;
	var errTitle = '队列丢包: ' + qDrops + ' | 缓冲分配错: ' + aErrs + ' | PBUF 分配失败: ' + pbufFails + ' | PPE 溢出: ' + ppeFail + ' | 未对齐陷阱: ' + unalign + ' | SKB 复用: ' + chips.fmtCompactCount(d.skb_reuse);
	var flowEngineView = chips.kvGrid([
		{ k: '实时吞吐',   v: fmtRate(activeRateBps), color: 'var(--primary-color-high)', hint: _('NSS 硬件转发实时线速吞吐') },
		{ k: 'ECM 活跃流', v: spec.conns + ' (' + (d.ecm_v4 || 0) + '/' + (d.ecm_v6 || 0) + ')', hint: '高通 ECM 硬件加速活跃流数 (IPv4: ' + (d.ecm_v4 || 0) + ' / IPv6: ' + (d.ecm_v6 || 0) + ')' },
		{ k: 'TCP / UDP',  v: (d.ecm_tcp || 0) + ' / ' + (d.ecm_udp || 0), hint: _('活跃流按传输层协议分布') },
		{ k: 'PPE 硬表',   v: 'v4:' + (d.ppe_v4_flows || 0) + '/v6:' + (d.ppe_v6_flows || 0), hint: 'PPE + NSS 联合硬件转发表项数 (' + ppeTotal + '/' + ppeMax + ')' },
		{ k: 'ipv4_hash_hits', v: chips.fmtCompactCount(d.ipv4_hits), hint: 'stats/ipv4: ' + Number(d.ipv4_hits || 0).toLocaleString() + ' pkts | SKB 复用: ' + chips.fmtCompactCount(d.skb_reuse) },
		{ k: 'ipv6_hash_hits', v: chips.fmtCompactCount(d.ipv6_hits), hint: 'stats/ipv6: ' + Number(d.ipv6_hits || 0).toLocaleString() + ' pkts' },
		{ k: 'PBUF 失败',      v: chips.fmtCompactCount(pbufFails), color: pbufFails ? 'var(--warn-color-high)' : 'var(--success-color-high)', hint: 'N2H OCM/DDR PBUF 分配失败累计: ' + pbufFails.toLocaleString() + ' | pppoe_rx_tx: ' + chips.fmtCompactCount(d.pppoe_pkts) },
		{ k: '丢包 / 异常',    v: qDrops + ' / ' + totErrs, color: (qDrops || totErrs) ? 'var(--error-color-high)' : 'var(--success-color-high)', hint: errTitle }
	], 4);

	// 5. SQM 硬件队列
	var sqmView = null;
	if (d.sqm_hw === 1) {
		sqmView = E('div', { 'style': 'overflow-x:auto; max-width:100%;' }, [
			E('table', { 'class': 'table nss-noc-table nss-sqm-table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, [ _('方向 / 接口') ]),
					E('th', { 'class': 'th' }, [ _('整形队列') ]),
					E('th', { 'class': 'th nss-num-r', 'title': _('高优快道 (nsspfifo)') }, [ _('高优快道') ]),
					E('th', { 'class': 'th nss-num-r', 'title': _('CoDel 主动丢包') }, [ _('CoDel 丢包') ])
				]),
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td' }, [ E('strong', {}, [ _('上行 (wan)') ]) ]),
					E('td', { 'class': 'td' }, [ 'nsstbl ' + (d.sqm_eg_rate || '-') ]),
					E('td', { 'class': 'td nss-num-r', 'style': 'color:var(--primary-color-high);' }, [ Number(d.sqm_eg_fast || 0).toLocaleString() + ' pkts' ]),
					E('td', { 'class': 'td nss-num-r', 'style': 'color:var(--text-color-medium);' }, [ Number(d.sqm_eg_drops || 0).toLocaleString() + ' pkts' ])
				]),
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td' }, [ E('strong', {}, [ _('下行 (ifb)') ]) ]),
					E('td', { 'class': 'td' }, [ 'nsstbl ' + (d.sqm_ig_rate || '-') ]),
					E('td', { 'class': 'td nss-num-r', 'style': 'color:var(--primary-color-high);' }, [ Number(d.sqm_ig_fast || 0).toLocaleString() + ' pkts' ]),
					E('td', { 'class': 'td nss-num-r', 'style': 'color:var(--text-color-medium);' }, [ Number(d.sqm_ig_drops || 0).toLocaleString() + ' pkts' ])
				])
			])
		]);
	}

	// 6. 硬件结温（紧凑小徽章）
	var radios = d.radios || [];
	var tempRadioView = chips.tempGrid(spec.temp, radios);

	var statusRows = [
		statusRow(_('处理器与微码'), 'nss/clock · fw', hwSpecNode),
		statusRow(_('算力与缓冲水位'), 'cpu_load_ubi · n2h', computeLoadView),
		statusRow(_('kmod 加速模块'), 'hover 看状态详情', modulesView),
		statusRow(_('流表与加速引擎'), 'ecm · qca-nss-drv/stats', flowEngineView)
	];
	if (sqmView) {
		statusRows.push(statusRow(_('SQM 硬件队列'), 'tc -s qdisc', sqmView));
	}
	statusRows.push(statusRow(_('硬件结温'), 'thermal · ath11k/hwmon', tempRadioView));

	var nocSection = E('div', { 'class': 'nss-noc-section' });
	nocSection.appendChild(E('div', { 'class': 'nss-noc-body', 'style': 'padding:4px 10px; overflow-x:hidden;' }, [
		E('table', { 'class': 'table nss-row-table nss-noc-table' }, [
			E('tbody', {}, statusRows)
		])
	]));

	return E('div', {}, [ trends, nocSection ]);
}

// ── 4. 子卡 B：运行设置 (Settings) ──
function renderControlCard(s, d, p, onSaved) {
	var cores = (p && p.cores != null) ? p.cores : (d && d.cores != null ? d.cores : 1);
	var isDualNpu = (cores > 1);
	var npuLabel = isDualNpu ? ('NPU ×' + cores) : 'NPU ×1';
	var curFreq = (s && s.frequency) ? s.frequency : ((p && p.nss_freq) ? p.nss_freq : ((d && d.nss_freq) ? d.nss_freq : ''));
	var freqList = (s && Array.isArray(s.frequencies) && s.frequencies.length) ? s.frequencies : (curFreq ? [ curFreq ] : []);

	var freqChoices = {};
	freqList.forEach(function(val) { freqChoices[val] = val; });
	var freqWidget = new ui.Dropdown(curFreq, freqChoices, { sort: false, optional: false });
	var selectFreqWrap = freqWidget.render();
	selectFreqWrap.style.maxWidth = '320px';
	selectFreqWrap.style.width = '100%';

	var cbAutoBlock = new ui.Checkbox((s && s.auto_block !== 0) ? 1 : 0, {
		value_enabled: 1,
		value_disabled: 0
	});
	var cbAutoBlockEl = cbAutoBlock.render();

	var table = E('table', { 'class': 'table nss-control-table' }, [
		E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, [
				E('label', {}, [ E('strong', {}, [ _('NSS 协处理器运行主频') ]) ]),
				E('div', { 'style': 'font-size:12px; color:var(--text-color-medium); margin-top:2px;' }, [
					_('当前芯片硬件时钟频率 (配置由系统 nss_freq 服务接管)')
				])
			]),
			E('td', { 'class': 'td left' }, [
				E('div', { 'style': 'display:flex; flex-direction:column; gap:6px;' }, [
					selectFreqWrap,
					E('div', { 'style': 'font-size:11px; color:var(--text-color-medium);' }, [
						_('当前运行时钟: ') + (npuLabel ? npuLabel + ' @ ' : '') + (curFreq || _('检测中…'))
					])
				])
			])
		]),
		E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left' }, [
				E('label', {}, [ E('strong', {}, [ _('内核冲突配置自动规避 (Auto-Block Conflict)') ]) ]),
				E('div', { 'style': 'font-size:12px; color:var(--text-color-medium); margin-top:2px;' }, [
					_('自动禁用外部软件 flow_offloading 与 packet_steering，避免流表冲突丢包')
				])
			]),
			E('td', { 'class': 'td left' }, [
				E('div', { 'style': 'display:inline-flex; align-items:center; gap:8px;' }, [
					cbAutoBlockEl,
					E('span', {
						'style': 'font-weight:600; color:var(--success-color-high); cursor:pointer;',
						'click': function() {
							var inp = cbAutoBlockEl.querySelector('input[type="checkbox"]');
							if (inp) inp.click();
						}
					}, [ _('启用冲突自动规避') ])
				])
			])
		])
	]);

	var btnSave = E('button', {
		'class': 'btn cbi-button cbi-button-apply',
		'style': 'margin-top:12px;',
		'click': function(ev) {
			ev.preventDefault();
			var freq = freqWidget.getValue() || curFreq;
			var auto_block = cbAutoBlock.isChecked() ? 1 : 0;

			ui.showModal(_('正在保存 NSS 配置…'), [
				E('p', { 'class': 'spinning' }, [ _('正在写入配置并对齐时钟…') ])
			]);

			callSetSettings(freq, auto_block).then(function() {
				if (s) {
					s.frequency = freq;
					s.auto_block = auto_block;
				}
				if (onSaved) onSaved();
				ui.addNotification(null, E('p', {}, [ _('NSS 运行设置已成功保存并应用。') ]), 'info');
				ui.hideModal();
			}).catch(function(err) {
				ui.addNotification(null, E('p', {}, [ _('保存配置失败: ') + err.message ]), 'danger');
				ui.hideModal();
			});
		}
	}, [ _('保存并应用 (Save & Apply)') ]);

	var moduleBox = E('div', { 'class': 'cbi-section' }, [
		E('div', { 'class': 'cbi-section-node' }, [ table ])
	]);

	return E('div', {}, [
		moduleBox,
		E('div', { 'style': 'display:flex; justify-content:flex-end;' }, [ btnSave ])
	]);
}

// ── 5. 子卡 C：端口线速 (Ports) ──
/* 直接使用 getPorts 已返回的 /sys/class/net speed/carrier/statistics，省去每周期 20KB network.device.status 全量调用 */
function fetchPortStats(portsData) {
	var ports = portsData.ports || [];
	ports.forEach(function(p) {
		var numSp = parseInt(String(p.speed || 0), 10) || 0;
		if (p.carrier === 0 || numSp <= 0) {
			p.link_down = true;
			p.speed = _('未连接');
		} else if (numSp >= 10000) {
			p.speed = '10G';
		} else if (numSp >= 2500) {
			p.speed = '2.5G';
		} else if (numSp === 1000) {
			p.speed = '1000M';
		} else if (numSp > 1000) {
			p.speed = (numSp / 1000).toFixed(1) + 'G';
		} else {
			p.speed = numSp + 'M';
		}
	});
	return Promise.resolve(portsData);
}

var PORT_COLS = [
	{ key: 'port',     width: '72px',  title: 'Port' },
	{ key: 'speed',    width: '74px',  title: 'Speed' },
	{ key: 'hwRatio',  width: '155px', title: 'HW %' },
	{ key: 'hwPkts',   width: '96px',  title: 'HW Pkts',   hint: _('硬件直通包量 (K=千 / M=百万 / B=十亿)') },
	{ key: 'hostPkts', width: '96px',  title: 'Host Pkts', hint: _('Host 路径包量 (K=千 / M=百万 / B=十亿)') },
	{ key: 'rxTx',     width: '150px', title: 'RX / TX' }
];

function portSortRank(name) {
	var s = String(name || '').toLowerCase();
	if (s.indexOf('wan') === 0) return [0, 0, s];
	var m = s.match(/^([a-z]+)(\d+)$/);
	if (m) {
		var grp = (m[1] === 'eth') ? 1 : (m[1] === 'lan') ? 2 : 3;
		return [grp, parseInt(m[2], 10), s];
	}
	return [4, 0, s];
}

function renderPortsCard(d, onRefreshToggle) {
	var ports = (d.ports || []).slice().sort(function(a, b) {
		var ra = portSortRank(a.netdev || ('eth' + a.ifnum));
		var rb = portSortRank(b.netdev || ('eth' + b.ifnum));
		if (ra[0] !== rb[0]) return ra[0] - rb[0];
		if (ra[1] !== rb[1]) return ra[1] - rb[1];
		return ra[2].localeCompare(rb[2]);
	});

	var table = DataTable.create({
		wrapId: 'ports-scroll-wrap',
		tableClass: 'table nss-fixed-table',
		cols: PORT_COLS,
		sortable: false,
		onHoverChange: function(hovered) {
			isTableHovered = hovered;
			if (onRefreshToggle) onRefreshToggle();
		},
		emptyText: _('当前暂未探测到已挂载的 NSS 物理以太网接口 (Host Stack Mode)'),
		getKey: function(p) { return p.netdev || ('eth' + p.ifnum); },
		renderRow: function(p) {
			var hwRatio = parseFloat(p.tx_offload_pct || p.rx_offload_pct || 0);
			var offloaded = (parseInt(p.tx_offloaded || 0) + parseInt(p.rx_offloaded || 0));
			var hostPkts = (parseInt(p.tx_host_pkts || 0) + parseInt(p.rx_host_pkts || 0));
			var isUp = (p.started === 1 && !p.link_down);
			var netdev = p.netdev || ('eth' + p.ifnum);
			var trackTip = isUp
				? (netdev + ' 硬件直通 ' + offloaded.toLocaleString() + ' pkts · Host 路径 ' + hostPkts.toLocaleString() + ' pkts · 直通率 ' + hwRatio.toFixed(1) + '%')
				: (netdev + ' 无物理载波');

			var offloadCls = !isUp ? '' : (hwRatio >= 60 ? 'is-ok' : hwRatio >= 30 ? '' : 'is-warn');

			return E('tr', { 'class': 'tr', 'data-key': netdev }, [
				E('td', { 'class': 'td' }, [ E('strong', {}, [ netdev ]) ]),
				E('td', { 'class': 'td' }, [ chips.portLinkBadge(netdev, isUp, p.speed, p.ifnum) ]),
				E('td', { 'class': 'td nss-num-cell' }, [
					E('div', { 'class': 'nss-port-bar-wrap', 'title': trackTip }, [
						chips.gpuTrack(hwRatio, { cls: offloadCls, label: hwRatio.toFixed(1) + '%' })
					])
				]),
				E('td', { 'class': 'td nss-num-cell', 'title': offloaded.toLocaleString() + ' pkts' }, [ chips.fmtCompactCount(offloaded) ]),
				E('td', { 'class': 'td nss-num-cell', 'title': hostPkts.toLocaleString() + ' pkts' }, [ chips.fmtCompactCount(hostPkts) ]),
				E('td', { 'class': 'td nss-num-cell' }, [
					String.format('%1024.1mB', (p.rx_bytes || 0)) + ' / ' + String.format('%1024.1mB', (p.tx_bytes || 0))
				])
			]);
		}
	});

	table.update(ports);

	var moduleBox = E('div', { 'class': 'cbi-section' });
	var dual = attachDualScroll(moduleBox, 'ports-scroll-wrap');
	moduleBox.appendChild(dual.proxy);
	moduleBox.appendChild(E('div', { 'class': 'cbi-section-node' }, [ table.node ]));

	return E('div', {}, [
		moduleBox,
		E('div', { 'class': 'cbi-map-descr', 'style': 'font-size:12px; color:var(--text-color-medium); margin-top:6px;' }, [
			_('说明: “HW Pkts”代表硬件线速转发包量，“Host Pkts”代表主机路径/握手包量；计数单位 K=千包、M=百万包、B=十亿包（悬停数值看精确包数）。鼠标移入表格区域冻结行序。')
		])
	]);
}

// ── 6. 子卡 D：硬件流表与聚合 (Flows) ──
var WELL_KNOWN_PORTS = util.WELL_KNOWN_PORTS;
var formatEndpoint = util.formatEndpoint.bind(util);

function renderClientCell(c, expandKey, onToggle) {
	var isExpanded = !!expandedClientsMap[expandKey];
	var arrow = isExpanded ? '▾' : '▸';
	var v6Badge = (c.v6Count > 0)
		? E('span', {
			'class': 'badge badge-neutral',
			'style': 'font-size:10px; padding:0 4px; margin-left:4px;',
			'title': _('该终端拥有 %d 个 IPv6 地址').format(c.v6Count)
		}, [ '+' + c.v6Count + ' IPv6' ])
		: '';

	return E('div', {
		'class': 'client-trigger-box' + (isExpanded ? ' no-hover' : ''),
		'style': 'user-select:none;',
		'title': isExpanded ? _('点击收起详情面板') : _('点击展开该终端地址池')
	}, [
		E('div', { 'style': 'display:flex; align-items:center; gap:6px; flex-wrap:wrap;' }, [
			E('span', {
				'class': 'badge ' + (isExpanded ? 'badge-info' : 'badge-neutral') + ' client-expand-badge',
				'style': 'font-size:11px; padding:2px 8px; display:inline-flex; align-items:center; gap:5px; font-weight:600;'
			}, [
				E('span', { 'style': 'font-size:10px; line-height:1;' }, [ arrow ]),
				c.hostName
			]),
			v6Badge
		]),
		E('div', { 'style': 'font-size:11px; margin-top:3px; padding-left:4px;' }, [
			E('code', {}, [ c.ip ])
		])
	]);
}

var flowColFilters = {};

function getFilteredFlows(normalizedFlows, subtab, hostnames) {
	var list = normalizedFlows;
	if (subtab === 'ipv4') {
		list = list.filter(function(f) { return f.family === 'ipv4' || f.srcRaw.indexOf('.') !== -1; });
	} else if (subtab === 'ipv6') {
		list = list.filter(function(f) { return f.family === 'ipv6' || f.srcRaw.indexOf(':') !== -1; });
	}

	var hasFilter = false;
	for (var k in flowColFilters) {
		if (flowColFilters[k]) { hasFilter = true; break; }
	}
	if (!hasFilter) return list;

	return list.filter(function(f) {
		for (var k in flowColFilters) {
			var q = flowColFilters[k];
			if (!q) continue;
			if (k === 'proto') {
				if ((f.proto || '').toLowerCase().indexOf(q) === -1) return false;
			} else if (k === 'src') {
				var srcName = hostnames ? (hostnames[f.srcRaw] || '') : '';
				var sText = (f.src || '') + ' ' + (f.srcRaw || '') + ' ' + srcName;
				if (sText.toLowerCase().indexOf(q) === -1) return false;
			} else if (k === 'dst') {
				var dstName = hostnames ? (hostnames[f.dstRaw] || '') : '';
				var dText = (f.dst || '') + ' ' + (f.dstRaw || '') + ' ' + dstName;
				if (dText.toLowerCase().indexOf(q) === -1) return false;
			} else if (k === 'dscp') {
				var dName = f.dscpMeta ? (f.dscpMeta.name + ' ' + f.dscpMeta.label + ' ' + f.dscpMeta.category) : '';
				if (dName.toLowerCase().indexOf(q) === -1) return false;
			} else if (k === 'rate') {
				if (fmtRate(f.bps || 0).toLowerCase().indexOf(q) === -1) return false;
			} else if (k === 'pkts') {
				if (String(f.pkts || 0).indexOf(q) === -1) return false;
			} else if (k === 'bytes') {
				if (String.format('%1024.1mB', f.bytes || 0).toLowerCase().indexOf(q) === -1) return false;
			}
		}
		return true;
	});
}

var CLIENT_COLS = [
	{ key: 'client',     width: '210px', title: _('终端设备'), hint: _('局域网在线设备，依据 MAC/ARP/DHCP 自动识别。支持点击展开全部 IPv6 地址与流表反查穿透'), num: false, get: function(c) { return (c.hostName || '') + ' ' + (c.ip || ''); } },
	{ key: 'rate',       width: '108px', title: _('实时速率'), hint: _('客户端 V8 两帧差分计算的该终端实时双向吞吐速率'), num: true,  get: function(c) { return c.totalBps || 0; } },
	{ key: 'flowCount',  width: '92px',  title: _('并发流'),   hint: _('该终端当前活跃的双向 TCP/UDP 会话总数'), num: true,  get: function(c) { return c.flowCount || 0; } },
	{ key: 'totalPkts',  width: '115px', title: _('报文数'),   hint: _('该终端所有活跃流的累计硬件转发数据包总数'), num: true,  get: function(c) { return c.totalPkts || 0; } },
	{ key: 'totalBytes', width: '96px',  title: _('数据量'),   hint: _('该终端所有活跃流的累计硬件转发网络流量'), num: true,  get: function(c) { return c.totalBytes || 0; } },
	{ key: 'proto',      width: '110px', title: _('协议'),     hint: _('该终端当前使用的传输层协议分布 (TCP/UDP)'), num: false, get: function(c) { return Object.keys(c.protos).sort().join(','); } }
];

var prevFlowsCache = {};
var prevFlowsTime = 0;
var nssGlobalRateBps = 0;
var routerCtxCache = { hints: null, router: undefined, ipToDevice: null, routerDev: null, v6Prefixes: null };
var stickyClientsCache = {};
var stickyClientOrder = [];
var CLIENT_IDLE_TTL_MS = 120000;

var DSCP_NAMES = {
	0: 'CS0', 1: 'LE', 8: 'CS1', 10: 'AF11', 12: 'AF12', 14: 'AF13',
	16: 'CS2', 18: 'AF21', 20: 'AF22', 22: 'AF23', 24: 'CS3', 26: 'AF31',
	28: 'AF32', 30: 'AF33', 32: 'CS4', 34: 'AF41', 36: 'AF42', 38: 'AF43',
	40: 'CS5', 44: 'VA', 46: 'EF', 48: 'CS6', 56: 'CS7'
};

/* DSCP 业务分级 → [badge cls, icon, 分类文案]；未命中走非标标记回落 */
var DSCP_CATS = {
	voip:  [ 'badge-danger',  '📞', _('VoIP 实时语音') ],
	video: [ 'badge-warning', '🎬', _('流媒体视频') ],
	af:    [ 'badge-info',    '💼', _('关键事务交互') ],
	ctrl:  [ 'badge-success', '🛡️', _('网络协议控制') ],
	scav:  [ 'badge-neutral', '🔽', _('低优清道夫') ]
};
var DSCP_CAT_OF = {
	44: 'voip', 46: 'voip',
	26: 'video', 28: 'video', 30: 'video', 32: 'video', 34: 'video', 36: 'video', 38: 'video', 40: 'video',
	10: 'af', 12: 'af', 14: 'af', 16: 'af', 18: 'af', 20: 'af', 22: 'af', 24: 'af',
	48: 'ctrl', 56: 'ctrl',
	1: 'scav', 8: 'scav'
};

var fmtRate = util.fmtRate.bind(util);
var fmtPps = util.fmtPps.bind(util);

function getDscpMeta(mark) {
	if (!mark || mark === 0) {
		return { dscp: 0, name: 'CS0', label: '— #CS0', cls: 'badge-neutral', icon: '', category: _('尽力而为') };
	}
	var d = (mark & 0x80) ? (mark & 0x7f) : (mark <= 63 ? mark : 0);
	if (d === 0) {
		return { dscp: 0, name: 'CS0', label: '— #CS0', cls: 'badge-neutral', icon: '', category: _('尽力而为') };
	}
	var name = DSCP_NAMES[d] || ('0x' + d.toString(16).toUpperCase());
	var m = DSCP_CATS[DSCP_CAT_OF[d]] || [ 'badge-neutral', '🏷️', _('非标标记') ];
	return {
		dscp: d,
		name: name,
		label: '#' + name,
		cls: m[0],
		icon: m[1],
		category: m[2]
	};
}

var TCP_STATE_MAP = {
	'ESTABLISHED': { text: 'ESTAB', cls: 'badge-success', title: _('连接稳态: ESTABLISHED (硬件全速线速转发中)') },
	'SYN_SENT':    { text: 'SYN-S', cls: 'badge-warning', title: _('连接握手: SYN_SENT (客户端主动握手，等待 ACK)') },
	'SYN_RECV':    { text: 'SYN-R', cls: 'badge-warning', title: _('连接握手: SYN_RECV (服务端收到 SYN，已回应)') },
	'FIN_WAIT':    { text: 'FIN-W', cls: 'badge-neutral', title: _('连接释放: FIN_WAIT (等待对端释放确认)') },
	'TIME_WAIT':   { text: 'TIM-W', cls: 'badge-neutral', title: _('等待超时: TIME_WAIT (已关闭，防旧分节干扰)') },
	'CLOSE':       { text: 'CLOSE', cls: 'badge-neutral', title: _('连接已关: CLOSE (已断开，套接字已销毁)') },
	'CLOSE_WAIT':  { text: 'CLS-W', cls: 'badge-neutral', title: _('等待关闭: CLOSE_WAIT (等待本地应用关闭套接字)') },
	'LAST_ACK':    { text: 'L-ACK', cls: 'badge-neutral', title: _('最后确认: LAST_ACK (等待最后的断开确认)') }
};

var FLOW_COLS = [
	{ key: 'proto', width: '98px',  title: _('协议'),     hint: _('传输层网络协议类型 (TCP/UDP/ICMP)'), num: false, get: function(f) { return (f.proto || 'TCP').toUpperCase(); } },
	{ key: 'src',   width: '185px', title: _('源地址'),   hint: _('会话发起端 IP 地址与端口号'), num: false, get: function(f) { return (f.src || ''); } },
	{ key: 'dst',   width: '185px', title: _('目的地址'), hint: _('会话对端/目标服务 IP 地址与端口号'), num: false, get: function(f) { return (f.dst || ''); } },
	{ key: 'dscp',  width: '58px',  title: 'DSCP',        hint: _('IETF DiffServ 业务分级标牌与服务质量标识'), num: false, get: function(f) { return (f.dscpMeta ? f.dscpMeta.name : ''); } },
	{ key: 'rate',  width: '132px', title: _('实时速率'), hint: _('客户端 V8 两帧差分计算的实时双向吞吐速率'), num: true,  get: function(f) { return f.bps || 0; } },
	{ key: 'pkts',  width: '86px',  title: _('报文数'),   hint: _('该连接双向累计传输的数据包总数 (包含 NSS 硬件计数)'), num: true,  get: function(f) { return parseInt(f.pkts) || 0; } },
	{ key: 'bytes', width: '74px',  title: _('数据量'),   hint: _('该连接双向累计传输的数据字节总数 (包含 NSS 硬件计数)'), num: true,  get: function(f) { return parseInt(f.bytes) || 0; } }
];

function getClientSortComparator() {
	var curCol = CLIENT_COLS.find(function(c) { return c.key === clientSortKey; }) || CLIENT_COLS[0];
	return function(a, b) {
		var va = curCol.get ? curCol.get(a) : a[curCol.key];
		var vb = curCol.get ? curCol.get(b) : b[curCol.key];
		if (curCol.num) return ((va || 0) - (vb || 0)) * clientSortDir;
		return String(va || '').localeCompare(String(vb || '')) * clientSortDir;
	};
}

function orderClientsList(list) {
	if (!list || !list.length) return [];
	var byKey = {};
	list.forEach(function(c) { byKey[c.key] = c; });

	if (!stickyClientOrder.length) {
		var sorted = list.slice().sort(getClientSortComparator());
		stickyClientOrder = sorted.map(function(c) { return c.key; });
		return sorted;
	}

	var ordered = [];
	var seen = {};
	var nextOrder = [];
	stickyClientOrder.forEach(function(k) {
		if (byKey[k]) {
			ordered.push(byKey[k]);
			seen[k] = true;
			nextOrder.push(k);
		}
	});

	var added = list.filter(function(c) { return !seen[c.key]; });
	if (added.length) {
		added.sort(getClientSortComparator());
		added.forEach(function(c) {
			ordered.push(c);
			nextOrder.push(c.key);
		});
	}
	stickyClientOrder = nextOrder;
	return ordered;
}

function isLanHintCandidate(ip, v6Prefixes) {
	if (!ip) return false;
	if (isPrivateIp(ip)) return true;
	if (ip.indexOf(':') !== -1 && v6Prefixes && v6Prefixes.length) {
		var p64 = normIp(ip).split(':').slice(0, 4).join(':');
		return v6Prefixes.indexOf(p64) !== -1;
	}
	return false;
}

// 幂等流表处理：同一份 RPC 响应对象仅计算一次速率差分并缓存于 d._processed，彻底根除切 Tab/排序/展开时速率归零 Bug
function processFlowsData(d, hostHints) {
	d = d || {};
	if (d._processed) {
		return d._processed;
	}

	var hostnames = d.hostnames || {};
	var isInstalled = (d.installed !== 0);
	var clientMap = {};
	var totalPkts = 0;
	var totalBytes = 0;

	// 路由器与设备映射只依赖 hostHints（与可选的 d.router），按引用缓存，
	// 避免每个轮询周期重建约 80 行的对象图与排序
	var ipToDevice, routerDev, v6Prefixes;
	if (hostHints !== routerCtxCache.hints || d.router !== routerCtxCache.router || !routerCtxCache.ipToDevice) {
		routerCtxCache.hints = hostHints;
		routerCtxCache.router = d.router;

		ipToDevice = {};
		Object.keys(hostHints || {}).forEach(function(mac) {
			var devEntry = hostHints[mac];
			var dev = {
				mac: mac,
				name: (devEntry.name || '').replace(/\.lan$/i, ''),
				ipv4: devEntry.ipaddrs ? [].concat(devEntry.ipaddrs) : [],
				ipv6: devEntry.ip6addrs ? [].concat(devEntry.ip6addrs) : []
			};
			(devEntry.ipaddrs || []).forEach(function(ip) { ipToDevice[ip] = dev; });
			(devEntry.ip6addrs || []).forEach(function(ip) { ipToDevice[normIp(ip)] = dev; });
		});

		var routerInfo = d.router || (staticProfile && staticProfile.router) || getSessionData('nss_router_device') || {};
		var routerHostname = (routerInfo.hostname || window.location.hostname || 'OpenWrt').replace(/\.lan$/i, '');
		var routerIps = Array.isArray(routerInfo.ips) ? routerInfo.ips.slice() : [];
		if (d.router && Array.isArray(d.router.ips)) {
			d.router.ips.forEach(function(rip) {
				if (routerIps.indexOf(rip) === -1) routerIps.push(rip);
			});
		}
		['127.0.0.1', '::1', 'localhost'].forEach(function(lip) {
			if (routerIps.indexOf(lip) === -1) routerIps.push(lip);
		});

		routerDev = null;
		for (var ri = 0; ri < routerIps.length; ri++) {
			var rip = routerIps[ri];
			if (ipToDevice[rip] || ipToDevice[normIp(rip)]) {
				routerDev = ipToDevice[rip] || ipToDevice[normIp(rip)];
				break;
			}
		}
		if (!routerDev) {
			Object.keys(ipToDevice).forEach(function(k) {
				var candidate = ipToDevice[k];
				if (candidate && candidate.name && candidate.name.toLowerCase() === routerHostname.toLowerCase()) {
					routerDev = candidate;
				}
			});
		}

		if (routerDev) {
			routerDev.isRouter = true;
			routerDev.name = routerHostname + ' (' + _('路由器本机') + ')';
			if (!routerDev.ipv4) routerDev.ipv4 = [];
			if (!routerDev.ipv6) routerDev.ipv6 = [];
		} else {
			routerDev = {
				mac: '',
				name: routerHostname + ' (' + _('路由器本机') + ')',
				ipv4: [],
				ipv6: [],
				isRouter: true
			};
		}

		routerIps.forEach(function(rip) {
			if (!rip || rip === 'localhost') return;
			if (rip.indexOf(':') !== -1) {
				var nrip = normIp(rip);
				if (routerDev.ipv6.indexOf(rip) === -1 && routerDev.ipv6.indexOf(nrip) === -1) {
					routerDev.ipv6.push(rip);
				}
				ipToDevice[nrip] = routerDev;
				ipToDevice[rip] = routerDev;
			} else {
				if (routerDev.ipv4.indexOf(rip) === -1) {
					routerDev.ipv4.push(rip);
				}
				ipToDevice[rip] = routerDev;
			}
		});

		routerDev.ipv4.sort(function(a, b) {
			function score(ip) {
				if (ip.indexOf('192.168.') === 0) return 1;
				if (ip.indexOf('10.') === 0 && ip.indexOf('100.') !== 0) return 2;
				if (ip.indexOf('172.') === 0) return 3;
				if (ip.indexOf('100.') === 0) return 4;
				if (ip === '127.0.0.1') return 5;
				return 6;
			}
			return score(a) - score(b);
		});

		v6Prefixes = [];
		Object.keys(ipToDevice).forEach(function(ipk) {
			if (ipk.indexOf(':') !== -1 && ipk.indexOf('fe80:') !== 0 && ipk !== '::1') {
				var p64 = normIp(ipk).split(':').slice(0, 4).join(':');
				if (v6Prefixes.indexOf(p64) === -1) v6Prefixes.push(p64);
			}
		});

		routerCtxCache.ipToDevice = ipToDevice;
		routerCtxCache.routerDev = routerDev;
		routerCtxCache.v6Prefixes = v6Prefixes;
	} else {
		ipToDevice = routerCtxCache.ipToDevice;
		routerDev = routerCtxCache.routerDev;
		v6Prefixes = routerCtxCache.v6Prefixes || [];
	}

	var FLOW_STATE_EXPAND = {
		E: 'ESTABLISHED', TW: 'TIME_WAIT', SS: 'SYN_SENT',
		SR: 'SYN_RECV', FW: 'FIN_WAIT', CW: 'CLOSE_WAIT',
		LA: 'LAST_ACK', CL: 'CLOSE'
	};
	var normalizedFlows = [];
	var tupleList = Array.isArray(d.data) ? d.data : [];
	for (var ti = 0; ti < tupleList.length; ti++) {
		var rawRow = tupleList[ti];
		var t = (typeof rawRow === 'string') ? rawRow.split('|') : rawRow;
		var fam = (Number(t[0]) === 6) ? 'ipv6' : 'ipv4';
		var pStr = String(t[1] || 'TCP').toUpperCase();
		var rSrc = String(t[2] || '');
		var sp = Number(t[3]) || '';
		var rDst = String(t[4] || '');
		var dp = Number(t[5]) || '';
		var pkts = Number(t[6]) || 0;
		var bytes = Number(t[7]) || 0;
		var mark = Number(t[8]) || 0;
		var rawSt = String(t[9] || '');
		var stateStr = FLOW_STATE_EXPAND[rawSt] || rawSt;

		normalizedFlows.push({
			key: pStr + '_' + rSrc + ':' + sp + '_' + rDst + ':' + dp,
			proto: pStr,
			family: fam,
			srcRaw: rSrc,
			sport: sp,
			src: formatEndpoint(rSrc, sp),
			dstRaw: rDst,
			dport: dp,
			dst: formatEndpoint(rDst, dp),
			pkts: pkts,
			bytes: bytes,
			mark: mark,
			state: stateStr
		});
	}

	var now = Date.now();
	var dt = (prevFlowsTime > 0) ? (now - prevFlowsTime) / 1000 : 0;
	var nextCache = {};

	normalizedFlows.forEach(function(f) {
		f.dscpMeta = getDscpMeta(f.mark);
		var pf = prevFlowsCache[f.key];
		/* null = 本帧无有效基线（首帧 / 计数器回绕），渲染为 —；
		   0 = 已采样且确实无流量。区分"未知"与"为零"两种语义 */
		f.bps = null;
		f.pps = null;
		if (pf && dt > 0.2) {
			if (f.bytes >= pf.bytes && f.pkts >= pf.pkts) {
				f.bps = Math.max(0, (f.bytes - pf.bytes) * 8 / dt);
				f.pps = Math.max(0, (f.pkts - pf.pkts) / dt);
			} else {
				/* nlbwmon 30s 计数器归零或条目重建：本帧计数即自归零起产生的增量，保持有效采样速率 */
				f.bps = Math.max(0, f.bytes * 8 / dt);
				f.pps = Math.max(0, f.pkts / dt);
			}
		}
		nextCache[f.key] = { bytes: f.bytes, pkts: f.pkts };
	});
	/* dt <= 0.2（连续快速拉取）时不推进基线：该窗口流量并入下一帧差分，避免整帧归零 */
	if (dt > 0.2 || !prevFlowsTime) {
		prevFlowsCache = nextCache;
		prevFlowsTime = now;
	}

	var unknownPrivateIpFound = false;
	var calcGlobalRate = 0;
	var calcGlobalPps = 0;
	var tcpCount = 0;
	var udpCount = 0;
	var v4Count = 0;
	var v6Count = 0;

	normalizedFlows.forEach(function(f) {
		totalPkts += f.pkts;
		totalBytes += f.bytes;
		calcGlobalRate += (f.bps || 0);
		calcGlobalPps += (f.pps || 0);

		var p = (f.proto || '').toUpperCase();
		if (p === 'TCP') tcpCount++;
		else if (p === 'UDP') udpCount++;

		if (f.family === 'ipv6' || (f.srcRaw && f.srcRaw.indexOf(':') !== -1)) v6Count++;
		else v4Count++;

		var rawSrc = f.srcRaw;
		var rawDst = f.dstRaw;
		var srcDev = ipToDevice[rawSrc] || ipToDevice[normIp(rawSrc)];
		var dstDev = ipToDevice[rawDst] || ipToDevice[normIp(rawDst)];

		/* 双向归属：优先识别非路由器 LAN 终端（兼容远程入站或 ZeroTier/IPv6 目的侧为内网终端的流） */
		var dev = null;
		var attrIp = rawSrc;
		if (srcDev && !srcDev.isRouter) {
			dev = srcDev;
			attrIp = rawSrc;
		} else if (dstDev && !dstDev.isRouter) {
			dev = dstDev;
			attrIp = rawDst;
		} else if (srcDev) {
			dev = srcDev;
			attrIp = rawSrc;
		} else if (dstDev) {
			dev = dstDev;
			attrIp = rawDst;
		} else if (!isLanHintCandidate(rawSrc, v6Prefixes) && isLanHintCandidate(rawDst, v6Prefixes)) {
			attrIp = rawDst;
		}

		if ((!srcDev && isLanHintCandidate(rawSrc, v6Prefixes)) || (!dstDev && isLanHintCandidate(rawDst, v6Prefixes))) {
			unknownPrivateIpFound = true;
		}

		var clientKey = dev ? (dev.isRouter ? 'ROUTER_LOCAL' : (dev.mac || dev.name || attrIp)) : attrIp;
		var primaryIp = dev ? (dev.ipv4[0] || compressIPv6(dev.ipv6[0]) || attrIp) : compressIPv6(attrIp);
		var clientName = dev ? (dev.name || hostnames[attrIp] || hostnames[primaryIp] || primaryIp || dev.mac) : (hostnames[attrIp] || primaryIp);

		if (!clientMap[clientKey]) {
			clientMap[clientKey] = {
				key: clientKey,
				mac: dev ? dev.mac : '',
				hostName: clientName,
				ip: primaryIp,
				isDevice: !!dev,
				isRouter: dev ? !!dev.isRouter : false,
				v6Count: dev ? dev.ipv6.length : 0,
				ipv4List: dev ? dev.ipv4 : (attrIp.indexOf('.') !== -1 ? [attrIp] : []),
				ipv6List: dev ? dev.ipv6 : (attrIp.indexOf(':') !== -1 ? [attrIp] : []),
				totalPkts: 0,
				totalBytes: 0,
				totalBps: 0,
				flowCount: 0,
				sampled: false,
				protos: {}
			};
		}
		clientMap[clientKey].totalPkts += f.pkts;
		clientMap[clientKey].totalBytes += f.bytes;
		clientMap[clientKey].totalBps += (f.bps || 0);
		clientMap[clientKey].flowCount++;
		clientMap[clientKey].sampled = clientMap[clientKey].sampled || (f.bps !== null);
		clientMap[clientKey].protos[f.proto] = true;
	});
	nssGlobalRateBps = calcGlobalRate;

	/* 稳态增量行缓存：合并本轮活跃终端；当已有终端本轮无活跃流时保留行位并对其数据列置零；
	   若此前未知的原始 IP 新近匹配到 hostHints 设备则迁移合并。 */
	Object.keys(clientMap).forEach(function(k) {
		var entry = clientMap[k];
		entry.lastActiveTime = now;
		stickyClientsCache[k] = entry;
	});

	var activeClientCount = Object.keys(clientMap).length;
	Object.keys(stickyClientsCache).forEach(function(k) {
		if (clientMap[k]) return;
		var cached = stickyClientsCache[k];
		if (!cached) {
			delete stickyClientsCache[k];
			return;
		}
		var boundDev = cached.ip ? (ipToDevice[cached.ip] || ipToDevice[normIp(cached.ip)]) : null;
		if (boundDev) {
			var mergedKey = boundDev.isRouter ? 'ROUTER_LOCAL' : (boundDev.mac || boundDev.name);
			if (mergedKey && mergedKey !== k && stickyClientsCache[mergedKey]) {
				delete stickyClientsCache[k];
				return;
			}
		}
		if (!cached.isDevice && (now - (cached.lastActiveTime || 0) > CLIENT_IDLE_TTL_MS)) {
			delete stickyClientsCache[k];
			return;
		}
		/* 更新已认知设备的地址池/名称，并将瞬时速率/并发/报文/字节与协议重置为零/空闲 */
		var latestDev = cached.isRouter ? routerDev : ((cached.ip && (ipToDevice[cached.ip] || ipToDevice[normIp(cached.ip)])) || null);
		var nextIp = latestDev ? (latestDev.ipv4[0] || compressIPv6(latestDev.ipv6[0]) || cached.ip) : cached.ip;
		var nextName = (latestDev && latestDev.name) ? latestDev.name : (cached.hostName || nextIp || (latestDev ? latestDev.mac : cached.mac));
		stickyClientsCache[k] = {
			key: cached.key,
			mac: latestDev ? latestDev.mac : cached.mac,
			hostName: nextName,
			ip: nextIp,
			isDevice: cached.isDevice || !!latestDev,
			isRouter: latestDev ? !!latestDev.isRouter : cached.isRouter,
			v6Count: latestDev ? latestDev.ipv6.length : cached.v6Count,
			ipv4List: latestDev ? latestDev.ipv4 : cached.ipv4List,
			ipv6List: latestDev ? latestDev.ipv6 : cached.ipv6List,
			totalPkts: 0,
			totalBytes: 0,
			totalBps: 0,
			flowCount: 0,
			sampled: true,
			protos: {},
			lastActiveTime: cached.lastActiveTime || 0
		};
	});

	var clientsList = Object.keys(stickyClientsCache).map(function(k) { return stickyClientsCache[k]; });

	if (unknownPrivateIpFound && !isResolvingHints) {
		if (now - lastHintProbeTime > 15000) {
			lastHintProbeTime = now;
			isResolvingHints = true;
			callHostHints().then(function(newHints) {
				if (newHints) {
					setSessionData('nss_host_hints', newHints);
				}
			}).finally(function() {
				isResolvingHints = false;
			});
		}
	}

	d._processed = {
		isInstalled: isInstalled,
		rawFlows: normalizedFlows,
		totalPkts: totalPkts,
		totalBytes: totalBytes,
		clientsList: clientsList,
		activeClientCount: activeClientCount,
		normalizedFlows: normalizedFlows,
		hostnames: hostnames,
		ipToDevice: ipToDevice,
		globalRateBps: calcGlobalRate,
		globalPps: calcGlobalPps,
		tcpCount: tcpCount,
		udpCount: udpCount,
		v4Count: v4Count,
		v6Count: v6Count
	};
	return d._processed;
}

function renderClientRateContent(c) {
	if (c.totalBps > 0) {
		return E('strong', { 'style': (c.totalBps > 1e6) ? 'color:var(--primary-color-high);' : '' }, [ fmtRate(c.totalBps) ]);
	}
	/* 已采样且确实无流量 → 0 bps；尚未建立基线 → —（与明细页口径一致） */
	return E('span', { 'style': 'color:var(--text-color-medium);' }, [ c.sampled ? '0 bps' : '—' ]);
}

function clientProtoBadges(protos) {
	var keys = Object.keys(protos || {}).sort();
	if (!keys.length) {
		return [ badge('badge-neutral', _('空闲')) ];
	}
	return keys.map(function(pr) {
		var protoCls = (pr === 'TCP') ? 'badge-info' : (pr === 'UDP') ? 'badge-warning' : 'badge-neutral';
		return badge(protoCls, pr);
	});
}

function renderClientRow(c) {
	var isExpanded = !!expandedClientsMap[c.key];
	var isIdle = (c.flowCount === 0);
	var protoBadges = clientProtoBadges(c.protos);

	var row = E('tr', {
		'class': 'tr client-main-row' + (isExpanded ? ' expanded' : '') + (isIdle ? ' client-idle-row' : ''),
		'data-key': c.key,
		'data-client-sig': (c.hostName || '') + '|' + (c.ip || '') + '|' + (c.v6Count || 0),
		'title': isExpanded ? _('点击收起此终端详情') : _('点击展开此终端详情与地址池'),
		'click': function(ev) {
			if (ev.target.closest('button, a, input')) return;
			toggleClientExpand(this, this._clientObj || c, c.key, 6);
		}
	}, [
		E('td', { 'class': 'td', 'data-col': 'client' }, [ renderClientCell(c, c.key) ]),
		E('td', { 'class': 'td nss-num-cell', 'data-col': 'rate' }, [ renderClientRateContent(c) ]),
		E('td', { 'class': 'td nss-num-cell', 'data-col': 'conns' }, [ c.flowCount + ' ' + _('条连接') ]),
		E('td', { 'class': 'td nss-num-cell', 'data-col': 'pkts', 'title': c.totalPkts.toLocaleString() + ' pkts' }, [ chips.fmtCompactCount(c.totalPkts) ]),
		E('td', { 'class': 'td nss-num-cell', 'data-col': 'bytes' }, [ String.format('%1024.1mB', c.totalBytes) ]),
		E('td', { 'class': 'td', 'data-col': 'protos' }, [
			E('div', { 'style': 'display:inline-flex; gap:4px; flex-wrap:wrap;' }, protoBadges)
		])
	]);
	row._clientObj = c;
	return row;
}

function renderFlowProtoContent(f) {
	var protoName = (f.proto || 'TCP').toUpperCase();
	var protoCls = (protoName === 'TCP') ? 'badge-info' : (protoName === 'UDP') ? 'badge-warning' : 'badge-neutral';
	var protoBadge = E('span', {
		'class': 'badge ' + protoCls + ' tcp-proto-badge',
		'title': _('传输层协议: %s').format(protoName)
	}, [ protoName ]);

	var stateMeta = (protoName === 'TCP' && f.state && f.state !== '—')
		? (TCP_STATE_MAP[f.state] || { text: f.state.slice(0, 5), cls: 'badge-neutral', title: _('连接状态: ') + f.state })
		: null;
	var stateBadge = stateMeta ? E('span', {
		'class': 'badge ' + stateMeta.cls + ' tcp-badge-5char',
		'title': stateMeta.title
	}, [ stateMeta.text ]) : '';

	return E('div', { 'style': 'display:inline-flex; align-items:center; gap:3px;' }, [ protoBadge, stateBadge ].filter(Boolean));
}

function renderFlowRateContent(f) {
	if (f.bps == null) {
		return [ E('span', { 'style': 'color:var(--text-color-medium);', 'title': _('首帧或基线重建，等待下一轮采样') }, [ '—' ]) ];
	}
	var rateText = fmtRate(f.bps || 0);
	var ppsText = fmtPps(f.pps);
	return [
		E('strong', { 'style': (f.bps > 1e6) ? 'color:var(--primary-color-high);' : '' }, [ rateText ]),
		ppsText ? E('span', { 'style': 'font-size:10px; color:var(--text-color-medium); margin-left:4px;' }, [ '(' + ppsText + ')' ]) : ''
	];
}

function renderFlowRow(f, hostnames, ipToDevice) {
	var dev = ipToDevice[f.srcRaw] || ipToDevice[normIp(f.srcRaw)];
	var srcFullName = dev ? (dev.name || dev.mac) : hostnames[f.srcRaw];
	var srcShortName = srcFullName ? srcFullName.replace(/\s*\([^)]*\)$/, '') : '';
	var dstDev = ipToDevice[f.dstRaw] || ipToDevice[normIp(f.dstRaw)];
	var dstFullName = dstDev ? (dstDev.name || dstDev.mac) : hostnames[f.dstRaw];
	var dstShortName = dstFullName ? dstFullName.replace(/\s*\([^)]*\)$/, '') : '';

	var dmeta = f.dscpMeta || getDscpMeta(f.mark);
	var dscpLabel = (dmeta.icon ? (dmeta.icon + ' ') : '') + dmeta.label;
	var dscpEl = E('span', {
		'class': 'badge ' + dmeta.cls,
		'style': 'white-space:nowrap; display:inline-flex; align-items:center; font-size:10px; padding:1px 6px;',
		'title': (dmeta.category ? (dmeta.category + ' • ') : '') + 'mark: ' + (f.mark || 0) + ' (DSCP ' + dmeta.dscp + ')'
	}, [ dscpLabel ]);

	return E('tr', { 'class': 'tr', 'data-key': f.key }, [
		E('td', { 'class': 'td', 'data-col': 'proto', 'style': 'padding-left:4px !important; padding-right:4px !important;' }, [ renderFlowProtoContent(f) ]),
		E('td', {
			'class': 'td',
			'title': (srcFullName ? (srcFullName + ' • ') : '') + (f.src || '-')
		}, [
			srcShortName ? E('strong', { 'style': 'margin-right:5px;' }, [ srcShortName ]) : '',
			E('code', { 'style': 'font-size:11px;' }, [ f.src || '-' ])
		]),
		E('td', {
			'class': 'td',
			'title': (dstFullName ? (dstFullName + ' • ') : '') + (f.dst || '-')
		}, [
			dstShortName ? E('strong', { 'style': 'margin-right:5px;' }, [ dstShortName ]) : '',
			E('code', { 'style': 'font-size:11px;' }, [ f.dst || '-' ])
		]),
		E('td', { 'class': 'td', 'data-col': 'dscp' }, [ dscpEl ]),
		E('td', { 'class': 'td nss-num-cell', 'data-col': 'rate' }, renderFlowRateContent(f)),
		E('td', { 'class': 'td nss-num-cell', 'data-col': 'pkts', 'title': (f.pkts || 0).toLocaleString() + ' pkts' }, [ chips.fmtCompactCount(f.pkts || 0) ]),
		E('td', { 'class': 'td nss-num-cell', 'data-col': 'bytes' }, [ String.format('%1024.1mB', f.bytes || 0) ])
	]);
}

function renderTruncationBanner(isTruncated, showAll, totalCount, onToggle) {
	if (isTruncated) {
		return E('div', { 'class': 'alert-message', 'style': 'margin-top:10px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px;' }, [
			E('span', { 'style': 'font-size:12px; color:var(--text-color-medium);' }, [
				_('已根据当前排序展示前 %d 条最活跃流（全网共 %d 条并发流），已降低宿主机渲染负载。').format(MAX_FLOWS_RENDER, totalCount)
			]),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': function(ev) {
					ev.preventDefault();
					showAllFlows = true;
					if (onToggle) onToggle();
				}
			}, [ _('展开全部 %d 条流').format(totalCount) ])
		]);
	} else if (showAll && totalCount > MAX_FLOWS_RENDER) {
		return E('div', { 'class': 'alert-message', 'style': 'margin-top:10px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px;' }, [
			E('span', { 'style': 'font-size:12px; color:var(--text-color-medium);' }, [
				_('当前已展开全部 %d 条硬件流。').format(totalCount)
			]),
			E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'click': function(ev) {
					ev.preventDefault();
					showAllFlows = false;
					if (onToggle) onToggle();
				}
			}, [ _('收起为前 100 条 (推荐)') ])
		]);
	}
	return E('div');
}

function patchClientRow(row, c) {
	var isExp = !!expandedClientsMap[c.key];
	var isIdle = (c.flowCount === 0);
	row._clientObj = c;

	row.classList.toggle('expanded', isExp);
	row.classList.toggle('client-idle-row', isIdle);
	row.title = isExp ? _('点击收起此终端详情') : _('点击展开此终端详情与地址池');

	var sig = (c.hostName || '') + '|' + (c.ip || '') + '|' + (c.v6Count || 0);
	if (row.getAttribute('data-client-sig') !== sig) {
		row.setAttribute('data-client-sig', sig);
		var clientTd = row.querySelector('[data-col="client"]');
		if (clientTd) dom.content(clientTd, [ renderClientCell(c, c.key) ]);
	}

	var connsTd = row.querySelector('[data-col="conns"]');
	if (connsTd) connsTd.textContent = c.flowCount + ' ' + _('条连接');

	var pktsTd = row.querySelector('[data-col="pkts"]');
	if (pktsTd) {
		pktsTd.textContent = chips.fmtCompactCount(c.totalPkts);
		pktsTd.title = c.totalPkts.toLocaleString() + ' pkts';
	}

	var bytesTd = row.querySelector('[data-col="bytes"]');
	if (bytesTd) bytesTd.textContent = String.format('%1024.1mB', c.totalBytes);

	var rateTd = row.querySelector('[data-col="rate"]');
	if (rateTd) dom.content(rateTd, [ renderClientRateContent(c) ]);

	var protoDiv = row.querySelector('[data-col="protos"] > div');
	if (protoDiv) {
		dom.content(protoDiv, clientProtoBadges(c.protos));
	}

	var triggerBox = row.querySelector('.client-trigger-box');
	if (triggerBox) {
		triggerBox.classList.toggle('no-hover', isExp);
		var expandBadge = triggerBox.querySelector('.client-expand-badge');
		if (expandBadge) {
			expandBadge.className = 'badge ' + (isExp ? 'badge-info' : 'badge-neutral') + ' client-expand-badge';
			var arrowSpan = expandBadge.querySelector('span');
			if (arrowSpan) arrowSpan.textContent = isExp ? '▾' : '▸';
		}
	}
}

function patchFlowRow(row, f) {
	var protoTd = row.querySelector('[data-col="proto"]');
	if (protoTd) dom.content(protoTd, [ renderFlowProtoContent(f) ]);

	var pktsTd = row.querySelector('[data-col="pkts"]');
	if (pktsTd) {
		pktsTd.textContent = chips.fmtCompactCount(f.pkts || 0);
		pktsTd.title = (f.pkts || 0).toLocaleString() + ' pkts';
	}

	var bytesTd = row.querySelector('[data-col="bytes"]');
	if (bytesTd) bytesTd.textContent = String.format('%1024.1mB', f.bytes || 0);

	var flowRateTd = row.querySelector('[data-col="rate"]');
	if (flowRateTd) dom.content(flowRateTd, renderFlowRateContent(f));
}

/* 流表汇总条：初始渲染与增量更新共用同一数据源，杜绝两处文案漂移。
   每项 [id, 文案, 值单元格附加样式] */
var FLOWS_SUMMARY_LABELS = [
	_('并发'), _('吞吐'), _('协议'),
	_('双栈'), _('终端'), _('转发')
];

var FLOWS_SUMMARY_TITLES = [
	_('硬件加速并发连接总数'),
	_('实时硬件线速吞吐与包速率'),
	_('传输层 TCP / UDP 流分布'),
	_('IPv4 / IPv6 双栈连接分布'),
	_('当前活跃在线终端 / 列表总设备'),
	_('当前在表流的累计硬件转发包数与字节量')
];

function flowsSummaryPairs(processed) {
	var totalDevs = processed.clientsList.length;
	var activeDevs = (processed.activeClientCount != null) ? processed.activeClientCount : totalDevs;
	var clientSummary = (totalDevs > activeDevs)
		? (activeDevs + '/' + totalDevs + _('台'))
		: (activeDevs + _('台'));
	return [
		[ 'flows-total-conns', processed.rawFlows.length + _('条'), 'font-weight:700; color:var(--primary-color-high);' ],
		[ 'flows-global-rate', fmtRate(processed.globalRateBps) + (processed.globalPps > 0 ? (' (' + fmtPps(processed.globalPps) + ')') : ''), 'font-weight:700;' ],
		[ 'flows-proto-dist', 'TCP ' + processed.tcpCount + ' / UDP ' + processed.udpCount, 'font-weight:600;' ],
		[ 'flows-stack-dist', 'v4 ' + processed.v4Count + ' / v6 ' + processed.v6Count, 'font-weight:600;' ],
		[ 'flows-active-clients', clientSummary, 'font-weight:600;' ],
		[ 'flows-total-pkts-bytes', chips.fmtCompactCount(processed.totalPkts) + ' (' + String.format('%1024.1mB', processed.totalBytes) + ')', '' ]
	];
}

function renderFlowsSummaryTable(processed) {
	var items = flowsSummaryPairs(processed).map(function(pair, i) {
		return E('div', { 'class': 'nss-summary-card', 'title': FLOWS_SUMMARY_TITLES[i] }, [
			E('span', { 'class': 'nss-summary-label' }, [ FLOWS_SUMMARY_LABELS[i] ]),
			E('span', { 'class': 'nss-summary-val nss-num-cell', 'id': pair[0], 'style': pair[2] }, [ pair[1] ])
		]);
	});
	return E('div', { 'class': 'nss-flows-summary-grid' }, items);
}

function renderFlowsCard(d, onSubTabSwitch, hostHints, onRefreshToggle, onProbeTrigger) {
	var processed = processFlowsData(d, hostHints);
	var isInstalled = processed.isInstalled;
	var rawFlows = processed.rawFlows;
	var clientsList = processed.clientsList;
	var normalizedFlows = processed.normalizedFlows;
	var hostnames = processed.hostnames;
	var ipToDevice = processed.ipToDevice;

	var filteredFlows = getFilteredFlows(normalizedFlows, flowSubTab, hostnames);

	var clientTable = DataTable.create({
		wrapId: 'flows-scroll-wrap',
		tableClass: 'table nss-fixed-table',
		cols: CLIENT_COLS,
		sortKey: clientSortKey,
		sortDir: clientSortDir,
		autoSort: false,
		onSort: function(k, d) {
			clientSortKey = k; clientSortDir = d;
			stickyClientOrder = [];
			if (onSubTabSwitch) onSubTabSwitch();
		},
		onHoverChange: function(hovered) {
			isTableHovered = hovered;
			if (onRefreshToggle) onRefreshToggle();
		},
		emptyText: _('当前暂无活跃的客户端硬件加速流'),
		getKey: function(c) { return c.key; },
		renderRow: function(c) {
			return renderClientRow(c);
		},
		patchRow: function(row, c) {
			patchClientRow(row, c);
		},
		renderExpandRow: function(c) {
			if (!expandedClientsMap[c.key]) return null;
			return renderItemExpandPanel(c, function() {
				var rowEl = clientTable.tbody.querySelector('tr[data-key="' + c.key + '"]');
				if (rowEl) {
					toggleClientExpand(rowEl, c, c.key, 6);
				} else {
					expandedClientsMap[c.key] = false;
				}
			});
		}
	});

	var flowTable = DataTable.create({
		wrapId: 'flows-scroll-wrap',
		tableClass: 'table nss-fixed-table',
		cols: FLOW_COLS,
		sortKey: flowSortKey,
		sortDir: flowSortDir,
		filter: true,
		filterMap: flowColFilters,
		onSort: function(k, d) {
			flowSortKey = k; flowSortDir = d;
			if (onSubTabSwitch) onSubTabSwitch();
		},
		onFilterChange: function() {
			if (onSubTabSwitch) onSubTabSwitch();
		},
		onHoverChange: function(hovered) {
			isTableHovered = hovered;
			if (onRefreshToggle) onRefreshToggle();
		},
		emptyText: _('当前分类下暂无活跃硬件加速流'),
		getKey: function(f) { return f.key; },
		renderRow: function(f) {
			return renderFlowRow(f, hostnames, ipToDevice);
		},
		patchRow: function(row, f) {
			patchFlowRow(row, f);
		}
	});

	var subTabItems = [
		{ id: 'clients', label: _('客户端聚合') },
		{ id: 'all',     label: _('全量明细') },
		{ id: 'ipv4',    label: _('IPv4 流') },
		{ id: 'ipv6',    label: _('IPv6 流') }
	].map(function(tab) {
		var isActive = (flowSubTab === tab.id);
		return E('li', {
			'class': isActive ? 'cbi-tab' : 'cbi-tab-disabled',
			'data-tab': tab.id
		}, [
			E('a', {
				'href': '#',
				'click': function(ev) {
					ev.preventDefault();
					if (flowSubTab === tab.id) return;
					flowSubTab = tab.id;
					if (onSubTabSwitch) onSubTabSwitch();
				}
			}, [ tab.label ])
		]);
	});

	var subTabMenu = E('ul', {
		'class': 'cbi-tabmenu',
		'style': 'margin-bottom: 12px;'
	}, subTabItems);

	var tableBody;
	if (!isInstalled) {
		sessionStorage.setItem('nss_flows_installed', '0');
		tableBody = E('div', { 'class': 'alert-message notice', 'style': 'margin:14px; text-align:center; padding:18px;' }, [
			E('strong', { 'style': 'font-size:14px; display:block; margin-bottom:8px;' }, [ _('提示：当前固件未安装 nssqos 扩展组件，硬件流表不可用') ]),
			E('p', { 'style': 'margin-top:6px; color:var(--text-color-medium); font-size:12px; line-height:1.6;' }, [
				_('硬件流表连接明细依赖 nssqos-conns 工具。该工具为可选特性组件，不影响底层 NSS 硬件网络加速核心线速转发功能。若需使用此大盘，可在编译配置中添加 nssqos 包。')
			]),
			E('p', { 'style': 'margin-top:6px; font-size:11px; color:var(--text-color-low);' }, [
				_('未检测到组件，已暂停后台流表数据轮询以降低系统资源开销。')
			]),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'style': 'margin-top:12px;',
				'click': function(ev) {
					ev.preventDefault();
					sessionStorage.removeItem('nss_flows_installed');
					if (onProbeTrigger) onProbeTrigger();
				}
			}, [ _('重试检测组件') ])
		]);
	} else if (flowSubTab === 'clients') {
		clientTable.update(orderClientsList(clientsList));
		clientTable.tbody.setAttribute('id', 'flows-tbody');
		clientTable.tbody.setAttribute('data-subtab', 'clients');
		tableBody = clientTable.node;
	} else {
		var isTruncated = (!showAllFlows && filteredFlows.length > MAX_FLOWS_RENDER);
		var flowsToRender = isTruncated ? filteredFlows.slice(0, MAX_FLOWS_RENDER) : filteredFlows;
		flowTable.update(flowsToRender);
		flowTable.tbody.setAttribute('id', 'flows-tbody');
		flowTable.tbody.setAttribute('data-subtab', flowSubTab);
		tableBody = E('div', {}, [
			flowTable.node,
			E('div', { 'id': 'flows-truncation-bar' }, [
				renderTruncationBanner(isTruncated, showAllFlows, filteredFlows.length, onSubTabSwitch)
			])
		]);
	}

	var noticeBanner = E('div', { 'class': 'nss-notice-banner' }, [
		E('div', {}, [
			E('strong', {}, [ '💡 ' + _('实时调度说明：') ]),
			_('鼠标移入表格区域即冻结行序（数据仍实时原位更新，新行追加表尾），移出后恢复自动排序；可点击常驻栏切换轮询档位。')
		]),
		E('div', { 'style': 'font-weight:600; color:var(--text-color-high); white-space:nowrap;' }, [
			isInstalled ? (_('全网共 %d 条活跃加速流').format(rawFlows.length)) : ''
		])
	]);

	var mainSection = E('div', { 'class': 'cbi-section' });
	var dual = attachDualScroll(mainSection, 'flows-scroll-wrap');
	if (isInstalled) {
		mainSection.appendChild(E('div', { 'class': 'cbi-section-node', 'style': 'margin-bottom: 8px;' }, [
			renderFlowsSummaryTable(processed)
		]));
		mainSection.appendChild(subTabMenu);
		mainSection.appendChild(noticeBanner);
		mainSection.appendChild(dual.proxy);
	}
	mainSection.appendChild(E('div', { 'class': 'cbi-section-node' }, [ tableBody ]));
	mainSection._clientTable = clientTable;
	mainSection._flowTable = flowTable;

	return mainSection;
}

function updateFlowsTable(subCardContainer, flowsData, hostHintsData, onSubTabSwitch) {
	var tbody = subCardContainer.querySelector('#flows-tbody');
	if (!tbody) return;

	var processed = processFlowsData(flowsData, hostHintsData);
	if (!processed.isInstalled) return;

	flowsSummaryPairs(processed).forEach(function(pair) {
		var el = subCardContainer.querySelector('#' + pair[0]);
		if (el) el.textContent = pair[1];
	});

	var badgeEl = subCardContainer.querySelector('#flows-summary-badge');
	if (badgeEl) dom.content(badgeEl, [ badge('badge-info', processed.rawFlows.length + ' ' + _('活动流')) ]);

	var mainSection = subCardContainer.querySelector('.cbi-section') || subCardContainer;
	// 悬停冻结：行序不动、单元格原位更新、新行追加表尾、消失行暂缓删除
	var freeze = isTableHovered;
	if (flowSubTab === 'clients') {
		if (mainSection._clientTable) {
			mainSection._clientTable.update(orderClientsList(processed.clientsList), freeze);
		}
	} else {
		var filtered = getFilteredFlows(processed.normalizedFlows, flowSubTab, processed.hostnames);
		var isTruncated = (!showAllFlows && filtered.length > MAX_FLOWS_RENDER);
		var flowsToRender = isTruncated ? filtered.slice(0, MAX_FLOWS_RENDER) : filtered;

		if (mainSection._flowTable) {
			mainSection._flowTable.update(flowsToRender, freeze);
		}

		var truncEl = subCardContainer.querySelector('#flows-truncation-bar');
		if (truncEl) {
			dom.content(truncEl, [ renderTruncationBanner(isTruncated, showAllFlows, filtered.length, onSubTabSwitch) ]);
		}
	}
}

// ── 7. 子卡 E：流量档案与长期审计 (Traffic Audit) ──
var AUDIT_COLS = [
	{ key: 'client', width: '220px', title: _('终端设备'), hint: _('局域网在线设备，点击「▼ +N IPv6」可展开完整 IPv6 地址池'), num: false, get: function(c) { return (c.hostName || '') + ' ' + (c.mac || ''); } },
	{ key: 'rx',     width: '150px', title: _('下行流量'), hint: _('该终端累计接收的网络下行数据量 (包含 NSS 硬件加速流量)'), num: true,  get: function(c) { return c.rx || 0; } },
	{ key: 'tx',     width: '125px', title: _('上行流量'), hint: _('该终端累计发送的网络上行数据量 (包含 NSS 硬件加速流量)'), num: true,  get: function(c) { return c.tx || 0; } },
	{ key: 'total',  width: '125px', title: _('总流量'),   hint: _('该终端上行与下行双向累计网络吞吐总量'), num: true,  get: function(c) { return c.total || 0; } },
	{ key: 'conns',  width: '120px', title: _('历史会话'), hint: _('审计周期内该设备建立的 TCP/UDP 历史连接会话总数'), num: true,  get: function(c) { return c.conns || 0; } }
];

function renderAuditRankBars(topClients, grandTotal) {
	if (!topClients || !topClients.length) return E('div');

	var colors = [
		'var(--primary-color-high, #1976d2)',
		'var(--success-color-high, #00ac59)',
		'var(--warn-color-high, #efbd0b)',
		'#78909c', '#90a4ae'
	];

	return E('div', { 'class': 'nss-audit-rank-box' }, topClients.map(function(c, idx) {
		var ratio = grandTotal > 0 ? (c.total / grandTotal) : 0;
		var pctStr = (ratio * 100).toFixed(1) + '%';
		var bytesStr = String.format('%1024.1mB', c.total);
		var label = c.hostName || c.mac || '-';
		var rowTip = label + ' (' + (c.mac || '-') + ') · 下行: ' + String.format('%1024.1mB', c.rx || 0) + ' · 上行: ' + String.format('%1024.1mB', c.tx || 0) + ' · 累计: ' + bytesStr + ' (占比 ' + pctStr + ') · 会话: ' + (c.conns || 0).toLocaleString();

		return E('div', { 'class': 'nss-rank-row', 'title': rowTip }, [
			E('span', { 'class': 'nss-rank-name' }, [ label ]),
			E('div', { 'class': 'nss-bar nss-rank-bar' }, [
				E('div', {
					'class': 'nss-gpu-fill',
					'style': 'transform:scaleX(' + ratio.toFixed(3) + '); background:' + colors[idx] + ';'
				})
			]),
			E('span', { 'class': 'nss-rank-val' }, [ bytesStr + ' (' + pctStr + ')' ])
		]);
	}));
}

function parseAuditData(auditData, hostHintsData) {
	var raw = auditData.audit || {};
	var cols = raw.columns || [];
	var data = raw.data || [];

	var macIdx = cols.indexOf('mac');
	var connsIdx = cols.indexOf('conns');
	var rxBytesIdx = cols.indexOf('rx_bytes');
	var txBytesIdx = cols.indexOf('tx_bytes');

	var totalRx = 0, totalTx = 0, totalConns = 0;
	var clientAuditList = [];

	data.forEach(function(row) {
		var mac = (row[macIdx] || '').toLowerCase();
		if (!mac || mac === '00:00:00:00:00:00') return;

		var conns = parseInt(row[connsIdx]) || 0;
		var rx = parseInt(row[rxBytesIdx]) || 0;
		var tx = parseInt(row[txBytesIdx]) || 0;
		var total = rx + tx;

		totalRx += rx;
		totalTx += tx;
		totalConns += conns;

		var dev = (hostHintsData && (hostHintsData[mac] || hostHintsData[mac.toUpperCase()])) || null;
		var hostName = dev ? (dev.name || '').replace(/\.lan$/i, '') : '';
		if (!hostName && dev && dev.ipaddrs && dev.ipaddrs.length) hostName = dev.ipaddrs[0];
		if (!hostName) hostName = mac.toUpperCase();
		var primaryIp = dev ? ((dev.ipaddrs && dev.ipaddrs[0]) || '-') : '-';

		clientAuditList.push({
			key: mac,
			mac: mac.toUpperCase(),
			hostName: hostName,
			ip: primaryIp,
			v6Count: dev ? (dev.ip6addrs || []).length : 0,
			ipv4List: dev ? dev.ipaddrs : [],
			ipv6List: dev ? dev.ip6addrs : [],
			conns: conns,
			rx: rx,
			tx: tx,
			total: total
		});
	});

	var grandTotal = totalRx + totalTx;

	// Top 5 榜单必须取自排序后的列表（跟随表格当前排序），否则拿到的是 nlbwmon 输出顺序的前 5 条
	var chartCol = AUDIT_COLS.find(function(col) { return col.key === auditSortKey; }) || AUDIT_COLS[0];
	var sortedForChart = clientAuditList.slice().sort(function(a, b) {
		var va = chartCol.get ? chartCol.get(a) : a[chartCol.key];
		var vb = chartCol.get ? chartCol.get(b) : b[chartCol.key];
		if (chartCol.num) return ((va || 0) - (vb || 0)) * auditSortDir;
		return String(va || '').localeCompare(String(vb || '')) * auditSortDir;
	});

	return {
		clientAuditList: clientAuditList,
		totalRx: totalRx,
		totalTx: totalTx,
		totalConns: totalConns,
		grandTotal: grandTotal,
		topClients: sortedForChart.slice(0, 5)
	};
}

function renderAuditCard(auditData, hostHintsData, onRefreshToggle, onSortSwitch) {
	if (!auditData || auditData.installed === 0) {
		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'class': 'cbi-section-node' }, [
				E('div', { 'class': 'alert-message notice', 'style': 'margin:14px; text-align:center; padding:18px;' }, [
					E('strong', { 'style': 'font-size:14px; display:block; margin-bottom:8px;' }, [ _('提示：当前固件未安装或未运行 nlbwmon 流量审计组件') ]),
					E('p', { 'style': 'margin-top:6px; color:var(--text-color-medium); font-size:12px; line-height:1.6;' }, [
						_('流量档案依赖系统 nlbwmon 核心提供内存级 (-Z 零闪存磨损) 长期会话流量归档。若需启用此子卡，可在系统中配置启用 nlbwmon。')
					])
				])
			])
		]);
	}

	var parsed = parseAuditData(auditData, hostHintsData);
	var clientAuditList = parsed.clientAuditList;
	var grandTotal = parsed.grandTotal;
	var topClients = parsed.topClients;

	var auditTable = DataTable.create({
		wrapId: 'audit-scroll-wrap',
		tableClass: 'table nss-fixed-table',
		cols: AUDIT_COLS,
		sortKey: auditSortKey,
		sortDir: auditSortDir,
		onSort: function(k, d) {
			auditSortKey = k; auditSortDir = d;
			if (onSortSwitch) onSortSwitch();
		},
		onHoverChange: function(hovered) {
			isTableHovered = hovered;
			if (onRefreshToggle) onRefreshToggle();
		},
		emptyText: _('当前暂未采集到终端历史流量数据'),
		getKey: function(c) { return c.key; },
		renderRow: function(c) {
			var rxPct = grandTotal > 0 ? ((c.rx / grandTotal) * 100).toFixed(1) : '0.0';
			var isExpanded = !!expandedClientsMap['audit_' + c.mac];

			return E('tr', {
				'class': 'tr client-main-row' + (isExpanded ? ' expanded' : ''),
				'data-key': c.key,
				'title': isExpanded ? _('点击收起此终端详情') : _('点击展开此终端详情与地址池'),
				'click': function(ev) {
					if (ev.target.closest('button, a, input')) return;
					toggleClientExpand(this, c, 'audit_' + c.mac, 5);
				}
			}, [
				E('td', { 'class': 'td' }, [ renderClientCell(c, 'audit_' + c.mac) ]),
				E('td', { 'class': 'td nss-num-cell' }, [
					String.format('%1024.1mB', c.rx),
					E('span', { 'style': 'font-size:10px; color:var(--text-color-medium); margin-left:4px;' }, [ '(' + rxPct + '%)' ])
				]),
				E('td', { 'class': 'td nss-num-cell' }, [ String.format('%1024.1mB', c.tx) ]),
				E('td', { 'class': 'td nss-num-cell' }, [
					E('strong', { 'style': 'color:var(--primary-color-high);' }, [ String.format('%1024.1mB', c.total) ])
				]),
				E('td', { 'class': 'td nss-num-cell' }, [ c.conns.toLocaleString() ])
			]);
		},
		renderExpandRow: function(c) {
			if (!expandedClientsMap['audit_' + c.mac]) return null;
			return renderItemExpandPanel(c, function() {
				var rowEl = auditTable.tbody.querySelector('tr[data-key="' + c.key + '"]');
				if (rowEl) {
					toggleClientExpand(rowEl, c, 'audit_' + c.mac, 5);
				} else {
					expandedClientsMap['audit_' + c.mac] = false;
				}
			});
		}
	});

	auditTable.update(clientAuditList);

	var summarySec = E('div', { 'class': 'cbi-section' }, [
		E('div', { 'class': 'cbi-section-node' }, [
			E('table', { 'class': 'table', 'style': 'margin-bottom:0;' }, [
				E('tbody', {}, [
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'style': 'width:25%; font-weight:600;' }, [ _('审计周期总流量') ]),
						E('td', { 'id': 'audit-total-bytes', 'class': 'td left nss-num-cell', 'style': 'width:25%; font-weight:bold;' }, [ String.format('%1024.1mB', parsed.grandTotal) ]),
						E('td', { 'class': 'td left', 'style': 'width:25%; font-weight:600;' }, [ _('累计下行 / 累计上行') ]),
						E('td', { 'id': 'audit-rxtx-bytes', 'class': 'td left nss-num-cell', 'style': 'width:25%;' }, [
							String.format('%1024.1mB', parsed.totalRx) + ' / ' + String.format('%1024.1mB', parsed.totalTx)
						])
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'style': 'width:25%; font-weight:600;' }, [ _('追踪会话总数') ]),
						E('td', { 'id': 'audit-total-conns', 'class': 'td left nss-num-cell', 'style': 'width:25%;' }, [ parsed.totalConns.toLocaleString() + ' ' + _('条会话') ]),
						E('td', { 'class': 'td left', 'style': 'width:25%; font-weight:600;' }, [ _('统计引擎') ]),
						E('td', { 'class': 'td left nss-mono', 'style': 'width:25%; color:var(--text-color-medium);', 'title': _('nlbwmon 内存驻留数据库 (-Z)，无闪存擦写开销') }, [
							'nlbwmon -g mac (tmpfs)'
						])
					])
				])
			])
		])
	]);

	var chartSec = topClients.length ? E('div', { 'class': 'cbi-section' }, [
		E('div', { 'id': 'audit-rank-container', 'class': 'cbi-section-node', 'style': 'padding:12px 14px;' }, [
			renderAuditRankBars(topClients, parsed.grandTotal)
		])
	]) : E('div');

	var tableSec = E('div', { 'class': 'cbi-section', 'id': 'audit-table-sec' });
	var dualAudit = attachDualScroll(tableSec, 'audit-scroll-wrap');
	tableSec.appendChild(dualAudit.proxy);
	tableSec.appendChild(E('div', { 'class': 'cbi-section-node' }, [ auditTable.node ]));
	tableSec.appendChild(E('div', { 'class': 'cbi-map-descr', 'style': 'font-size:12px; color:var(--text-color-medium); margin-top:6px;' }, [
		_('说明: 流量档案数据直接映射自 nlbwmon 内存驻留数据库 (-Z)，无闪存擦写开销；点击设备单元格可展开对应终端的多网卡与地址池。')
	]));
	tableSec._auditTable = auditTable;

	return E('div', {}, [ summarySec, chartSec, tableSec ]);
}

/* 4s 轮询增量刷新流量档案：局部更新汇总文案与 Top5 榜单，DataTable 增量 patch
   复用已有 DOM 行并自动保持展开状态；未挂载实例时返回 false 走全量渲染兜底。 */
function updateAuditTable(subCardContainer, auditData, hostHintsData) {
	var tableSec = subCardContainer.querySelector('#audit-table-sec');
	if (!tableSec || !tableSec._auditTable) return false;

	var parsed = parseAuditData(auditData, hostHintsData);

	var totalEl = subCardContainer.querySelector('#audit-total-bytes');
	if (totalEl) totalEl.textContent = String.format('%1024.1mB', parsed.grandTotal);
	var rxTxEl = subCardContainer.querySelector('#audit-rxtx-bytes');
	if (rxTxEl) rxTxEl.textContent = String.format('%1024.1mB', parsed.totalRx) + ' / ' + String.format('%1024.1mB', parsed.totalTx);
	var connsEl = subCardContainer.querySelector('#audit-total-conns');
	if (connsEl) connsEl.textContent = parsed.totalConns.toLocaleString() + ' ' + _('条会话');

	var rankContainer = subCardContainer.querySelector('#audit-rank-container');
	if (rankContainer) {
		dom.content(rankContainer, [ renderAuditRankBars(parsed.topClients, parsed.grandTotal) ]);
	}

	/* 悬停冻结：行序不动、单元格原位更新、展开子行保持（与 flows 表一致） */
	tableSec._auditTable.update(parsed.clientAuditList, isTableHovered);
	return true;
}

// ── 7b. 子卡 F：硬件与系统中断分布 (IRQs) ──
function parseIrqsPayload(d) {
	var rawCols = (d && Array.isArray(d.cols)) ? d.cols : [];
	var rawData = (d && Array.isArray(d.data)) ? d.data : [];
	var ncpus = (d && d.cpus) ? parseInt(d.cpus, 10) : 4;
	if (!ncpus || ncpus < 1) ncpus = 4;

	var idx = {};
	rawCols.forEach(function(c, i) { idx[c] = i; });
	var iIrq = idx.irq != null ? idx.irq : 0;
	var iCat = idx.cat != null ? idx.cat : 1;
	var iName = idx.name != null ? idx.name : 2;
	var iCtrl = idx.ctrl != null ? idx.ctrl : 3;
	var iTotal = idx.total != null ? idx.total : 4;
	var iPerCpu = idx.per_cpu != null ? idx.per_cpu : 5;

	var now = Date.now();
	var dt = (prevIrqTs > 0 && now > prevIrqTs) ? ((now - prevIrqTs) / 1000.0) : 0;
	var nextTotals = {};
	var countsByCat = { all: 0, nss: 0, edma: 0, wifi: 0, sys: 0 };

	var rows = rawData.map(function(row) {
		var irq = String(row[iIrq] || '');
		var cat = String(row[iCat] || 'sys');
		var name = String(row[iName] || '');
		var ctrl = String(row[iCtrl] || '');
		var total = Number(row[iTotal] || 0);
		var perCpu = Array.isArray(row[iPerCpu]) ? row[iPerCpu] : [];

		var key = irq + ':' + name;
		var prev = prevIrqTotals[key];
		var rate = (dt > 0.2 && prev != null && total >= prev) ? Math.round((total - prev) / dt) : 0;
		nextTotals[key] = total;

		countsByCat.all++;
		if (countsByCat[cat] != null) countsByCat[cat]++;

		var rankMap = { nss: 1, edma: 2, wifi: 3, sys: 4 };
		var irqNum = /^\d+$/.test(irq) ? parseInt(irq, 10) : (100000 + irq.charCodeAt(0));

		return {
			key: key,
			irq: irq,
			irqNum: irqNum,
			cat: cat,
			rank: rankMap[cat] || 4,
			name: name,
			ctrl: ctrl,
			total: total,
			rate: rate,
			perCpu: perCpu
		};
	});

	prevIrqTotals = nextTotals;
	prevIrqTs = now;

	return { ncpus: ncpus, rows: rows, counts: countsByCat };
}

function renderIrqsCard(d, onRefreshToggle) {
	var parsed = parseIrqsPayload(d);
	var ncpus = parsed.ncpus;
	var tableMount = E('div', { 'id': 'irqs-table-mount' });

	var catDefs = [
		{ id: 'all',  label: _('全部') + ' (' + parsed.counts.all + ')' },
		{ id: 'nss',  label: _('NSS 核心') + ' (' + parsed.counts.nss + ')' },
		{ id: 'edma', label: 'EDMA/PPE (' + parsed.counts.edma + ')' },
		{ id: 'wifi', label: 'Wi-Fi/WCSS (' + parsed.counts.wifi + ')' },
		{ id: 'sys',  label: _('系统 / IPI') + ' (' + parsed.counts.sys + ')' }
	];

	var subTabMenu = E('ul', {
		'class': 'cbi-tabmenu',
		'style': 'margin-top: 8px; margin-bottom: 10px;'
	});
	function renderSubFilterTabs() {
		dom.content(subTabMenu, catDefs.map(function(c) {
			var isActive = (irqFilterCat === c.id);
			return E('li', {
				'class': isActive ? 'cbi-tab' : 'cbi-tab-disabled',
				'data-tab': c.id
			}, [
				E('a', {
					'href': '#',
					'click': function(ev) {
						ev.preventDefault();
						if (irqFilterCat === c.id) return;
						irqFilterCat = c.id;
						renderSubFilterTabs();
						renderIrqTable();
					}
				}, [ c.label ])
			]);
		}));
	}
	renderSubFilterTabs();

	var searchInput = E('input', {
		'type': 'text',
		'class': 'cbi-input-text',
		'placeholder': _('筛选 IRQ 号 / 名称 / 控制器…'),
		'value': irqSearch,
		'style': 'width:220px; font-size:12px; padding:3px 8px;',
		'input': function() {
			irqSearch = this.value || '';
			renderIrqTable();
		}
	});

	var cbHideZero = new ui.Checkbox(irqHideZero ? 1 : 0, {
		value_enabled: 1,
		value_disabled: 0
	});
	var cbHideZeroEl = cbHideZero.render();
	cbHideZeroEl.addEventListener('change', function() {
		irqHideZero = cbHideZero.isChecked();
		renderIrqTable();
	});

	var zeroToggle = E('span', {
		'style': 'display:inline-flex; align-items:center; gap:5px; font-size:12px; user-select:none;'
	}, [
		cbHideZeroEl,
		E('span', {
			'style': 'cursor:pointer;',
			'click': function() {
				var inp = cbHideZeroEl.querySelector('input[type="checkbox"]');
				if (inp) inp.click();
			}
		}, [ _('隐藏零计数') ])
	]);

	var toolbar = E('div', {
		'style': 'display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; margin-bottom:10px;'
	}, [
		E('div', { 'style': 'font-size:12px; color:var(--text-color-medium);' }, [
			_('点击表头可按列排序 · 优先展示 NSS / EDMA / Wi-Fi 加速中断')
		]),
		E('div', { 'style': 'display:flex; align-items:center; gap:12px;' }, [ zeroToggle, searchInput ])
	]);

	var cols = [
		{ key: 'irq',   width: '68px',  title: 'IRQ', num: true, get: function(r) { return r.irqNum; } },
		{ key: 'cat',   width: '92px',  title: _('分组'), num: true, get: function(r) { return r.rank * 10000000000 - r.total; } },
		{ key: 'name',  width: '260px', title: _('中断源 / 控制器'), get: function(r) { return r.name; } }
	];
	for (var c = 0; c < ncpus; c++) {
		(function(idx) {
			cols.push({
				key: 'cpu' + idx,
				width: '105px',
				title: 'CPU' + idx,
				num: true,
				get: function(r) { return Number(r.perCpu[idx] || 0); }
			});
		})(c);
	}
	cols.push({ key: 'total', width: '130px', title: _('总计 / 速率'), num: true, get: function(r) { return r.total; } });

	var catBadgeMap = {
		nss:  { cls: 'badge-success', text: 'NSS',    title: _('NSS NPU 核心队列与 N2H 交互中断') },
		edma: { cls: 'badge-info',    text: 'EDMA',   title: _('PPE / EDMA 物理网卡收发描述符中断') },
		wifi: { cls: 'badge-warning', text: 'Wi-Fi',  title: _('ath11k / WCSS 无线射频硬件中断') },
		sys:  { cls: 'badge-neutral', text: _('系统'), title: _('ARM 架构定时器与核间调度 IPI 中断') }
	};

	function renderIrqTable() {
		var q = irqSearch.trim().toLowerCase();
		var filtered = parsed.rows.filter(function(r) {
			if (irqFilterCat !== 'all' && r.cat !== irqFilterCat) return false;
			if (irqHideZero && r.total === 0) return false;
			if (q) {
				var hay = (r.irq + ' ' + r.name + ' ' + r.ctrl).toLowerCase();
				if (hay.indexOf(q) === -1) return false;
			}
			return true;
		});

		var table = DataTable.create({
			wrapId: 'irqs-scroll-wrap',
			tableClass: 'table nss-fixed-table',
			cols: cols,
			sortKey: irqSortKey,
			sortDir: irqSortDir,
			onSort: function(k, dir) {
				irqSortKey = k;
				irqSortDir = dir;
				renderIrqTable();
			},
			onHoverChange: function(hovered) {
				isTableHovered = hovered;
				if (onRefreshToggle) onRefreshToggle();
			},
			emptyText: _('当前筛选条件下无匹配中断记录'),
			getKey: function(r) { return r.key; },
			renderRow: function(r) {
				var b = catBadgeMap[r.cat] || catBadgeMap.sys;
				var cells = [
					E('td', { 'class': 'td' }, [
						E('code', { 'style': 'font-size:11px; font-weight:600;' }, [ r.irq ])
					]),
					E('td', { 'class': 'td' }, [
						E('span', { 'class': 'badge ' + b.cls + ' badge-tile-64', 'title': b.title }, [ b.text ])
					]),
					E('td', { 'class': 'td' }, [
						E('div', { 'style': 'font-weight:600; font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;', 'title': r.name }, [ r.name ]),
						r.ctrl ? E('div', { 'style': 'font-size:10px; color:var(--text-color-medium);' }, [ r.ctrl ]) : ''
					])
				];
				for (var i = 0; i < ncpus; i++) {
					var v = Number(r.perCpu[i] || 0);
					cells.push(E('td', {
						'class': 'td nss-num-cell',
						'style': v > 0 ? 'font-weight:600;' : 'color:var(--text-color-medium);',
						'title': v.toLocaleString() + ' 次'
					}, [ chips.fmtCompactCount(v) ]));
				}
				cells.push(E('td', { 'class': 'td nss-num-cell', 'title': r.total.toLocaleString() + ' 次' }, [
					E('span', { 'style': 'font-weight:600;' }, [ chips.fmtCompactCount(r.total) ]),
					r.rate > 0 ? E('span', {
						'class': 'nss-mono',
						'style': 'margin-left:6px; font-size:11px; font-weight:600; color:var(--primary-color-high);',
						'title': _('实时差分中断速率：约每秒触发 %d 次').format(r.rate)
					}, [ '+' + r.rate + '/s' ]) : ''
				]));

				return E('tr', { 'class': 'tr', 'data-key': r.key }, cells);
			}
		});

		table.update(filtered);
		dom.content(tableMount, table.node);
	}

	renderIrqTable();

	var irqSec = E('div', { 'class': 'cbi-section' });
	var dualIrq = attachDualScroll(irqSec, 'irqs-scroll-wrap');
	irqSec.appendChild(dualIrq.proxy);
	irqSec.appendChild(E('div', { 'class': 'cbi-section-node' }, [ tableMount ]));

	return E('div', {}, [
		subTabMenu,
		toolbar,
		irqSec,
		E('div', { 'class': 'cbi-map-descr', 'style': 'font-size:12px; color:var(--text-color-medium); margin-top:6px;' }, [
			_('说明: 默认按「NSS 核心 → EDMA/PPE → Wi-Fi/WCSS → 系统/IPI」优先级置顶展示，可直观验证 nss_queue0..3 与 Core 0 N2H 中断核亲和力（无需 irqbalance）。计数单位 K=千次、M=百万次、B=十亿次（悬停看精确次数）；鼠标移入表格区域冻结刷新。')
		])
	]);
}

// ── 8. SPA 统一主入口视图 ──
return view.extend({
	load: function() {
		expandedClientsMap = {};
		return Promise.all([
			L.resolveDefault(callGetProfile(), {}),
			L.resolveDefault(callGetMetrics(), {}),
			L.resolveDefault(callGetSettings(), {}),
			util.fetchCssText()
		]);
	},

	render: function(initData) {
		var cssText = initData[3] || '';

		var profileData   = initData[0] || {};
		var metricsData   = initData[1] || {};
		var settingsData  = initData[2] || {};
		var portsData     = null;
		var flowsData     = null;
		var auditData     = null;
		var irqsData      = null;
		var hostHintsData = getSessionData('nss_host_hints');

		sampleMetricsRate(metricsData.nss_bytes);

		if (profileData.router) {
			setSessionData('nss_router_device', profileData.router);
		}

		if (!staticProfile && profileData.soc) {
			staticProfile = profileData;
		}
		var p = staticProfile || profileData;

		var hash = (window.location.hash || '').replace('#', '');
		if (hash && ['status', 'control', 'ports', 'flows', 'audit'].indexOf(hash) !== -1) {
			activeTab = hash;
		} else {
			var path = window.location.pathname || '';
			if (path.indexOf('/control') !== -1) activeTab = 'control';
			else if (path.indexOf('/ports') !== -1) activeTab = 'ports';
			else if (path.indexOf('/flows') !== -1) activeTab = 'flows';
			else if (path.indexOf('/audit') !== -1) activeTab = 'audit';
			else activeTab = 'status';
		}

		var stickyBarContainer = E('div');
		var conflictContainer = E('div', {}, [ renderConflictBanner(metricsData) ]);

		function triggerForceRefresh() {
			if (isRefreshing) return;
			isRefreshing = true;
			renderSticky();

			try { sessionStorage.removeItem('nss_host_hints'); } catch (e) {}

			forceUpdate(true).finally(function() {
				setTimeout(function() {
					isRefreshing = false;
					renderSticky();
				}, 400);
			});
		}

		function renderSticky() {
			dom.content(stickyBarContainer, renderStickyBar(metricsData, p, function() {
				renderSticky();
			}, function() {
				triggerForceRefresh();
			}));
		}
		renderSticky();

		// 清理旧的全局监听器，杜绝 SPA 路由重入时的监听器累积泄漏
		if (window._nssCleanupListeners) {
			try { window._nssCleanupListeners(); } catch (e) {}
		}

		var onVisibilityChange = function() {
			isPageVisible = !document.hidden;
			renderSticky();
			if (isPageVisible && pollMode !== 'paused') {
				update();
			}
		};

		var onWindowBlur = function() {
			if (pollMode === 'auto' && !isIdleBackoff) {
				isIdleBackoff = true;
				renderSticky();
			}
		};

		var onWindowFocus = function() {
			lastUserActionTime = Date.now();
			if (isIdleBackoff) {
				isIdleBackoff = false;
				renderSticky();
				if (isPageVisible && pollMode !== 'paused') {
					forceUpdate();
				}
			}
		};

		var onUserActivity = function() {
			lastUserActionTime = Date.now();
			if (isIdleBackoff) {
				isIdleBackoff = false;
				renderSticky();
			}
		};

		document.addEventListener('visibilitychange', onVisibilityChange);
		window.addEventListener('blur', onWindowBlur);
		window.addEventListener('focus', onWindowFocus);
		['mousemove', 'keydown', 'click', 'scroll'].forEach(function(evtName) {
			window.addEventListener(evtName, onUserActivity, { passive: true });
		});

		var cleanupListeners = function() {
			document.removeEventListener('visibilitychange', onVisibilityChange);
			window.removeEventListener('blur', onWindowBlur);
			window.removeEventListener('focus', onWindowFocus);
			['mousemove', 'keydown', 'click', 'scroll'].forEach(function(evtName) {
				window.removeEventListener(evtName, onUserActivity);
			});
		};
		window._nssCleanupListeners = cleanupListeners;

					var subCardContainer = E('div', { 'id': 'nss-subcard-mount' });

			function loadFlows(callback) {
				return Promise.all([
					L.resolveDefault(callGetFlows(), {}),
					L.resolveDefault(callHostHints(), {})
				]).then(function(res) {
					flowsData = res[0] || {};
					hostHintsData = res[1] || {};
					if (flowsData.installed === 0) {
						sessionStorage.setItem('nss_flows_installed', '0');
					} else {
						sessionStorage.setItem('nss_flows_installed', '1');
					}
					if (callback) callback();
				});
			}

			function refreshFlows(isIncremental) {
				var tbody = subCardContainer.querySelector('#flows-tbody');
				var existingSubTab = tbody ? tbody.getAttribute('data-subtab') : null;
				var activeHints = hostHintsData || getSessionData('nss_host_hints');

				util.preserveScroll('#flows-scroll-wrap', subCardContainer, function() {
					if (isIncremental && tbody && existingSubTab === flowSubTab) {
						updateFlowsTable(subCardContainer, flowsData, activeHints, function() { refreshFlows(false); });
					} else {
						dom.content(subCardContainer, renderFlowsCard(flowsData, function() { refreshFlows(false); }, activeHints, renderSticky, function() {
							dom.content(subCardContainer, E('p', { 'class': 'spinning' }, [ _('正在重检 nssqos 组件可用性…') ]));
							loadFlows(function() { refreshFlows(false); });
						}));
					}
				});
			}

			var TABS = [
				{
					id: 'status',
					label: _('状态总览'),
					render: function() {
						dom.content(subCardContainer, renderStatusCard(metricsData, p));
					}
				},
				{
					id: 'ports',
					label: _('端口线速'),
					render: function() {
						if (!portsData) {
							dom.content(subCardContainer, E('p', { 'class': 'spinning' }, [ _('正在按需拉取以太网物理端口数据…') ]));
							callGetPorts().then(function(raw) {
								return fetchPortStats(raw || {});
							}).then(function(pData) {
								portsData = pData;
								dom.content(subCardContainer, renderPortsCard(portsData, renderSticky));
							});
						} else {
							dom.content(subCardContainer, renderPortsCard(portsData, renderSticky));
						}
					}
				},
				{
					id: 'flows',
					label: _('硬件流表'),
					render: function() {
						var flowBreaker = sessionStorage.getItem('nss_flows_installed');
						if (flowBreaker === '0' && flowsData && flowsData.installed === 0) {
							refreshFlows(false);
						} else if (!flowsData) {
							dom.content(subCardContainer, E('p', { 'class': 'spinning' }, [ _('正在按需拉取硬件流表与连接数据…') ]));
							loadFlows(function() { refreshFlows(false); });
						} else {
							refreshFlows(false);
						}
					}
				},
				{
					id: 'irqs',
					label: _('中断分布'),
					render: function() {
						if (!irqsData) {
							dom.content(subCardContainer, E('p', { 'class': 'spinning' }, [ _('正在按需拉取系统中断分布数据…') ]));
							L.resolveDefault(callGetIrqs(), {}).then(function(res) {
								irqsData = res || {};
								renderIrqsCardInto();
							});
						} else {
							renderIrqsCardInto();
						}
					}
				},
				{
					id: 'audit',
					label: _('流量档案'),
					render: function() {
						if (!auditData) {
							dom.content(subCardContainer, E('p', { 'class': 'spinning' }, [ _('正在按需拉取 nlbwmon 流量档案数据…') ]));
							Promise.all([
								L.resolveDefault(callGetAudit(), {}),
								L.resolveDefault(callHostHints(), {})
							]).then(function(res) {
								auditData = res[0] || {};
								hostHintsData = res[1] || {};
								renderAuditCardInto();
							});
						} else {
							renderAuditCardInto();
						}
					}
				},
				{
					id: 'control',
					label: _('运行设置'),
					render: function() {
						dom.content(subCardContainer, renderControlCard(settingsData, metricsData, p, renderSticky));
					}
				}
			];

			function renderIrqsCardInto() {
				util.preserveScroll('#irqs-scroll-wrap', subCardContainer, function() {
					dom.content(subCardContainer, renderIrqsCard(irqsData, renderSticky));
				});
			}

			/* 自引用渲染：排序切换 (onSortSwitch) 触发的整卡重建永远携带自身，
			   修复旧匿名递归漏传第 4 参导致的排序/收起二阶交互断链 */
			function renderAuditCardInto() {
				dom.content(subCardContainer, renderAuditCard(auditData, hostHintsData, renderSticky, renderAuditCardInto));
			}

			var tabMenuContainer = E('ul', { 'class': 'cbi-tabmenu' });

			function renderSubTabs() {
				var items = TABS.map(function(tDef) {
					var isActive = (activeTab === tDef.id);
					return E('li', {
						'class': isActive ? 'cbi-tab' : 'cbi-tab-disabled',
						'data-tab': tDef.id
					}, [
						E('a', {
							'href': '#' + tDef.id,
							'click': function(ev) {
								ev.preventDefault();
								if (activeTab === tDef.id) return;
								activeTab = tDef.id;
								window.location.hash = activeTab;
								renderSubTabs();
								renderActiveCard();
							}
						}, [ tDef.label ])
					]);
				});
				dom.content(tabMenuContainer, items);
			}

			function renderActiveCard() {
				var cur = TABS.find(function(t) { return t.id === activeTab; }) || TABS[0];
				cur.render();
			}

			renderSubTabs();
			renderActiveCard();

			var forceUpdate = function(refreshHints) {
				var tasks = [ callGetMetrics() ];
				var flowBreaker = sessionStorage.getItem('nss_flows_installed');

				if (activeTab === 'ports') {
					tasks.push(callGetPorts());
				} else if (activeTab === 'flows' && flowBreaker !== '0') {
					tasks.push(callGetFlows());
					if (refreshHints || !hostHintsData) {
						tasks.push(L.resolveDefault(callHostHints(), {}));
					}
				} else if (activeTab === 'audit') {
					tasks.push(callGetAudit());
					if (refreshHints || !hostHintsData) {
						tasks.push(L.resolveDefault(callHostHints(), {}));
					}
				} else if (activeTab === 'irqs') {
					tasks.push(callGetIrqs());
				}
				return Promise.all(tasks).then(function(res) {
					metricsData = res[0] || {};
					sampleMetricsRate(metricsData.nss_bytes);
					renderSticky();
					dom.content(conflictContainer, renderConflictBanner(metricsData));

					if (activeTab === 'status') {
						util.preserveScroll('#status-scroll-wrap', subCardContainer, function() {
							dom.content(subCardContainer, renderStatusCard(metricsData, p));
						});
					} else if (activeTab === 'ports' && res[1]) {
						return fetchPortStats(res[1]).then(function(pData) {
							portsData = pData;
							util.preserveScroll('#ports-scroll-wrap', subCardContainer, function() {
								dom.content(subCardContainer, renderPortsCard(portsData, renderSticky));
							});
						});
					} else if (activeTab === 'flows' && res[1]) {
						flowsData = res[1];
						if (res[2] && Object.keys(res[2]).length) {
							hostHintsData = res[2];
							setSessionData('nss_host_hints', hostHintsData);
						}
						refreshFlows(true);
					} else if (activeTab === 'audit' && res[1]) {
						auditData = res[1];
						if (res[2] && Object.keys(res[2]).length) {
							hostHintsData = res[2];
							setSessionData('nss_host_hints', hostHintsData);
						}
						if (!updateAuditTable(subCardContainer, auditData, hostHintsData)) {
							util.preserveScroll('#audit-scroll-wrap', subCardContainer, renderAuditCardInto);
						}
					} else if (activeTab === 'irqs' && res[1]) {
						irqsData = res[1];
						renderIrqsCardInto();
					}
				}).catch(function() {});
			};

			var lastFetchTimestamp = 0;
			var isFetchRunning = false;
			// 轮询自卸载：render 返回与 LuCI 实际挂载 DOM 之间存在窗口期，此时 subCardContainer
			// 尚未进文档，直接自杀会杀死轮询（即上次的 poll suicide 死锁）。
			// 只有"见过挂载之后又脱离文档"才说明用户已导航离开，此时才卸载自身。
			var everMounted = false;
			var update = function() {
				if (subCardContainer.isConnected) {
					everMounted = true;
				} else if (everMounted) {
					if (poll && poll.remove) {
						try { poll.remove(update); } catch (e) {}
					}
					cleanupListeners();
					return Promise.resolve();
				}

				var now = Date.now();

				// 悬停仅在非流表页暂停轮询；流表页改为冻结行序、数据照常刷新
				var hoverPause = isTableHovered && activeTab !== 'flows';
				if (!isPageVisible || pollMode === 'paused' || hoverPause) {
					renderSticky();
					return Promise.resolve();
				}

				if (pollMode === 'auto') {
					var idleTime = now - lastUserActionTime;
					if (idleTime > IDLE_TIMEOUT_MS && !isIdleBackoff) {
						isIdleBackoff = true;
						renderSticky();
					}
				} else if (pollMode === 'keep' && isIdleBackoff) {
					isIdleBackoff = false;
					renderSticky();
				}

				var targetIntervalMs = (pollMode === 'auto' && isIdleBackoff) ? (POLL_IDLE_INTERVAL * 1000) : (POLL_NORMAL_INTERVAL * 1000);

				if (isFetchRunning || (now - lastFetchTimestamp < targetIntervalMs)) {
					return Promise.resolve();
				}

				isFetchRunning = true;
				return forceUpdate().finally(function() {
					lastFetchTimestamp = Date.now();
					isFetchRunning = false;
				});
			};

			poll.add(update, 1);

		return E('div', { 'class': 'nss-dashboard-spa cbi-map' }, [
			E('style', {}, [ cssText ]),
			stickyBarContainer,
			conflictContainer,
			E('div', { 'class': 'cbi-section' }, [
				tabMenuContainer,
				subCardContainer
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
