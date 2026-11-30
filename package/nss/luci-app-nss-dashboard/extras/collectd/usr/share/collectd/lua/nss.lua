local function read_file(path)
	local f = io.open(path, "r")
	if not f then return nil end
	local s = f:read("*a")
	f:close()
	return s
end

local function dispatch(pi, t, ti, val)
	collectd.dispatch_values({
		plugin = "nss",
		plugin_instance = pi,
		type = t,
		type_instance = ti,
		values = { val }
	})
end

local function read_nss()
	-- 1. core: NPU load, PBUF watermarks, N2H throughput & drops
	local cpu = read_file("/sys/kernel/debug/qca-nss-drv/stats/cpu_load_ubi")
	if cpu then
		local c0 = cpu:match("Core 0:%s*Min%s+Avg%s+Max%s+%d+%%%s+(%d+)%%")
		if c0 then dispatch("core", "percent", "npu0", tonumber(c0)) end
		local c1 = cpu:match("Core 1:%s*Min%s+Avg%s+Max%s+%d+%%%s+(%d+)%%")
		if c1 then dispatch("core", "percent", "npu1", tonumber(c1)) end
	end

	local n2h = read_file("/sys/kernel/debug/qca-nss-drv/stats/n2h")
	if n2h then
		local rx_b = tonumber(n2h:match("n2h_rx_byts%s*=%s*(%d+)"))
		local tx_b = tonumber(n2h:match("n2h_tx_byts%s*=%s*(%d+)"))
		local drops = tonumber(n2h:match("n2h_queue_drops%s*=%s*(%d+)"))
		local def_tot = tonumber(n2h:match("n2h_pbuf_def_total_count%s*=%s*(%d+)"))
		local def_free = tonumber(n2h:match("n2h_pbuf_def_free_count%s*=%s*(%d+)"))
		local ocm_tot = tonumber(n2h:match("n2h_pbuf_ocm_total_count%s*=%s*(%d+)"))
		local ocm_free = tonumber(n2h:match("n2h_pbuf_ocm_free_count%s*=%s*(%d+)"))
		local pf1 = tonumber(n2h:match("n2h_pbuf_ocm_alloc_fail_payload%s*=%s*(%d+)")) or 0
		local pf2 = tonumber(n2h:match("n2h_pbuf_ocm_alloc_fail_nopayload%s*=%s*(%d+)")) or 0
		local pf3 = tonumber(n2h:match("n2h_pbuf_def_alloc_fail_payload%s*=%s*(%d+)")) or 0
		local pf4 = tonumber(n2h:match("n2h_pbuf_def_alloc_fail_nopayload%s*=%s*(%d+)")) or 0

		if rx_b then dispatch("core", "derive", "n2h_rx_bytes", rx_b) end
		if tx_b then dispatch("core", "derive", "n2h_tx_bytes", tx_b) end
		if drops then dispatch("core", "derive", "n2h_drops", drops) end
		dispatch("core", "derive", "pbuf_fails", pf1 + pf2 + pf3 + pf4)

		if def_tot and def_tot > 0 and def_free then
			dispatch("core", "percent", "pbuf_default", ((def_tot - def_free) * 100.0) / def_tot)
		end
		if ocm_tot and ocm_tot > 0 and ocm_free then
			dispatch("core", "percent", "pbuf_ocm", ((ocm_tot - ocm_free) * 100.0) / ocm_tot)
		end
	end

	-- 2. flows: PPE flows, ECM flows, IPv4/IPv6 accelerated bytes
	local ppe = read_file("/sys/kernel/debug/qca-nss-drv/stats/ppe/connection")
	if ppe then
		local v4r = tonumber(ppe:match("ppe_v4 routed flows%s*=%s*(%d+)")) or 0
		local v4b = tonumber(ppe:match("ppe_v4 bridge flows%s*=%s*(%d+)")) or 0
		local v6r = tonumber(ppe:match("ppe_v6 routed flows%s*=%s*(%d+)")) or 0
		local v6b = tonumber(ppe:match("ppe_v6 bridge flows%s*=%s*(%d+)")) or 0
		local v4 = v4r + v4b
		local v6 = v6r + v6b
		dispatch("flows", "gauge", "ppe_v4", v4)
		dispatch("flows", "gauge", "ppe_v6", v6)
		dispatch("flows", "gauge", "ppe_total", v4 + v6)
	end

	local ecm = read_file("/sys/kernel/debug/ecm/ecm_db/connection_count_simple")
	if ecm then
		local tcp = tonumber(ecm:match("tcp%s+(%d+)"))
		local udp = tonumber(ecm:match("udp%s+(%d+)"))
		local tot = tonumber(ecm:match("total%s+(%d+)"))
		if tcp then dispatch("flows", "gauge", "ecm_tcp", tcp) end
		if udp then dispatch("flows", "gauge", "ecm_udp", udp) end
		if tot then dispatch("flows", "gauge", "ecm_total", tot) end
	end

	local v4s = read_file("/sys/kernel/debug/qca-nss-drv/stats/ipv4")
	if v4s then
		local rxb = tonumber(v4s:match("ipv4_rx_byts%s*=%s*(%d+)"))
		local txb = tonumber(v4s:match("ipv4_tx_byts%s*=%s*(%d+)"))
		if rxb then dispatch("flows", "derive", "v4_rx_bytes", rxb) end
		if txb then dispatch("flows", "derive", "v4_tx_bytes", txb) end
	end

	local v6s = read_file("/sys/kernel/debug/qca-nss-drv/stats/ipv6")
	if v6s then
		local rxb = tonumber(v6s:match("ipv6_rx_byts%s*=%s*(%d+)"))
		local txb = tonumber(v6s:match("ipv6_tx_byts%s*=%s*(%d+)"))
		if rxb then dispatch("flows", "derive", "v6_rx_bytes", rxb) end
		if txb then dispatch("flows", "derive", "v6_tx_bytes", txb) end
	end

	-- 3. wifili: Wireless hardware offload PDEV 0 / PDEV 1
	local wifili = read_file("/sys/kernel/debug/qca-nss-drv/stats/wifili")
	if wifili then
		for pdev = 0, 1 do
			local rx = tonumber(wifili:match("wifili%[" .. pdev .. "%]_rx_deliverd%s*=%s*(%d+)"))
			local tx = tonumber(wifili:match("wifili%[" .. pdev .. "%]_tx_sent_count%s*=%s*(%d+)"))
			local rdrop = tonumber(wifili:match("wifili%[" .. pdev .. "%]_rx_deliver_drops%s*=%s*(%d+)")) or 0
			local tdrop = tonumber(wifili:match("wifili%[" .. pdev .. "%]_tx_enqueue_drop%s*=%s*(%d+)")) or 0
			local tfail = tonumber(wifili:match("wifili%[" .. pdev .. "%]_tx_hw_enqueue_fail%s*=%s*(%d+)")) or 0
			if rx then dispatch("wifili", "derive", "pdev" .. pdev .. "_rx_pkts", rx) end
			if tx then dispatch("wifili", "derive", "pdev" .. pdev .. "_tx_pkts", tx) end
			if rx or tx then
				dispatch("wifili", "derive", "pdev" .. pdev .. "_drops", rdrop + tdrop + tfail)
			end
		end
	end

	-- 4. ports: PPE-NSS physical port offload
	local ppe_st = read_file("/sys/kernel/debug/qca-ppe-nss/status")
	if ppe_st then
		for line in ppe_st:gmatch("[^\r\n]+") do
			local nd = line:match("netdev=([%w_%-]+)")
			if nd and nd ~= "-" then
				local txr = tonumber(line:match("tx_redirect_pkts=(%d+)"))
				local rxf = tonumber(line:match("rx_fw_pkts=(%d+)"))
				if txr then dispatch("ports", "derive", nd .. "_tx_redirect", txr) end
				if rxf then dispatch("ports", "derive", nd .. "_rx_fw", rxf) end
			end
		end
	end

	return 0
end

collectd.register_read(read_nss)
