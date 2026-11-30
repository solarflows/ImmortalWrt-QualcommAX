'use strict';
'require baseclass';

return baseclass.extend({
	title: _('NSS'),

	rrdargs: function(graph, host, plugin, plugin_instance, dtype) {
		if (plugin_instance === 'core') {
			return [
				{
					title: '%H: NSS NPU & Buffer Utilization',
					vlabel: 'Percent',
					y_min: '0',
					y_max: '100',
					number_format: '%5.1lf%%',
					data: {
						instances: { percent: [ 'npu0', 'pbuf_default', 'pbuf_ocm' ] },
						options: {
							percent_npu0:         { color: '00cc00', title: 'NPU Core 0' },
							percent_pbuf_default: { color: '0066ff', title: 'PBUF Default' },
							percent_pbuf_ocm:     { color: 'ff9900', title: 'PBUF OCM' }
						}
					}
				},
				{
					title: '%H: NSS N2H Data Throughput',
					detail: true,
					vlabel: 'Bytes/s',
					number_format: '%5.1lf%sB/s',
					data: {
						instances: { derive: [ 'n2h_rx_bytes', 'n2h_tx_bytes' ] },
						options: {
							derive_n2h_rx_bytes: { color: '00aa00', title: 'N2H RX (NPU->Host)' },
							derive_n2h_tx_bytes: { color: '0066ff', title: 'N2H TX (Host->NPU)' }
						}
					}
				},
				{
					title: '%H: NSS Drops & PBUF Fails',
					detail: true,
					vlabel: 'Events/s',
					number_format: '%5.2lf',
					data: {
						instances: { derive: [ 'n2h_drops', 'pbuf_fails' ] },
						options: {
							derive_n2h_drops:  { color: 'ff0000', title: 'N2H Queue Drops' },
							derive_pbuf_fails: { color: 'ff9900', title: 'PBUF Alloc Fails' }
						}
					}
				}
			];
		}

		if (plugin_instance === 'flows') {
			return [
				{
					title: '%H: NSS PPE & ECM Active Flows',
					vlabel: 'Flows',
					number_format: '%5.0lf',
					data: {
						instances: { gauge: [ 'ppe_v4', 'ppe_v6', 'ppe_total', 'ecm_total' ] },
						options: {
							gauge_ppe_v4:    { color: '3399ff', title: 'PPE IPv4 Flows' },
							gauge_ppe_v6:    { color: 'cc66ff', title: 'PPE IPv6 Flows' },
							gauge_ppe_total: { color: '00cc66', title: 'PPE Total Flows' },
							gauge_ecm_total: { color: 'ff6600', title: 'ECM Total Flows' }
						}
					}
				},
				{
					title: '%H: NSS IPv4 & IPv6 Accelerated Throughput',
					detail: true,
					vlabel: 'Bytes/s',
					number_format: '%5.1lf%sB/s',
					data: {
						instances: { derive: [ 'v4_rx_bytes', 'v4_tx_bytes', 'v6_rx_bytes', 'v6_tx_bytes' ] },
						options: {
							derive_v4_rx_bytes: { color: '00aa00', title: 'IPv4 RX' },
							derive_v4_tx_bytes: { color: '0066ff', title: 'IPv4 TX' },
							derive_v6_rx_bytes: { color: '9933ff', title: 'IPv6 RX' },
							derive_v6_tx_bytes: { color: 'ff9900', title: 'IPv6 TX' }
						}
					}
				},
				{
					title: '%H: ECM TCP / UDP Flow Distribution',
					detail: true,
					vlabel: 'Flows',
					number_format: '%5.0lf',
					data: {
						instances: { gauge: [ 'ecm_tcp', 'ecm_udp' ] },
						options: {
							gauge_ecm_tcp: { color: '0099ff', title: 'ECM TCP' },
							gauge_ecm_udp: { color: '00cc66', title: 'ECM UDP' }
						}
					}
				}
			];
		}

		if (plugin_instance === 'wifili') {
			return [
				{
					title: '%H: NSS Wi-Fi Hardware Offload (wifili)',
					vlabel: 'Packets/s',
					number_format: '%5.1lf%spps',
					data: {
						instances: { derive: [ 'pdev0_rx_pkts', 'pdev0_tx_pkts', 'pdev1_rx_pkts', 'pdev1_tx_pkts' ] },
						options: {
							derive_pdev0_rx_pkts: { color: '00aa00', title: 'PDEV0 RX Delivered' },
							derive_pdev0_tx_pkts: { color: '0066ff', title: 'PDEV0 TX Sent' },
							derive_pdev1_rx_pkts: { color: 'cc66ff', title: 'PDEV1 RX Delivered' },
							derive_pdev1_tx_pkts: { color: 'ff9900', title: 'PDEV1 TX Sent' }
						}
					}
				},
				{
					title: '%H: NSS Wi-Fi Offload Drops & Failures',
					detail: true,
					vlabel: 'Events/s',
					number_format: '%5.2lf',
					data: {
						instances: { derive: [ 'pdev0_drops', 'pdev1_drops' ] },
						options: {
							derive_pdev0_drops: { color: 'ff0000', title: 'PDEV0 Drops/Fails' },
							derive_pdev1_drops: { color: 'ff9900', title: 'PDEV1 Drops/Fails' }
						}
					}
				}
			];
		}

		if (plugin_instance === 'ports') {
			return [
				{
					title: '%H: PPE-NSS Port Redirect TX Offload',
					vlabel: 'Packets/s',
					number_format: '%5.1lf%spps',
					data: {
						instances: { derive: [ 'wan_tx_redirect', 'lan1_tx_redirect', 'lan2_tx_redirect', 'lan3_tx_redirect', 'lan4_tx_redirect' ] },
						options: {
							derive_wan_tx_redirect:  { color: 'ff3300', title: 'wan TX Redirect' },
							derive_lan1_tx_redirect: { color: '0066ff', title: 'lan1 TX Redirect' },
							derive_lan2_tx_redirect: { color: '00aa00', title: 'lan2 TX Redirect' },
							derive_lan3_tx_redirect: { color: '9933ff', title: 'lan3 TX Redirect' },
							derive_lan4_tx_redirect: { color: 'ff9900', title: 'lan4 TX Redirect' }
						}
					}
				},
				{
					title: '%H: PPE-NSS Port FW RX Offload',
					detail: true,
					vlabel: 'Packets/s',
					number_format: '%5.1lf%spps',
					data: {
						instances: { derive: [ 'wan_rx_fw', 'lan1_rx_fw', 'lan2_rx_fw', 'lan3_rx_fw', 'lan4_rx_fw' ] },
						options: {
							derive_wan_rx_fw:  { color: 'ff3300', title: 'wan FW RX' },
							derive_lan1_rx_fw: { color: '0066ff', title: 'lan1 FW RX' },
							derive_lan2_rx_fw: { color: '00aa00', title: 'lan2 FW RX' },
							derive_lan3_rx_fw: { color: '9933ff', title: 'lan3 FW RX' },
							derive_lan4_rx_fw: { color: 'ff9900', title: 'lan4 FW RX' }
						}
					}
				}
			];
		}

		return [];
	}
});
