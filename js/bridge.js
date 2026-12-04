/* 内核桥接层
 *
 * 职责：把 js/core/* 的纯 JS 内核与城市数据接到界面层，并把 api_* 接口的
 * JSON 结果转发给界面（与先前 Pyodide 版本保持同一套 window.TP 接口）。
 *
 * 注意：这里**不实现任何业务规则**。分段时长、经停站、换乘判定、付费区分组、票价合计
 * 全部由 `TPCore.api`（对应 py/web_api.py 的 JS 实现）计算。
 */
(function (root) {
  "use strict";

  const AUTHORITATIVE_CITY_DATA = new Set(["上海", "深圳"]);

  let ready = false;

  function core() {
    const instance = root.TPCore;
    if (!instance || !instance.api) {
      throw new Error("规划内核未加载（js/core/*.js）");
    }
    return instance;
  }

  async function fetchText(url) {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) throw new Error(`加载 ${url} 失败（HTTP ${res.status}）`);
    return res.text();
  }

  async function fetchJson(url, cache = "no-cache") {
    const res = await fetch(url, { cache });
    if (!res.ok) throw new Error(`加载 ${url} 失败（HTTP ${res.status}）`);
    return res.json();
  }

  /** 调用内核接口并解析返回的 JSON。 */
  function call(name, ...args) {
    const instance = core();
    const fn = instance.api[name];
    if (typeof fn !== "function") throw new Error(`功能尚未就绪：${name}`);
    return JSON.parse(fn(...args));
  }

  /**
   * 启动内核。城市数据不在这里全部载入，由 loadCity / cityJson 按需拉取所选城市的数据文件。
   * @param {(msg: string, ratio: number) => void} onProgress 进度回调（0~1）
   */
  async function boot(onProgress = () => {}) {
    const instance = core();
    onProgress("正在读取数据清单…", 0.25);
    const manifest = await fetchJson("py/manifest.json");
    root.TP.manifest = manifest;
    buildCityIndex(manifest);
    instance.data.setManifest(manifest);

    onProgress("正在同步审核通过的线路数据…", 0.7);
    await applyPublishedOverrides();

    onProgress("正在启动内核…", 0.95);
    ready = true;
    const info = call("api_init");
    onProgress("加载完成", 1);
    return info;
  }

  // ---------------- 城市数据按需加载 ----------------

  /** 城市名 → { file, parts }；清单里没有的城市按「城市名.json」处理。 */
  const cityIndex = new Map();
  /** 已交给内核的数据文件（避免重复下载）。 */
  const loadedDataFiles = new Set();
  /** 审核通过的覆盖数据：stem → doc */
  const publishedDocs = {};

  function buildCityIndex(manifest) {
    cityIndex.clear();
    const catalog = Array.isArray(manifest?.cities) ? manifest.cities : [];
    for (const item of catalog) {
      const name = String(item?.name || "").trim();
      if (!name) continue;
      cityIndex.set(name, {
        file: String(item?.file || "").trim(),
        parts: Array.isArray(item?.parts) ? item.parts.map(String) : [],
      });
    }
    if (!cityIndex.size) {
      (manifest?.dataFiles || []).forEach((file) => {
        const name = String(file).replace(/\.json$/i, "");
        cityIndex.set(name, { file: String(file), parts: [] });
      });
    }
  }

  function cityFilesOf(name) {
    const entry = cityIndex.get(name);
    const files = new Set();
    if (entry?.parts?.length) {
      entry.parts.forEach((part) => {
        const partEntry = cityIndex.get(part);
        files.add(partEntry?.file || `${part}.json`);
      });
    } else {
      files.add(entry?.file || `${name}.json`);
    }
    return [...files];
  }

  function cityUpdates(names) {
    const result = [];
    const seenFiles = new Set();
    const combined = root.TPCore?.CityLibrary?.COMBINED_CITIES || {};
    const visit = (name, rootName, visited) => {
      if (visited.has(name)) return;
      visited.add(name);
      const entry = cityIndex.get(name);
      const parts = entry?.parts?.length ? entry.parts : (combined[name] || []);
      if (parts.length) {
        parts.forEach((part) => visit(part, rootName, visited));
        return;
      }
      const file = entry?.file || `${name}.json`;
      const stem = file.replace(/\.json$/i, "");
      if (seenFiles.has(stem)) return;
      seenFiles.add(stem);
      const published = root.TP.published?.[stem];
      result.push({
        city: name,
        selectedCity: rootName,
        updatedAt: published?.updatedAt || root.TP.manifest?.dataUpdatedAt?.[stem] || "",
        source: published?.updatedAt ? "在线审核" : "GitHub",
      });
    };
    for (const name of Array.isArray(names) ? names : [names]) {
      const city = String(name || "").trim();
      if (city) visit(city, city, new Set());
    }
    return result;
  }

  /** 把某城市（同城组合则为组成城市）的数据交给内核，只下载一次。 */
  async function ensureCityData(name) {
    if (!name) return;
    const instance = core();
    for (const file of cityFilesOf(name)) {
      if (loadedDataFiles.has(file)) continue;
      const stem = file.replace(/\.json$/i, "");
      const override = publishedDocs[stem];
      if (override && !AUTHORITATIVE_CITY_DATA.has(stem)) {
        instance.data.setCityDoc(stem, JSON.parse(JSON.stringify(override)));
      } else {
        instance.data.setCityDoc(stem, JSON.parse(await fetchText(`py/data/${file}`)));
      }
      loadedDataFiles.add(file);
    }
  }

  /**
   * 拉取审核通过的覆盖数据。未部署 Netlify Functions（纯静态服务器）时静默跳过，
   * 规划器照常使用内置数据。
   */
  async function applyPublishedOverrides() {
    root.TP.published = {};
    root.TP.backendAvailable = false;
    for (const key of Object.keys(publishedDocs)) delete publishedDocs[key];
    try {
      const data = await fetchJson("/api/cities", "no-store");
      if (!data?.ok || !data.cities) return;
      root.TP.backendAvailable = true;
      for (const [name, entry] of Object.entries(data.cities)) {
        // 城市名即数据文件名：拒绝任何路径分隔符，避免写到 /data 之外
        if (!name || /[\\/]/.test(name) || name.includes("..")) continue;
        const doc = entry?.doc;
        if (!doc || typeof doc !== "object") continue;
        if (AUTHORITATIVE_CITY_DATA.has(name)) continue;
        publishedDocs[name] = doc;
        root.TP.published[name] = {
          updatedAt: entry.updatedAt || "",
          submissionId: entry.submissionId || "",
          summary: entry.summary || "",
          kind: entry.kind || "edit",
        };
      }
    } catch {
      /* 离线 / 本地静态服务器：忽略 */
    }
  }

  /** 启动结果缓存：规划器与运转记录共用同一个内核实例（失败后可重试）。 */
  let bootPromise = null;

  /** 启动内核；重复调用复用同一次启动（运转记录等页面按需调用）。 */
  function ensure(onProgress = () => {}) {
    if (!bootPromise) {
      bootPromise = boot(onProgress).catch((error) => {
        bootPromise = null;
        throw error;
      });
    }
    return bootPromise;
  }

  root.TP = {
    boot: ensure,
    ensure,
    get ready() { return ready; },
    published: {},
    backendAvailable: false,
    manifest: null,

    // ---- 内核接口（全部返回已解析的 JSON）----
    init: () => call("api_init"),
    loadCity: async (name) => {
      if (!name) return call("api_load_city", "");
      try {
        await ensureCityData(name);
      } catch (err) {
        return { ok: false, error: `加载城市数据失败：${err.message || err}` };
      }
      return call("api_load_city", name);
    },
    loadCities: async (names) => {
      const selected = [...new Set((Array.isArray(names) ? names : []).map(String).filter(Boolean))];
      if (selected.length < 2) return root.TP.loadCity(selected[0] || "");
      try {
        for (const name of selected) await ensureCityData(name);
      } catch (err) {
        return { ok: false, error: `加载城市数据失败：${err.message || err}` };
      }
      return call("api_load_cities", JSON.stringify(selected));
    },
    cityUpdates,
    line: (lineId) => call("api_line", lineId),
    stations: () => call("api_stations"),
    searchLines: (keyword) => call("api_search_lines", keyword, 30),
    pickDirection: (lineId, from, to, service = "") => (
      call("api_pick_direction", lineId, from, to, service || "")
    ),
    reachable: (lineId, direction, from, service = "") => (
      call("api_reachable", lineId, direction, from, service || "")
    ),
    reachableAny: (lineId, from, service = "") => (
      call("api_reachable_any", lineId, from, service || "")
    ),
    transferHints: (station, excludeLineId) => call("api_transfer_hints", station, excludeLineId || ""),
    planRoutes: (params) => call("api_plan_routes", JSON.stringify(params || {})),
    evaluate: (trip) => call("api_evaluate", JSON.stringify(trip)),
    manualTypes: () => call("api_manual_types"),
    newTrip: (city) => call("api_new_trip", city || ""),
    walkSuggestion: (trip, index) => call("api_walk_suggestion", JSON.stringify(trip), index),

    // ---- 数据工坊（编辑器）----
    cityJson: async (name) => {
      if (name) {
        try {
          await ensureCityData(name);
        } catch {
          return { ok: false, error: `未找到城市数据文件：${name}.json` };
        }
      }
      return call("api_city_json", name);
    },
    validateCity: (doc) => call("api_validate_city", JSON.stringify(doc)),

    // ---- 城市目录（地区 / 组成城市）----
    get cityCatalog() { return [...cityIndex.entries()].map(([name, v]) => ({ name, ...v })); },
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
