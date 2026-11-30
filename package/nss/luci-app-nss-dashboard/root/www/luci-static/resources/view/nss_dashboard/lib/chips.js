'use strict';
'require baseclass';

return baseclass.extend({
	prevCpuTicks: null,
	lastCpuTicksKey: '',
	cachedCpuLoad: { total: 0, usr: 0, sys: 0, sirq: 0 },

	calcCpuLoad: function(cpuTicks) {
		if (!Array.isArray(cpuTicks) || cpuTicks.length < 7) {
			return this.cachedCpuLoad;
		}
		var key = cpuTicks.join(',');
		if (key === this.lastCpuTicksKey) {
			return this.cachedCpuLoad;
		}
		this.lastCpuTicksKey = key;

		// 与旧实现保持一致的口径：dtot 含 irq/steal，load = (dtot - idle - iowait) / dtot
		var totalLoad = 0, usrRate = 0, sysRate = 0, sirqRate = 0;
		if (this.prevCpuTicks && this.prevCpuTicks.length >= 7) {
			var du = cpuTicks[0] - this.prevCpuTicks[0];
			var dn = cpuTicks[1] - this.prevCpuTicks[1];
			var ds = cpuTicks[2] - this.prevCpuTicks[2];
			var did = cpuTicks[3] - this.prevCpuTicks[3];
			var dio = cpuTicks[4] - this.prevCpuTicks[4];
			var dirq = cpuTicks[5] - this.prevCpuTicks[5];
			var dsirq = cpuTicks[6] - this.prevCpuTicks[6];
			var dst = (cpuTicks[7] || 0) - (this.prevCpuTicks[7] || 0);
			var dtot = du + dn + ds + did + dio + dirq + dsirq + dst;
			if (dtot > 0) {
				totalLoad = Math.max(0, Math.min(100, ((dtot - did - dio) / dtot) * 100));
				usrRate = Math.max(0, Math.min(100, ((du + dn) / dtot) * 100));
				sysRate = Math.max(0, Math.min(100, (ds / dtot) * 100));
				sirqRate = Math.max(0, Math.min(100, (dsirq / dtot) * 100));
			}
		}
		this.prevCpuTicks = cpuTicks.slice();
		this.cachedCpuLoad = { total: totalLoad, usr: usrRate, sys: sysRate, sirq: sirqRate };
		return this.cachedCpuLoad;
	},

	prevMetricsNssBytes: null,
	prevMetricsNssTime: 0,
	nssMetricsRateBps: 0,

	sampleMetricsRate: function(nssBytes) {
		// 与旧实现保持一致：计数 3 秒不变则归零，避免空闲时吞吐冻结在旧值
		var curBytes = parseFloat(nssBytes);
		if (isNaN(curBytes) || curBytes <= 0) return this.nssMetricsRateBps;

		var now = Date.now();
		if (this.prevMetricsNssBytes !== null && this.prevMetricsNssTime > 0) {
			var dt = (now - this.prevMetricsNssTime) / 1000;
			if (dt >= 0.4) {
				if (curBytes > this.prevMetricsNssBytes) {
					this.nssMetricsRateBps = ((curBytes - this.prevMetricsNssBytes) * 8) / dt;
				} else if (curBytes === this.prevMetricsNssBytes && dt >= 3.0) {
					this.nssMetricsRateBps = 0;
				}
				this.prevMetricsNssBytes = curBytes;
				this.prevMetricsNssTime = now;
			}
		} else {
			this.prevMetricsNssBytes = curBytes;
			this.prevMetricsNssTime = now;
		}
		return this.nssMetricsRateBps;
	},

	badge: function(cls, text, dot) {
		var children = [];
		if (dot) {
			children.push(E('span', { 'class': 'badge-dot' }));
		}
		if (Array.isArray(text)) {
			children = children.concat(text);
		} else {
			children.push(text);
		}
		return E('span', {
			'class': 'badge ' + (cls || 'badge-neutral')
		}, children);
	},

	tempBadgeCls: function(temp) {
		var t = parseFloat(temp) || 0;
		if (t <= 0) return 'badge-neutral';
		return (t >= 75) ? 'badge-danger' : (t >= 60) ? 'badge-warning' : 'badge-success';
	},

	tempColorVar: function(temp) {
		var t = parseFloat(temp) || 0;
		if (t <= 0) return 'var(--text-color-medium)';
		return (t >= 75) ? 'var(--error-color-high)' : (t >= 60) ? 'var(--warn-color-high)' : 'var(--success-color-high)';
	},

	loadFillCls: function(pct, okDefault) {
		var vn = parseFloat(pct) || 0;
		if (vn >= 90) return 'is-danger';
		if (vn >= 70) return 'is-warn';
		return okDefault || '';
	},

	fmtCompactCount: function(n) {
		n = Number(n || 0);
		if (n >= 1000000000) return (n / 1000000000).toFixed(2) + 'B';
		if (n >= 1000000) return (n / 1000000).toFixed(2) + 'M';
		if (n >= 10000) return (n / 1000).toFixed(1) + 'K';
		return n.toLocaleString();
	},

	tempBadge: function(label, temp, opts) {
		var t = parseFloat(temp) || 0;
		var tileCls = (opts && opts.tile) ? (' ' + opts.tile) : '';
		var style = (opts && opts.style) ? opts.style : '';

		if (t <= 0) {
			var disText = (opts && opts.disabledText) ? opts.disabledText : '待机';
			return E('span', {
				'class': 'badge badge-neutral' + tileCls,
				'style': style,
				'title': (opts && opts.disabledTitle) ? opts.disabledTitle : (label + ': ' + disText)
			}, [
				E('span', { 'class': 'badge-dot' }),
				E('strong', {}, [ label + ':' ]),
				' ' + disText
			]);
		}

		var cls = this.tempBadgeCls(t);
		var tip = (opts && opts.title) ? opts.title : (label + ': ' + t.toFixed(1) + '°C（<60°C 绿 / 60-74°C 橙 / ≥75°C 红）');

		return E('span', {
			'class': 'badge ' + cls + tileCls,
			'style': style,
			'title': tip
		}, [
			E('span', { 'class': 'badge-dot' }),
			E('strong', {}, [ label + ':' ]),
			' ' + t.toFixed(1) + '°C'
		]);
	},

	tempGrid: function(cpuTemp, radios) {
		var self = this;
		var items = [ this.tempBadge('CPU', cpuTemp) ];
		(Array.isArray(radios) ? radios : []).forEach(function(r) {
			if (!r || !r.id) return;
			items.push(self.tempBadge(r.id, r.temp));
		});
		return E('div', { 'class': 'nss-temp-badges' }, items);
	},

	moduleChip: function(name, state, customLabel, customTitle, opts) {
		var cls, statusTxt;
		if (state === 2) {
			cls = 'badge-success';
			statusTxt = customLabel || '运行中';
		} else if (state === 1) {
			cls = 'badge-info';
			statusTxt = customLabel || '就绪待命';
		} else {
			cls = 'badge-neutral';
			statusTxt = customLabel || '未启用';
		}
		var tileCls = (opts && opts.tile) ? (' ' + opts.tile) : '';
		var style = (opts && opts.style) ? opts.style : '';
		var tip = customTitle ? (name + ' · ' + statusTxt + '：' + customTitle) : (name + '：' + statusTxt + '（绿=运行 蓝=待命 灰=未启用）');

		return E('span', {
			'class': 'badge ' + cls + tileCls,
			'style': style,
			'title': tip
		}, [
			E('span', { 'class': 'badge-dot' }),
			E('strong', {}, [ name + ':' ]),
			' ' + statusTxt
		]);
	},

	kmodGrid: function(d, mods) {
		mods = mods || {};
		var conflict = (d && d.conflict_detected === 1);
		var wifiChip = (d && d.wifi_offload === 1)
			? this.moduleChip('Wi-Fi', 2, '硬件直通', 'ath11k wifili 无线直通已就绪')
			: this.moduleChip('Wi-Fi', 0, '主机路径', '无线数据流运行于主机 Host 路径');

		var sqmVal = (d && d.sqm != null) ? d.sqm : -1;
		var sqmChip;
		if (sqmVal === 2) {
			sqmChip = this.moduleChip('SQM', 2, '硬件队列', 'NSS 硬件队列整形运行中');
		} else if (sqmVal === 1) {
			sqmChip = this.moduleChip('SQM', 1, '主机队列', '仅主机软件队列整形运行中');
		} else {
			sqmChip = this.moduleChip('SQM', 0, sqmVal === 0 ? '未启用' : '未安装', '未启用 SQM 队列');
		}

		var cCls = conflict ? 'badge-danger' : 'badge-success';
		var cTip = conflict
			? 'network.globals.flow_offloading=1：内核软件流表会截断 ECM，需禁用以恢复全量硬件卸载'
			: 'network.globals.flow_offloading=0：软件分流冲突已屏蔽，ECM/NSS 加速链正常';

		return E('div', { 'class': 'nss-kmod-grid' }, [
			this.moduleChip('Bridge', mods.bridge, null, 'qca_nss_bridge_mgr 网桥硬件转发'),
			this.moduleChip('VLAN', mods.vlan, null, 'qca_nss_vlan_mgr VLAN 硬件处理'),
			this.moduleChip('PPPoE', mods.pppoe, null, 'qca_nss_pppoe PPPoE 硬件封装/解封装'),
			this.moduleChip('EIP-197', mods.crypto, null, 'qca_nss_crypto 硬件加解密引擎'),
			wifiChip,
			this.moduleChip('Qdisc', mods.qdisc, null, 'qca_nss_qdisc 硬件队列调度'),
			sqmChip,
			E('span', { 'class': 'badge ' + cCls, 'title': cTip }, [
				E('span', { 'class': 'badge-dot' }),
				E('strong', {}, [ '流表防冲突:' ]),
				' ' + (conflict ? '冲突' : '正常')
			])
		]);
	},

	kvGrid: function(items, cols) {
		return E('div', { 'class': 'nss-kv-grid' + (cols === 3 ? ' cols-3' : '') }, items.map(function(it) {
			return E('div', { 'class': 'nss-kv-cell', 'title': it.hint || '' }, [
				E('span', { 'class': 'nss-kv-k' }, [ it.k ]),
				E('span', {
					'id': it.id || null,
					'class': 'nss-kv-v',
					'style': it.color ? ('color:' + it.color + ';') : null
				}, [ it.v ])
			]);
		}));
	},

	gpuTrack: function(pct, opts) {
		opts = opts || {};
		var vn = Math.max(0, Math.min(100, parseFloat(pct) || 0));
		var r = vn / 100;
		var cls = opts.cls || this.loadFillCls(pct, opts.okDefault);
		var lbl = (opts.label === false) ? null : ((opts.label != null) ? opts.label : (Math.round(vn) + '%'));
		var children = [
			E('div', {
				'id': opts.id || null,
				'class': 'nss-gpu-fill' + (cls ? ' ' + cls : ''),
				'style': 'transform:scaleX(' + r.toFixed(3) + ')'
			})
		];
		if (lbl !== null) {
			children.push(E('span', { 'class': 'nss-gpu-label' }, [ lbl ]));
		}
		return E('div', {
			'class': 'nss-gpu-track' + (opts.wide !== false ? ' is-wide' : ''),
			'title': opts.title || null
		}, children);
	},

	portLinkBadge: function(netdev, isUp, speedVal, ifnum, dropCnt) {
		var speedNum = parseInt(speedVal, 10) || 0;
		var label = 'Down';
		var fullRate = '';
		if (isUp) {
			if (speedNum >= 1000) {
				var g = speedNum / 1000;
				label = (g % 1 === 0 ? g.toFixed(0) : g.toFixed(1)) + 'G';
				fullRate = speedNum + ' Mb/s';
			} else if (speedNum > 0) {
				label = speedNum + 'M';
				fullRate = speedNum + ' Mb/s';
			} else {
				label = 'UP';
				fullRate = '已连接';
			}
		}
		var cls = !isUp ? 'badge-neutral' : (speedNum > 0 && speedNum < 1000) ? 'badge-warning' : 'badge-success';
		var tip = (netdev || 'eth') + (ifnum != null ? (' (if_num ' + ifnum + ')') : '') + '：' +
			(isUp ? ('物理链路已连接 · 协商速率 ' + fullRate + (dropCnt ? (' · 丢包 ' + dropCnt) : '')) : '物理链路未连接 (No Carrier)');
		return E('span', { 'class': 'badge ' + cls, 'title': tip }, [
			isUp ? E('span', { 'class': 'badge-dot' }) : '',
			label
		]);
	},

	bar: function(opts) {
		opts = opts || {};
		var value = opts.value;
		var max = opts.max || 100;
		var label = opts.label || '';
		var disabledText = opts.disabledText || '待机';
		var titleText = opts.title || '';
		var height = opts.height || 14;
		var extraStyle = opts.style ? ('; ' + opts.style) : '';

		if (value === null || value === undefined) {
			return E('div', {
				'class': 'nss-bar nss-bar-disabled',
				'style': 'height:' + height + 'px; min-width:80px; position:relative; overflow:hidden; margin:0; border-radius:999px !important; border:none;' + extraStyle,
				'title': titleText || (label ? (label + ': ' + disabledText) : disabledText)
			}, [
				E('span', {
					'style': 'position:absolute; inset:0; display:flex; align-items:center; justify-content:center; padding-top:1px; font-size:9px; font-weight:500; color:var(--text-color-medium);'
				}, [ disabledText ])
			]);
		}

		var vn = parseFloat(value) || 0;
		var pc = Math.min(100, Math.max(0, (100 / max) * vn));
		var fillClass;
		if (opts.intent === 'offload') {
			fillClass = (vn >= 60) ? 'nss-bar-success' : (vn >= 30) ? 'nss-bar-fill' : (vn > 0) ? 'nss-bar-warn' : 'nss-bar-disabled';
		} else {
			fillClass = (vn > 80) ? 'nss-bar-danger' : (vn > 50) ? 'nss-bar-warn' : 'nss-bar-fill';
		}

		return E('div', {
			'class': 'nss-bar',
			'style': 'height:' + height + 'px; min-width:80px; position:relative; overflow:hidden; margin:0; border-radius:999px !important; border:none;' + extraStyle,
			'title': titleText || (label ? (label + ': ' + vn.toFixed(1) + '%') : (vn.toFixed(1) + '%'))
		}, [
			E('div', {
				'class': fillClass,
				'style': 'width:' + pc.toFixed(1) + '%; height:100%; border-radius:999px; transition:width 0.3s ease;'
			}),
			E('span', {
				'style': 'position:absolute; inset:0; display:flex; align-items:center; justify-content:center; padding-top:1px; font-size:9px; font-weight:700; white-space:nowrap; text-shadow:0 0 2px rgba(0,0,0,0.95);'
			}, [ label ? label : ((vn % 1 === 0 ? vn.toFixed(0) : vn.toFixed(1)) + '%') ])
		]);
	},

	stack: function(opts) {
		opts = opts || {};
		var total = parseFloat(opts.total) || 0;
		var u = Math.max(0, parseFloat(opts.usr) || 0);
		var s = Math.max(0, parseFloat(opts.sys) || 0);
		var si = Math.max(0, parseFloat(opts.sirq) || 0);
		var rU = Math.min(1, u / 100);
		var rUS = Math.min(1, (u + s) / 100);
		var rAll = Math.min(1, (u + s + si) / 100);
		var wide = opts.wide !== false;
		var tip = 'Host CPU 总负载 ' + total.toFixed(1) + '% | 蓝色=用户态(' + u.toFixed(1) + '%) · 黄色=内核态(' + s.toFixed(1) + '%) · 红色=软中断(' + si.toFixed(1) + '%)';

		return E('div', {
			'class': 'nss-gpu-track is-stacked' + (wide ? ' is-wide' : ''),
			'style': opts.style || null,
			'title': tip
		}, [
			E('div', { 'class': 'nss-gpu-layer nss-cpu-sirq', 'style': 'transform:scaleX(' + rAll.toFixed(3) + ')' }),
			E('div', { 'class': 'nss-gpu-layer nss-cpu-sys',  'style': 'transform:scaleX(' + rUS.toFixed(3) + ')' }),
			E('div', { 'class': 'nss-gpu-layer nss-cpu-usr',  'style': 'transform:scaleX(' + rU.toFixed(3) + ')' }),
			(opts.label === false) ? null : E('span', { 'class': 'nss-gpu-label' }, [ Math.round(total) + '%' ])
		]);
	},

	cpuLegend: function(cpu) {
		var u = Math.max(0, parseFloat(cpu.usr) || 0);
		var s = Math.max(0, parseFloat(cpu.sys) || 0);
		var si = Math.max(0, parseFloat(cpu.sirq) || 0);
		return [
			E('span', { 'class': 'nss-cpu-dot is-first', 'style': 'background:var(--primary-color-high, #1976d2);' }),
			'u:' + u.toFixed(1),
			E('span', { 'class': 'nss-cpu-dot', 'style': 'background:var(--warn-color-high, #efbd0b);' }),
			's:' + s.toFixed(1),
			E('span', { 'class': 'nss-cpu-dot', 'style': 'background:var(--error-color-high, #f62b12);' }),
			'si:' + si.toFixed(1)
		];
	},

	buildSpec: function(d, p) {
		d = d || {};
		p = p || {};
		var cores = p.cores || d.cores || 0;
		var rawFw = p.fw_version || d.fw_version || '';
		var fwMask = p.fw_mask || d.fw_mask || '';
		var fwShort = rawFw.replace(/^NSS\.(FW\.)?/, '');
		var fwDisplay = fwShort ? ('FW ' + fwShort + (fwMask && fwMask !== '0x0' ? ' [' + fwMask + ']' : '')) : '';
		var t = parseFloat(d.cpu_temp) || 0;

		return {
			soc: p.soc || d.soc || '',
			cores: cores,
			isDualNpu: (cores > 1),
			npuLabel: (cores > 1) ? 'NPU ×' + cores : 'NPU',
			freq: d.nss_freq || p.nss_freq || '',
			rawFw: rawFw,
			fwShort: fwShort,
			fwMask: fwMask,
			fwDisplay: fwDisplay,
			heartbeat: Number(d.heartbeat || 0),
			temp: t,
			conns: (d.ecm_total != null) ? d.ecm_total : 0
		};
	}
});
