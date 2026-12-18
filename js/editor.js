/* 运转计划助手 · 线路数据工坊
 *
 * 纯前端编辑器：所有校验委托规划内核（TP.validateCity），本文件只负责
 * 状态、线路图渲染与交互。提交审核与导出 JSON 分别走 DataApi / 本地下载。
 */
(() => {
  "use strict";

  // ---------------- 小工具 ----------------

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  /** 在 change 事件里重绘容器会移除正在失焦的节点，推迟到事件结束后执行。 */
  const defer = (fn) => setTimeout(fn, 0);
  const safeColor = (c) => (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(c || "")) ? c : "#888888");
  const swatchColor = (c1, c2) => (c2
    ? `linear-gradient(90deg, ${safeColor(c1)} 0 50%, ${safeColor(c2)} 50% 100%) border-box no-repeat`
    : safeColor(c1));
  /** 双色方向："" = 纵向上下分带（磁浮现行画法）；"h" = 横向沿线路一段一色（国铁黑白）。 */
  const color2DirOf = (line) => (String(line?.color2_dir || "").toLowerCase() === "h" ? "h" : "");
  /** 副色虚线叠加在主色轨道上（支线的曲线轨道用，避免逐段断开）。 */
  const DUAL_STEP = 18;
  function dualOverlay(d, color2, width = 12) {
    return `<path d="${d}" fill="none" stroke="${color2}" stroke-width="${width}" `
      + `stroke-linecap="butt" stroke-dasharray="${DUAL_STEP} ${DUAL_STEP}"/>`;
  }
  const toNumber = (v) => (v === "" || v === null || v === undefined ? NaN : Number(v));

  // ---------------- 上下行分离（只写双方向站表） ----------------

  /** 方向停靠站表覆盖了全部方向时，返回方向标签列表；否则返回空数组（非分离线路）。 */
  function splitLabels(line) {
    const stops = line?.direction_stops;
    if (!stops || typeof stops !== "object") return [];
    const labels = Object.keys(stops).filter((label) => Array.isArray(stops[label]) && stops[label].length);
    const declared = (line.directions || []).map((d) => String(d?.label || "")).filter(Boolean);
    const wanted = declared.length ? declared : labels;
    return wanted.length && wanted.every((label) => labels.includes(label)) ? wanted : [];
  }
  const isDirectionSplit = (line) => splitLabels(line).length > 0;

  /**
   * 只写了双方向站表时，拼出编辑用的总站表与区间分钟：
   * 首个方向的站表保持原顺序且终点仍在末尾，其它方向的独有站插在末尾之前；
   * 区间分钟优先取相邻两站在某方向上的实际分钟。
   */
  function deriveFromDirectionStops(stops, minutes, directions) {
    const ordered = (directions || []).map((d) => d.label).filter((label) => stops[label]);
    Object.keys(stops).forEach((label) => { if (!ordered.includes(label)) ordered.push(label); });
    if (!ordered.length) return { stations: [], travel_minutes: [] };
    const primary = stops[ordered[0]];
    const union = primary.slice();
    ordered.slice(1).forEach((label) => {
      stops[label].forEach((station) => { if (!union.includes(station)) union.push(station); });
    });
    const primaryLast = primary[primary.length - 1];
    if (union.length >= 2 && primary.length >= 2 && union[union.length - 1] !== primaryLast) {
      union.splice(union.indexOf(primaryLast), 1);
      union.push(primaryLast);
    }
    const travel = [];
    for (let i = 0; i < union.length - 1; i += 1) {
      const a = union[i];
      const b = union[i + 1];
      let value = null;
      for (const label of ordered) {
        const names = stops[label];
        const position = names.indexOf(a);
        if (position < 0 || names[position + 1] !== b) continue;
        const section = minutes[label] || [];
        if (position < section.length) { value = Number(section[position]); break; }
      }
      travel.push(value === null || !Number.isFinite(value) ? 3 : value);
    }
    return { stations: union, travel_minutes: travel };
  }

  /** 按总站表区间时长求某个停靠站表相邻两站之间的分钟（跳过中间站按区间累加）。 */
  function minutesAlongStops(line, stops) {
    const table = line.stations || [];
    const perSegment = line.travel_minutes || [];
    const out = [];
    for (let i = 0; i < stops.length - 1; i += 1) {
      const a = table.indexOf(stops[i]);
      const b = table.indexOf(stops[i + 1]);
      if (a < 0 || b < 0) { out.push(3); continue; }
      let total = 0;
      for (let k = Math.min(a, b); k < Math.max(a, b); k += 1) {
        const value = Number(perSegment[k]);
        total += Number.isFinite(value) && value > 0 ? value : 3;
      }
      out.push(Math.round(total * 10) / 10);
    }
    return out;
  }

  /**
   * 停靠站表变动后重算某方向的区间分钟：新旧站表里仍相邻的沿用原值，
   * 中间有站被跳过的按原分段累加，新旧站表算不出的才回退到按总站表估算。
   */
  function refineDirectionMinutes(line, ordered, previousStops, previousMinutes) {
    const fallback = minutesAlongStops(line, ordered);
    const pos = new Map(previousStops.map((station, i) => [station, i]));
    return ordered.slice(0, -1).map((station, i) => {
      const next = ordered[i + 1];
      const a = pos.get(station);
      const b = pos.get(next);
      if (a === undefined || b === undefined) return fallback[i];
      const from = Math.min(a, b);
      const to = Math.max(a, b);
      let total = 0;
      for (let k = from; k < to; k += 1) {
        const value = Number(previousMinutes[k]);
        total += Number.isFinite(value) && value > 0 ? value : 0;
      }
      return total > 0 ? Math.round(total * 10) / 10 : fallback[i];
    });
  }

  const palette = ["#2f6feb", "#e23b3b", "#1f8a4c", "#f0a020", "#8b4bd8", "#0c9aa5", "#d4478b", "#5b6472"];

  const DRAFT_PREFIX = "transit-planner-web.draft.";
  const DRAFT_ARCHIVE_PREFIX = "transit-planner-web.draft-archive.";
  const DRAFT_ARCHIVE_LIMIT = 10;
  const LAST_CITY_KEY = "transit-planner-web.editor-city";
  const CONTACT_KEY = "transit-planner-web.editor-contact";

  function fmtMinute(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "—";
    return Number.isInteger(n) ? `${n}′` : `${n.toFixed(1)}′`;
  }

  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  function downloadJson(name, text) {
    const blob = new Blob([text], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${String(name || "city").replace(/[\\/:*?"<>|]/g, "_")}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ---------------- 状态 ----------------

  const state = {
    info: null,
    types: {},
    typeKeys: [],
    cities: [],
    extraCities: [],
    stems: [],
    published: {},
    backend: false,
    cityName: "",
    doc: null,
    baseDoc: null,
    origin: "",
    dirty: false,
    submitted: false,
    existsBuiltin: false,
    selectedLineId: "",
    stationIndex: -1,
    segmentIndex: -1,
    view: "map",
    validating: false,
    validation: null,
    mapMetrics: null,
    dirFlip: {},
  };

  const selectedLine = () => (state.doc?.lines || []).find((line) => line.id === state.selectedLineId) || null;
  const typeLabel = (key) => state.types[key] || key || "未分类";
  const citiesForSelect = () => [...new Set([...state.stems, ...Object.keys(state.published), ...state.extraCities])];
  function addCity(name) {
    if (!name || citiesForSelect().includes(name)) return;
    state.extraCities.push(name);
  }

  // ---------------- 启动 ----------------

  async function boot() {
    try {
      const info = await TP.boot((msg, ratio) => {
        $("boot-msg").textContent = msg;
        $("boot-bar").style.width = `${Math.round(ratio * 100)}%`;
      });
      state.info = info;
      state.types = info.typeLabels || {};
      state.typeKeys = Object.keys(state.types);
      state.published = TP.published || {};
      state.stems = (TP.manifest?.dataFiles || []).map((file) => file.replace(/\.json$/i, ""));
      state.cities = citiesForSelect();

      fillCitySelect();
      fillNewCitySources();
      bindEvents();

      const health = await DataApi.health();
      state.backend = Boolean(health.ok);

      const wantedRaw = new URLSearchParams(location.search).get("city") || readLastCity() || state.cities[0] || "";
      const wanted = state.info?.cityFiles?.[wantedRaw] || wantedRaw;
      let city = state.cities.includes(wanted) ? wanted : "";
      if (!city && wanted && readDraft(wanted)) {
        addCity(wanted);
        fillCitySelect();
        city = wanted;
      }
      if (!city) city = state.cities[0] || "";
      if (city) await loadCity(city);
      else renderAll();

      $("boot").hidden = true;
      $("editor").hidden = false;
      // 编辑器从 hidden 变为可见后再渲染一次，让环线按真实图纸尺寸自适应
      requestAnimationFrame(() => { if (state.doc) renderMap(); });
    } catch (err) {
      document.body.classList.add("err");
      $("boot").classList.add("error");
      $("boot-msg").textContent = `启动失败：${err.message}。请检查网络连接后重试。`;
    }
  }

  function fillCitySelect() {
    state.cities = citiesForSelect();
    $("city-select").innerHTML = state.cities.map((name) => {
      const tags = [];
      if (state.published[name]) tags.push("已审核");
      if (!state.stems.includes(name)) tags.push("社区新建");
      return `<option value="${esc(name)}">${esc(name)}${tags.length ? `（${tags.join(" · ")}）` : ""}</option>`;
    }).join("");
    if (state.cityName) $("city-select").value = state.cityName;
    fillNewCitySources();
  }

  function fillNewCitySources() {
    const sel = $("new-city-source");
    if (!sel) return;
    const sources = [...new Set([...state.stems, ...Object.keys(state.published)])];
    sel.innerHTML = ['<option value="">空白（含 1 条示例线路）</option>']
      .concat(sources.map((name) => `<option value="${esc(name)}">复制：${esc(name)}</option>`))
      .join("");
  }

  function readLastCity() {
    try { return localStorage.getItem(LAST_CITY_KEY) || ""; } catch { return ""; }
  }

  function rememberCity(name) {
    try { localStorage.setItem(LAST_CITY_KEY, name); } catch { /* 隐私模式下忽略 */ }
  }

  // ---------------- 数据加载 / 规范化 ----------------

  function normalizeExpressList(list) {
    return Array.isArray(list)
      ? list.filter((svc) => svc && typeof svc === "object").map((svc, i) => ({
        ...svc,
        id: String(svc.id || `express${i + 1}`),
        name: String(svc.name || "快车"),
        stops: Array.isArray(svc.stops) ? svc.stops.map(String) : [],
        section_minutes: Array.isArray(svc.section_minutes) ? svc.section_minutes.map((v) => toNumber(v)) : [],
        skip_minutes: Number.isFinite(Number(svc.skip_minutes)) ? Number(svc.skip_minutes) : 0.4,
        headway_text: String(svc.headway_text ?? ""),
      }))
      : [];
  }

  function normalizeThroughServices(list) {
    return Array.isArray(list)
      ? list.filter((svc) => svc && typeof svc === "object").map((svc) => ({
        ...svc,
        id: String(svc.id ?? ""),
        name: String(svc.name ?? ""),
        short_name: String(svc.short_name ?? ""),
        type: String(svc.type || "metro"),
        color: String(svc.color || "#888888"),
        color2: String(svc.color2 || ""),
        operator: String(svc.operator || ""),
        headway_rush: Number.isFinite(Number(svc.headway_rush)) ? Number(svc.headway_rush) : 10,
        headway_normal: Number.isFinite(Number(svc.headway_normal)) ? Number(svc.headway_normal) : 15,
        segments: Array.isArray(svc.segments)
          ? svc.segments.filter((seg) => seg && typeof seg === "object").map((seg) => ({
            ...seg,
            line_id: String(seg.line_id ?? ""),
            from_station: String(seg.from_station ?? ""),
            to_station: String(seg.to_station ?? ""),
            reverse: Boolean(seg.reverse),
          }))
          : [],
        express: normalizeExpressList(svc.express),
      }))
      : [];
  }

  function normalizeLine(raw) {
    const line = raw && typeof raw === "object" ? raw : {};
    const normalized = {
      ...line,
      id: String(line.id ?? ""),
      name: String(line.name ?? ""),
      short_name: String(line.short_name ?? ""),
      system: String(line.system ?? ""),
      type: String(line.type || "metro"),
      color: String(line.color || "#888888"),
      color2: String(line.color2 || ""),
      color2_dir: color2DirOf(line),
      operator: String(line.operator || ""),
      stations: Array.isArray(line.stations) ? line.stations.map((s) => String(s ?? "")) : [],
      travel_minutes: Array.isArray(line.travel_minutes) ? line.travel_minutes.map((v) => toNumber(v)) : [],
      headway_rush: Number.isFinite(Number(line.headway_rush)) ? Number(line.headway_rush) : 10,
      headway_normal: Number.isFinite(Number(line.headway_normal)) ? Number(line.headway_normal) : 15,
      first_train: String(line.first_train ?? ""),
      last_train: String(line.last_train ?? ""),
      ring: Boolean(line.ring),
      express: normalizeExpressList(line.express),
      directions: Array.isArray(line.directions)
        ? line.directions.map((d) => ({
          ...d,
          label: String(d?.label ?? ""),
          terminal: d?.terminal ?? null,
          reverse: Boolean(d?.reverse),
        }))
        : [],
    };
    // 上下行分离：规范化双方向站表与各方向区间分钟（供线路图与「上下行停靠站」面板使用）
    const stopsMap = {};
    Object.entries(line.direction_stops && typeof line.direction_stops === "object" ? line.direction_stops : {})
      .forEach(([label, list]) => {
        const names = Array.isArray(list) ? list.map((s) => String(s ?? "")).filter(Boolean) : [];
        if (names.length) stopsMap[String(label)] = names;
      });
    const minutesMap = {};
    const rawMinutes = line.direction_minutes && typeof line.direction_minutes === "object" ? line.direction_minutes : {};
    Object.entries(rawMinutes).forEach(([label, list]) => {
      if (!Array.isArray(list) || !stopsMap[label]) return;
      const cleaned = list.slice(0, Math.max(0, stopsMap[label].length - 1)).map((v) => {
        const n = toNumber(v);
        return Number.isFinite(n) && n >= 0 ? n : 3;
      });
      if (cleaned.length) minutesMap[String(label)] = cleaned;
    });
    if (Object.keys(stopsMap).length) normalized.direction_stops = stopsMap;
    else delete normalized.direction_stops;
    if (Object.keys(minutesMap).length) normalized.direction_minutes = minutesMap;
    else delete normalized.direction_minutes;
    // 只写了双方向站表时，编辑用的总站表由方向站表推导
    if (normalized.stations.length < 2 && isDirectionSplit(normalized)) {
      const derived = deriveFromDirectionStops(stopsMap, minutesMap, normalized.directions);
      if (derived.stations.length) {
        normalized.stations = derived.stations;
        normalized.travel_minutes = derived.travel_minutes;
      }
    }
    // 环线首尾重复记录的闭合站在编辑器中统一去掉，只保留闭合区间的时长
    if (normalized.ring && normalized.stations.length >= 3 && normalized.stations[0] === normalized.stations[normalized.stations.length - 1]) {
      normalized.stations = normalized.stations.slice(0, -1);
      normalized.travel_minutes = normalized.travel_minutes.slice(0, normalized.stations.length);
    }
    // 纵向分带是默认画法，不写进数据文件，避免每条线路都多出一个空字段
    if (!normalized.color2_dir) delete normalized.color2_dir;
    return normalized;
  }

  function normalizeDoc(raw, fallbackName) {
    const doc = raw && typeof raw === "object" ? raw : {};
    const groups = (list) => (Array.isArray(list) ? list.map((g) => (Array.isArray(g) ? g.map(String) : [])).filter((g) => g.length) : []);
    const sharedStations = [...new Set(
      (Array.isArray(doc.combined_shared_stations) ? doc.combined_shared_stations : [])
        .map((station) => String(station ?? "").trim())
        .filter(Boolean),
    )];
    const transferGroups = (list) => (Array.isArray(list) ? list.map((group) => (
      Array.isArray(group) ? group.map((endpoint) => (
        typeof endpoint === "string"
          ? endpoint
          : { station: String(endpoint?.station ?? ""), system: String(endpoint?.system ?? "") }
      )) : []
    )).filter((group) => group.length) : []);
    /** 转乘组规范化：A-B、B-C 且三端系统互异时合并成一组；B、C 同系统时保持两组。 */
    const mergeTransfers = (list) => {
      const endpoints = list.map((group) => group.map((endpoint) => (
        typeof endpoint === "string"
          ? new TPCore.TransferEndpoint({ station: String(endpoint ?? "") })
          : new TPCore.TransferEndpoint({
            station: String(endpoint?.station ?? ""),
            system: String(endpoint?.system ?? ""),
          })
      )));
      return TPCore.mergeTransferGroups(endpoints)
        .map((group) => group.map((endpoint) => (
          endpoint.legacy ? endpoint.station : { station: endpoint.station, system: endpoint.system }
        )));
    };
    const lines = Array.isArray(doc.lines) ? doc.lines.map(normalizeLine) : [];
    const systems = Array.isArray(doc.systems) ? doc.systems.map(String) : [];
    return {
      ...doc,
      city: String(doc.city || fallbackName || "未命名"),
      region: String(doc.region || ""),
      version: String(doc.version || "1.0"),
      systems: [...new Set([...systems, ...lines.map((line) => line.system).filter(Boolean)])],
      lines,
      external_walks: doc.external_walks && typeof doc.external_walks === "object" && !Array.isArray(doc.external_walks)
        ? { ...doc.external_walks }
        : {},
      transfers: mergeTransfers(transferGroups(doc.transfers)),
      aliases: groups(doc.aliases),
      combined_shared_stations: sharedStations,
      station_systems: normalizeStationSystems(doc.station_systems),
      through_services: normalizeThroughServices(doc.through_services),
    };
  }

  /**
   * 导出 / 提交用的文档：上下行分离的线路只写双方向站表与各方向区间分钟，
   * 不再重复写总站表（编辑时用的总站表由 normalizeLine 按方向站表推导）。
   */
  function serializeDoc() {
    if (!state.doc) return null;
    const doc = clone(state.doc);
    (doc.lines || []).forEach((line) => {
      if (!isDirectionSplit(line)) {
        delete line.direction_stops;
        delete line.direction_minutes;
        return;
      }
      const minutes = {};
      splitLabels(line).forEach((label) => {
        const stops = line.direction_stops[label] || [];
        const current = line.direction_minutes?.[label];
        minutes[label] = Array.isArray(current) && current.length === stops.length - 1
          ? current.map((v) => {
            const n = Number(v);
            return Number.isFinite(n) && n >= 0 ? n : 3;
          })
          : minutesAlongStops(line, stops);
      });
      line.direction_minutes = minutes;
      delete line.stations;
      delete line.travel_minutes;
    });
    return doc;
  }

  /** 强互通系统：只登记车站名称、没有线路数据的系统（如广东城际、国家铁路）。 */
  function normalizeStationSystems(raw) {
    const entries = [];
    if (Array.isArray(raw)) {
      raw.forEach((item) => {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          entries.push([String(item.name ?? ""), item]);
        }
      });
    } else if (raw && typeof raw === "object") {
      entries.push(...Object.entries(raw));
    }
    return entries
      .map(([name, value]) => {
        const list = Array.isArray(value) ? value : (Array.isArray(value?.stations) ? value.stations : []);
        return {
          name: String(name ?? "").trim(),
          type: String((Array.isArray(value) ? "" : value?.type) ?? "").trim(),
          stations: [...new Set(list.map((s) => String(s ?? "").trim()).filter(Boolean))],
        };
      })
      .filter((item) => item.name);
  }

  async function loadCity(name) {
    if (!name) return;
    const res = await TP.cityJson(name);
    let doc = null;
    let origin = state.published[name] ? "override" : "builtin";
    let restoredFromDraft = false;
    if (res.ok) {
      doc = normalizeDoc(res.city, name);
    } else {
      // 尚未提交的新城市没有数据文件，只能从本地草稿恢复
      const draft = readDraft(name);
      if (!draft?.doc) {
        toast(res.error || `无法读取「${name}」`);
        $("city-select").value = state.cityName;
        return;
      }
      doc = normalizeDoc(draft.doc, name);
      origin = "draft";
      restoredFromDraft = true;
    }
    state.cityName = name;
    state.doc = doc;
    state.baseDoc = res.ok ? clone(doc) : null;
    state.dirFlip = {};
    state.origin = origin;
    state.existsBuiltin = state.stems.includes(name);
    state.dirty = restoredFromDraft;
    state.submitted = false;
    state.validation = null;
    state.selectedLineId = doc.lines[0]?.id || "";
    state.stationIndex = -1;
    state.segmentIndex = -1;
    $("city-select").value = name;
    rememberCity(name);
    history.replaceState(null, "", `?city=${encodeURIComponent(name)}`);

    renderAll();
    if (!restoredFromDraft && !offerDraft(name)) offerDraftArchives(name);
    if (!state.backend && $("banner").hidden) {
      showBanner("在线审核未启用：仍可编辑并导出数据文件；连接审核服务后即可匿名提交审核。", [], "info");
    }
    scheduleValidate();
  }

  // ---------------- 本地草稿 ----------------

  const draftKey = (name) => `${DRAFT_PREFIX}${name}`;
  const draftArchiveKey = (name) => `${DRAFT_ARCHIVE_PREFIX}${name}`;

  function readDraft(name) {
    try { return JSON.parse(localStorage.getItem(draftKey(name)) || "null"); } catch { return null; }
  }

  function clearDraft(name) {
    try { localStorage.removeItem(draftKey(name)); } catch { /* 忽略 */ }
  }

  const draftTimeText = (time) => new Date(Number(time) || Date.now()).toLocaleString("zh-CN");

  /** 线上数据的更新时间：社区审核版用生效时间，内置数据用数据清单的同步时间。 */
  function officialUpdatedAt(name) {
    const updatedAt = Date.parse(state.published[name]?.updatedAt || "");
    if (Number.isFinite(updatedAt)) return updatedAt;
    const syncedAt = Date.parse(TP.manifest?.syncedAt || "");
    return Number.isFinite(syncedAt) ? syncedAt : 0;
  }

  /** 数据指纹：只保存摘要，用来判断草稿依据的线路库是否还是当前版本。 */
  function docSignature(doc) {
    if (!doc) return "";
    const text = JSON.stringify(doc);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
      hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
    }
    return `${text.length.toString(36)}-${hash.toString(36)}`;
  }

  /**
   * 草稿是否基于已被替换的线路库。
   * 有基线指纹的草稿按内容比对；旧版草稿没有指纹，只能用保存时间与数据更新时间粗略判断。
   */
  function draftOutdated(name, draft) {
    if (!state.baseDoc) return false;
    if (typeof draft.baseSig === "string") {
      return Boolean(draft.baseSig) && draft.baseSig !== docSignature(state.baseDoc);
    }
    const updated = officialUpdatedAt(name);
    const saved = Number(draft.savedAt) || 0;
    return Boolean(updated && saved && saved < updated);
  }

  function readDraftArchives(name) {
    try {
      const list = JSON.parse(localStorage.getItem(draftArchiveKey(name)) || "[]");
      return Array.isArray(list) ? list.filter((item) => item && item.doc) : [];
    } catch {
      return [];
    }
  }

  /** 把旧草稿移出草稿位、留在存档里：线路库更新后旧更改不能套用到新数据上。 */
  function archiveDraft(name, draft, reason) {
    const entry = {
      id: `${draft.savedAt || Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      savedAt: Number(draft.savedAt) || Date.now(),
      archivedAt: Date.now(),
      reason,
      doc: draft.doc,
    };
    const list = [entry, ...readDraftArchives(name)].slice(0, DRAFT_ARCHIVE_LIMIT);
    try { localStorage.setItem(draftArchiveKey(name), JSON.stringify(list)); } catch { /* 容量不足时不影响继续编辑 */ }
    return entry;
  }

  function clearDraftArchives(name) {
    try { localStorage.removeItem(draftArchiveKey(name)); } catch { /* 忽略 */ }
  }

  function downloadDraftArchive(name, draft) {
    downloadJson(`${name}-旧草稿存档`, JSON.stringify(draft.doc, null, 2));
    toast("已下载旧草稿存档");
  }

  function persistDraft() {
    if (!state.doc) return;
    try {
      localStorage.setItem(draftKey(state.cityName), JSON.stringify({
        savedAt: Date.now(),
        baseSig: docSignature(state.baseDoc),
        doc: state.doc,
      }));
    } catch { /* 容量不足时忽略 */ }
  }

  const persistDraftSoon = debounce(persistDraft, 500);

  /**
   * 打开城市后处理本地草稿（返回是否已显示提示条）。
   * 线路库已更新时把旧草稿自动存档，避免旧更改覆盖新数据。
   */
  function offerDraft(name) {
    const draft = readDraft(name);
    if (!draft?.doc) return false;
    if (JSON.stringify(draft.doc) === JSON.stringify(state.doc)) {
      clearDraft(name);
      return false;
    }
    if (draftOutdated(name, draft)) {
      archiveDraft(name, draft, "线路库已更新");
      clearDraft(name);
      showBanner(`检测到「${name}」线路库已更新：${draftTimeText(draft.savedAt)} 保存的旧草稿已自动存档，不会覆盖最新数据。`, [
        { label: "下载旧草稿", onClick: () => downloadDraftArchive(name, draft) },
        { label: "关闭", onClick: clearBanner },
      ], "info");
      return true;
    }
    const when = draftTimeText(draft.savedAt);
    showBanner(`发现本地在 ${when} 保存、尚未提交的草稿。`, [
      {
        label: "恢复草稿",
        cls: "primary",
        onClick: () => {
          state.doc = normalizeDoc(draft.doc, name);
          state.origin = "draft";
          state.dirty = true;
          state.selectedLineId = state.doc.lines.some((line) => line.id === state.selectedLineId)
            ? state.selectedLineId
            : state.doc.lines[0]?.id || "";
          state.stationIndex = -1;
          state.segmentIndex = -1;
          clearBanner();
          renderAll();
          scheduleValidate();
          toast("已恢复本地草稿");
        },
      },
      {
        label: "丢弃草稿",
        onClick: () => {
          clearDraft(name);
          clearBanner();
          toast("已丢弃本地草稿");
        },
      },
    ]);
    return true;
  }

  /** 有因数据更新而存档的旧草稿时提示一次，方便找回或清理。 */
  function offerDraftArchives(name) {
    const archives = readDraftArchives(name);
    if (!archives.length) return false;
    showBanner(`「${name}」有 ${archives.length} 份旧草稿因线路库更新而存档（最近 ${draftTimeText(archives[0].archivedAt)}）。`, [
      { label: "下载最近存档", onClick: () => downloadDraftArchive(name, archives[0]) },
      {
        label: "清除存档",
        onClick: () => {
          clearDraftArchives(name);
          clearBanner();
          toast("已清除旧草稿存档");
        },
      },
      { label: "关闭", onClick: clearBanner },
    ], "info");
    return true;
  }

  // ---------------- 提示条 ----------------

  function showBanner(text, actions = [], kind = "") {
    const box = $("banner");
    box.className = `ed-banner${kind ? ` ${kind}` : ""}`;
    box.innerHTML = `<span class="msg">${esc(text)}</span><div class="spacer"></div>${actions.map((action, i) => (
      action.href
        ? `<a class="ed-banner-link" href="${esc(action.href)}">${esc(action.label)}</a>`
        : `<button type="button" class="${action.cls || ""}" data-banner-action="${i}">${esc(action.label)}</button>`
    )).join("")}`;
    box.hidden = false;
    box.querySelectorAll("[data-banner-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const action = actions[Number(btn.dataset.bannerAction)];
        if (action?.onClick) action.onClick();
      });
    });
  }

  function clearBanner() {
    $("banner").hidden = true;
    $("banner").innerHTML = "";
  }

  // ---------------- 渲染：总览 ----------------

  function renderAll() {
    renderState();
    renderLineList();
    renderWorkspace();
    renderCityMeta();
    renderSystemMeta();
    renderStationSystemMeta();
    renderGroupMeta();
    renderThroughEditor();
    renderWalkMeta();
    renderValidation();
  }

  function renderState() {
    const el = $("ed-state");
    if (!state.doc) {
      el.textContent = "—";
      el.className = "ed-state";
      return;
    }
    if (state.dirty) {
      el.textContent = "● 有未提交修改";
      el.className = "ed-state dirty";
    } else if (state.submitted) {
      el.innerHTML = '已提交，等待审核 <span class="ico ico-mono" style="--icon:url(assets/icons/check.svg)" aria-hidden="true"></span>';
      el.className = "ed-state submitted";
    } else {
      el.textContent = state.published[state.cityName] ? "已同步社区审核版" : "已同步内置数据";
      el.className = "ed-state";
    }
  }

  function originLabel() {
    const published = state.published[state.cityName];
    if (state.origin === "draft") return "本地草稿（尚未提交）";
    if (state.origin === "new") return "新建城市（尚未提交）";
    if (state.origin === "upload") return "上传的数据文件（尚未提交）";
    if (published) return `社区审核版 · ${published.updatedAt ? new Date(published.updatedAt).toLocaleString("zh-CN") : "已通过"}`;
    return "内置数据";
  }

  function miniMap(line) {
    const stations = line.stations || [];
    const color = safeColor(line.color);
    if (line.ring && ringSize(line) >= 3) {
      const dots = [17, 29, 41].map((x) => `<circle cx="${x}" cy="3.5" r="1.2" fill="#fff" stroke="${color}" stroke-width="1"/>`).join("")
        + [17, 29, 41].map((x) => `<circle cx="${x}" cy="10.5" r="1.2" fill="#fff" stroke="${color}" stroke-width="1"/>`).join("");
      return `<svg class="mini" viewBox="0 0 58 14" aria-hidden="true"><rect x="5" y="2.5" width="48" height="9" rx="4.5" fill="none" stroke="${color}" stroke-width="2.2"/>${dots}</svg>`;
    }
    const shown = stations.slice(0, 14);
    const count = Math.max(shown.length, 2);
    const width = 58;
    const height = 14;
    const pad = 3;
    const gap = (width - pad * 2) / (count - 1);
    const dots = shown.map((_, i) => `<circle cx="${(pad + i * gap).toFixed(1)}" cy="7" r="1.8" fill="#fff" stroke="${color}" stroke-width="1.2"/>`).join("");
    return `<svg class="mini" viewBox="0 0 ${width} ${height}" aria-hidden="true"><line x1="${pad}" y1="7" x2="${width - pad}" y2="7" stroke="${color}" stroke-width="3" stroke-linecap="round"/>${dots}</svg>`;
  }

  /** 当前城市的分组（主线 + 其支线合并为一条）。 */
  function lineGroups() {
    return window.LineBranches.groupLines(state.doc?.lines || []);
  }

  /** 选中线路所属的分组（选中的是支线时同样返回主线分组）。 */
  function selectedGroup() {
    const line = selectedLine();
    if (!line) return null;
    return window.LineBranches.groupOf(state.doc?.lines || [], line.id);
  }

  function renderLineList() {
    const lines = state.doc?.lines || [];
    const groups = lineGroups();
    $("line-count").textContent = lines.length === groups.length
      ? `${lines.length} 条`
      : `${groups.length} 条（含 ${lines.length - groups.length} 条支线）`;
    if (!lines.length) {
      $("line-list").innerHTML = `<p class="hint" style="padding:10px">还没有线路，点击右上角「＋」新增。</p>`;
      return;
    }
    const current = selectedLine();
    const inGroup = (group) => group.main.id === current?.id
      || group.branches.some((branch) => branch.id === current?.id);
    $("line-list").innerHTML = groups.map((group) => {
      const main = group.main;
      const count = window.LineBranches.groupStationCount(group);
      const branchNote = group.branches.length
        ? ` · 含 ${group.branches.length} 条支线 · ${esc(window.LineBranches.groupShape(group))}`
        : "";
      return `
      <div class="ed-line-item${inGroup(group) ? " active" : ""}${group.branches.length ? " has-branch" : ""}" data-id="${esc(main.id)}" role="button" tabindex="0" aria-label="${esc(main.name || "未命名线路")}">
        <span class="ed-line-mini">${group.branches.length ? miniMapGroup(group) : miniMap(main)}</span>
        <span class="ed-line-info">
          <span class="ed-line-name">${esc(main.name || "未命名线路")}</span>
          <span class="ed-line-sub">${esc(typeLabel(main.type))}${main.system ? ` · ${esc(main.system)}` : ""} · ${main.ring ? ringSize(main) : count} 站${main.ring ? " · 环线" : ""}${branchNote}</span>
        </span>
        <span class="ed-line-ops">
          <button type="button" class="ghost" data-move="-1" title="上移">↑</button>
          <button type="button" class="ghost" data-move="1" title="下移">↓</button>
          <button type="button" class="ghost danger" data-del="1" title="${group.branches.length ? "删除线路及其支线" : "删除线路"}">✕</button>
        </span>
      </div>`;
    }).join("");
  }

  /** 分组缩略图：主线水平，支线从分叉点斜向引出。 */
  function miniMapGroup(group) {
    const color = safeColor(group.main.color);
    const height = 22;
    const nodes = [];
    const run = window.LineBranches.longestCommonRun(group.main, group.branches[0]);
    const branchHeadBefore = run.bStart > 0;
    for (let k = 0; k < 4; k += 1) {
      nodes.push({ x: 8 + k * 10, y: 15 });
    }
    if (branchHeadBefore) nodes.push({ x: 8, y: 4 });
    else nodes.push({ x: 48, y: 4 });
    const path = branchHeadBefore
      ? `M8 4 L18 15 L38 15`
      : `M18 15 L28 4 L38 4`;
    const dots = nodes.map((node) => `<circle cx="${node.x}" cy="${node.y}" r="1.6" fill="#fff" stroke="${color}" stroke-width="1.2"/>`).join("");
    return `<svg class="mini" viewBox="0 0 58 ${height}" aria-hidden="true">
      <line x1="8" y1="15" x2="48" y2="15" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>
      <path d="${path}" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
      ${dots}
    </svg>`;
  }

  function renderWorkspace() {
    const line = selectedLine();
    const group = selectedGroup();
    const groupSuffix = group?.branches.length && group.main.id === line?.id
      ? `（含 ${group.branches.length} 条支线）`
      : "";
    $("line-title").textContent = line ? `${line.name || "未命名线路"} · 线路图${groupSuffix}` : "线路图";
    renderMapToolbar();
    renderMap();
    renderStationEditor();
    renderProps();
  }

  function renderMapToolbar() {
    const line = selectedLine();
    const box = $("map-toolbar");
    if (!line) {
      box.innerHTML = `<span class="hint">${state.doc?.lines.length ? "从左侧选择一条线路" : "还没有线路，先新增一条"}</span>`;
      return;
    }
    const segments = segmentCount(line);
    const stationCount = line.ring ? ringSize(line) : line.stations.length;
    box.innerHTML = `
      <span class="line-chip"><i style="background:${line.color2 ? `linear-gradient(90deg, ${safeColor(line.color)} 0 50%, ${safeColor(line.color2)} 50% 100%) border-box no-repeat` : safeColor(line.color)}"></i>${esc(line.name || "未命名线路")}</span>
      <span class="hint">${esc(typeLabel(line.type))} · ${stationCount} 站 · ${segments} 段</span>
      <div class="spacer"></div>
      <button type="button" data-tool="add-station" title="在线路末端添加一个车站">＋ 末尾加站</button>
      <button type="button" data-tool="fill" title="为缺失的区间补上默认 3 分钟">补齐区间时长</button>
      <button type="button" data-tool="reverse" title="把站表与区间顺序整体倒过来">反向站表</button>
      <button type="button" data-tool="dirs" title="按当前站表重新生成两个方向">重建方向</button>`;
  }

  /** 粗略估算站名在 SVG 里的渲染宽度：中日韩字符按 1 字宽，拉丁字符按半字宽。 */
  function estimateTextWidth(text, fontSize) {
    let units = 0;
    for (const ch of String(text ?? "")) {
      units += /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 1 : 0.55;
    }
    return units * fontSize;
  }

  /** 45° 倾斜的站名从站点向左上方展开，左侧留白按最长站名估算，避免站名被图纸边缘裁掉。 */
  function tiltPadLeft(names, base = 64) {
    const longest = names.reduce((w, name) => Math.max(w, estimateTextWidth(name, 14)), 0);
    return Math.min(220, Math.max(base, Math.round(longest * 0.72) + 28));
  }

  /** 折线转角处用二次贝塞尔做圆角，返回 SVG path 的 d 属性。 */
  function roundedPolyline(points, radius) {
    if (!points || points.length < 2) return "";
    const d = [`M${points[0].x} ${points[0].y}`];
    for (let i = 1; i < points.length - 1; i += 1) {
      const prev = points[i - 1];
      const cur = points[i];
      const next = points[i + 1];
      const lenIn = Math.hypot(cur.x - prev.x, cur.y - prev.y);
      const lenOut = Math.hypot(next.x - cur.x, next.y - cur.y);
      if (lenIn < 0.5 || lenOut < 0.5) {
        d.push(`L${cur.x} ${cur.y}`);
        continue;
      }
      const r = Math.min(radius, lenIn / 2, lenOut / 2);
      const ax = cur.x - ((cur.x - prev.x) / lenIn) * r;
      const ay = cur.y - ((cur.y - prev.y) / lenIn) * r;
      const bx = cur.x + ((next.x - cur.x) / lenOut) * r;
      const by = cur.y + ((next.y - cur.y) / lenOut) * r;
      d.push(`L${ax} ${ay}`);
      d.push(`Q${cur.x} ${cur.y} ${bx} ${by}`);
    }
    const last = points[points.length - 1];
    d.push(`L${last.x} ${last.y}`);
    return d.join(" ");
  }

  function interchangeSet(line) {
    const set = new Set();
    (state.doc?.lines || []).forEach((other) => {
      if (other.id === line.id) return;
      (other.stations || []).forEach((station) => set.add(station));
    });
    return set;
  }

  /** 环线的真实站数：站表首尾重复记录闭合站时，去重后少 1 站。 */
  function ringSize(line) {
    const n = (line.stations || []).length;
    if (line.ring && n >= 2 && line.stations[0] === line.stations[n - 1]) return n - 1;
    return n;
  }

  /** 需要编辑的区间数：环线包含「末站 → 首站」的闭合区间。 */
  function segmentCount(line) {
    if (line.ring) return Math.max(0, ringSize(line));
    return Math.max(0, (line.stations || []).length - 1);
  }

  function prevSegmentIndex(line, i) {
    if (line.ring) {
      const m = ringSize(line);
      return m > 0 ? (i - 1 + m) % m : -1;
    }
    return i > 0 ? i - 1 : -1;
  }

  function nextSegmentIndex(line, i) {
    if (line.ring) {
      const m = ringSize(line);
      return i >= 0 && i < m ? i : -1;
    }
    return i < (line.stations || []).length - 1 ? i : -1;
  }

  /** 第 i 段的两端站名（环线包含「末站 → 首站」的闭合区间）。 */
  function segmentStations(line, index) {
    const stations = line?.stations || [];
    if (!stations.length || index < 0 || index >= segmentCount(line)) return null;
    if (line.ring) {
      const m = ringSize(line);
      if (m < 2) return null;
      return { from: stations[index], to: stations[(index + 1) % m] };
    }
    if (index + 1 >= stations.length) return null;
    return { from: stations[index], to: stations[index + 1] };
  }

  /** 在一条线路中查找同名区间（先同向、再反向）；找不到返回 -1。 */
  function findSegmentIndex(line, from, to) {
    const total = segmentCount(line);
    for (let i = 0; i < total; i += 1) {
      const seg = segmentStations(line, i);
      if (!seg) continue;
      if (seg.from === from && seg.to === to) return i;
    }
    for (let i = 0; i < total; i += 1) {
      const seg = segmentStations(line, i);
      if (!seg) continue;
      if (seg.from === to && seg.to === from) return i;
    }
    return -1;
  }

  /** 与第 i 段物理相同的同组线路（主线 / 支线）。 */
  function sharedSegmentLines(line, index) {
    const seg = segmentStations(line, index);
    if (!seg) return [];
    const group = window.LineBranches.groupOf(state.doc?.lines || [], line.id);
    const members = group ? [group.main, ...group.branches] : [line];
    return members.filter((member) => member !== line && findSegmentIndex(member, seg.from, seg.to) >= 0);
  }

  /** 写入区间时长；共线段同时写入主线与支线，保持两者一致。 */
  function setSegmentMinutes(line, index, value) {
    if (!line || index < 0 || index >= segmentCount(line)) return;
    line.travel_minutes[index] = value;
    const seg = segmentStations(line, index);
    if (!seg) return;
    const group = window.LineBranches.groupOf(state.doc?.lines || [], line.id);
    const members = group ? [group.main, ...group.branches] : [line];
    members.forEach((member) => {
      if (member === line) return;
      const j = findSegmentIndex(member, seg.from, seg.to);
      if (j >= 0) member.travel_minutes[j] = value;
    });
  }

  function renderMap() {
    const map = $("map");
    const line = selectedLine();
    state.mapMetrics = null;
    if (!line) {
      map.innerHTML = `<p class="empty">${state.doc?.lines.length ? "从左侧选择一条线路，开始编辑线路图。" : "还没有线路，点击左侧「＋」新增。"}</p>`;
      return;
    }
    if (line.ring && ringSize(line) >= 3) {
      renderRingMap(line);
      return;
    }
    const group = selectedGroup();
    if (isDirectionSplit(line) && !group?.branches.length) {
      renderSplitMap(line);
      return;
    }
    if (group?.branches.length) renderBranchMap(group);
    else renderLinearMap(line);
  }

  /**
   * 带支线的线路图：
   * 主线水平作为主干；支线在「分离车站之后的那一段区间」伸出，抬到一条平行轨道后
   * 与主线平行运行，站序与支线站表一致。
   * 若支线在主干之前另有车站（两头分叉），则在「汇入车站之前的那一段区间」斜向汇入主干。
   */
  function renderBranchMap(group) {
    const map = $("map");
    const main = group.main;
    const mainStations = main.stations || [];
    const interchanges = interchangeSet(main);
    group.branches.forEach((branch) => {
      (branch.stations || []).forEach((station) => interchanges.add(station));
    });
    const color = safeColor(main.color);
    const color2 = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(main.color2 || "") ? main.color2 : "";

    let maxStations = mainStations.length;
    group.branches.forEach((branch) => {
      maxStations = Math.max(maxStations, (branch.stations || []).length);
    });
    const gap = maxStations > 30 ? 58 : maxStations > 22 ? 70 : maxStations > 14 ? 86 : maxStations > 8 ? 104 : 124;
    // 支线轨道的偏移量（也是 45° 岔出段的水平投影长度）与岔出后的夹直线长度
    const trackOffset = Math.min(168, Math.max(110, Math.round(gap * 1.1)));
    const stub = Math.max(16, Math.round(gap * 0.26));
    const forkCols = Math.max(1, Math.ceil((trackOffset + stub) / gap));

    // 每条支线：公共区段沿用主干坐标，独有车站排在平行轨道的网格上
    const branchGeom = new Map(); // branchId -> { nodes: Map(station -> {x, y}), before, after, ... }
    let minIdx = 0;   // 允许出现负的“主线列号”（支线在主干左侧延伸）
    let maxIdx = mainStations.length - 1;
    group.branches.forEach((branch) => {
      const run = window.LineBranches.longestCommonRun(main, branch);
      const stations = branch.stations || [];
      const beforeCount = run.bStart;
      const afterStart = run.bStart + run.length;
      const afterCount = stations.length - afterStart;
      const nodes = new Map();
      // 汇入主干前的那几站：从「汇入站之前 forkCols 列」往左排（留出 45° 汇入段与夹直线）
      for (let k = 0; k < beforeCount; k += 1) {
        const column = run.aStart - forkCols - beforeCount + k;
        minIdx = Math.min(minIdx, column);
        nodes.set(stations[k], { column, y: -trackOffset });
      }
      // 从主干分离出去的那几站：从「分离站之后 forkCols 列」往右排（留出 45° 岔出段与夹直线）
      for (let k = 0; k < afterCount; k += 1) {
        const column = run.aStart + run.length - 1 + forkCols + k;
        maxIdx = Math.max(maxIdx, column);
        nodes.set(stations[afterStart + k], { column, y: -trackOffset });
      }
      branchGeom.set(branch.id, {
        run,
        nodes,
        beforeCount,
        afterCount,
        afterStart,
      });
    });

    const padL = tiltPadLeft(mainStations.concat(...group.branches.map((branch) => branch.stations || [])));
    const shiftX = padL - minIdx * gap; // 列号为 0 时的 x 位置（含左侧延伸的补偿）
    const xAt = (column) => shiftX + column * gap;
    const xMain = mainStations.map((_, i) => xAt(i));
    // 支线站名放在支线轨道上侧（45° 倾斜），顶部要留出站名的高度
    const topPad = 132;
    const spineY = topPad + trackOffset + 26;
    const trackY = spineY - trackOffset;
    const width = Math.max(xAt(maxIdx) + 120, 620);
    const height = spineY + 170;

    const parts = [];
    parts.push(`<line id="drag-marker" x1="0" y1="0" x2="0" y2="${height}" class="drag-marker" style="opacity:0"/>`);
    const dirLabels = (main.directions || []).map((d) => d.label).filter(Boolean);
    parts.push(`<text x="${padL}" y="26" class="dir-text">${esc(dirLabels.join("  /  ") || "（尚未生成方向）")}${group.branches.length ? "  ·  含支线" : ""}</text>`);

    // 主干
    if (mainStations.length >= 2) {
      const x0 = xMain[0];
      const x1 = xMain[xMain.length - 1];
      if (color2 && color2DirOf(main) === "h") {
        parts.push(`<rect x="${x0}" y="${spineY - 6}" width="${x1 - x0}" height="12" rx="6" fill="${color}"/>`);
        for (let i = 1; i < mainStations.length - 1; i += 2) {
          parts.push(`<rect x="${xMain[i]}" y="${spineY - 5}" width="${xMain[i + 1] - xMain[i]}" height="10" fill="${color2}"/>`);
        }
      } else if (color2) {
        parts.push(`<rect x="${x0}" y="${spineY - 6}" width="${x1 - x0}" height="6" rx="3" fill="${color}"/>`);
        parts.push(`<rect x="${x0}" y="${spineY}" width="${x1 - x0}" height="6" rx="3" fill="${color2}"/>`);
      } else {
        parts.push(`<rect x="${x0}" y="${spineY - 6}" width="${x1 - x0}" height="12" rx="6" fill="${color}"/>`);
      }
    }

    // 支线：平行轨道 + 分离/汇入主干的两段连接线
    group.branches.forEach((branch) => {
      const stations = branch.stations || [];
      if (stations.length < 2) return;
      const geom = branchGeom.get(branch.id);
      const pointOf = (index) => {
        const station = stations[index];
        const custom = geom.nodes.get(station);
        if (custom) return { x: xAt(custom.column), y: trackY, column: custom.column };
        const mainIdx = mainStations.indexOf(station);
        return { x: xAt(mainIdx), y: spineY, column: mainIdx };
      };
      const points = stations.map((_, index) => pointOf(index));
      const stroke = `stroke="${color}" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"`;
      // 双色「横向」时支线轨道在主色上叠一层副色虚线，保证曲线与转角不断开
      const dualColor = color2 && color2DirOf(main) === "h" ? color2 : "";
      const trackPath = (d) => (dualColor
        ? `<path d="${d}" fill="none" ${stroke} opacity="0.95"/>${dualOverlay(d, dualColor)}`
        : `<path d="${d}" fill="none" ${stroke} opacity="0.95"/>`);

      // 分离/汇入段：以 45° 斜线接入平行轨道（转角为圆角），斜线两端留夹直线再到达车站
      const run = geom.run;
      const radius = Math.max(18, Math.min(34, gap * 0.32));
      if (geom.afterCount) {
        const lastShared = run.aStart + run.length - 1;
        const depart = { x: xAt(lastShared), y: spineY };
        const corner = { x: depart.x + trackOffset, y: trackY };
        geom.departCornerX = corner.x;
        const path = roundedPolyline([depart, corner, ...points.slice(run.bStart + run.length)], radius);
        parts.push(trackPath(path));
      }
      if (geom.beforeCount) {
        const merge = { x: xAt(run.aStart), y: spineY };
        const corner = { x: merge.x - trackOffset, y: trackY };
        geom.mergeCornerX = corner.x;
        const path = roundedPolyline([...points.slice(0, geom.beforeCount), corner, merge], radius);
        parts.push(trackPath(path));
      }

      // 没有连接段时（理论上不会出现），平行轨道仍按直线补上
      if (!geom.afterCount && !geom.beforeCount && points.length >= 2) {
        const d = `M${points[0].x} ${trackY} L${points[points.length - 1].x} ${trackY}`;
        parts.push(trackPath(d));
      }

      // 支线区间时长（含连接段）；共线区间的时长由主线胶囊显示，避免出现两个圆角矩形
      const sharedEnd = run.bStart + run.length - 1;
      for (let i = 0; i < points.length - 1; i += 1) {
        if (i >= run.bStart && i < sharedEnd) continue;
        const a = points[i];
        const b = points[i + 1];
        const onTrack = a.y === trackY && b.y === trackY;
        // 斜向连接段（分离/汇入）的区间中点与主线区间中点同列，胶囊按中点摆会压住主线胶囊；
        // 这类区间改放到平行轨道一侧的直线段上方：分离段取「转角 → 支线站」，汇入段取「支线站 → 转角」
        const merging = i < run.bStart;
        const stationX = merging ? a.x : b.x;
        const cornerX = merging ? geom.mergeCornerX : geom.departCornerX;
        const hasCorner = Number.isFinite(cornerX);
        // 与支线站保持 32px（胶囊半宽 20 + 站点半径 + 间隙），避免胶囊压住站点圆点
        const mx = !onTrack && hasCorner
          ? (merging
            ? Math.max((cornerX + stationX) / 2, stationX + 32)
            : Math.min((cornerX + stationX) / 2, stationX - 32))
          : (a.x + b.x) / 2;
        // 支线站名占据轨道上侧，胶囊统一放到轨道下侧（两条轨道之间），避开站名
        const my = onTrack || hasCorner ? trackY + 20 : spineY - 26;
        const value = branch.travel_minutes?.[i];
        parts.push(`<g class="seg-label" data-seg="${i}" data-line="${esc(branch.id)}" role="button" tabindex="0" aria-label="${esc(branch.name)} 第 ${i + 1} 段区间时长">
          <rect class="pill" x="${mx - 20}" y="${my - 12}" width="40" height="24" rx="12"/>
          <text class="seg-text" x="${mx}" y="${my + 5}">${esc(fmtMinute(value))}</text>
        </g>`);
      }
    });

    // 主线区间时长 + 插入点
    for (let i = 0; i < mainStations.length - 1; i += 1) {
      const xa = xMain[i];
      const xm = xa + gap / 2;
      const value = main.travel_minutes[i];
      parts.push(`<g class="seg-label" data-seg="${i}" data-line="${esc(main.id)}" role="button" tabindex="0" aria-label="第 ${i + 1} 段区间时长">
        <rect class="pill" x="${xm - 20}" y="${spineY - 44}" width="40" height="24" rx="12"/>
        <text class="seg-text" x="${xm}" y="${spineY - 27}">${esc(fmtMinute(value))}</text>
      </g>`);
      parts.push(`<g class="insert" data-insert="${i + 1}" data-line="${esc(main.id)}" role="button" tabindex="0" aria-label="在第 ${i + 2} 站前插入车站">
        <circle cx="${xm}" cy="${spineY}" r="10"/>
        <path class="plus" d="M${xm - 4.5} ${spineY} h9 M${xm} ${spineY - 4.5} v9"/>
      </g>`);
    }

    // 站点（主线）：支线图的站名统一 45° 倾斜，主线站名放在线路下侧
    const stationNode = (line, stationName, x, y, indexInLine, labelAbove, labelToRight = false) => {
      const isInterchange = interchanges.has(stationName);
      const r = isInterchange ? 10 : 7;
      const selected = line.id === state.selectedLineId && indexInLine === state.stationIndex;
      const labelY = labelAbove ? y - 16 : y + 30;
      const labelRotation = labelAbove ? 45 : -45;
      // 站名默认向左上展开；支线首站改为向右上展开，避免压到分离/汇入的连接线
      const anchorStyle = labelToRight ? ' style="text-anchor:start"' : "";
      return `<g class="station${selected ? " selected" : ""}${isInterchange ? " interchange" : ""}" data-station="${indexInLine}" data-line="${esc(line.id)}" role="button" tabindex="0" aria-label="${esc(stationName)}">
        ${selected ? `<circle class="halo" cx="${x}" cy="${y}" r="${r + 7}"/>` : ""}
        <circle class="node" cx="${x}" cy="${y}" r="${r}" style="stroke:${color}"/>
        <text class="st-name" x="${x}" y="${labelY}"${anchorStyle} transform="rotate(${labelRotation} ${x} ${labelY})">${esc(stationName)}</text>
      </g>`;
    };

    mainStations.forEach((name, i) => {
      parts.push(stationNode(main, name, xMain[i], spineY, i, false));
    });

    group.branches.forEach((branch) => {
      const geom = branchGeom.get(branch.id);
      const afterStart = geom.run.bStart + geom.run.length;
      (branch.stations || []).forEach((name, i) => {
        const custom = geom.nodes.get(name);
        if (!custom) return; // 共线车站已由主线绘制
        const toRight = geom.afterCount > 0 && i === afterStart;
        parts.push(stationNode(branch, name, xAt(custom.column), trackY, i, true, toRight));
      });
    });

    map.innerHTML = `<svg class="ed-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(main.name || "线路")} 支线线路图">${parts.join("")}</svg>`;
    // 拖动排序按列号换算：padL 取第 0 列的 x（支线可在主干左侧延伸）
    state.mapMetrics = { padL: shiftX, gap, y: spineY, width };
  }

  function renderLinearMap(line) {
    const map = $("map");
    const stations = line.stations || [];
    const n = stations.length;
    const gap = n > 30 ? 58 : n > 22 ? 70 : n > 14 ? 86 : n > 8 ? 104 : 124;
    const padL = tiltPadLeft(stations);
    const padR = 104;
    const width = Math.max(padL + padR + Math.max(n - 1, 0) * gap, 560);
    const y = 124;
    const height = 272;
    const color = safeColor(line.color);
    const color2 = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(line.color2 || "") ? line.color2 : "";
    const interchanges = interchangeSet(line);
    const parts = [];

    parts.push(`<line id="drag-marker" x1="0" y1="${y - 48}" x2="0" y2="${y + 48}" class="drag-marker" style="opacity:0"/>`);

    const dirs = (line.directions || []).map((d) => d.label).filter(Boolean);
    parts.push(`<text x="${padL}" y="34" class="dir-text">${esc(dirs.join("  /  ") || "（尚未生成方向）")}</text>`);

    if (n >= 2) {
      const x0 = padL;
      const x1 = padL + (n - 1) * gap;
      // 单向线路：线宽减半，另用箭头指示行进方向
      const oneWay = (line.directions || []).length === 1;
      const sw = oneWay ? 6 : 12;
      const half = sw / 2;
      if (color2 && color2DirOf(line) === "h") {
        parts.push(`<rect x="${x0}" y="${y - half}" width="${x1 - x0}" height="${sw}" rx="${half}" fill="${color}"/>`);
        for (let i = 1; i < n - 1; i += 2) {
          parts.push(`<rect x="${x0 + i * gap}" y="${y - half + 1}" width="${gap}" height="${sw - 2}" fill="${color2}"/>`);
        }
      } else if (color2) {
        parts.push(`<rect x="${x0}" y="${y - 6}" width="${x1 - x0}" height="6" rx="3" fill="${color}"/>`);
        parts.push(`<rect x="${x0}" y="${y}" width="${x1 - x0}" height="6" rx="3" fill="${color2}"/>`);
      } else {
        parts.push(`<rect x="${x0}" y="${y - half}" width="${x1 - x0}" height="${sw}" rx="${half}" fill="${color}"/>`);
      }
      if (oneWay) {
        const backward = Boolean(line.directions?.[0]?.reverse);
        for (let i = 0; i < n - 1; i += 1) {
          if (gap < 22) continue;
          parts.push(trackArrow(padL + (i + 0.5) * gap, y, backward ? "l" : "r", color, sw));
        }
      }
    }

    for (let i = 0; i < n - 1; i += 1) {
      const xa = padL + i * gap;
      const xm = xa + gap / 2;
      const value = line.travel_minutes[i];
      parts.push(`<g class="seg-label" data-seg="${i}" role="button" tabindex="0" aria-label="第 ${i + 1} 段区间时长">
        <rect class="pill" x="${xm - 20}" y="${y - 44}" width="40" height="24" rx="12"/>
        <text class="seg-text" x="${xm}" y="${y - 27}">${esc(fmtMinute(value))}</text>
      </g>`);
      parts.push(`<g class="insert" data-insert="${i + 1}" role="button" tabindex="0" aria-label="在第 ${i + 2} 站前插入车站">
        <circle cx="${xm}" cy="${y}" r="10"/>
        <path class="plus" d="M${xm - 4.5} ${y} h9 M${xm} ${y - 4.5} v9"/>
      </g>`);
    }

    stations.forEach((name, i) => {
      const x = padL + i * gap;
      const isInterchange = interchanges.has(name);
      const r = isInterchange ? 10 : 7;
      const selected = i === state.stationIndex;
      const labelY = y + 30;
      parts.push(`<g class="station${selected ? " selected" : ""}${isInterchange ? " interchange" : ""}" data-station="${i}" role="button" tabindex="0" aria-label="${esc(name)}">
        ${selected ? `<circle class="halo" cx="${x}" cy="${y}" r="${r + 7}"/>` : ""}
        <circle class="node" cx="${x}" cy="${y}" r="${r}" style="stroke:${color}"/>
        <text class="st-name" x="${x}" y="${labelY}" transform="rotate(-45 ${x} ${labelY})">${esc(name)}</text>
      </g>`);
    });

    const appendX = padL + Math.max(n - 1, 0) * gap + (n ? gap * 0.9 : 0);
    parts.push(`<g class="append" data-insert="${n}" role="button" tabindex="0" aria-label="在末尾添加车站">
      <circle cx="${appendX}" cy="${y}" r="13"/>
      <path class="plus" d="M${appendX - 5} ${y} h10 M${appendX} ${y - 5} v10"/>
    </g>`);

    if (!n) {
      parts.push(`<text x="${padL}" y="${y + 54}" class="empty-text">这条线路还没有车站：点击右侧虚线「＋」添加第一站。</text>`);
    }

    map.innerHTML = `<svg class="ed-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(line.name || "线路")} 线路图">${parts.join("")}</svg>`;
    state.mapMetrics = { padL, gap, y, width };
  }

  /**
   * 在轨道上画一个方向箭头：dir = "r" | "l" | "u" | "d"。
   * sw 为所在轨道的线宽：箭头侧向宽度收敛在线宽之内，不溢出线路。
   */
  function trackArrow(x, y, dir, color, sw = 6) {
    const [dx, dy] = { r: [1, 0], l: [-1, 0], u: [0, -1], d: [0, 1] }[dir] || [1, 0];
    const px = -dy;
    const py = dx;
    const side = Math.max(1.4, sw / 2 - 0.8);
    const forward = Math.min(6, sw * 0.9);
    const backward = forward * 0.8;
    const tipX = x + dx * forward;
    const tipY = y + dy * forward;
    const backX = x - dx * backward;
    const backY = y - dy * backward;
    const p1x = backX + px * side;
    const p1y = backY + py * side;
    const p2x = backX - px * side;
    const p2y = backY - py * side;
    return `<path class="track-arrow" d="M${tipX.toFixed(1)} ${tipY.toFixed(1)} L${p1x.toFixed(1)} ${p1y.toFixed(1)} L${p2x.toFixed(1)} ${p2y.toFixed(1)} Z" fill="#fff" stroke="none"/>`;
  }

  /**
   * 把两条方向站表对齐成列：上行站表按行车顺序、下行站表倒序后与上行同向，
   * 同名车站落在同一列，某一方向独有的车站单独占一列。
   */
  function alignSplitColumns(topStops, bottomStops) {
    const reversed = bottomStops.slice().reverse();
    const columns = [];
    let i = 0;
    let j = 0;
    while (i < topStops.length || j < reversed.length) {
      if (i < topStops.length && j < reversed.length && topStops[i] === reversed[j]) {
        columns.push({ top: topStops[i], bottom: reversed[j] });
        i += 1;
        j += 1;
        continue;
      }
      const next = i < topStops.length ? reversed.indexOf(topStops[i], j) : -1;
      if (next >= 0) {
        while (j < next) {
          columns.push({ top: null, bottom: reversed[j] });
          j += 1;
        }
        continue;
      }
      if (i < topStops.length) {
        columns.push({ top: topStops[i], bottom: null });
        i += 1;
        continue;
      }
      columns.push({ top: null, bottom: reversed[j] });
      j += 1;
    }
    return columns;
  }

  /**
   * 上下行分离的线路图：拆成上下两条独立方向的细线路（正常粗细的一半），
   * 各用各的停靠站表，并用箭头指示行进方向；同名车站上下对齐。
   */
  function renderSplitMap(line) {
    const map = $("map");
    const labels = splitLabels(line);
    const topLabel = labels[0];
    const bottomLabel = labels[1] || "";
    const topStops = (line.direction_stops?.[topLabel] || []).slice();
    const bottomStops = bottomLabel ? (line.direction_stops?.[bottomLabel] || []).slice() : [];
    const color = safeColor(line.color);
    const interchanges = interchangeSet(line);
    const columns = alignSplitColumns(topStops, bottomStops);
    const n = columns.length;
    const gap = n > 30 ? 58 : n > 22 ? 70 : n > 14 ? 86 : n > 8 ? 104 : 124;
    const padL = tiltPadLeft([...topStops, ...bottomStops]);
    const padR = 104;
    const width = Math.max(padL + padR + Math.max(n - 1, 0) * gap, 560);
    const yTop = 150;
    const yBottom = yTop + 132;
    const height = yBottom + 190;
    const sw = 6;             // 正常线路为 12：上下行拆分后各取一半
    const parts = [];

    parts.push(`<line id="drag-marker" x1="0" y1="${yTop - 80}" x2="0" y2="${yBottom + 80}" class="drag-marker" style="opacity:0"/>`);
    parts.push(`<text x="${padL}" y="34" class="dir-text">${esc([topLabel, bottomLabel].filter(Boolean).join("  /  "))}  ·  上下行分离</text>`);

    const xAt = (column) => padL + column * gap;
    const unionIndex = (name) => (line.stations || []).indexOf(name);
    const topPoints = [];
    const bottomPoints = [];
    columns.forEach((column, k) => {
      if (column.top) topPoints.push({ x: xAt(k), name: column.top });
      if (column.bottom) bottomPoints.push({ x: xAt(k), name: column.bottom });
    });

    // 轨道：两条细线 + 方向箭头
    const drawTrack = (points, y, dir) => {
      if (points.length < 2) return;
      parts.push(`<line x1="${points[0].x}" y1="${y}" x2="${points[points.length - 1].x}" y2="${y}" stroke="${color}" stroke-width="${sw}" stroke-linecap="round"/>`);
      for (let i = 0; i < points.length - 1; i += 1) {
        const mid = (points[i].x + points[i + 1].x) / 2;
        if (points[i + 1].x - points[i].x < 22) continue;
        parts.push(trackArrow(mid, y, dir > 0 ? "r" : "l", color, sw));
      }
    };
    drawTrack(topPoints, yTop, 1);
    drawTrack(bottomPoints, yBottom, -1);

    // 区间时长胶囊：各方向用自己的区间分钟，放在两条轨道之间（上行在下侧、下行在上侧）
    const drawMinutes = (points, label, below) => {
      const minutes = line.direction_minutes?.[label] || [];
      for (let i = 0; i < minutes.length; i += 1) {
        // 下行轨道的停靠站表按行车顺序记录、画时倒序排列：第 i 段对应列表末尾往前
        const a = below ? points[i] : points[points.length - 1 - i];
        const b = below ? points[i + 1] : points[points.length - 2 - i];
        if (!a || !b) continue;
        const x = (a.x + b.x) / 2;
        const y = below ? yTop + 26 : yBottom - 26;
        const segIndex = findSegmentIndex(line, a.name, b.name);
        parts.push(`<g class="seg-label"${segIndex >= 0 ? ` data-seg="${segIndex}"` : ""} role="button" tabindex="0" aria-label="${esc(label)} 第 ${i + 1} 段区间时长">
          <rect class="pill" x="${(x - 20).toFixed(1)}" y="${(y - 12).toFixed(1)}" width="40" height="24" rx="12"/>
          <text class="seg-text" x="${x.toFixed(1)}" y="${(y + 5).toFixed(1)}">${esc(fmtMinute(minutes[i]))}</text>
        </g>`);
      }
    };
    drawMinutes(topPoints, topLabel, true);
    drawMinutes(bottomPoints, bottomLabel, false);

    // 站点：上行站名在上侧、下行站名在下侧，统一 45° 倾斜
    const stationNode = (name, x, y, above) => {
      const index = unionIndex(name);
      if (index < 0) return "";
      const isInterchange = interchanges.has(name);
      const r = isInterchange ? 8 : 6;
      const selected = index === state.stationIndex;
      const labelY = above ? y - 16 : y + 30;
      const rotation = above ? 45 : -45;
      return `<g class="station${selected ? " selected" : ""}${isInterchange ? " interchange" : ""}" data-station="${index}" data-line="${esc(line.id)}" role="button" tabindex="0" aria-label="${esc(name)}">
        ${selected ? `<circle class="halo" cx="${x}" cy="${y}" r="${r + 7}"/>` : ""}
        <circle class="node" cx="${x}" cy="${y}" r="${r}" style="stroke:${color}"/>
        <text class="st-name" x="${x}" y="${labelY}" transform="rotate(${rotation} ${x} ${labelY})">${esc(name)}</text>
      </g>`;
    };
    topPoints.forEach((point) => parts.push(stationNode(point.name, point.x, yTop, true)));
    bottomPoints.forEach((point) => parts.push(stationNode(point.name, point.x, yBottom, false)));

    map.innerHTML = `<svg class="ed-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(line.name || "线路")} 上下行分离线路图">${parts.join("")}</svg>`;
    // 拆分图按列排版，与总站表下标不一致：禁用拖动排序，点击仍可选中站点
    state.mapMetrics = { padL, gap, y: yTop, width, dragDisabled: true };
  }

  /** 环线：扁平圆角矩形（体育场形），站点上下各一半，区间时长放在环内。 */
  function renderRingMap(line) {
    const map = $("map");
    const stations = line.stations || [];
    const m = ringSize(line);
    const color = safeColor(line.color);
    const color2 = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(line.color2 || "") ? line.color2 : "";
    const interchanges = interchangeSet(line);
    const wrap = $("mapwrap");
    const availH = Math.max(240, (wrap?.clientHeight || 440) - 24);

    // 上下各分一半车站：多出来的一站放在上边
    const topCount = Math.ceil(m / 2);
    const bottomCount = m - topCount;
    const radius = Math.round(Math.min(84, Math.max(46, availH * 0.17)));
    // 与非环线线路一致：按车站数量撑开版面，宽度不足时由图纸区域横向滚动。
    // 站名是水平居中排版的，站距再按最长站名放宽，避免相邻站名相互压字。
    const baseGap = topCount > 30 ? 58 : topCount > 22 ? 70 : topCount > 14 ? 86 : topCount > 8 ? 104 : 124;
    const labelFont = baseGap < 62 ? 11.5 : m > 24 ? 12.5 : 13;
    const widestName = stations.reduce((w, name) => Math.max(w, estimateTextWidth(name, labelFont)), 0);
    const stationGap = Math.min(210, Math.max(baseGap, Math.ceil(widestName + 16)));
    const straight = Math.max(240, (topCount - 1) * stationGap);
    const width = straight + radius * 2;
    const padX = 18;
    const svgW = Math.ceil(width + padX * 2);
    const xLeft = padX;
    const xRight = xLeft + width - radius;

    const topGap = topCount > 1 ? straight / (topCount - 1) : straight;
    const bottomGap = bottomCount > 1 ? straight / (bottomCount - 1) : straight;
    const gap = Math.min(topGap, bottomGap);
    const dense = gap < 62;
    const compact = gap < 52;
    const pillW = compact ? 30 : 40;
    const pillH = compact ? 20 : 24;
    const pillFont = compact ? 10 : 11;
    const pillInset = pillH / 2 + 6;
    const capInset = pillW / 2 + 12;
    const plusR = dense ? 7 : 10;
    const yTop = dense ? 96 : 88;
    const yBottom = yTop + radius * 2;
    const cy = yTop + radius;
    const svgH = Math.ceil(yBottom + (dense ? 46 : 30) + 16);
    const parts = [];

    const pos = [];
    for (let i = 0; i < topCount; i += 1) {
      const t = topCount === 1 ? 0.5 : i / (topCount - 1);
      pos.push({ x: xLeft + radius + t * straight, y: yTop });
    }
    for (let j = 0; j < bottomCount; j += 1) {
      const t = bottomCount === 1 ? 0.5 : j / (bottomCount - 1);
      pos.push({ x: xRight - t * straight, y: yBottom });
    }

    const dirs = (line.directions || []).map((d) => d.label).filter(Boolean);
    parts.push(`<text x="18" y="20" class="dir-text">${esc(dirs.join("  /  ") || "（尚未生成方向）")}</text>`);

    // 轨道：上下两条直线 + 两端半圆，双色时上半圈用主色、下半圈用副色
    // 单向环行：线宽减半，另用箭头指示行进方向
    const oneWay = (line.directions || []).length === 1;
    const sw = oneWay ? 6 : 12;
    if (color2 && color2DirOf(line) === "h") {
      // 横向分段：整圈铺主色，再把隔段的区间内缩 1px 覆盖成副色（一段主色一段副色）
      const ringPath = `M${xLeft + radius} ${yTop} H${xRight} A${radius} ${radius} 0 0 1 ${xRight} ${yBottom} H${xLeft + radius} A${radius} ${radius} 0 0 1 ${xLeft + radius} ${yTop}`;
      parts.push(`<path d="${ringPath}" fill="none" stroke="${color}" stroke-width="${sw}"/>`);
      const sectionElement = (index, strokeStyle) => {
        if (index < topCount - 1) {
          return `<line x1="${pos[index].x.toFixed(1)}" y1="${yTop}" x2="${pos[index + 1].x.toFixed(1)}" y2="${yTop}" ${strokeStyle}/>`;
        }
        if (index === topCount - 1) {
          return `<path d="M${xRight} ${yTop} A${radius} ${radius} 0 0 1 ${xRight + radius} ${cy} A${radius} ${radius} 0 0 1 ${xRight} ${yBottom}" fill="none" ${strokeStyle}/>`;
        }
        if (index < m - 1) {
          return `<line x1="${pos[index].x.toFixed(1)}" y1="${yBottom}" x2="${pos[index + 1].x.toFixed(1)}" y2="${yBottom}" ${strokeStyle}/>`;
        }
        return `<path d="M${xLeft + radius} ${yBottom} A${radius} ${radius} 0 0 1 ${xLeft} ${cy} A${radius} ${radius} 0 0 1 ${xLeft + radius} ${yTop}" fill="none" ${strokeStyle}/>`;
      };
      for (let i = 1; i < m; i += 2) {
        parts.push(sectionElement(i, `stroke="${color2}" stroke-width="${sw - 2}"`));
      }
    } else if (color2) {
      parts.push(`<line x1="${xLeft + radius}" y1="${yTop}" x2="${xRight}" y2="${yTop}" stroke="${color}" stroke-width="${sw}"/>`);
      parts.push(`<path d="M${xRight} ${yTop} A${radius} ${radius} 0 0 1 ${xRight + radius} ${cy}" fill="none" stroke="${color}" stroke-width="${sw}"/>`);
      parts.push(`<path d="M${xLeft} ${cy} A${radius} ${radius} 0 0 1 ${xLeft + radius} ${yTop}" fill="none" stroke="${color}" stroke-width="${sw}"/>`);
      parts.push(`<line x1="${xLeft + radius}" y1="${yBottom}" x2="${xRight}" y2="${yBottom}" stroke="${color2}" stroke-width="${sw}"/>`);
      parts.push(`<path d="M${xRight + radius} ${cy} A${radius} ${radius} 0 0 1 ${xRight} ${yBottom}" fill="none" stroke="${color2}" stroke-width="${sw}"/>`);
      parts.push(`<path d="M${xLeft + radius} ${yBottom} A${radius} ${radius} 0 0 1 ${xLeft} ${cy}" fill="none" stroke="${color2}" stroke-width="${sw}"/>`);
    } else {
      parts.push(`<path d="M${xLeft + radius} ${yTop} H${xRight} A${radius} ${radius} 0 0 1 ${xRight} ${yBottom} H${xLeft + radius} A${radius} ${radius} 0 0 1 ${xLeft + radius} ${yTop}" fill="none" stroke="${color}" stroke-width="${sw}"/>`);
    }

    // 单向环行：箭头指示行进方向（reverse 为真时与站表方向相反）
    if (oneWay) {
      const backward = Boolean(line.directions?.[0]?.reverse);
      for (let i = 0; i < m; i += 1) {
        if (i < topCount - 1) {
          if (pos[i + 1].x - pos[i].x < 22) continue;
          parts.push(trackArrow((pos[i].x + pos[i + 1].x) / 2, yTop, backward ? "l" : "r", color, sw));
        } else if (i === topCount - 1) {
          parts.push(trackArrow(xRight + radius, cy, backward ? "u" : "d", color, sw));
        } else if (i < m - 1) {
          if (pos[i].x - pos[i + 1].x < 22) continue;
          parts.push(trackArrow((pos[i].x + pos[i + 1].x) / 2, yBottom, backward ? "r" : "l", color, sw));
        } else {
          parts.push(trackArrow(xLeft, cy, backward ? "d" : "u", color, sw));
        }
      }
    }

    const plusHalf = plusR * 0.45;
    const addSegment = (i, x, y, px, py) => {
      const value = line.travel_minutes[i];
      parts.push(`<g class="seg-label" data-seg="${i}" role="button" tabindex="0" aria-label="第 ${i + 1} 段区间时长">
        <rect class="pill" x="${(x - pillW / 2).toFixed(1)}" y="${(y - pillH / 2).toFixed(1)}" width="${pillW}" height="${pillH}" rx="${pillH / 2}"/>
        <text class="seg-text" x="${x.toFixed(1)}" y="${(y + pillH * 0.17).toFixed(1)}" style="font-size:${pillFont}px">${esc(fmtMinute(value))}</text>
      </g>`);
      parts.push(`<g class="insert" data-insert="${i + 1}" role="button" tabindex="0" aria-label="在第 ${i + 1} 段插入车站">
        <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${plusR}"/>
        <path class="plus" d="M${(px - plusHalf).toFixed(1)} ${py.toFixed(1)} h${(plusHalf * 2).toFixed(1)} M${px.toFixed(1)} ${(py - plusHalf).toFixed(1)} v${(plusHalf * 2).toFixed(1)}"/>
      </g>`);
    };

    for (let i = 0; i < m; i += 1) {
      if (i < topCount - 1) {
        const x = (pos[i].x + pos[i + 1].x) / 2;
        addSegment(i, x, yTop + pillInset, x, yTop);
      } else if (i === topCount - 1) {
        addSegment(i, xRight + radius - capInset, cy, xRight + radius, cy);
      } else if (i < m - 1) {
        const x = (pos[i].x + pos[i + 1].x) / 2;
        addSegment(i, x, yBottom - pillInset, x, yBottom);
      } else {
        addSegment(i, xLeft + capInset, cy, xLeft, cy);
      }
    }

    for (let i = 0; i < m; i += 1) {
      const p = pos[i];
      const name = stations[i];
      const isInterchange = interchanges.has(name);
      const nodeR = isInterchange ? (dense ? 8 : 10) : (dense ? 5.5 : 7);
      const selected = i === state.stationIndex;
      const isTop = i < topCount;
      const stagger = dense && (isTop ? i : i - topCount) % 2 === 1;
      const labelY = isTop ? yTop - 20 - (stagger ? 16 : 0) : yBottom + 30 + (stagger ? 16 : 0);
      parts.push(`<g class="station${selected ? " selected" : ""}${isInterchange ? " interchange" : ""}" data-station="${i}" role="button" tabindex="0" aria-label="${esc(name)}">
        ${selected ? `<circle class="halo" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${nodeR + 7}"/>` : ""}
        <circle class="node" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${nodeR}" style="stroke:${color}"/>
        <text class="st-name" x="${p.x.toFixed(1)}" y="${labelY}" style="font-size:${labelFont}px;text-anchor:middle">${esc(name)}</text>
      </g>`);
    }

    map.innerHTML = `<svg class="ed-svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}" style="display:block;margin:8px auto" role="img" aria-label="${esc(line.name || "线路")} 环线图">${parts.join("")}</svg>`;
    state.mapMetrics = { ring: true, stadium: true, cx: xLeft + width / 2, cy, radius };
  }

  /** 当前线路所属分组的信息（主线名、共线站数、是否支线）。 */
  function branchContext(line) {
    const api = window.LineBranches;
    const group = api.groupOf(state.doc?.lines || [], line.id);
    if (!group) return null;
    const isBranch = group.main.id !== line.id;
    return {
      group,
      isBranch,
      main: group.main,
      parent: isBranch ? group.main : null,
      sharedCount: isBranch ? api.sharedStations(group.main, line).length : 0,
    };
  }

  /**
   * 改名后同步：方向标签、快车停靠站，以及同组支线/主线上的同名车站。
   * 不这么做的话，改一个主干站名就会让支线与主线“断开”，支线也会失去分组。
   */
  function syncRenamedStation(line, before, after) {
    const oldName = String(before ?? "");
    const newName = String(after ?? "");
    if (!oldName || oldName === newName) return;
    const renameInLine = (target) => {
      if (!target || target === line) return;
      target.stations = (target.stations || []).map((station) => (station === oldName ? newName : station));
    };
    const renameLabels = (target) => {
      (target?.directions || []).forEach((direction) => {
        if (typeof direction.label === "string" && direction.label.includes(oldName)) {
          direction.label = direction.label.split(oldName).join(newName);
        }
        if (direction.terminal === oldName) direction.terminal = newName;
      });
      (target?.express || []).forEach((service) => {
        if (Array.isArray(service.stops)) {
          service.stops = service.stops.map((station) => (station === oldName ? newName : station));
        }
      });
      if (target?.direction_stops) {
        Object.keys(target.direction_stops).forEach((label) => {
          target.direction_stops[label] = (target.direction_stops[label] || [])
            .map((station) => (station === oldName ? newName : station));
        });
      }
    };
    renameLabels(line);
    // 跨线交路的区段与车次停靠站引用站名，改名后一并同步，避免交路断开
    (state.doc?.through_services || []).forEach((service) => {
      (service.segments || []).forEach((section) => {
        if (section.line_id === line.id) {
          if (section.from_station === oldName) section.from_station = newName;
          if (section.to_station === oldName) section.to_station = newName;
        }
      });
      (service.express || []).forEach((express) => {
        if (Array.isArray(express.stops)) {
          express.stops = express.stops.map((station) => (station === oldName ? newName : station));
        }
      });
    });
    const group = window.LineBranches.groupOf(state.doc?.lines || [], line.id);
    if (!group) return;
    [group.main, ...group.branches].forEach((member) => {
      renameInLine(member);
      renameLabels(member);
    });
  }

  /** 支线提示条：说明当前编辑的是支线，并可一键切回主线。 */
  function branchBanner(line) {
    const ctx = branchContext(line);
    if (!ctx?.isBranch) return "";
    return `<div class="ed-branch-banner">
      <span class="badge">支线</span>
      本条是「${esc(ctx.parent.name)}」的支线，与主线共线 ${ctx.sharedCount} 站
      <div class="spacer"></div>
      <button type="button" data-act="goto-main">切到主线</button>
    </div>`;
  }

  function renderStationEditor() {
    const box = $("station-editor");
    const line = selectedLine();
    if (!line) {
      box.innerHTML = "";
      return;
    }
    const banner = branchBanner(line);

    if (state.segmentIndex >= 0 && state.segmentIndex < segmentCount(line)) {
      const i = state.segmentIndex;
      const value = line.travel_minutes[i];
      const m = line.ring ? ringSize(line) : line.stations.length - 1;
      const toStation = line.ring ? line.stations[(i + 1) % m] : line.stations[i + 1];
      const sharedNames = sharedSegmentLines(line, i).map((member) => member.name || member.id);
      box.innerHTML = `${banner}
        <div class="ed-station-card">
          <div class="ed-sc-head">
            <span class="ed-sc-badge">区间 ${i + 1}</span>
            <b>${esc(line.stations[i])} → ${esc(toStation)}</b>
            <div class="spacer"></div>
            <span class="hint">${sharedNames.length
              ? `共线段：修改会同步到「${esc(sharedNames.join("、"))}」`
              : "点线路上的时长胶囊即可编辑"}</span>
          </div>
          <div class="ed-sc-grid" style="grid-template-columns:minmax(120px,.5fr)">
            <div class="field"><span>运行时长（分钟）</span><input id="seg-minutes" type="number" min="0" step="0.5" value="${Number.isFinite(Number(value)) ? Number(value) : ""}"></div>
          </div>
          <div class="row">
            <button type="button" data-act="seg-insert">在区间中间插入车站</button>
            <div class="spacer"></div>
            <button type="button" data-act="seg-close">关闭</button>
          </div>
        </div>`;
      return;
    }

    if (state.stationIndex < 0 || state.stationIndex >= line.stations.length) {
      const hasBranch = (selectedGroup()?.branches || []).length > 0;
      box.innerHTML = `${banner}<div class="ed-station-hint">点击线路图上的站点可编辑站名与相邻区间；拖动站点圆点可调整顺序。${hasBranch ? "支线站点同样可以点击编辑。" : ""}</div>`;
      return;
    }

    const i = state.stationIndex;
    const prevIndex = prevSegmentIndex(line, i);
    const nextIndex = nextSegmentIndex(line, i);
    const prev = prevIndex >= 0 ? line.travel_minutes[prevIndex] : null;
    const next = nextIndex >= 0 ? line.travel_minutes[nextIndex] : null;
    const isRing = line.ring && ringSize(line) >= 3;
    const canRight = isRing ? i < ringSize(line) - 1 : i < line.stations.length - 1;
    box.innerHTML = `${banner}
      <div class="ed-station-card">
        <div class="ed-sc-head">
          <span class="ed-sc-badge" style="background:${safeColor(line.color)}">第 ${i + 1} 站</span>
          <b id="st-head-name">${esc(line.stations[i] || "（空站名）")}</b>
          <div class="spacer"></div>
          <span class="hint">${isRing ? "环线可用左右按钮调整顺序" : "拖动圆点可排序"}</span>
        </div>
        <div class="ed-sc-grid">
          <div class="field"><span>站名</span><input id="st-name" type="text" value="${esc(line.stations[i] || "")}" placeholder="车站名称"></div>
          <div class="field"><span>上一段时长（分钟）</span><input id="st-prev" type="number" min="0" step="0.5" value="${Number.isFinite(Number(prev)) ? Number(prev) : ""}" ${prevIndex >= 0 ? "" : "disabled"}></div>
          <div class="field"><span>下一段时长（分钟）</span><input id="st-next" type="number" min="0" step="0.5" value="${Number.isFinite(Number(next)) ? Number(next) : ""}" ${nextIndex >= 0 ? "" : "disabled"}></div>
        </div>
        <div class="row">
          <button type="button" data-act="insert-before">← 在前面插入</button>
          <button type="button" data-act="insert-after">在后面插入 →</button>
          <button type="button" data-act="left" ${i > 0 ? "" : "disabled"}><span class="ico ico-mono" style="--icon:url(assets/icons/chevron-left.svg)" aria-hidden="true"></span> 左移</button>
          <button type="button" data-act="right" ${canRight ? "" : "disabled"}>右移 <span class="ico ico-mono" style="--icon:url(assets/icons/chevron-right.svg)" aria-hidden="true"></span></button>
          <div class="spacer"></div>
          <button type="button" class="danger" data-act="delete">删除本站</button>
        </div>
        ${canOpenBranch(line) ? `<div class="row ed-branch-row">
          <button type="button" data-act="open-branch" title="以本站为分叉点新建一条支线"><span class="ico ico-mono" style="--icon:url(assets/icons/branch.svg)" aria-hidden="true"></span> 从本站开新支线</button>
          <span class="hint">非环线可用；支线会与本线共用分叉点之前（或之后）的车站。</span>
        </div>` : ""}
      </div>`;
  }

  /** 只有非环线主线、且当前站点属于该线路时才允许开新支线。 */
  function canOpenBranch(line) {
    if (!line || line.ring) return false;
    if (window.LineBranches.parseBranchName(line.name)) return false; // 支线自身不再开分支
    return (line.stations || []).length >= 2;
  }

  /**
   * 从第 index 站开启一条新支线：
   * 支线先复制分叉点及其之前（靠主干起点一侧）的共线车站，末尾追加一个待命名的新站。
   */
  function openBranchFromStation(line, index) {
    if (!canOpenBranch(line) || index < 0 || index >= line.stations.length) return;
    const identity = window.LineBranches.nextBranchIdentity(state.doc.lines, line);
    const stations = line.stations.slice(0, index + 1);
    const minutes = line.travel_minutes.slice(0, index);
    const existing = new Set(state.doc.lines.flatMap((item) => item.stations || []));
    let newName = "新站";
    let serial = 1;
    while (existing.has(newName)) {
      serial += 1;
      newName = `新站${serial}`;
    }
    stations.push(newName);
    minutes.push(3);
    const branch = normalizeLine({
      ...line,
      id: identity.id,
      name: identity.name,
      short_name: `${line.short_name || line.name}支线${identity.index > 1 ? identity.index : ""}`,
      stations,
      travel_minutes: minutes,
      ring: false,
      directions: [],
      express: [],
      first_train: line.first_train,
      last_train: line.last_train,
    });
    rebuildDirections(branch);
    const at = state.doc.lines.findIndex((item) => item.id === line.id);
    state.doc.lines.splice(at + 1, 0, branch);
    state.selectedLineId = branch.id;
    state.stationIndex = stations.length - 1;
    state.segmentIndex = -1;
    touch();
    renderAll();
    requestAnimationFrame(() => {
      const input = $("st-name");
      if (input) { input.focus(); input.select(); }
    });
    // 共线不足 3 站时不会被识别为支线分组，这里给出提示
    const shared = window.LineBranches.sharedStations(line, branch).length;
    toast(shared >= window.LineBranches.MIN_SHARED
      ? `已创建「${branch.name}」，换个站名即可`
      : `已创建「${branch.name}」：与主线共线 ${shared} 站，少于 3 站不会显示为支线分组`);
  }

  function renderProps() {
    const box = $("view-props");
    const line = selectedLine();
    if (!line) {
      box.innerHTML = `<p class="hint">选择线路后可编辑属性。</p>`;
      return;
    }
    const types = [...new Set([...state.typeKeys, line.type].filter(Boolean))];
    box.innerHTML = `
      <div class="ed-props">
        <div class="grid2">
          <div class="field"><span>线路 ID（同一城市内唯一）</span><input data-field="id" type="text" value="${esc(line.id)}"></div>
          <div class="field"><span>线路名称</span><input data-field="name" type="text" value="${esc(line.name)}"></div>
          <div class="field"><span>简称</span><input data-field="short_name" type="text" value="${esc(line.short_name)}"></div>
          <div class="field"><span>所属系统</span><select data-field="system">
            <option value="">未设置</option>
            ${(state.doc?.systems || []).map((system) => `<option value="${esc(system)}" ${system === line.system ? "selected" : ""}>${esc(system)}</option>`).join("")}
          </select></div>
          <div class="field"><span>交通类型</span><select data-field="type">${types.map((key) => `<option value="${esc(key)}" ${key === line.type ? "selected" : ""}>${esc(typeLabel(key))}</option>`).join("")}</select></div>
          <div class="field"><span>运营方</span><input data-field="operator" type="text" value="${esc(line.operator)}"></div>
          <div class="field"><span>标志色</span>
            <div class="row">
              <input type="color" data-field="color" value="${safeColor(line.color)}">
              <label class="check"><input type="checkbox" data-field="color2-on" ${line.color2 ? "checked" : ""}> 双色</label>
              <input type="color" data-field="color2" value="${safeColor(line.color2 || "#ffffff")}" ${line.color2 ? "" : "disabled"}>
            </div>
          </div>
          <div class="field"><span>双色方向（线路图）</span><select data-field="color2_dir" ${line.color2 ? "" : "disabled"}>
            <option value="" ${color2DirOf(line) === "" ? "selected" : ""}>纵向：上下分带（如磁浮）</option>
            <option value="h" ${color2DirOf(line) === "h" ? "selected" : ""}>横向：沿线路一段一色（如国铁黑白）</option>
          </select></div>
          <div class="field"><span>高峰间隔（分钟，0 = 不定班）</span><input data-field="headway_rush" type="number" min="0" step="1" value="${esc(line.headway_rush)}"></div>
          <div class="field"><span>平峰间隔（分钟）</span><input data-field="headway_normal" type="number" min="0" step="1" value="${esc(line.headway_normal)}"></div>
          <div class="field"><span>首班车</span><input data-field="first_train" type="text" value="${esc(line.first_train)}" placeholder="06:30"></div>
          <div class="field"><span>末班车</span><input data-field="last_train" type="text" value="${esc(line.last_train)}" placeholder="23:00"></div>
          <div class="field"><span>环线</span><label class="check"><input type="checkbox" data-field="ring" ${line.ring ? "checked" : ""}> 首尾相接环形运行</label></div>
        </div>
        <div class="ed-dirs">
          <b>方向</b>
          <span class="hint">方向由站表自动生成；环线或自定义方向可在源码模式中直接编辑。</span>
          <div class="chips">${(line.directions || []).map((d) => `<span class="chip">${esc(d.label || "—")}</span>`).join("") || "<span class='hint'>尚未生成</span>"}</div>
          <button type="button" id="btn-rebuild-dirs">按站表重建方向</button>
        </div>
        ${renderDirectionStopsEditor(line)}
        ${renderExpressEditor(line)}
      </div>`;
  }

  /**
   * 上下行停靠站不一致：为每个方向单独指定停靠站表。
   * 未填写的方向表示「按站表停靠全部车站」；填写后未列出的车站该方向不服务。
   */
  function directionAxis(line, direction) {
    // 上下行分离线路：每个方向各自记录行车顺序，该方向的站表即其顺序；
    // 其它方向独有的车站排在末尾，便于在面板里勾选补回。
    const stops = line?.direction_stops || {};
    const own = Array.isArray(stops[direction?.label]) ? stops[direction.label] : [];
    if (isDirectionSplit(line) && own.length) {
      const extras = [];
      Object.values(stops).forEach((list) => (list || []).forEach((station) => {
        if (!own.includes(station) && !extras.includes(station)) extras.push(station);
      }));
      return [...own, ...extras];
    }
    // 该方向的行车顺序：终点在站表末尾为正向，否则视为反向（与内核 direction_sign 一致）
    const stations = line.stations || [];
    const terminalIndex = direction?.terminal == null ? -1 : stations.indexOf(direction.terminal);
    const forward = direction?.terminal != null
      ? terminalIndex === stations.length - 1
      : !direction?.reverse;
    return forward ? stations : [...stations].reverse();
  }

  function directionFlipKey(line, label) {
    return `${line.id}|${label}`;
  }

  /** 该方向当前是否按「与站表相反」的顺序停靠（上下行走向对调时使用）。 */
  function isDirectionFlipped(line, direction, axis) {
    const key = directionFlipKey(line, direction.label);
    if (state.dirFlip[key] === undefined) {
      const current = line.direction_stops?.[direction.label];
      const base = current?.length ? axis.filter((station) => current.includes(station)) : [];
      state.dirFlip[key] = Boolean(current?.length) && base.join("|") !== current.join("|");
    }
    return state.dirFlip[key];
  }

  function renderDirectionStopsEditor(line) {
    const directions = line.directions || [];
    if (!directions.length) {
      return `<div class="ed-dirs"><b>上下行停靠站</b>
        <span class="hint">先确定方向后，才能为每个方向单独设置停靠站。</span></div>`;
    }
    const stops = line.direction_stops || {};
    const total = (line.stations || []).length;
    const rows = directions.map((direction, i) => {
      const label = direction.label;
      const current = Array.isArray(stops[label]) ? stops[label] : [];
      const served = new Set(current);
      const axis = directionAxis(line, direction);
      const order = current.length ? current : axis;
      const rank = new Map(order.map((station, k) => [station, k + 1]));
      const cells = axis.map((station) => {
        const seq = rank.get(station);
        return `<label class="ed-stop-cell${served.size && !served.has(station) ? " is-off" : ""}">
          <input type="checkbox" data-dir-station="${i}" value="${esc(station)}"
            ${!served.size || served.has(station) ? "checked" : ""}>
          <span class="ed-stop-seq">${seq ? seq : ""}</span>
          <span class="ed-stop-name">${esc(station)}</span>
        </label>`;
      }).join("");
      const seq = order.length > 8
        ? `${order.slice(0, 8).join(" → ")} → …`
        : order.join(" → ");
      const summary = served.size
        ? `停 ${current.length} / ${total} 站：${seq}`
        : `按站表停靠全部 ${total} 站：${seq}`;
      return `
        <div class="ed-stop-dir" data-direction-stops="${i}">
          <div class="ed-express-foot" style="margin:0 0 6px">
            <b>${esc(label)}</b>
            <span class="hint">${esc(summary)}</span>
            <div class="spacer"></div>
            <button type="button" data-dir-stops-reverse="${i}" title="把该方向的行车方向反过来（上下行对调时使用）">反向</button>
            <button type="button" data-dir-stops-fill="${i}">全部停靠</button>
            <button type="button" data-dir-stops-clear="${i}">清空设置</button>
          </div>
          <div class="ed-stop-grid">${cells}</div>
        </div>`;
    }).join("");
    return `<div class="ed-dirs" id="ed-direction-stops">
      <b>上下行停靠站</b>
      <span class="hint">两个方向停靠站不一致时（跳站，或上下行各停各的），在此勾选每个方向实际停靠的车站：
        方框内的数字为该方向的行车顺序，取消勾选的车站该方向不服务；全部勾选表示按站表停靠全部车站。
        「反向」用于上下行走向对调的情形。</span>
      ${rows}
    </div>`;
  }

  /** 快车 / 大站车服务编辑：只停部分车站的列车，规划与记录均可选用。 */
  function renderExpressEditor(line) {
    const services = Array.isArray(line.express) ? line.express : [];
    const rows = services.map((svc, i) => {
      const stops = new Set(Array.isArray(svc.stops) ? svc.stops : []);
      const options = (line.stations || [])
        .map((s) => `<option value="${esc(s)}" ${stops.has(s) ? "selected" : ""}>${esc(s)}</option>`)
        .join("");
      return `
        <div class="ed-express-item" data-express="${i}">
          <div class="grid3">
            <div class="field"><span>名称</span><input data-express-field="name" data-i="${i}" type="text" value="${esc(svc.name || "")}" placeholder="如：大站车"></div>
            <div class="field"><span>服务 ID</span><input data-express-field="id" data-i="${i}" type="text" value="${esc(svc.id || "")}" placeholder="如：rapid"></div>
            <div class="field"><span>班次文字（选填）</span><input data-express-field="headway_text" data-i="${i}" type="text" value="${esc(svc.headway_text || "")}" placeholder="如：高峰 20 分钟一班"></div>
          </div>
          <div class="field">
            <span>停靠站（按住 Ctrl / ⌘ 多选，按站表顺序勾选）</span>
            <select multiple size="6" data-express-stops="${i}">${options}</select>
          </div>
          <div class="ed-express-foot">
            <span class="hint" data-express-hint="${i}">已停 ${(svc.stops || []).length} / ${(line.stations || []).length} 站；未填区间时长时按「每跳过 1 站节省 ${esc(svc.skip_minutes ?? 0.4)} 分钟」估算。</span>
            <button type="button" class="danger" data-express-del="${i}">删除该车种</button>
          </div>
        </div>`;
    }).join("");
    return `
      <div class="ed-express" id="ed-express">
        <b>快车 / 大站车</b>
        <span class="hint">定义只停部分车站的列车服务：规划器与运转记录都能选用，运行时按停靠站计算。</span>
        ${rows || '<p class="hint" style="margin:6px 0">该线路暂无快车服务。</p>'}
        <button type="button" id="btn-add-express">＋ 添加快车服务</button>
      </div>`;
  }

  /** 新建一个快车服务：默认停靠首末站，用户再勾选中间站。 */
  function addExpressService() {
    const line = selectedLine();
    if (!line) return;
    if (!Array.isArray(line.express)) line.express = [];
    const stations = line.stations || [];
    const existing = new Set(line.express.map((svc) => svc.id));
    let n = line.express.length + 1;
    while (existing.has(`express${n}`)) n += 1;
    line.express.push({
      id: `express${n}`,
      name: n === 1 ? "快车" : `快车 ${n}`,
      stops: stations.length >= 2 ? [stations[0], stations[stations.length - 1]] : [...stations],
      section_minutes: [],
      skip_minutes: 0.4,
      headway_text: "",
    });
    touch();
    renderProps();
  }

  /** 只刷新快车停靠站统计文字，避免重绘整块面板导致输入框失去焦点。 */
  function renderExpressOnly() {
    const line = selectedLine();
    const total = (line?.stations || []).length;
    document.querySelectorAll("[data-express-hint]").forEach((el) => {
      const svc = line?.express?.[Number(el.dataset.expressHint)];
      if (!svc) return;
      el.textContent =
        `已停 ${(svc.stops || []).length} / ${total} 站；未填区间时长时按「每跳过 1 站节省 ${svc.skip_minutes ?? 0.4} 分钟」估算。`;
    });
  }

  function updateExpress(index, patch) {
    const line = selectedLine();
    const svc = line?.express?.[index];
    if (!svc) return;
    Object.assign(svc, patch);
    touch();
  }

  function deleteExpress(index) {
    const line = selectedLine();
    if (!line?.express?.[index]) return;
    if (!confirm(`删除快车服务「${line.express[index].name || line.express[index].id}」？`)) return;
    line.express.splice(index, 1);
    touch();
    renderProps();
  }

  function renderStationSystemMeta() {
    const doc = state.doc;
    const box = $("station-system-meta");
    if (!box) return;
    if (!doc) {
      box.innerHTML = "";
      return;
    }
    const systems = doc.station_systems || [];
    const rows = systems.map((system, i) => `
      <div class="ed-group-block" data-station-system="${i}">
        <div class="ed-group-row">
          <input data-ss-field="name" data-i="${i}" type="text" value="${esc(system.name)}" placeholder="系统名称，如 国家铁路系统">
          <button type="button" data-del-station-system="${i}" title="删除该系统">✕</button>
        </div>
        <div class="ed-group-row">
          <select data-ss-field="type" data-i="${i}" aria-label="交通类型">
            <option value="" ${system.type ? "" : "selected"}>（不指定类型）</option>
            ${[...new Set([...(state.typeKeys || []), system.type].filter(Boolean))]
              .map((key) => `<option value="${esc(key)}" ${key === system.type ? "selected" : ""}>${esc(typeLabel(key))}</option>`)
              .join("")}
          </select>
        </div>
        <textarea data-ss-field="stations" data-i="${i}" rows="3"
                  placeholder="车站名称，用顿号或换行分隔">${esc((system.stations || []).join("、"))}</textarea>
        <div class="hint">共 ${(system.stations || []).length} 站；只登记站名，不做线路计算，在这些车站上视为可与本城市任一系统互通。</div>
      </div>`).join("");
    box.innerHTML = `
      <div class="hint">「强互通系统」只登记车站名称（如广东城际系统、国家铁路系统），用于转乘提示；
        类型选「国家铁路」时，规划页双击该提示会直接打开国铁车次查询。</div>
      ${rows || '<p class="hint" style="margin:6px 0">尚未添加强互通系统。</p>'}
      <button type="button" class="ed-add-btn" data-add-station-system="1">＋ 添加强互通系统</button>`;
  }

  function splitStationText(text) {
    return String(text || "").split(/[、,，;；\n]+/).map((s) => s.trim()).filter(Boolean);
  }

  function renderCityMeta() {
    const doc = state.doc;
    if (!doc) {
      $("city-meta").innerHTML = "";
      return;
    }
    $("city-meta").innerHTML = `
      <div class="grid2">
        <div class="field"><span>地区</span><input data-city="region" type="text" value="${esc(doc.region)}" placeholder="如：华东"></div>
        <div class="field"><span>版本</span><input data-city="version" type="text" value="${esc(doc.version)}" placeholder="1.0"></div>
      </div>
      <div class="field">
        <span>同城组合共用车站</span>
        <input data-city-shared type="text" value="${esc((doc.combined_shared_stations || []).join("、"))}" placeholder="如：花桥">
        <div class="hint">与同城组合中其它城市的同名站可视为同一车站（如 上海-苏州 的花桥）；多个站名用顿号分隔。</div>
      </div>
      <div class="hint">数据来源：${esc(originLabel())}</div>`;
  }

  function renderSystemMeta() {
    const doc = state.doc;
    if (!doc) {
      $("system-meta").innerHTML = "";
      return;
    }
    $("system-meta").innerHTML = `
      <div class="ed-group-block">
        <div class="hint">管理本城市的线路系统；重命名会同步更新线路和转乘站端点，仍被引用的系统不能删除。</div>
        ${doc.systems.map((system, i) => `<div class="ed-group-row">
          <input data-system-index="${i}" type="text" value="${esc(system)}" aria-label="系统名称">
          <button type="button" data-del-system="${i}" title="删除未使用的系统">✕</button>
        </div>`).join("")}
        <button type="button" class="ed-add-btn" data-add-system="1">＋ 添加系统</button>
      </div>`;
  }

  function splitNames(text) {
    return String(text || "").split(/[、,，;；|/]+/).map((s) => s.trim()).filter(Boolean);
  }

  /** 编辑器内可建议的全部车站（线路站表 + 强互通系统车站）。 */
  function editorStations() {
    const names = [];
    const seen = new Set();
    const add = (station) => {
      const value = String(station ?? "").trim();
      if (value && !seen.has(value)) {
        seen.add(value);
        names.push(value);
      }
    };
    (state.doc?.lines || []).forEach((line) => (line.stations || []).forEach(add));
    (state.doc?.station_systems || []).forEach((system) => (system.stations || []).forEach(add));
    return names;
  }

  function editorSystemOptions(selected = "") {
    const systems = [...new Set([
      ...(state.doc?.systems || []),
      ...(state.doc?.station_systems || []).map((system) => system.name).filter(Boolean),
      selected,
    ].filter(Boolean))];
    return systems
      .map((system) => `<option value="${esc(system)}" ${system === selected ? "selected" : ""}>${esc(system)}</option>`)
      .join("");
  }

  function stationSelectOptions(stations, selected) {
    return (stations || [])
      .map((station) => `<option value="${esc(station)}" ${station === selected ? "selected" : ""}>${esc(station)}</option>`)
      .join("");
  }

  function renderGroupMeta() {
    const doc = state.doc;
    if (!doc) {
      $("group-meta").innerHTML = "";
      return;
    }
    const datalist = `<datalist id="ed-station-options">${editorStations()
      .map((station) => `<option value="${esc(station)}"></option>`).join("")}</datalist>`;

    const transferGroups = (doc.transfers || []).map((group, i) => {
      const endpoints = group.map((endpoint, j) => {
        const legacy = typeof endpoint === "string";
        const station = legacy ? endpoint : endpoint.station;
        const system = legacy ? "" : endpoint.system;
        return `<div class="ed-endpoint${legacy ? " is-legacy" : ""}">
          <input data-transfer-station data-group="${i}" data-endpoint="${j}" list="ed-station-options"
                 type="text" value="${esc(station)}" placeholder="站名">
          <select data-transfer-system data-group="${i}" data-endpoint="${j}" aria-label="所属系统">
            <option value="" ${system ? "" : "selected"}>${legacy ? "（旧格式：未指定系统）" : "（选择系统）"}</option>
            ${editorSystemOptions(system)}
          </select>
          <button type="button" class="danger" data-del-transfer-endpoint data-group="${i}" data-endpoint="${j}" title="删除该端点">✕</button>
        </div>`;
      }).join("");
      return `<div class="ed-group-block ed-transfer" data-transfer-group="${i}">
        <div class="ed-group-head">
          <b>转乘组 ${i + 1}</b>
          <span class="hint">同一物理车站、不同付费系统；按「转乘」另起付费区</span>
          <div class="spacer"></div>
          <button type="button" class="danger" data-del-transfer-group="${i}">删除整组</button>
        </div>
        <div class="ed-endpoint-list">${endpoints}</div>
        <button type="button" class="ed-add-btn" data-add-transfer-endpoint="${i}">＋ 添加端点</button>
      </div>`;
    }).join("");

    const aliasGroups = (doc.aliases || []).map((group, i) => {
      const rows = group.map((station, j) => `<div class="ed-endpoint">
        <input data-alias-station data-group="${i}" data-endpoint="${j}" list="ed-station-options"
               type="text" value="${esc(station)}" placeholder="站名">
        <button type="button" class="danger" data-del-alias-station data-group="${i}" data-endpoint="${j}" title="删除该站名">✕</button>
      </div>`).join("");
      return `<div class="ed-group-block ed-alias" data-alias-group="${i}">
        <div class="ed-group-head">
          <b>异名组 ${i + 1}</b>
          <span class="hint">同一系统、同一车站的不同写法；不出闸</span>
          <div class="spacer"></div>
          <button type="button" class="danger" data-del-alias-group="${i}">删除整组</button>
        </div>
        <div class="ed-endpoint-list">${rows}</div>
        <button type="button" class="ed-add-btn" data-add-alias-station="${i}">＋ 添加站名</button>
      </div>`;
    }).join("");

    $("group-meta").innerHTML = `
      <div class="ed-group-block ed-transfer-block">
        <div class="hint"><b>转乘站对</b>：每个端点由「系统 + 站名」组成，至少两个不同系统的端点才能转乘。</div>
        ${transferGroups || '<p class="hint">尚未声明转乘站对。</p>'}
        <button type="button" class="ed-add-btn" data-add-transfer-group="1">＋ 添加转乘组</button>
      </div>
      <div class="ed-group-block ed-alias-block">
        <div class="hint"><b>同站异名</b>：同一车站、仅名称写法不同（如「西塱」与「西朗」）。</div>
        ${aliasGroups || '<p class="hint">尚未声明同站异名。</p>'}
        <button type="button" class="ed-add-btn" data-add-alias-group="1">＋ 添加异名组</button>
      </div>
      ${datalist}`;
  }

  /** 按区段推算跨线交路的贯通站表；与内核 with_through_services 的规则保持一致。 */
  function throughRoute(service) {
    const lines = state.doc?.lines || [];
    const stations = [];
    const minutes = [];
    const segments = service?.segments || [];
    const fail = (si, message) => ({ stations: [], minutes: [], error: `第 ${si + 1} 段：${message}` });
    for (let si = 0; si < segments.length; si += 1) {
      const section = segments[si];
      const line = lines.find((item) => item.id === section.line_id);
      if (!line) return fail(si, "未找到所用线路");
      const start = (line.stations || []).indexOf(section.from_station);
      const end = (line.stations || []).indexOf(section.to_station);
      if (start < 0 || end < 0) return fail(si, `起终站不在线路「${line.name}」上`);
      if (start === end) return fail(si, "起终站不能相同");
      let indices;
      let minuteIndices;
      if (line.ring) {
        const closing = line.stations.length >= 2 && line.stations[0] === line.stations[line.stations.length - 1];
        const count = closing ? line.stations.length - 1 : line.stations.length;
        const from = ((start % count) + count) % count;
        const to = ((end % count) + count) % count;
        const sign = section.reverse ? -1 : 1;
        indices = [from];
        while (indices[indices.length - 1] !== to) {
          indices.push((indices[indices.length - 1] + sign + count) % count);
          if (indices.length > count) return fail(si, "环线沿该方向无法到达终点");
        }
        minuteIndices = indices.slice(0, -1).map((index) => (
          sign > 0 ? index : (index - 1 + count) % count
        ));
      } else {
        if (section.reverse) return fail(si, "反向仅适用于环线区段");
        const sign = end > start ? 1 : -1;
        indices = [];
        for (let index = start; index !== end + sign; index += sign) indices.push(index);
        minuteIndices = indices.slice(0, -1).map((index) => (sign > 0 ? index : index - 1));
      }
      const segmentStations = indices.map((index) => line.stations[index]);
      const segmentMinutes = minuteIndices.map((index) => Number(line.travel_minutes[index]));
      if (segmentMinutes.length !== segmentStations.length - 1
        || segmentMinutes.some((value) => !Number.isFinite(value))) {
        return fail(si, "区间时长不完整");
      }
      if (stations.length && stations[stations.length - 1] !== segmentStations[0]) {
        return fail(si, `与上一段未在同一车站衔接（${stations[stations.length - 1]} ≠ ${segmentStations[0]}）`);
      }
      stations.push(...(stations.length ? segmentStations.slice(1) : segmentStations));
      minutes.push(...segmentMinutes);
    }
    if (stations.length < 2) return { stations: [], minutes: [], error: "至少需要两个连续车站" };
    return { stations, minutes, error: "" };
  }

  function throughRouteHtml(route) {
    if (route.error) return `<div class="ed-route-error">${esc(route.error)}</div>`;
    const chain = route.stations.map((station, index) => (
      `<span class="st">${esc(station)}</span>`
      + (index < route.minutes.length ? `<span class="seg-min">${esc(route.minutes[index])}′</span>` : "")
    )).join("");
    return `<div class="hint">贯通站表：${route.stations.length} 站 / ${route.minutes.length} 段</div>
      <div class="station-chain">${chain}</div>`;
  }

  function throughSegmentHtml(service, si, section, sj) {
    const line = (state.doc?.lines || []).find((item) => item.id === section.line_id);
    const stations = line?.stations || [];
    const lineOptions = (state.doc?.lines || [])
      .map((item) => `<option value="${esc(item.id)}" ${item.id === section.line_id ? "selected" : ""}>${esc(item.name)}</option>`)
      .join("");
    return `<div class="ed-through-segment">
      <select data-tseg-field="line_id" data-t="${si}" data-s="${sj}" aria-label="线路">
        <option value="" ${section.line_id ? "" : "selected"}>（选择线路）</option>
        ${lineOptions}
      </select>
      <select data-tseg-field="from_station" data-t="${si}" data-s="${sj}" aria-label="起始站">
        ${stationSelectOptions(stations, section.from_station)}
      </select>
      <span class="ed-arrow">→</span>
      <select data-tseg-field="to_station" data-t="${si}" data-s="${sj}" aria-label="终点站">
        ${stationSelectOptions(stations, section.to_station)}
      </select>
      <label class="check" title="环线沿站表反向运行（非环线请保持不勾选）">
        <input type="checkbox" data-tseg-field="reverse" data-t="${si}" data-s="${sj}"
               ${section.reverse ? "checked" : ""}> 反向
      </label>
      <button type="button" class="danger" data-del-through-segment="${si}" data-s="${sj}" title="删除该区段">✕</button>
    </div>`;
  }

  function throughExpressHtml(service, si, express, xi, route) {
    const routeStations = [...new Set(route.stations || [])];
    const stops = new Set(Array.isArray(express.stops) ? express.stops : []);
    const options = routeStations
      .map((station) => `<option value="${esc(station)}" ${stops.has(station) ? "selected" : ""}>${esc(station)}</option>`)
      .join("");
    return `<div class="ed-express-item" data-thexpress="${xi}">
      <div class="grid3">
        <div class="field"><span>车次名称</span><input data-thexpress-field="name" data-t="${si}" data-x="${xi}" type="text" value="${esc(express.name || "")}" placeholder="如：直快车"></div>
        <div class="field"><span>车次 ID</span><input data-thexpress-field="id" data-t="${si}" data-x="${xi}" type="text" value="${esc(express.id || "")}" placeholder="如：direct_fast"></div>
        <div class="field"><span>班次文字（选填）</span><input data-thexpress-field="headway_text" data-t="${si}" data-x="${xi}" type="text" value="${esc(express.headway_text || "")}" placeholder="如：30 分钟一班"></div>
      </div>
      <div class="field">
        <span>停靠站（按住 Ctrl / ⌘ 多选，按贯通站表顺序勾选）</span>
        <select multiple size="6" data-thexpress-stops="${xi}" data-t="${si}">${options}</select>
      </div>
      <div class="ed-express-foot">
        <span class="hint">已停 ${(express.stops || []).length} / ${routeStations.length} 站；未填区间时长时按「每跳过 1 站节省 ${esc(express.skip_minutes ?? 0.4)} 分钟」估算。</span>
        <button type="button" class="danger" data-del-through-express="${si}" data-x="${xi}">删除该车次</button>
      </div>
    </div>`;
  }

  function throughCardHtml(service, si) {
    const route = throughRoute(service);
    const types = [...new Set([...state.typeKeys, service.type].filter(Boolean))];
    const segments = (service.segments || [])
      .map((section, sj) => throughSegmentHtml(service, si, section, sj))
      .join("");
    const expressRows = (service.express || [])
      .map((express, xi) => throughExpressHtml(service, si, express, xi, route))
      .join("");
    return `<section class="ed-through-card" data-through="${si}">
      <div class="ed-through-card-head">
        <span class="swatch" style="background:${swatchColor(service.color, service.color2)}"></span>
        <b>${esc(service.name || service.id || `跨线交路 ${si + 1}`)}</b>
        <span class="tag">跨线交路</span>
        <span class="hint">${route.error ? `⚠ ${esc(route.error)}` : `${route.stations.length} 站 · ${route.minutes.length} 段`}</span>
        <div class="spacer"></div>
        <button type="button" class="danger" data-del-through="${si}">删除该交路</button>
      </div>
      <div class="grid3">
        <div class="field"><span>交路 ID（同一城市内唯一）</span><input data-through-field="id" data-t="${si}" type="text" value="${esc(service.id)}"></div>
        <div class="field"><span>线路名称</span><input data-through-field="name" data-t="${si}" type="text" value="${esc(service.name)}"></div>
        <div class="field"><span>简称</span><input data-through-field="short_name" data-t="${si}" type="text" value="${esc(service.short_name)}"></div>
        <div class="field"><span>交通类型</span><select data-through-field="type" data-t="${si}">${types.map((key) => `<option value="${esc(key)}" ${key === service.type ? "selected" : ""}>${esc(typeLabel(key))}</option>`).join("")}</select></div>
        <div class="field"><span>高峰间隔（分钟，0 = 不定班）</span><input data-through-field="headway_rush" data-t="${si}" type="number" min="0" step="1" value="${esc(service.headway_rush)}"></div>
        <div class="field"><span>平峰间隔（分钟）</span><input data-through-field="headway_normal" data-t="${si}" type="number" min="0" step="1" value="${esc(service.headway_normal)}"></div>
        <div class="field"><span>运营方</span><input data-through-field="operator" data-t="${si}" type="text" value="${esc(service.operator)}"></div>
        <div class="field"><span>标志色</span>
          <div class="row">
            <input type="color" data-through-field="color" data-t="${si}" value="${safeColor(service.color)}">
            <label class="check"><input type="checkbox" data-through-field="color2-on" data-t="${si}" ${service.color2 ? "checked" : ""}> 双色</label>
            <input type="color" data-through-field="color2" data-t="${si}" value="${safeColor(service.color2 || "#ffffff")}" ${service.color2 ? "" : "disabled"}>
          </div>
        </div>
      </div>
      <div class="ed-through-segments">
        <b>区段</b>
        <span class="hint">按顺序选择既有线路的一段；相邻区段必须在同一车站衔接，环线区段可勾选「反向」。</span>
        ${segments || '<p class="hint">尚未添加区段。</p>'}
        <button type="button" class="ed-add-btn" data-add-through-segment="${si}">＋ 添加区段</button>
      </div>
      <div class="ed-through-route">
        <b>贯通预览</b>
        ${throughRouteHtml(route)}
      </div>
      <div class="ed-express ed-through-express">
        <b>车次 / 车种</b>
        <span class="hint">不添加车种时，这条跨线交路按站站停运行；添加「直快车」等车种后，可在添加行程时选择。</span>
        ${expressRows || '<p class="hint" style="margin:6px 0">暂无其他车次：按站站停运行。</p>'}
        <button type="button" data-add-through-express="${si}">＋ 添加车次</button>
      </div>
    </section>`;
  }

  function renderThroughEditor() {
    const box = $("view-through");
    if (!box) return;
    const doc = state.doc;
    if (!doc) {
      box.innerHTML = `<p class="hint">尚未加载数据</p>`;
      return;
    }
    const services = doc.through_services || [];
    box.innerHTML = `<div class="ed-through">
      <div class="ed-through-head">
        <div>
          <b>跨线车次（贯通交路）</b>
          <span class="hint">把多条既有线路串成一条跨线交路。加载后它会作为独立线路出现，默认按站站停运行，也可以为它添加直快车等车次。</span>
        </div>
        <button type="button" id="btn-add-through">＋ 添加跨线交路</button>
      </div>
      ${services.length
        ? services.map((service, index) => throughCardHtml(service, index)).join("")
        : '<p class="hint">尚未添加跨线交路。</p>'}
    </div>`;
  }

  function addThroughService() {
    if (!state.doc) return;
    if (!Array.isArray(state.doc.through_services)) state.doc.through_services = [];
    const list = state.doc.through_services;
    let n = list.length + 1;
    let id = `through_${n}`;
    while (list.some((service) => service.id === id)) id = `through_${++n}`;
    const line = (state.doc.lines || [])[0];
    const stations = line?.stations || [];
    list.push({
      id,
      name: `跨线交路 ${n}`,
      short_name: `跨线${n}`,
      type: "metro",
      color: palette[n % palette.length],
      color2: "",
      operator: "",
      headway_rush: 10,
      headway_normal: 15,
      segments: line ? [{
        line_id: line.id,
        from_station: stations[0] || "",
        to_station: stations[stations.length - 1] || "",
        reverse: false,
      }] : [],
      express: [],
    });
    touch();
    renderThroughEditor();
  }

  function addThroughSegment(index) {
    const service = state.doc?.through_services?.[index];
    if (!service) return;
    const used = new Set((service.segments || []).map((section) => section.line_id));
    const line = (state.doc.lines || []).find((item) => !used.has(item.id)) || (state.doc.lines || [])[0];
    const stations = line?.stations || [];
    service.segments.push({
      line_id: line?.id || "",
      from_station: stations[0] || "",
      to_station: stations[stations.length - 1] || "",
      reverse: false,
    });
    touch();
    renderThroughEditor();
  }

  function addThroughExpress(index) {
    const service = state.doc?.through_services?.[index];
    if (!service) return;
    if (!Array.isArray(service.express)) service.express = [];
    const route = throughRoute(service);
    const stations = route.stations || [];
    let n = service.express.length + 1;
    let id = `fast${n}`;
    while (service.express.some((express) => express.id === id)) id = `fast${++n}`;
    service.express.push({
      id,
      name: n === 1 ? "直快车" : `快车 ${n}`,
      stops: stations.length >= 2 ? [stations[0], stations[stations.length - 1]] : [...stations],
      section_minutes: [],
      skip_minutes: 0.4,
      headway_text: "",
    });
    touch();
    renderThroughEditor();
  }

  function renderWalkMeta() {
    const doc = state.doc;
    if (!doc) {
      $("walk-meta").innerHTML = "";
      return;
    }
    const walks = Object.entries(doc.external_walks || {});
    $("walk-meta").innerHTML = `
      <div class="hint">键写成「站A|站B」，值为步行分钟；用于站外换乘估算。</div>
      ${walks.map(([key, value], i) => `<div class="ed-walk-row">
        <input data-walk-key data-index="${i}" type="text" value="${esc(key)}" placeholder="站A|站B">
        <input data-walk-val data-index="${i}" type="number" min="0" step="1" value="${esc(value)}">
        <button type="button" data-del-walk="${i}" title="删除">✕</button>
      </div>`).join("")}
      <button type="button" class="ed-add-btn" data-add-walk="1">＋ 添加站外步行</button>`;
  }

  function localStats() {
    const lines = state.doc?.lines || [];
    const stations = new Set();
    let segments = 0;
    lines.forEach((line) => {
      line.stations.forEach((s) => { if (s) stations.add(s); });
      segments += Math.max(0, line.stations.length - 1);
    });
    return { lines: lines.length, stations: stations.size, segments };
  }

  function renderValidation() {
    const box = $("validation");
    if (!state.doc) {
      box.innerHTML = `<p class="hint">尚未加载数据</p>`;
      return;
    }
    const v = state.validation;
    const stats = v?.stats || localStats();
    let html = `<div class="v-stats">${stats.lines} 条线路 · ${stats.stations} 站 · ${stats.segments} 段</div>`;
    if (state.validating) html += `<div class="v-busy">正在校验…</div>`;
    else if (!v) html += `<div class="v-busy">等待校验…</div>`;
    else if (!v.valid) {
      html += `<div class="v-block errors"><h4>${v.errors.length} 处错误（修正后才能提交）</h4><ul>${v.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul></div>`;
    } else {
      html += `<div class="v-ok"><span class="ico ico-mono" style="--icon:url(assets/icons/check.svg)" aria-hidden="true"></span> 数据校验通过</div>`;
    }
    if (v?.warnings?.length) {
      html += `<div class="v-block warnings"><h4>${v.warnings.length} 条提醒</h4><ul>${v.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></div>`;
    }
    box.innerHTML = html;
  }

  // ---------------- 校验 ----------------

  const scheduleValidate = debounce(async () => {
    if (!state.doc) return;
    state.validating = true;
    renderValidation();
    try {
      const res = TP.validateCity(state.doc);
      state.validation = res.ok
        ? { valid: Boolean(res.valid), errors: res.errors || [], warnings: res.warnings || [], stats: res.stats || null }
        : { valid: false, errors: [res.error || "校验失败"], warnings: [], stats: null };
    } catch (err) {
      state.validation = { valid: false, errors: [`校验失败：${err.message}`], warnings: [], stats: null };
    }
    state.validating = false;
    renderValidation();
  }, 450);

  // ---------------- 变更 ----------------

  function touch({ draft = true } = {}) {
    state.dirty = true;
    renderState();
    if (draft) persistDraftSoon();
    scheduleValidate();
  }

  const refreshLineListSoon = debounce(renderLineList, 250);

  function rebuildDirections(line) {
    if (!line.stations || line.stations.length < 2) {
      line.directions = [];
      return;
    }
    if (line.ring) {
      line.directions = [
        { label: "正向环行", terminal: null, reverse: false },
        { label: "反向环行", terminal: null, reverse: true },
      ];
      return;
    }
    const first = line.stations[0];
    const last = line.stations[line.stations.length - 1];
    line.directions = [
      { label: `${last}方向`, terminal: last, reverse: false },
      { label: `${first}方向`, terminal: first, reverse: false },
    ];
  }

  function ensureDirections(line) {
    const directions = line.directions || [];
    const valid = directions.length > 0 && directions.every((d) => (
      d && typeof d.label === "string" && d.label.trim()
      && (!d.terminal || line.stations.includes(d.terminal))
    ));
    if (!valid) rebuildDirections(line);
  }

  /** 总站表被增删改后，同步上下行停靠站表与各方向区间分钟。 */
  function syncDirectionTables(line) {
    if (!line.direction_stops || !Object.keys(line.direction_stops).length) return;
    const table = new Set(line.stations || []);
    Object.keys(line.direction_stops).forEach((label) => {
      const stops = (line.direction_stops[label] || []).filter((station) => table.has(station));
      if (stops.length < 2) {
        delete line.direction_stops[label];
        if (line.direction_minutes) delete line.direction_minutes[label];
        return;
      }
      line.direction_stops[label] = stops;
      if (!line.direction_minutes) line.direction_minutes = {};
      const current = line.direction_minutes[label];
      if (!Array.isArray(current) || current.length !== stops.length - 1) {
        line.direction_minutes[label] = minutesAlongStops(line, stops);
      }
    });
    if (!Object.keys(line.direction_stops).length) line.direction_stops = {};
  }

  function insertStation(line, index) {
    const n = line.stations.length;
    const at = Math.max(0, Math.min(index, n));
    if (n === 0) {
      line.stations.splice(0, 0, "新车站");
      ensureDirections(line);
      syncDirectionTables(line);
      return 0;
    }
    let value = 3;
    let segIndex = at;
    if (at > 0 && at <= n) {
      const prevIndex = at - 1;
      const prevValue = Number(line.travel_minutes[prevIndex]);
      if (Number.isFinite(prevValue) && prevValue > 0) {
        value = Math.max(1, Math.round((prevValue / 2) * 10) / 10);
        line.travel_minutes[prevIndex] = value;
      }
      segIndex = at;
    } else {
      segIndex = 0;
    }
    line.travel_minutes.splice(segIndex, 0, value);
    line.stations.splice(at, 0, "新车站");
    ensureDirections(line);
    syncDirectionTables(line);
    return at;
  }

  function deleteStation(line, index) {
    line.stations.splice(index, 1);
    const segIndex = index < line.travel_minutes.length ? index : line.travel_minutes.length - 1;
    if (segIndex >= 0) line.travel_minutes.splice(segIndex, 1);
    ensureDirections(line);
    syncDirectionTables(line);
  }

  function moveStation(line, from, to) {
    if (from === to) return;
    const [station] = line.stations.splice(from, 1);
    line.stations.splice(to, 0, station);
    ensureDirections(line);
    syncDirectionTables(line);
  }

  function selectLine(id) {
    if (state.selectedLineId === id) return;
    state.selectedLineId = id;
    state.stationIndex = -1;
    state.segmentIndex = -1;
    renderLineList();
    renderWorkspace();
  }

  function selectStation(index) {
    state.stationIndex = index;
    state.segmentIndex = -1;
    renderMap();
    renderStationEditor();
  }

  function selectSegment(index) {
    state.segmentIndex = index;
    state.stationIndex = -1;
    renderMap();
    renderStationEditor();
  }

  function addLine() {
    const count = state.doc.lines.length;
    let id = `line_${count + 1}`;
    let salt = 1;
    while (state.doc.lines.some((line) => line.id === id)) { id = `line_${count + 1}_${salt++}`; }
    const line = normalizeLine({
      id,
      name: `新线路 ${count + 1}`,
      short_name: `新线路${count + 1}`,
      type: "metro",
      color: palette[count % palette.length],
      stations: ["起点站", "终点站"],
      travel_minutes: [3],
      headway_rush: 10,
      headway_normal: 15,
      ring: false,
      directions: [],
    });
    rebuildDirections(line);
    state.doc.lines.push(line);
    state.selectedLineId = id;
    state.stationIndex = -1;
    state.segmentIndex = -1;
    touch();
    renderAll();
  }

  /** 从粘贴的文本生成线路：第一行为线路名，其余每行为一个车站。 */
  function parseQuickLine(text) {
    const rows = String(text || "")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((row) => row.trim())
      .filter(Boolean);
    if (!rows.length) return { name: "", stations: [] };
    const [name, ...rest] = rows;
    const stations = [];
    rest.forEach((row) => {
      row.split(/[、,，;；\s]+/).map((s) => s.trim()).filter(Boolean).forEach((station) => {
        stations.push(station);
      });
    });
    return { name, stations };
  }

  function nextQuickLineId(name) {
    const base = `line_${(state.doc?.lines || []).length + 1}`;
    let id = base;
    let salt = 1;
    while ((state.doc?.lines || []).some((line) => line.id === id)) id = `${base}_${salt++}`;
    return { id };
  }

  function updateQuickLinePreview() {
    const { name, stations } = parseQuickLine($("quick-line-text").value);
    const hint = $("quick-line-preview");
    if (!name) {
      hint.textContent = "请在第一行填写线路名称。";
      return;
    }
    if (stations.length < 2) {
      hint.textContent = `「${name}」：至少需要 2 个车站（当前 ${stations.length} 个）。`;
      return;
    }
    hint.textContent = `「${name}」：${stations.length} 站 / ${stations.length - 1} 个区间；`
      + `首末站 ${stations[0]} → ${stations[stations.length - 1]}。`;
  }

  function fillQuickLineOptions() {
    const typeSelect = $("quick-line-type");
    typeSelect.innerHTML = [...new Set([...(state.typeKeys || []), "metro"])]
      .map((key) => `<option value="${esc(key)}" ${key === "metro" ? "selected" : ""}>${esc(typeLabel(key))}</option>`)
      .join("");
    const systemSelect = $("quick-line-system");
    systemSelect.innerHTML = ['<option value="">（未设置）</option>']
      .concat((state.doc?.systems || []).map((system) => `<option value="${esc(system)}">${esc(system)}</option>`))
      .join("");
    if ((state.doc?.systems || []).length) systemSelect.value = state.doc.systems[0];
  }

  function openQuickLineDialog() {
    if (!state.doc) return;
    $("quick-line-text").value = "";
    $("quick-line-minutes").value = "3";
    $("quick-line-color").value = palette[state.doc.lines.length % palette.length];
    $("quick-line-error").hidden = true;
    fillQuickLineOptions();
    updateQuickLinePreview();
    $("quick-line-dialog").showModal();
    setTimeout(() => $("quick-line-text").focus(), 0);
  }

  function createQuickLine() {
    const error = $("quick-line-error");
    const { name, stations } = parseQuickLine($("quick-line-text").value);
    if (!name) {
      error.textContent = "请在第一行填写线路名称。";
      error.hidden = false;
      return;
    }
    if (stations.length < 2) {
      error.textContent = "至少需要 2 个车站，每行写一个车站。";
      error.hidden = false;
      return;
    }
    const minutes = Number($("quick-line-minutes").value);
    const segment = Number.isFinite(minutes) && minutes >= 0 ? minutes : 3;
    const { id } = nextQuickLineId(name);
    const line = normalizeLine({
      id,
      name,
      short_name: name,
      type: $("quick-line-type").value || "metro",
      system: $("quick-line-system").value || "",
      color: $("quick-line-color").value || palette[state.doc.lines.length % palette.length],
      stations,
      travel_minutes: Array.from({ length: stations.length - 1 }, () => segment),
      headway_rush: 10,
      headway_normal: 15,
      ring: false,
      directions: [],
    });
    rebuildDirections(line);
    state.doc.lines.push(line);
    state.selectedLineId = id;
    state.stationIndex = 0;
    state.segmentIndex = -1;
    switchView("props");
    touch();
    renderAll();
    $("quick-line-dialog").close();
    toast(`已添加「${name}」，共 ${stations.length} 站，可在「线路属性」中继续调整`);
  }

  /**
   * 设置某方向的停靠站表。
   * stops 为 null 表示恢复「按站表停靠全部车站」，空数组同样表示不单独限制。
   * reverse 为 true 时把该方向的停靠顺序反过来（上下行走向对调）。
   */
  function setDirectionStops(index, stops, reverse = false) {
    const line = selectedLine();
    const direction = (line?.directions || [])[index];
    if (!line || !direction) return;
    if (!line.direction_stops) line.direction_stops = {};
    const split = isDirectionSplit(line);
    if (!stops || !stops.length) {
      // 上下行分离线路必须保留双方向站表：清空等于放弃分离，改为「该方向停靠全部车站」
      if (split) {
        if (stops === null) return setDirectionStops(index, directionAxis(line, direction), reverse);
        toast("上下行分离线路需要保留两个方向的站表；要取消分离请用「重建方向」");
        return;
      }
      delete line.direction_stops[direction.label];
      if (line.direction_minutes) delete line.direction_minutes[direction.label];
      delete state.dirFlip[directionFlipKey(line, direction.label)];
      if (!Object.keys(line.direction_stops).length) line.direction_stops = {};
      touch();
      renderProps();
      return;
    }
    const chosen = new Set(stops);
    const axis = directionAxis(line, direction);
    const key = directionFlipKey(line, direction.label);
    // 分离线路的 axis 就是该方向自身的站表顺序，「反向」直接取倒序，不沿用方向翻转态
    const flipped = split
      ? Boolean(reverse)
      : (reverse ? !isDirectionFlipped(line, direction, axis) : isDirectionFlipped(line, direction, axis));
    state.dirFlip[key] = flipped;
    const ordered = (flipped ? [...axis].reverse() : axis).filter((station) => chosen.has(station));
    if (ordered.length < 2) {
      toast("至少需要保留 2 个停靠站");
      return;
    }
    const previousStops = Array.isArray(line.direction_stops[direction.label]) ? line.direction_stops[direction.label] : [];
    const previousMinutes = Array.isArray(line.direction_minutes?.[direction.label]) ? line.direction_minutes[direction.label] : [];
    line.direction_stops[direction.label] = ordered;
    // 停靠站表变了，该方向的区间分钟按新的相邻站重新切分
    if (!line.direction_minutes) line.direction_minutes = {};
    line.direction_minutes[direction.label] = previousStops.length
      ? refineDirectionMinutes(line, ordered, previousStops, previousMinutes)
      : minutesAlongStops(line, ordered);
    touch();
    renderProps();
  }

  function deleteLine(id) {
    const group = window.LineBranches.groupOf(state.doc.lines, id);
    const line = state.doc.lines.find((item) => item.id === id);
    if (!line) return;
    const branches = group?.main.id === id ? group.branches : [];
    const extra = branches.length ? `及其 ${branches.length} 条支线（${branches.map((b) => b.name).join("、")}）` : "";
    if (!confirm(`确定删除线路「${line.name || id}」${extra}？此操作在提交前只影响当前草稿。`)) return;
    const removed = new Set([id, ...branches.map((branch) => branch.id)]);
    state.doc.lines = state.doc.lines.filter((item) => !removed.has(item.id));
    if (removed.has(state.selectedLineId)) {
      state.selectedLineId = state.doc.lines[0]?.id || "";
      state.stationIndex = -1;
      state.segmentIndex = -1;
    }
    touch();
    renderAll();
  }

  /** 按分组上下移动：主线与其支线作为整体一起移动。 */
  function moveLine(id, delta) {
    const groups = lineGroups();
    const groupIndex = groups.findIndex((group) => group.main.id === id
      || group.branches.some((branch) => branch.id === id));
    const target = groupIndex + delta;
    if (groupIndex < 0 || target < 0 || target >= groups.length) return;
    const ordered = [...groups];
    const [moved] = ordered.splice(groupIndex, 1);
    ordered.splice(target, 0, moved);
    state.doc.lines = ordered.flatMap((group) => [group.main, ...group.branches]);
    touch();
    renderLineList();
  }

  // ---------------- 线路图交互 ----------------

  let drag = null;

  function onMapPointerDown(ev) {
    const node = ev.target.closest?.("g[data-station]");
    if (!node) return;
    const index = Number(node.dataset.station);
    // 跨线路（支线图里点到支线节点）：只做选中，不启用拖动排序
    if (node.dataset.line && node.dataset.line !== state.selectedLineId) {
      drag = { index, pointerId: ev.pointerId, moved: false, crossLine: true, node, svg: null };
      return;
    }
    drag = {
      index,
      startX: ev.clientX,
      startY: ev.clientY,
      moved: false,
      target: index,
      pointerId: ev.pointerId,
      svg: $("map").querySelector("svg"),
      node,
    };
    try {
      node.setPointerCapture?.(ev.pointerId);
    } catch { /* 合成事件或已释放的指针：忽略 */ }
  }

  function onMapPointerMove(ev) {
    if (!drag || ev.pointerId !== drag.pointerId || !drag.svg) return;
    const line = selectedLine();
    if (!line || (line.ring && ringSize(line) >= 3)) return; // 环线不支持线性拖动排序
    if (state.mapMetrics?.dragDisabled) return;               // 上下行分离的拆分图不支持拖动排序
    if (!drag.moved && Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY) < 8) return;
    drag.moved = true;
    const rect = drag.svg.getBoundingClientRect();
    const viewBox = drag.svg.viewBox.baseVal;
    const scale = viewBox.width > 0 && rect.width > 0 ? viewBox.width / rect.width : 1;
    const x = (ev.clientX - rect.left) * scale;
    const { padL, gap } = state.mapMetrics || { padL: 64, gap: 100 };
    const target = Math.max(0, Math.min(line.stations.length - 1, Math.round((x - padL) / gap)));
    drag.target = target;
    const marker = drag.svg.querySelector("#drag-marker");
    if (marker) {
      const markX = padL + target * gap;
      marker.setAttribute("x1", markX);
      marker.setAttribute("x2", markX);
      marker.style.opacity = "0.85";
    }
  }

  function onMapPointerUp() {
    if (!drag) return;
    const current = drag;
    drag = null;
    if (current.crossLine) {
      // 点击支线节点：切换到该支线并选中站点
      focusLineFromEvent(current.node);
      state.stationIndex = current.index;
      state.segmentIndex = -1;
      renderAll();
      return;
    }
    const marker = current.svg?.querySelector("#drag-marker");
    if (marker) marker.style.opacity = "0";
    if (current.moved && current.target !== current.index) {
      const line = selectedLine();
      if (!line) return;
      moveStation(line, current.index, current.target);
      state.stationIndex = current.target;
      state.segmentIndex = -1;
      touch();
      renderAll();
    } else {
      selectStation(current.index);
    }
  }

  /** 点击支线图上的元素时，先把编辑目标切到该元素所属的线路。 */
  function focusLineFromEvent(node) {
    const lineId = node?.dataset?.line;
    if (!lineId || lineId === state.selectedLineId) return false;
    const line = state.doc?.lines.find((item) => item.id === lineId);
    if (!line) return false;
    state.selectedLineId = line.id;
    state.stationIndex = -1;
    state.segmentIndex = -1;
    renderLineList();
    return true;
  }

  function onMapClick(ev) {
    const insert = ev.target.closest("[data-insert]");
    if (insert) {
      if (focusLineFromEvent(insert)) renderMap();
      const line = selectedLine();
      if (!line) return;
      const at = insertStation(line, Number(insert.dataset.insert));
      state.stationIndex = at;
      state.segmentIndex = -1;
      touch();
      renderAll();
      requestAnimationFrame(() => {
        const input = $("st-name");
        if (input) { input.focus(); input.select(); }
      });
      return;
    }
    const seg = ev.target.closest("[data-seg]");
    if (seg) {
      if (focusLineFromEvent(seg)) renderMap();
      selectSegment(Number(seg.dataset.seg));
    }
  }

  function onMapKeydown(ev) {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    const station = ev.target.closest("[data-station]");
    if (station) {
      ev.preventDefault();
      if (focusLineFromEvent(station)) renderMap();
      selectStation(Number(station.dataset.station));
      return;
    }
    const insert = ev.target.closest("[data-insert]");
    if (insert) {
      ev.preventDefault();
      const line = selectedLine();
      if (!line) return;
      const at = insertStation(line, Number(insert.dataset.insert));
      state.stationIndex = at;
      touch();
      renderAll();
      return;
    }
    const seg = ev.target.closest("[data-seg]");
    if (seg) {
      ev.preventDefault();
      selectSegment(Number(seg.dataset.seg));
    }
  }

  // ---------------- 事件绑定 ----------------

  function bindEvents() {
    $("city-select").addEventListener("change", () => {
      if (state.dirty && !confirm("当前有未提交的修改，切换城市会丢失这些修改。继续？")) {
        $("city-select").value = state.cityName;
        return;
      }
      loadCity($("city-select").value);
    });

    $("btn-new-city").addEventListener("click", openNewCityDialog);
    $("btn-new-close").addEventListener("click", () => $("new-city-dialog").close());
    $("btn-new-cancel").addEventListener("click", () => $("new-city-dialog").close());
    $("btn-new-ok").addEventListener("click", createNewCity);

    $("btn-upload").addEventListener("click", () => $("file-upload").click());
    $("file-upload").addEventListener("change", uploadJson);

    $("btn-reset").addEventListener("click", () => {
      if (!state.doc) return;
      const isOnline = state.stems.includes(state.cityName) || Boolean(state.published[state.cityName]);
      const message = isOnline
        ? "放弃未提交的修改，恢复为线上数据？"
        : "该城市尚未提交审核，还原会删除本地草稿并切换到内置城市。继续？";
      if (!confirm(message)) return;
      clearDraft(state.cityName);
      if (!isOnline) {
        state.extraCities = state.extraCities.filter((name) => name !== state.cityName);
        state.cityName = "";
        fillCitySelect();
        const fallback = state.cities[0] || "";
        if (fallback) {
          loadCity(fallback);
        } else {
          state.doc = null;
          state.baseDoc = null;
          renderAll();
        }
        toast("已删除本地草稿");
        return;
      }
      loadCity(state.cityName);
      toast("已恢复为线上数据");
    });

    $("btn-export").addEventListener("click", () => {
      if (!state.doc) return;
      downloadJson(state.cityName || state.doc.city, JSON.stringify(serializeDoc(), null, 2));
      toast("已导出城市数据");
    });

    $("btn-submit").addEventListener("click", openSubmitDialog);
    $("btn-submit-close").addEventListener("click", () => $("submit-dialog").close());
    $("btn-submit-cancel").addEventListener("click", () => $("submit-dialog").close());
    $("btn-submit-ok").addEventListener("click", submitForReview);

    $("btn-add-line").addEventListener("click", addLine);

    $("line-list").addEventListener("click", (ev) => {
      const item = ev.target.closest("[data-id]");
      if (!item) return;
      const id = item.dataset.id;
      if (ev.target.closest("[data-del]")) { deleteLine(id); return; }
      const move = ev.target.closest("[data-move]");
      if (move) { moveLine(id, Number(move.dataset.move)); return; }
      selectLine(id);
    });
    $("line-list").addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      const item = ev.target.closest("[data-id]");
      if (!item) return;
      ev.preventDefault();
      selectLine(item.dataset.id);
    });

    document.querySelectorAll(".ed-tabs button").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    $("btn-quick-line").addEventListener("click", openQuickLineDialog);
    $("btn-quick-line-close").addEventListener("click", () => $("quick-line-dialog").close());
    $("btn-quick-line-cancel").addEventListener("click", () => $("quick-line-dialog").close());
    $("btn-quick-line-ok").addEventListener("click", createQuickLine);
    $("quick-line-text").addEventListener("input", () => {
      $("quick-line-error").hidden = true;
      updateQuickLinePreview();
    });
    $("quick-line-dialog").addEventListener("submit", (ev) => {
      ev.preventDefault();
      createQuickLine();
    });

    $("map-toolbar").addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-tool]");
      if (!btn) return;
      const line = selectedLine();
      if (!line) return;
      const tool = btn.dataset.tool;
      if (tool === "add-station") {
        const closingDuplicate = line.ring && line.stations.length >= 2 && line.stations[0] === line.stations[line.stations.length - 1];
        const at = insertStation(line, closingDuplicate ? line.stations.length - 1 : line.stations.length);
        state.stationIndex = at;
        state.segmentIndex = -1;
        touch();
        renderAll();
        requestAnimationFrame(() => {
          const input = $("st-name");
          if (input) { input.focus(); input.select(); }
        });
      } else if (tool === "fill") {
        const needed = segmentCount(line);
        for (let i = 0; i < needed; i += 1) {
          const value = Number(line.travel_minutes[i]);
          if (!Number.isFinite(value)) setSegmentMinutes(line, i, 3);
        }
        touch();
        renderWorkspace();
        toast("已为缺失的区间补上 3 分钟");
      } else if (tool === "reverse") {
        if (line.ring && ringSize(line) >= 3) {
          const m = ringSize(line);
          const oldMinutes = line.travel_minutes.slice();
          const unique = line.stations.slice(0, m).reverse();
          const newMinutes = [];
          for (let j = 0; j < m; j += 1) newMinutes.push(oldMinutes[(m - 2 - j + m) % m]);
          const hasClosingDuplicate = line.stations.length > m;
          line.stations = hasClosingDuplicate ? [...unique, unique[0]] : unique;
          line.travel_minutes = hasClosingDuplicate ? [...newMinutes, oldMinutes[oldMinutes.length - 1]] : newMinutes;
        } else {
          line.stations.reverse();
          line.travel_minutes.reverse();
        }
        ensureDirections(line);
        state.stationIndex = -1;
        state.segmentIndex = -1;
        touch();
        renderAll();
        toast("站表已反向");
      } else if (tool === "dirs") {
        rebuildDirections(line);
        touch();
        renderAll();
        toast("已按站表重建方向");
      }
    });

    $("map").addEventListener("pointerdown", onMapPointerDown);
    $("map").addEventListener("pointermove", onMapPointerMove);
    $("map").addEventListener("pointerup", onMapPointerUp);
    $("map").addEventListener("pointercancel", () => {
      if (drag?.svg) {
        const marker = drag.svg.querySelector("#drag-marker");
        if (marker) marker.style.opacity = "0";
      }
      drag = null;
    });
    $("map").addEventListener("click", onMapClick);
    $("map").addEventListener("keydown", onMapKeydown);

    $("station-editor").addEventListener("input", (ev) => {
      const line = selectedLine();
      if (!line) return;
      const el = ev.target;
      if (el.id === "st-name") {
        const before = line.stations[state.stationIndex];
        line.stations[state.stationIndex] = el.value;
        syncRenamedStation(line, before, el.value);
        const head = $("st-head-name");
        if (head) head.textContent = el.value || "（空站名）";
        touch();
        renderMap();
        refreshLineListSoon();
      } else if (el.id === "st-prev") {
        const prevIndex = prevSegmentIndex(line, state.stationIndex);
        if (prevIndex >= 0) setSegmentMinutes(line, prevIndex, toNumber(el.value));
        touch();
        renderMap();
      } else if (el.id === "st-next") {
        const nextIndex = nextSegmentIndex(line, state.stationIndex);
        if (nextIndex >= 0) setSegmentMinutes(line, nextIndex, toNumber(el.value));
        touch();
        renderMap();
      } else if (el.id === "seg-minutes") {
        setSegmentMinutes(line, state.segmentIndex, toNumber(el.value));
        touch();
        renderMap();
      }
    });

    $("station-editor").addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-act]");
      if (!btn) return;
      const line = selectedLine();
      if (!line) return;
      const act = btn.dataset.act;
      if (act === "seg-close") { state.segmentIndex = -1; renderMap(); renderStationEditor(); return; }
      if (act === "goto-main") {
        const ctx = branchContext(line);
        if (ctx?.parent) selectLine(ctx.parent.id);
        return;
      }
      if (act === "seg-insert") {
        const at = insertStation(line, state.segmentIndex + 1);
        state.stationIndex = at;
        state.segmentIndex = -1;
        touch();
        renderAll();
        requestAnimationFrame(() => { const input = $("st-name"); if (input) { input.focus(); input.select(); } });
        return;
      }
      const index = state.stationIndex;
      if (index < 0) return;
      if (act === "insert-before" || act === "insert-after") {
        const at = insertStation(line, act === "insert-before" ? index : index + 1);
        state.stationIndex = at;
        state.segmentIndex = -1;
        touch();
        renderAll();
        requestAnimationFrame(() => { const input = $("st-name"); if (input) { input.focus(); input.select(); } });
      } else if (act === "left" && index > 0) {
        moveStation(line, index, index - 1);
        state.stationIndex = index - 1;
        touch();
        renderAll();
      } else if (act === "right" && index < line.stations.length - 1) {
        moveStation(line, index, index + 1);
        state.stationIndex = index + 1;
        touch();
        renderAll();
      } else if (act === "delete") {
        if (!confirm(`删除车站「${line.stations[index] || ""}」？`)) return;
        deleteStation(line, index);
        state.stationIndex = -1;
        state.segmentIndex = -1;
        touch();
        renderAll();
      } else if (act === "open-branch") {
        openBranchFromStation(line, index);
      }
    });

    $("view-props").addEventListener("input", onPropsInput);
    $("view-props").addEventListener("change", onPropsChange);
    $("view-props").addEventListener("click", (ev) => {
      if (ev.target.closest("#btn-add-express")) return addExpressService();
      const del = ev.target.closest("[data-express-del]");
      if (del) return deleteExpress(Number(del.dataset.expressDel));
      const fill = ev.target.closest("[data-dir-stops-fill]");
      if (fill) return setDirectionStops(Number(fill.dataset.dirStopsFill), null);
      const clear = ev.target.closest("[data-dir-stops-clear]");
      if (clear) return setDirectionStops(Number(clear.dataset.dirStopsClear), []);
      const reverse = ev.target.closest("[data-dir-stops-reverse]");
      if (reverse) {
        const index = Number(reverse.dataset.dirStopsReverse);
        const line = selectedLine();
        const direction = (line?.directions || [])[index];
        if (!line || !direction) return undefined;
        const current = line.direction_stops?.[direction.label];
        return setDirectionStops(index, current?.length ? current : (line.stations || []), true);
      }
      return undefined;
    });

    $("city-meta").addEventListener("input", (ev) => {
      if (!state.doc) return;
      const shared = ev.target.closest("[data-city-shared]");
      if (shared) {
        state.doc.combined_shared_stations = splitNames(shared.value);
        touch();
        return;
      }
      const el = ev.target.closest("[data-city]");
      if (!el) return;
      state.doc[el.dataset.city] = el.value;
      touch();
    });

    $("station-system-meta").addEventListener("input", (ev) => {
      const el = ev.target.closest("[data-ss-field]");
      if (!el || !state.doc) return;
      const index = Number(el.dataset.i);
      const system = state.doc.station_systems?.[index];
      if (!system) return;
      if (el.dataset.ssField === "stations") system.stations = splitStationText(el.value);
      else system[el.dataset.ssField] = el.value;
      touch();
    });
    $("station-system-meta").addEventListener("change", (ev) => {
      const el = ev.target.closest("[data-ss-field]");
      if (!el || !state.doc) return;
      const index = Number(el.dataset.i);
      const system = state.doc.station_systems?.[index];
      if (!system) return;
      const value = el.dataset.ssField === "stations" ? splitStationText(el.value) : el.value;
      if (el.dataset.ssField === "name") {
        const name = String(value).trim();
        if (!name) {
          toast("强互通系统名称不能为空");
          renderStationSystemMeta();
          return;
        }
        if (state.doc.station_systems.some((item, i) => i !== index && item.name === name)) {
          toast("强互通系统名称不能重复");
          renderStationSystemMeta();
          return;
        }
        const previous = system.name;
        system.name = name;
        // 同步转乘站对里引用该系统名的端点
        if (previous && previous !== name) {
          state.doc.transfers.forEach((group) => group.forEach((endpoint) => {
            if (endpoint && typeof endpoint === "object" && endpoint.system === previous) endpoint.system = name;
          }));
        }
        touch();
        renderAll();
        return;
      }
      system[el.dataset.ssField] = value;
      touch();
      renderAll();
    });
    $("station-system-meta").addEventListener("click", (ev) => {
      if (!state.doc) return;
      if (ev.target.closest("[data-add-station-system]")) {
        if (!Array.isArray(state.doc.station_systems)) state.doc.station_systems = [];
        let name = "新强互通系统";
        let suffix = 2;
        while (state.doc.station_systems.some((item) => item.name === name)) name = `新强互通系统${suffix++}`;
        state.doc.station_systems.push({ name, type: "", stations: [] });
        touch();
        renderStationSystemMeta();
        return;
      }
      const del = ev.target.closest("[data-del-station-system]");
      if (!del) return;
      const index = Number(del.dataset.delStationSystem);
      const system = state.doc.station_systems?.[index];
      if (!system) return;
      const used = state.doc.transfers.some((group) => group.some(
        (endpoint) => endpoint && typeof endpoint === "object" && endpoint.system === system.name,
      ));
      if (used) {
        toast("该强互通系统仍被转乘站对引用，不能删除");
        return;
      }
      state.doc.station_systems.splice(index, 1);
      touch();
      renderStationSystemMeta();
    });

    $("system-meta").addEventListener("change", (ev) => {
      const input = ev.target.closest("[data-system-index]");
      if (!input || !state.doc) return;
      const index = Number(input.dataset.systemIndex);
      const previous = state.doc.systems[index];
      const next = input.value.trim();
      if (!next) {
        input.value = previous;
        toast("系统名称不能为空");
        return;
      }
      if (state.doc.systems.some((system, i) => i !== index && system === next)) {
        input.value = previous;
        toast("系统名称不能重复");
        return;
      }
      if (next === previous) return;
      state.doc.systems[index] = next;
      state.doc.lines.forEach((line) => {
        if (line.system === previous) line.system = next;
      });
      state.doc.transfers.forEach((group) => group.forEach((endpoint) => {
        if (endpoint && typeof endpoint === "object" && endpoint.system === previous) endpoint.system = next;
      }));
      touch();
      renderAll();
    });
    $("system-meta").addEventListener("click", (ev) => {
      const add = ev.target.closest("[data-add-system]");
      if (add && state.doc) {
        let name = "新系统";
        let suffix = 2;
        while (state.doc.systems.includes(name)) name = `新系统${suffix++}`;
        state.doc.systems.push(name);
        touch();
        renderAll();
        return;
      }
      const del = ev.target.closest("[data-del-system]");
      if (!del || !state.doc) return;
      const index = Number(del.dataset.delSystem);
      const name = state.doc.systems[index];
      const usedByLine = state.doc.lines.some((line) => line.system === name);
      const usedByTransfer = state.doc.transfers.some((group) => group.some(
        (endpoint) => endpoint && typeof endpoint === "object" && endpoint.system === name,
      ));
      if (usedByLine || usedByTransfer) {
        toast("该系统仍被线路或转乘站引用，不能删除");
        return;
      }
      state.doc.systems.splice(index, 1);
      touch();
      renderAll();
    });

    $("group-meta").addEventListener("input", (ev) => {
      if (!state.doc) return;
      const transferInput = ev.target.closest("[data-transfer-station]");
      if (transferInput) {
        const group = state.doc.transfers?.[Number(transferInput.dataset.group)];
        const index = Number(transferInput.dataset.endpoint);
        if (!group || !(index in group)) return;
        if (typeof group[index] === "string") group[index] = transferInput.value;
        else group[index].station = transferInput.value;
        touch();
        return;
      }
      const aliasInput = ev.target.closest("[data-alias-station]");
      if (aliasInput) {
        const group = state.doc.aliases?.[Number(aliasInput.dataset.group)];
        const index = Number(aliasInput.dataset.endpoint);
        if (!group || index >= group.length) return;
        group[index] = aliasInput.value;
        touch();
      }
    });
    $("group-meta").addEventListener("change", (ev) => {
      if (!state.doc) return;
      const systemSelect = ev.target.closest("[data-transfer-system]");
      if (!systemSelect) return;
      const group = state.doc.transfers?.[Number(systemSelect.dataset.group)];
      const index = Number(systemSelect.dataset.endpoint);
      if (!group || !(index in group)) return;
      const current = group[index];
      if (typeof current === "string") group[index] = { station: current, system: systemSelect.value };
      else current.system = systemSelect.value;
      touch();
      defer(renderGroupMeta);
    });
    $("group-meta").addEventListener("click", (ev) => {
      if (!state.doc) return;
      if (ev.target.closest("[data-add-transfer-group]")) {
        state.doc.transfers.push([
          { station: "", system: "" },
          { station: "", system: "" },
        ]);
        touch();
        renderGroupMeta();
        return;
      }
      if (ev.target.closest("[data-add-alias-group]")) {
        state.doc.aliases.push(["", ""]);
        touch();
        renderGroupMeta();
        return;
      }
      const addEndpoint = ev.target.closest("[data-add-transfer-endpoint]");
      if (addEndpoint) {
        const group = state.doc.transfers?.[Number(addEndpoint.dataset.addTransferEndpoint)];
        if (!group) return;
        group.push({ station: "", system: "" });
        touch();
        renderGroupMeta();
        return;
      }
      const delEndpoint = ev.target.closest("[data-del-transfer-endpoint]");
      if (delEndpoint) {
        const group = state.doc.transfers?.[Number(delEndpoint.dataset.group)];
        if (!group) return;
        group.splice(Number(delEndpoint.dataset.endpoint), 1);
        touch();
        renderGroupMeta();
        return;
      }
      const addAlias = ev.target.closest("[data-add-alias-station]");
      if (addAlias) {
        const group = state.doc.aliases?.[Number(addAlias.dataset.addAliasStation)];
        if (!group) return;
        group.push("");
        touch();
        renderGroupMeta();
        return;
      }
      const delAlias = ev.target.closest("[data-del-alias-station]");
      if (delAlias) {
        const group = state.doc.aliases?.[Number(delAlias.dataset.group)];
        if (!group) return;
        group.splice(Number(delAlias.dataset.endpoint), 1);
        touch();
        renderGroupMeta();
        return;
      }
      const delTransfer = ev.target.closest("[data-del-transfer-group]");
      if (delTransfer) {
        state.doc.transfers.splice(Number(delTransfer.dataset.delTransferGroup), 1);
        touch();
        renderGroupMeta();
        return;
      }
      const delAliasGroup = ev.target.closest("[data-del-alias-group]");
      if (delAliasGroup) {
        state.doc.aliases.splice(Number(delAliasGroup.dataset.delAliasGroup), 1);
        touch();
        renderGroupMeta();
      }
    });

    $("view-through").addEventListener("input", (ev) => {
      if (!state.doc) return;
      const field = ev.target.closest("[data-through-field]");
      if (field) {
        const service = state.doc.through_services?.[Number(field.dataset.t)];
        if (!service) return;
        const key = field.dataset.throughField;
        if (key === "color2-on") return;
        service[key] = field.type === "number" ? Number(field.value) : field.value;
        touch();
        return;
      }
      const expressField = ev.target.closest("[data-thexpress-field]");
      if (expressField) {
        const service = state.doc.through_services?.[Number(expressField.dataset.t)];
        const express = service?.express?.[Number(expressField.dataset.x)];
        if (!express) return;
        express[expressField.dataset.thexpressField] = expressField.value;
        touch();
      }
    });
    $("view-through").addEventListener("change", (ev) => {
      if (!state.doc) return;
      const field = ev.target.closest("[data-through-field]");
      if (field) {
        const service = state.doc.through_services?.[Number(field.dataset.t)];
        if (!service) return;
        const key = field.dataset.throughField;
        if (key === "color2-on") {
          service.color2 = ev.target.checked
            ? (service.color2 && service.color2 !== "#ffffff" ? service.color2 : "#ffffff")
            : "";
        } else {
          service[key] = ev.target.type === "number" ? Number(ev.target.value) : ev.target.value;
        }
        touch();
        defer(renderThroughEditor);
        return;
      }
      const segmentField = ev.target.closest("[data-tseg-field]");
      if (segmentField) {
        const service = state.doc.through_services?.[Number(segmentField.dataset.t)];
        const section = service?.segments?.[Number(segmentField.dataset.s)];
        if (!section) return;
        const key = segmentField.dataset.tsegField;
        if (key === "line_id") {
          section.line_id = segmentField.value;
          const line = (state.doc.lines || []).find((item) => item.id === section.line_id);
          section.from_station = line?.stations[0] || "";
          section.to_station = line?.stations[line.stations.length - 1] || "";
          section.reverse = false;
        } else if (key === "reverse") {
          section.reverse = segmentField.checked;
        } else {
          section[key] = segmentField.value;
        }
        touch();
        defer(renderThroughEditor);
        return;
      }
      const stopsSelect = ev.target.closest("[data-thexpress-stops]");
      if (stopsSelect) {
        const service = state.doc.through_services?.[Number(stopsSelect.dataset.t)];
        const express = service?.express?.[Number(stopsSelect.dataset.thexpressStops)];
        if (!express) return;
        const chosen = new Set([...stopsSelect.selectedOptions].map((option) => option.value));
        const route = throughRoute(service);
        express.stops = [...new Set(route.stations || [])].filter((station) => chosen.has(station));
        touch();
        const hint = stopsSelect.closest(".ed-express-item")?.querySelector(".ed-express-foot .hint");
        if (hint) {
          hint.textContent = `已停 ${express.stops.length} / ${new Set(route.stations).size} 站；未填区间时长时按「每跳过 1 站节省 ${express.skip_minutes ?? 0.4} 分钟」估算。`;
        }
      }
    });
    $("view-through").addEventListener("click", (ev) => {
      if (!state.doc) return;
      if (ev.target.closest("#btn-add-through")) {
        addThroughService();
        return;
      }
      const addSegment = ev.target.closest("[data-add-through-segment]");
      if (addSegment) {
        addThroughSegment(Number(addSegment.dataset.addThroughSegment));
        return;
      }
      const delSegment = ev.target.closest("[data-del-through-segment]");
      if (delSegment) {
        const service = state.doc.through_services?.[Number(delSegment.dataset.delThroughSegment)];
        if (!service) return;
        service.segments.splice(Number(delSegment.dataset.s), 1);
        touch();
        renderThroughEditor();
        return;
      }
      const addExpress = ev.target.closest("[data-add-through-express]");
      if (addExpress) {
        addThroughExpress(Number(addExpress.dataset.addThroughExpress));
        return;
      }
      const delExpress = ev.target.closest("[data-del-through-express]");
      if (delExpress) {
        const service = state.doc.through_services?.[Number(delExpress.dataset.delThroughExpress)];
        if (!service) return;
        const index = Number(delExpress.dataset.x);
        const express = service.express?.[index];
        if (!express || !confirm(`删除车次「${express.name || express.id}」？`)) return;
        service.express.splice(index, 1);
        touch();
        renderThroughEditor();
        return;
      }
      const delThrough = ev.target.closest("[data-del-through]");
      if (delThrough) {
        const index = Number(delThrough.dataset.delThrough);
        const service = state.doc.through_services?.[index];
        if (!service || !confirm(`删除跨线交路「${service.name || service.id}」？`)) return;
        state.doc.through_services.splice(index, 1);
        touch();
        renderThroughEditor();
      }
    });

    $("walk-meta").addEventListener("input", () => {
      if (!state.doc) return;
      const keys = [...$("walk-meta").querySelectorAll("[data-walk-key]")];
      const values = [...$("walk-meta").querySelectorAll("[data-walk-val]")];
      const walks = {};
      keys.forEach((input, i) => {
        const key = input.value.trim();
        if (!key) return;
        const value = Number(values[i]?.value);
        walks[key] = Number.isFinite(value) ? value : 0;
      });
      state.doc.external_walks = walks;
      touch();
    });
    $("walk-meta").addEventListener("click", (ev) => {
      if (!state.doc) return;
      if (ev.target.closest("[data-add-walk]")) {
        let key = "站A|站B";
        let i = 2;
        while (key in state.doc.external_walks) key = `站A|站B${i++}`;
        state.doc.external_walks[key] = 5;
        touch();
        renderWalkMeta();
        return;
      }
      const del = ev.target.closest("[data-del-walk]");
      if (del) {
        const entries = Object.entries(state.doc.external_walks);
        const [key] = entries[Number(del.dataset.delWalk)] || [];
        if (key !== undefined) delete state.doc.external_walks[key];
        touch();
        renderWalkMeta();
      }
    });

    $("btn-json-apply").addEventListener("click", applyJson);
    $("btn-json-format").addEventListener("click", () => {
      try {
        $("json-text").value = JSON.stringify(JSON.parse($("json-text").value), null, 2);
        $("json-error").hidden = true;
      } catch (err) {
        setJsonError(`解析失败：${err.message}`);
      }
    });

    // 回车提交时不要让 <form method="dialog"> 直接关闭弹窗而不提交
    document.querySelector("#submit-dialog form")?.addEventListener("submit", (ev) => {
      ev.preventDefault();
      submitForReview();
    });
    document.querySelector("#new-city-dialog form")?.addEventListener("submit", (ev) => {
      ev.preventDefault();
      createNewCity();
    });

    window.addEventListener("beforeunload", (ev) => {
      if (!state.dirty) return;
      ev.preventDefault();
      ev.returnValue = "";
    });

    // 窗口尺寸变化时重新计算环线半径，保证圆环完整可见
    window.addEventListener("resize", debounce(() => {
      if (state.view === "map" && selectedLine()?.ring) renderMap();
    }, 160));
  }

  function onPropsInput(ev) {
    const expressInput = ev.target.closest("[data-express-field]");
    if (expressInput) {
      const index = Number(expressInput.dataset.i);
      const key = expressInput.dataset.expressField;
      updateExpress(index, { [key]: expressInput.value });
      if (key === "name" || key === "id") renderExpressOnly();
      return;
    }
    const el = ev.target.closest("[data-field]");
    if (!el) return;
    const field = el.dataset.field;
    if (field === "color2-on" || field === "ring") return;
    const line = selectedLine();
    if (!line) return;
    const previous = line[field];
    line[field] = el.type === "number" ? Number(el.value) : el.value;
    // 线路 ID 被交路区段引用，改名后同步，避免跨线车次指向已不存在的线路
    if (field === "id" && previous && previous !== line.id) {
      (state.doc?.through_services || []).forEach((service) => {
        (service.segments || []).forEach((section) => {
          if (section.line_id === previous) section.line_id = line.id;
        });
      });
    }
    touch();
    renderMap();
    if (["id", "name", "short_name", "system", "type", "color", "color2"].includes(field)) refreshLineListSoon();
  }

  function onPropsChange(ev) {
    const dirStation = ev.target.closest("[data-dir-station]");
    if (dirStation) {
      const index = Number(dirStation.dataset.dirStation);
      const row = dirStation.closest("[data-direction-stops]");
      const line = selectedLine();
      if (!row || !line) return;
      const chosen = Array.from(row.querySelectorAll("[data-dir-station]"))
        .filter((el) => el.checked)
        .map((el) => el.value);
      // 全部勾选即等同「不限制」，回到按站表停靠全部车站
      if (chosen.length === (line.stations || []).length) {
        setDirectionStops(index, null);
        return;
      }
      setDirectionStops(index, chosen);
      return;
    }
    const stopsSelect = ev.target.closest("[data-express-stops]");
    if (stopsSelect) {
      const index = Number(stopsSelect.dataset.expressStops);
      // 按站表顺序保存勾选的停靠站，保证快车停靠站始终有序
      const chosen = new Set([...stopsSelect.selectedOptions].map((opt) => opt.value));
      const line = selectedLine();
      const ordered = (line?.stations || []).filter((s) => chosen.has(s));
      updateExpress(index, { stops: ordered });
      renderExpressOnly();
      return;
    }
    const el = ev.target.closest("[data-field]");
    if (!el) return;
    const line = selectedLine();
    if (!line) return;
    if (el.dataset.field === "color2-on") {
      line.color2 = el.checked ? (line.color2 && line.color2 !== "#ffffff" ? line.color2 : "#ffffff") : "";
      if (!el.checked) line.color2_dir = "";
      touch();
      renderProps();
      renderLineList();
      renderMap();
    } else if (el.dataset.field === "ring") {
      line.ring = el.checked;
      rebuildDirections(line);
      touch();
      renderAll();
    }
  }

  function switchView(view) {
    state.view = view;
    document.querySelectorAll(".ed-tabs button").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === view);
    });
    $("view-map").hidden = view !== "map";
    $("view-props").hidden = view !== "props";
    $("view-through").hidden = view !== "through";
    $("view-json").hidden = view !== "json";
    if (view === "json") {
      $("json-error").hidden = true;
      $("json-text").value = JSON.stringify(serializeDoc(), null, 2);
    } else if (view === "map") {
      renderMap();
      renderStationEditor();
    } else if (view === "props") {
      renderProps();
    } else if (view === "through") {
      renderThroughEditor();
    }
  }

  function setJsonError(message) {
    const box = $("json-error");
    box.textContent = message;
    box.hidden = false;
  }

  function applyJson() {
    let raw;
    try {
      raw = JSON.parse($("json-text").value);
    } catch (err) {
      setJsonError(`解析失败：${err.message}`);
      return;
    }
    const doc = normalizeDoc(raw, state.cityName);
    const res = TP.validateCity(doc);
    if (!res.ok) {
      setJsonError(res.error || "校验失败");
      return;
    }
    if (!res.valid) {
      setJsonError(`校验未通过：\n${(res.errors || []).slice(0, 8).join("\n")}`);
      return;
    }
    const nextName = String(doc.city || "").trim();
    if (nextName !== state.cityName) {
      if (!confirm(`城市名已改为「${nextName}」，将以该名称提交审核。继续？`)) return;
      state.cityName = nextName;
      addCity(nextName);
      fillCitySelect();
      $("city-select").value = nextName;
    }
    state.doc = normalizeDoc(res.city || doc, state.cityName);
    state.dirFlip = {};
    state.stationIndex = -1;
    state.segmentIndex = -1;
    if (!state.doc.lines.some((line) => line.id === state.selectedLineId)) {
      state.selectedLineId = state.doc.lines[0]?.id || "";
    }
    touch();
    persistDraft();
    renderAll();
    switchView("map");
    toast("已从源码应用修改");
  }

  // ---------------- 新建 / 上传 ----------------

  function openNewCityDialog() {
    $("new-city-name").value = "";
    $("new-city-region").value = "";
    $("new-city-source").value = "";
    $("new-city-error").hidden = true;
    fillNewCitySources();
    $("new-city-dialog").showModal();
    requestAnimationFrame(() => $("new-city-name").focus());
  }

  function blankCityDoc(name, region) {
    const line = normalizeLine({
      id: "line_1",
      name: "示例线路",
      short_name: "示例线",
      type: "metro",
      color: palette[0],
      operator: "",
      stations: ["起点站", "中途站", "终点站"],
      travel_minutes: [3, 3],
      headway_rush: 10,
      headway_normal: 15,
      ring: false,
      directions: [],
    });
    rebuildDirections(line);
    return normalizeDoc({
      city: name,
      region,
      version: "1.0",
      lines: [line],
      external_walks: {},
      transfers: [],
      aliases: [],
    }, name);
  }

  async function createNewCity() {
    const name = $("new-city-name").value.trim();
    const error = $("new-city-error");
    if (!name) {
      error.textContent = "请填写城市名。";
      error.hidden = false;
      return;
    }
    if (/[\\/:*?"<>|]/.test(name)) {
      error.textContent = "城市名不能包含 \\ / : * ? \" < > | 等字符。";
      error.hidden = false;
      return;
    }
    if (state.stems.includes(name) || state.published[name]) {
      if (!confirm(`「${name}」已存在，将基于现有数据继续编辑（不会覆盖，直到提交并通过审核）。继续？`)) return;
      $("new-city-dialog").close();
      await loadCity(name);
      return;
    }

    const source = $("new-city-source").value;
    let doc;
    if (source) {
      const res = TP.cityJson(source);
      if (!res.ok) {
        error.textContent = res.error || "复制失败";
        error.hidden = false;
        return;
      }
      doc = normalizeDoc(res.city, name);
    } else {
      doc = blankCityDoc(name, $("new-city-region").value.trim());
    }
    doc.city = name;
    if ($("new-city-region").value.trim()) doc.region = $("new-city-region").value.trim();

    state.cityName = name;
    state.doc = doc;
    state.baseDoc = null;
    state.dirFlip = {};
    state.origin = "new";
    state.dirty = true;
    state.submitted = false;
    state.existsBuiltin = false;
    state.validation = null;
    state.selectedLineId = doc.lines[0]?.id || "";
    state.stationIndex = -1;
    state.segmentIndex = -1;
    addCity(name);
    fillCitySelect();
    $("city-select").value = name;
    $("new-city-dialog").close();
    clearBanner();
    persistDraft();
    renderAll();
    scheduleValidate();
    history.replaceState(null, "", `?city=${encodeURIComponent(name)}`);
    toast(`已创建「${name}」，编辑后记得提交审核`);
  }

  function uploadJson(ev) {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast("文件过大（上限 2 MB）");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      let raw;
      try {
        raw = JSON.parse(String(reader.result));
      } catch (err) {
        toast(`文件解析失败：${err.message}`);
        return;
      }
      const name = String(raw?.city || "").trim();
      if (!name) {
        toast("文件里缺少城市名（city 字段）");
        return;
      }
      if (name !== state.cityName && !confirm(`上传的数据属于「${name}」，是否切换为编辑该城市？`)) return;
      const res = TP.validateCity(raw);
      if (!res.ok) {
        toast(res.error || "校验失败");
        return;
      }
      const doc = normalizeDoc(raw, name);
      state.cityName = name;
      state.doc = doc;
      state.baseDoc = null;
      state.dirFlip = {};
      state.origin = "upload";
      state.dirty = true;
      state.submitted = false;
      state.existsBuiltin = state.stems.includes(name);
      state.validation = null;
      state.selectedLineId = doc.lines[0]?.id || "";
      state.stationIndex = -1;
      state.segmentIndex = -1;
      addCity(name);
      fillCitySelect();
      $("city-select").value = name;
      clearBanner();
      persistDraft();
      renderAll();
      scheduleValidate();
      history.replaceState(null, "", `?city=${encodeURIComponent(name)}`);
      if (!res.valid) {
        toast(`已载入，但仍有 ${(res.errors || []).length} 处校验错误，请查看右侧「数据校验」`);
      } else {
        toast("已载入上传的数据文件");
      }
    };
    reader.readAsText(file, "utf-8");
  }

  // ---------------- 提交审核 ----------------

  function openSubmitDialog() {
    if (!state.doc) return;
    if (!state.backend) {
      toast("在线审核未启用：请先导出数据文件提交给管理员，或连接审核服务后再提交");
      return;
    }
    if (state.validation && !state.validation.valid) {
      toast(`还有 ${state.validation.errors.length} 处错误，请先修正再提交`);
      $("validation").scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const kind = state.existsBuiltin || state.published[state.cityName] ? "edit" : "new";
    $("submit-target").innerHTML = `
      <span class="badge">${kind === "new" ? "新建城市" : "修改现有城市"}</span>
      <b>${esc(state.cityName)}</b>
      <span class="hint">${state.doc.lines.length} 条线路 · ${state.doc.lines.reduce((sum, line) => sum + (line.ring ? ringSize(line) : line.stations.length), 0)} 站</span>`;
    $("submit-summary").value = "";
    $("submit-contact").value = (() => { try { return localStorage.getItem(CONTACT_KEY) || ""; } catch { return ""; } })();
    $("diff-preview").innerHTML = CityDiff.renderHtml(CityDiff.diff(state.baseDoc, state.doc));
    $("submit-error").hidden = true;
    $("submit-hint").textContent = state.validation?.warnings?.length
      ? `${state.validation.warnings.length} 条提醒（仍可提交）`
      : "";
    $("submit-dialog").showModal();
    requestAnimationFrame(() => $("submit-summary").focus());
  }

  async function submitForReview() {
    const error = $("submit-error");
    const summary = $("submit-summary").value.trim();
    if (summary.length < 4) {
      error.textContent = "请填写至少 4 个字的修改说明。";
      error.hidden = false;
      return;
    }
    const contact = $("submit-contact").value.trim();
    const kind = state.existsBuiltin || state.published[state.cityName] ? "edit" : "new";
    const button = $("btn-submit-ok");
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "提交中…";
    error.hidden = true;

    const res = await DataApi.submit({
      kind,
      city: state.cityName,
      summary,
      contact,
      base: state.baseDoc,
      doc: serializeDoc(),
    });

    button.disabled = false;
    button.textContent = "提交";

    if (!res.ok) {
      error.textContent = res.error || "提交失败";
      error.hidden = false;
      return;
    }

    try { localStorage.setItem(CONTACT_KEY, contact); } catch { /* 忽略 */ }
    clearDraft(state.cityName);
    state.dirty = false;
    state.submitted = true;
    renderState();
    $("submit-dialog").close();
    showBanner(`已提交审核（编号 ${res.id}）。审核记录与差异对所有访客公开，管理员通过后立即生效。`, [
      { label: "查看审核记录", href: `review.html?submission=${encodeURIComponent(res.id)}&from=editor` },
      { label: "关闭", onClick: clearBanner },
    ], "ok");
    toast("已提交，等待管理员审核");
  }

  // ---------------- 启动 ----------------

  boot();
})();
