/* 数据模型：线路、方向、城市库、行程方案。
 *
 * 与 py/transit_planner/core/models.py 一一对应（字段、默认值、序列化结果保持一致）。
 * 所有数据以 JSON 形式存储（人类可读、可手工编辑）。
 */
(function (root) {
  "use strict";

  const NS = root.TPCore || (root.TPCore = {});

  // 交通类型常量
  const TYPE_METRO = "metro";
  const TYPE_SUBURBAN = "suburban";
  const TYPE_INTERCITY = "intercity";
  const TYPE_TRAM = "tram";
  const TYPE_MONORAIL = "monorail";
  const TYPE_CLOUDRAIL = "cloudrail";
  const TYPE_BUS = "bus";
  const TYPE_RAIL = "national_rail";
  const TYPE_MAGLEV = "maglev";
  const TYPE_FERRY = "ferry";
  const TYPE_CABLEWAY = "cableway";
  const TYPE_APM = "apm";

  const TYPE_LABELS = {
    [TYPE_METRO]: "地铁",
    [TYPE_SUBURBAN]: "市域铁路",
    [TYPE_INTERCITY]: "城际铁路",
    [TYPE_TRAM]: "有轨电车",
    [TYPE_MONORAIL]: "单轨",
    [TYPE_CLOUDRAIL]: "比亚迪云巴",
    [TYPE_BUS]: "公交",
    [TYPE_RAIL]: "国家铁路",
    [TYPE_MAGLEV]: "磁浮",
    [TYPE_FERRY]: "轮渡",
    [TYPE_CABLEWAY]: "索道",
    [TYPE_APM]: "APM",
  };

  /** 交通类型的显示文字：内置类型查表；用户自定义类型直接以名称为 key。 */
  function typeDisplay(key) {
    return Object.prototype.hasOwnProperty.call(TYPE_LABELS, key) ? TYPE_LABELS[key] : key;
  }

  function allTypeKeys() {
    return Object.keys(TYPE_LABELS);
  }

  class LineError extends Error {
    constructor(message) {
      super(message);
      this.name = "LineError";
    }
  }

  // ---------------- 数值工具 ----------------

  /**
   * Python round(x, ndigits)：按 double 的二进制真值、以「正好一半取偶数」就近取整。
   *
   * 直接写 x * 10^n 会先在乘法里丢掉精度（2.675*100 恰为 267.5），因此这里把
   * 双精度数拆成 mantissa × 2^e，用 BigInt 精确地换算成 10^-n 的整数倍，
   * 最后按十进制字面量还原（与 Python 的 strtod 语义一致）。
   */
  const FIVE_POWERS = [1n, 5n, 25n, 125n, 625n, 3125n, 15625n, 78125n, 390625n, 1953125n, 9765625n];

  function pyRound(value, digits) {
    const x = Number(value);
    const nd = Math.max(0, Math.trunc(digits || 0));
    if (!Number.isFinite(x) || x === 0) return x;

    const buffer = new ArrayBuffer(8);
    const view = new DataView(buffer);
    view.setFloat64(0, x);
    const high = view.getUint32(0);
    const low = view.getUint32(4);
    const exponentBits = (high >>> 20) & 0x7ff;
    let mantissa = (BigInt(high & 0xfffff) << 32n) | BigInt(low);
    let exponent;
    if (exponentBits === 0) {
      exponent = -1074;
    } else {
      mantissa += 1n << 52n;
      exponent = exponentBits - 1075;
    }

    const fivePower = nd < FIVE_POWERS.length ? FIVE_POWERS[nd] : 5n ** BigInt(nd);
    const numerator = mantissa * fivePower;
    const shift = exponent + nd;
    let units;
    if (shift >= 0) {
      units = numerator << BigInt(shift);
    } else {
      const denominator = 1n << BigInt(-shift);
      units = numerator / denominator;
      const remainder = numerator % denominator;
      const doubled = remainder * 2n;
      if (doubled > denominator || (doubled === denominator && units % 2n === 1n)) {
        units += 1n;
      }
    }

    let text = units.toString();
    if (nd > 0) {
      text = text.padStart(nd + 1, "0");
      text = `${text.slice(0, -nd)}.${text.slice(-nd)}`;
    }
    return Number(`${x < 0 ? "-" : ""}${text}`);
  }

  /** 分钟格式化：整数则去掉小数点（对应 Python 的 f"{m:.1f}"）。 */
  function fmtMinutes(m) {
    const v = Number(m);
    if (Number.isInteger(v)) return `${v}分钟`;
    return `${pyRound(v, 1).toFixed(1)}分钟`;
  }

  const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
  const trimStr = (value) => (value === null || value === undefined ? "" : String(value).trim());
  const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

  function dedupeStrings(items) {
    return [...new Set(items)];
  }

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // ---------------- 基础结构 ----------------

  class Direction {
    /** 一个乘车方向，用「终点站」命名（如：富锦路方向）。 */
    constructor({ label = "", terminal = null, reverse = false } = {}) {
      this.label = label;
      this.terminal = terminal === undefined ? null : terminal;
      this.reverse = Boolean(reverse);
    }

    get display() {
      return this.label;
    }

    toDict() {
      return { label: this.label, terminal: this.terminal, reverse: this.reverse };
    }

    static fromDict(data) {
      const item = data || {};
      return new Direction({
        label: item.label === undefined ? "" : String(item.label),
        terminal: item.terminal === undefined ? null : item.terminal,
        reverse: item.reverse,
      });
    }
  }

  // 快车每跳过一个中间站默认节省的分钟（停站时间）
  const DEFAULT_EXPRESS_SKIP_MINUTES = 0.4;

  class ExpressService {
    constructor({
      id = "",
      name = "快车",
      stops = [],
      section_minutes = [],
      skip_minutes = DEFAULT_EXPRESS_SKIP_MINUTES,
      headway_text = "",
    } = {}) {
      this.id = id;
      this.name = name;
      this.stops = Array.isArray(stops) ? stops.slice() : [];
      this.section_minutes = Array.isArray(section_minutes) ? section_minutes.slice() : [];
      this.skip_minutes = skip_minutes;
      this.headway_text = headway_text;
      if (!this.id) this.id = this.name || "express";
    }

    toDict() {
      return {
        id: this.id,
        name: this.name,
        stops: this.stops.slice(),
        section_minutes: this.section_minutes.slice(),
        skip_minutes: this.skip_minutes,
        headway_text: this.headway_text,
      };
    }

    static fromDict(data) {
      const item = data || {};
      return new ExpressService({
        id: item.id,
        name: item.name,
        stops: item.stops,
        section_minutes: item.section_minutes,
        skip_minutes: item.skip_minutes,
        headway_text: item.headway_text,
      });
    }
  }

  class ThroughSection {
    constructor({ line_id = "", from_station = "", to_station = "", reverse = false } = {}) {
      this.line_id = line_id;
      this.from_station = from_station;
      this.to_station = to_station;
      this.reverse = Boolean(reverse);
    }

    toDict() {
      return {
        line_id: this.line_id,
        from_station: this.from_station,
        to_station: this.to_station,
        reverse: this.reverse,
      };
    }
  }

  const THROUGH_KEYS = ["id", "name", "segments", "short_name", "type", "color", "color2",
    "operator", "headway_rush", "headway_normal", "express"];

  class ThroughService {
    constructor({
      id = "",
      name = "",
      segments = [],
      short_name = "",
      type = TYPE_METRO,
      color = "",
      color2 = "",
      operator = "",
      headway_rush = 10.0,
      headway_normal = 15.0,
      express = [],
    } = {}) {
      this.id = id;
      this.name = name;
      this.segments = segments;
      this.short_name = short_name;
      this.type = type;
      this.color = color;
      this.color2 = color2;
      this.operator = operator;
      this.headway_rush = headway_rush;
      this.headway_normal = headway_normal;
      this.express = express;
    }

    toDict() {
      return {
        id: this.id,
        name: this.name,
        segments: this.segments.map((segment) => (segment.toDict ? segment.toDict() : segment)),
        short_name: this.short_name,
        type: this.type,
        color: this.color,
        color2: this.color2,
        operator: this.operator,
        headway_rush: this.headway_rush,
        headway_normal: this.headway_normal,
        express: this.express.map((service) => (service.toDict ? service.toDict() : service)),
      };
    }

    static fromDict(data) {
      const item = data || {};
      const filtered = {};
      for (const key of THROUGH_KEYS) {
        if (has(item, key)) filtered[key] = item[key];
      }
      filtered.segments = (Array.isArray(filtered.segments) ? filtered.segments : [])
        .map((segment) => (segment instanceof ThroughSection
          ? segment : new ThroughSection(segment || {})));
      filtered.express = (Array.isArray(filtered.express) ? filtered.express : [])
        .filter((service) => service && typeof service === "object")
        .map((service) => (service instanceof ExpressService
          ? service : ExpressService.fromDict(service)));
      return new ThroughService(filtered);
    }
  }

  /** 上下行停靠站表：兼容只写「跳站」的 direction_skips 写法。 */
  function readDirectionStops(data) {
    const clean = (value) => (Array.isArray(value)
      ? value.map((s) => trimStr(s)).filter((s) => s !== "")
      : []);
    const stops = new Map();
    const rawStops = data.direction_stops;
    if (rawStops && typeof rawStops === "object" && !Array.isArray(rawStops)) {
      for (const label of Object.keys(rawStops)) {
        const names = clean(rawStops[label]);
        if (names.length) stops.set(String(label), names);
      }
    }
    const rawSkips = data.direction_skips;
    if (rawSkips && typeof rawSkips === "object" && !Array.isArray(rawSkips)) {
      const allStations = (Array.isArray(data.stations) ? data.stations : [])
        .map((s) => String(s))
        .filter((s) => s.trim() !== "");
      for (const label of Object.keys(rawSkips)) {
        if (stops.has(String(label))) continue;
        const skipped = new Set(clean(rawSkips[label]));
        if (!skipped.size) continue;
        const remaining = allStations.filter((s) => !skipped.has(s));
        if (remaining.length) stops.set(String(label), remaining);
      }
    }
    const out = {};
    for (const [label, names] of stops) out[label] = names;
    return out;
  }

  /** 各方向区间分钟：方向 label -> 分钟数组（长度＝该方向停靠站数 - 1）。 */
  function readDirectionMinutes(data, stops) {
    const raw = data.direction_minutes;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out = {};
    for (const label of Object.keys(raw)) {
      const value = raw[label];
      if (!Array.isArray(value)) continue;
      const limit = Math.max(0, (stops[String(label)] || []).length - 1) || value.length;
      const cleaned = value.slice(0, limit).map((item) => (
        isNumber(item) ? Math.max(0, Number(item)) : 0
      ));
      if (cleaned.length) out[String(label)] = cleaned;
    }
    return out;
  }

  /**
   * 只写了双方向站表时，拼出总站表与区间分钟（仅供站名检索等通用逻辑使用）。
   * 首个方向的站表保持原顺序且终点仍在末尾（方向判定依赖终点位置），
   * 其它方向的独有车站插在末尾之前；区间分钟优先取相邻两站在某方向上的实际分钟。
   */
  function deriveStationTable(stops, minutes, directions) {
    const orderedLabels = (directions || []).map((d) => d.label).filter((label) => stops[label]);
    for (const label of Object.keys(stops)) {
      if (!orderedLabels.includes(label)) orderedLabels.push(label);
    }
    if (!orderedLabels.length) return { stations: [], travel_minutes: [] };
    const primary = stops[orderedLabels[0]];
    const union = primary.slice();
    for (const label of orderedLabels.slice(1)) {
      for (const station of stops[label]) {
        if (!union.includes(station)) union.push(station);
      }
    }
    const primaryLast = primary[primary.length - 1];
    if (union.length >= 2 && primary.length >= 2 && union[union.length - 1] !== primaryLast) {
      const at = union.indexOf(primaryLast);
      union.splice(at, 1);
      union.push(primaryLast);
    }
    const travel = [];
    for (let i = 0; i < union.length - 1; i += 1) {
      const a = union[i];
      const b = union[i + 1];
      let value = null;
      for (const label of orderedLabels) {
        const names = stops[label];
        const position = names.indexOf(a);
        if (position < 0 || names[position + 1] !== b) continue;
        const section = minutes[label] || [];
        if (position < section.length) { value = section[position]; break; }
      }
      travel.push(value === null ? 3 : Number(value));
    }
    return { stations: union, travel_minutes: travel };
  }

  const LINE_KEYS = ["id", "name", "short_name", "type", "color", "color2", "color2_dir",
    "operator", "stations", "travel_minutes", "headway_rush", "headway_normal", "first_train",
    "last_train", "ring", "directions", "express", "system", "direction_stops",
    "direction_minutes"];

  class Line {
    /** 一条线路。stations 为有序站表，travel_minutes[i] 为 stations[i]->stations[i+1] 的时长(分钟)。 */
    constructor({
      id = "",
      name = "",
      short_name = "",
      type = TYPE_METRO,
      color = "#888888",
      color2 = "",
      color2_dir = "",
      operator = "",
      stations = [],
      travel_minutes = [],
      headway_rush = 10.0,
      headway_normal = 15.0,
      first_train = "",
      last_train = "",
      ring = false,
      directions = [],
      express = [],
      system = "",
      direction_stops = {},
      direction_minutes = {},
    } = {}) {
      this.id = id;
      this.name = name;
      this.short_name = short_name;
      this.type = type;
      this.color = color;
      this.color2 = color2;
      this.color2_dir = color2_dir;
      this.operator = operator;
      this.stations = Array.isArray(stations) ? stations : [];
      this.travel_minutes = Array.isArray(travel_minutes) ? travel_minutes : [];
      this.headway_rush = headway_rush;
      this.headway_normal = headway_normal;
      this.first_train = first_train;
      this.last_train = last_train;
      this.ring = Boolean(ring);
      this.directions = Array.isArray(directions) ? directions : [];
      this.express = Array.isArray(express) ? express : [];
      this.system = system;
      this.direction_stops = direction_stops && typeof direction_stops === "object"
        ? direction_stops : {};
      this.direction_minutes = direction_minutes && typeof direction_minutes === "object"
        ? direction_minutes : {};

      if (!this.directions.length && this.stations.length >= 2) {
        const first = this.stations[0];
        const last = this.stations[this.stations.length - 1];
        if (this.ring) {
          this.directions = [
            new Direction({ label: `${first} → ${last}`, terminal: null, reverse: false }),
            new Direction({ label: `${last} → ${first}`, terminal: null, reverse: true }),
          ];
        } else {
          this.directions = [
            new Direction({ label: `${last}方向`, terminal: last, reverse: false }),
            new Direction({ label: `${first}方向`, terminal: first, reverse: false }),
          ];
        }
      }
      if (!this.short_name) this.short_name = this.name;
    }

    get typeLabel() {
      return typeDisplay(this.type);
    }

    /** 发车班次文字（不写等车时间）。0 表示「不定班」（无固定间隔）。 */
    get headwayText() {
      const r = this.headway_rush;
      const n = this.headway_normal;
      if (r <= 0 || n <= 0) return "不定班";
      if (r === n) return `${fmtMinutes(r)}一班`;
      return `高峰${fmtMinutes(r)}一班 / 平峰${fmtMinutes(n)}一班`;
    }

    stationIndex(station) {
      const index = this.stations.indexOf(station);
      if (index < 0) throw new LineError(`线路 ${this.name} 不包含站点 ${station}`);
      return index;
    }

    directionIndex(label) {
      for (let i = 0; i < this.directions.length; i += 1) {
        if (this.directions[i].label === label) return i;
      }
      throw new LineError(`线路 ${this.name} 不存在方向 ${label}`);
    }

    expressService(serviceId) {
      for (const service of this.express) {
        if (service.id === serviceId) return service;
      }
      throw new LineError(`线路 ${this.name} 不存在车种 ${serviceId}`);
    }

    hasExpress() {
      return this.express.length > 0;
    }

    /** 某车种的停靠站表：空 id 表示各站停（全部车站）。 */
    serviceStops(serviceId) {
      if (!serviceId) return this.stations.slice();
      return this.expressService(serviceId).stops.slice();
    }

    /** 某方向自己的停靠站表（按行车顺序）；未声明时返回空数组，表示按站表停靠全部车站。 */
    stopList(directionLabel) {
      if (!this.direction_stops) return [];
      const stops = this.direction_stops[directionLabel];
      if (!Array.isArray(stops)) return [];
      return stops.filter((station) => this.stations.includes(station));
    }

    /** 某方向自己的区间运行分钟（长度 = 该方向停靠站数 - 1）；未声明时返回空数组。 */
    minutesList(directionLabel) {
      const minutes = this.direction_minutes ? this.direction_minutes[directionLabel] : null;
      if (!Array.isArray(minutes)) return [];
      return minutes.map((value) => Number(value));
    }

    /** 是否按「仅双方向站表」记录：每个方向都有自己的停靠站表（上下行分离）。 */
    get directionSplit() {
      if (!this.direction_stops || !Object.keys(this.direction_stops).length) return false;
      const labels = this.directions.map((direction) => direction.label);
      return labels.length > 0 && labels.every((label) => (
        Array.isArray(this.direction_stops[label]) && this.direction_stops[label].length > 0
      ));
    }

    /** 某方向不服务的车站（上下行停靠站不一致时使用）。 */
    skippedStations(directionLabel) {
      const stops = this.stopList(directionLabel);
      if (!stops.length) return [];
      const served = new Set(stops);
      return this.stations.filter((station) => !served.has(station));
    }

    toDict() {
      const d = {
        id: this.id,
        name: this.name,
        short_name: this.short_name,
        type: this.type,
        color: this.color,
        color2: this.color2,
        color2_dir: this.color2_dir,
        operator: this.operator,
        stations: this.stations.slice(),
        travel_minutes: this.travel_minutes.slice(),
        headway_rush: this.headway_rush,
        headway_normal: this.headway_normal,
        first_train: this.first_train,
        last_train: this.last_train,
        ring: this.ring,
        directions: this.directions.map((direction) => (
          direction.toDict ? direction.toDict() : direction
        )),
        express: this.express.map((service) => (service.toDict ? service.toDict() : service)),
        system: this.system,
      };
      if (this.direction_stops && Object.keys(this.direction_stops).length) {
        d.direction_stops = this.direction_stops;
      }
      if (this.direction_minutes && Object.keys(this.direction_minutes).length) {
        d.direction_minutes = this.direction_minutes;
      }
      if (this.directionSplit) {
        // 上下行分离：数据里只保留双方向站表与分段分钟，不重复写总站表
        delete d.stations;
        delete d.travel_minutes;
      }
      return d;
    }

    static fromDict(data) {
      const source = Object.assign({}, data || {});
      const unknown = Object.keys(source).filter((key) => !LINE_KEYS.includes(key));
      if (unknown.length) {
        throw new TypeError(`Line.__init__() got an unexpected keyword argument '${unknown[0]}'`);
      }
      source.directions = (Array.isArray(source.directions) ? source.directions : [])
        .map((item) => (item instanceof Direction ? item : Direction.fromDict(item)));
      source.express = (Array.isArray(source.express) ? source.express : [])
        .filter((item) => item && typeof item === "object")
        .map((item) => (item instanceof ExpressService ? item : ExpressService.fromDict(item)));
      source.direction_stops = readDirectionStops(source);
      source.direction_minutes = readDirectionMinutes(source, source.direction_stops);
      const rawStations = (Array.isArray(source.stations) ? source.stations : [])
        .map((s) => String(s)).filter((s) => s.trim() !== "");
      if (Object.keys(source.direction_stops).length && rawStations.length < 2) {
        const derived = deriveStationTable(
          source.direction_stops, source.direction_minutes, source.directions,
        );
        source.stations = derived.stations;
        source.travel_minutes = derived.travel_minutes;
      }
      return new Line(source);
    }
  }

  class StationSystem {
    /** 强互通系统：只登记车站名称、没有线路时刻数据的系统。 */
    constructor({ name = "", stations = [], type = "" } = {}) {
      this.name = name;
      this.stations = Array.isArray(stations) ? stations : [];
      this.type = type;
    }

    /** 接受两种写法：站名数组，或 {type, stations} 对象。 */
    static fromValue(name, value) {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const stations = value.stations;
        return new StationSystem({
          name: String(name),
          stations: Array.isArray(stations)
            ? stations.map((s) => trimStr(s)).filter((s) => s !== "")
            : [],
          type: String(value.type || ""),
        });
      }
      if (Array.isArray(value)) {
        return new StationSystem({
          name: String(name),
          stations: value.map((s) => trimStr(s)).filter((s) => s !== ""),
        });
      }
      return new StationSystem({ name: String(name) });
    }

    toValue() {
      if (this.type) return { type: this.type, stations: this.stations.slice() };
      return this.stations.slice();
    }
  }

  class TransferEndpoint {
    /** 转乘关系中的一个站点，由站名与所属系统共同定位。 */
    constructor({ station = "", system = "", legacy = false } = {}) {
      this.station = station;
      this.system = system;
      this.legacy = Boolean(legacy);
    }

    equals(other) {
      return Boolean(other)
        && this.station === other.station
        && this.system === other.system
        && this.legacy === other.legacy;
    }
  }

  function sameEndpointGroup(a, b) {
    if (a.length !== b.length) return false;
    return a.every((endpoint, index) => endpoint.equals(b[index]));
  }

  /**
   * 找出可以合并的转乘组，返回每簇包含的原组下标（0 基，升序）。
   *
   * 合并条件：两组共享至少一个端点（系统 + 站名），且合并后每个端点分属不同系统。
   * 因此「A-B、B-C 且三端系统互异」会合并成一组，而「A-B、A-C 且 B、C 同系统」不合并。
   */
  function transferMergeClusters(groups) {
    const entries = (Array.isArray(groups) ? groups : []).map((group, index) => {
      const list = Array.isArray(group) ? group : [];
      const clean = list.length > 0 && list.every((endpoint) => (
        endpoint && endpoint.system && !endpoint.legacy
      ));
      return {
        members: [index],
        keys: clean ? list.map((endpoint) => [endpoint.system, endpoint.station]) : [],
        open: clean,
      };
    });
    const keyOf = (key) => `${key[0]}\u0000${key[1]}`;
    let mergedAny = true;
    while (mergedAny) {
      mergedAny = false;
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        if (!entry.open) continue;
        for (let j = i + 1; j < entries.length; j += 1) {
          const other = entries[j];
          if (!other.open) continue;
          const mine = new Set(entry.keys.map(keyOf));
          if (!other.keys.some((key) => mine.has(keyOf(key)))) continue;
          const keys = entry.keys.slice();
          for (const key of other.keys) {
            if (!keys.some((item) => keyOf(item) === keyOf(key))) keys.push(key);
          }
          const systems = keys.map((key) => key[0]);
          if (new Set(systems).size !== systems.length) continue;
          entry.keys = keys;
          entry.members = entry.members.concat(other.members);
          other.members = [];
          other.keys = [];
          other.open = false;
          mergedAny = true;
        }
      }
    }
    return entries.filter((entry) => entry.members.length > 1)
      .map((entry) => entry.members.slice().sort((a, b) => a - b));
  }

  /** 按 transferMergeClusters 的判定合并转乘组（端点按首次出现的顺序去重）。 */
  function mergeTransferGroups(groups) {
    const list = Array.isArray(groups) ? groups : [];
    const clusters = transferMergeClusters(list);
    if (!clusters.length) return list.map((group) => (Array.isArray(group) ? group.slice() : []));
    const clusterOf = new Map();
    const mergedEndpoints = new Map();
    clusters.forEach((members, number) => {
      const endpoints = [];
      for (const member of members) {
        for (const endpoint of list[member] || []) {
          if (!endpoints.some((item) => item.station === endpoint.station
            && item.system === endpoint.system
            && item.legacy === endpoint.legacy)) {
            endpoints.push(endpoint);
          }
        }
      }
      mergedEndpoints.set(number, endpoints);
      for (const member of members) clusterOf.set(member, number);
    });
    const out = [];
    const emitted = new Set();
    list.forEach((group, index) => {
      const number = clusterOf.get(index);
      if (number === undefined) {
        out.push(Array.isArray(group) ? group.slice() : []);
      } else if (!emitted.has(number)) {
        emitted.add(number);
        out.push(mergedEndpoints.get(number));
      }
    });
    return out;
  }

  class City {
    /** 一个城市的线路库。 */
    constructor({
      name = "",
      region = "",
      version = "1.0",
      lines = [],
      external_walks = {},
      transfers = [],
      aliases = [],
      combined_shared_stations = [],
      station_systems = [],
      line_cities = {},
      through_services = [],
      systems = [],
    } = {}) {
      this.name = name;
      this.region = region;
      this.version = version;
      this.lines = lines;
      this.external_walks = external_walks;
      this.transfers = transfers;
      this.aliases = aliases;
      this.combined_shared_stations = combined_shared_stations;
      this.station_systems = station_systems;
      this.line_cities = line_cities;
      this.through_services = through_services;
      this.systems = systems;
    }

    line(lineId) {
      for (const ln of this.lines) {
        if (ln.id === lineId) return ln;
      }
      throw new LineError(`城市 ${this.name} 中不存在线路 ${lineId}`);
    }

    linesServing(station) {
      return this.lines.filter((ln) => ln.stations.includes(station));
    }

    /** 在该站设有车站的强互通系统（只登记车站名的系统）。 */
    stationSystemsAt(station) {
      return this.station_systems.filter((system) => system.stations.includes(station));
    }

    toDict() {
      const doc = {
        city: this.name,
        region: this.region,
        version: this.version,
        systems: this.systems.slice(),
        lines: this.lines.map((ln) => ln.toDict()),
        external_walks: this.external_walks,
        transfers: this.transfers.map((group) => group.map((endpoint) => (
          endpoint.legacy
            ? endpoint.station
            : { station: endpoint.station, system: endpoint.system }
        ))),
        aliases: this.aliases,
      };
      if (this.combined_shared_stations.length) {
        doc.combined_shared_stations = this.combined_shared_stations.slice();
      }
      if (this.station_systems.length) {
        doc.station_systems = {};
        for (const system of this.station_systems) {
          doc.station_systems[system.name] = system.toValue ? system.toValue() : system;
        }
      }
      doc.through_services = this.through_services.map((service) => (
        service.toDict ? service.toDict() : service
      ));
      return doc;
    }

    static fromDict(data) {
      const source = data || {};
      let systems = source.systems;
      if (Array.isArray(systems)) {
        systems = dedupeStrings(systems.map((system) => String(system)));
      } else {
        systems = dedupeStrings((Array.isArray(source.lines) ? source.lines : [])
          .filter((line) => line && typeof line === "object")
          .map((line) => trimStr(line.system))
          .filter((system) => system !== ""));
      }

      const transfers = [];
      for (const group of (Array.isArray(source.transfers) ? source.transfers : [])) {
        if (!Array.isArray(group)) continue;
        const endpoints = [];
        for (const endpoint of group) {
          if (endpoint && typeof endpoint === "object" && !Array.isArray(endpoint)) {
            endpoints.push(new TransferEndpoint({
              station: String(endpoint.station === undefined ? "" : endpoint.station),
              system: String(endpoint.system === undefined ? "" : endpoint.system),
              legacy: Boolean(endpoint.legacy),
            }));
          } else if (typeof endpoint === "string") {
            endpoints.push(new TransferEndpoint({ station: endpoint, legacy: true }));
          }
        }
        transfers.push(endpoints);
      }

      const rawShared = source.combined_shared_stations;
      const combinedShared = Array.isArray(rawShared)
        ? rawShared.map((station) => trimStr(station)).filter((station) => station !== "")
        : [];

      const rawSystems = source.station_systems;
      let stationSystems = [];
      if (rawSystems && typeof rawSystems === "object" && !Array.isArray(rawSystems)) {
        stationSystems = Object.keys(rawSystems)
          .filter((name) => trimStr(name) !== "")
          .map((name) => StationSystem.fromValue(name, rawSystems[name]));
      } else if (Array.isArray(rawSystems)) {
        for (const item of rawSystems) {
          if (!item || typeof item !== "object") continue;
          const name = trimStr(item.name);
          if (!name) continue;
          const rest = {};
          for (const key of Object.keys(item)) {
            if (key !== "name") rest[key] = item[key];
          }
          stationSystems.push(StationSystem.fromValue(name, rest));
        }
      }

      return new City({
        name: source.city === undefined ? "未命名" : source.city,
        region: source.region === undefined ? "" : source.region,
        version: source.version === undefined ? "1.0" : source.version,
        lines: (Array.isArray(source.lines) ? source.lines : []).map((item) => Line.fromDict(item)),
        external_walks: source.external_walks === undefined ? {} : source.external_walks,
        transfers,
        aliases: source.aliases === undefined ? [] : source.aliases,
        combined_shared_stations: dedupeStrings(combinedShared),
        station_systems: stationSystems,
        through_services: (Array.isArray(source.through_services) ? source.through_services : [])
          .map((service) => ThroughService.fromDict(service)),
        systems,
      });
    }
  }

  /** 合并同一条线路的两份数据：站点数据更完整的一方优先，缺失字段由另一方补齐。 */
  function mergeLines(first, second) {
    const primary = first.stations.length >= second.stations.length ? first : second;
    const secondary = primary === first ? second : first;
    let color = primary.color;
    if (!color || color === "#888888") color = secondary.color || color;
    return new Line({
      id: primary.id,
      name: primary.name || secondary.name,
      short_name: primary.short_name || secondary.short_name,
      system: primary.system || secondary.system,
      type: primary.type || secondary.type,
      color,
      color2: primary.color2 || secondary.color2,
      color2_dir: primary.color2_dir || secondary.color2_dir,
      operator: primary.operator || secondary.operator,
      stations: primary.stations.slice(),
      travel_minutes: primary.travel_minutes.slice(),
      headway_rush: primary.headway_rush,
      headway_normal: primary.headway_normal,
      first_train: primary.first_train || secondary.first_train,
      last_train: primary.last_train || secondary.last_train,
      ring: primary.ring || secondary.ring,
      directions: primary.directions.length ? primary.directions.slice() : secondary.directions.slice(),
      express: primary.express.length ? primary.express.slice() : secondary.express.slice(),
      direction_stops: primary.direction_stops && Object.keys(primary.direction_stops).length
        ? primary.direction_stops : (secondary.direction_stops || {}),
      direction_minutes: primary.direction_minutes && Object.keys(primary.direction_minutes).length
        ? primary.direction_minutes : (secondary.direction_minutes || {}),
    });
  }

  class CityLibrary {
    constructor(dataDir) {
      this.dataDir = dataDir || "/data";
    }

    /** 城市对应的数据文件 stem（共用文件的城市返回共用文件）。 */
    fileStem(city) {
      return CityLibrary.SHARED_CITY_FILES[city] || city;
    }

    static isCombined(name) {
      return has(CityLibrary.COMBINED_CITIES, name);
    }

    /** 可用的数据文件 stem 列表（对应 Python 的目录扫描）。 */
    listCities(availableStems) {
      const stems = new Set(availableStems || []);
      for (const name of Object.keys(CityLibrary.COMBINED_CITIES)) stems.add(name);
      for (const name of Object.keys(CityLibrary.SHARED_CITY_FILES)) stems.add(name);
      return [...stems].sort();
    }

    /** readDoc(stem) 返回该数据文件的原始文档（对象或 JSON 文本），不存在时返回 null。 */
    load(city, readDoc) {
      if (CityLibrary.isCombined(city)) return this._loadCombined(city, readDoc);
      const stem = this.fileStem(city);
      const doc = readDoc(stem);
      if (doc === null || doc === undefined) {
        throw new Error(`未找到城市线路库：${this.dataDir}/${stem}.json`);
      }
      const parsed = City.fromDict(typeof doc === "string" ? JSON.parse(doc) : doc);
      const expanded = CityLibrary.withThroughServices(parsed);
      if (has(CityLibrary.SHARED_CITY_FILES, city)) expanded.name = city;
      return expanded;
    }

    /** 按用户选择合并多个城市；保留各城市线路，避免同名线路被误合并。 */
    loadSelected(names, readDoc) {
      const selected = [...new Set((names || []).map((name) => trimStr(name)).filter(Boolean))];
      if (selected.length < 2) return selected.length ? this.load(selected[0], readDoc) : null;
      const parts = [];
      for (const name of selected) {
        parts.push(...(CityLibrary.COMBINED_CITIES[name] || [name]));
      }
      const selectedParts = new Set(parts);
      const sharedParts = new Set();
      for (const comboParts of Object.values(CityLibrary.COMBINED_CITIES)) {
        if (comboParts.every((part) => selectedParts.has(part))) {
          comboParts.forEach((part) => sharedParts.add(part));
        }
      }
      return this._loadParts(`跨城组合：${selected.join("、")}`, parts, readDoc, false, sharedParts);
    }

    /** 以派生线路形式展开跨线交路，供规划搜索和线路详情共用。 */
    static withThroughServices(city) {
      if (!city.through_services.length) return city;

      const expanded = new City({
        name: city.name,
        region: city.region,
        version: city.version,
        lines: city.lines.slice(),
        external_walks: Object.assign({}, city.external_walks),
        transfers: city.transfers.slice(),
        aliases: city.aliases.slice(),
        combined_shared_stations: city.combined_shared_stations.slice(),
        station_systems: city.station_systems.slice(),
        line_cities: Object.assign({}, city.line_cities),
        through_services: city.through_services.slice(),
        systems: city.systems.slice(),
      });

      for (const service of expanded.through_services) {
        if (!service.id || expanded.lines.some((line) => line.id === service.id)) {
          throw new LineError(`贯通交路 ID「${service.id}」为空或与现有线路重复`);
        }
        const stations = [];
        const travelMinutes = [];
        for (const section of service.segments) {
          const source = expanded.lines.find((line) => line.id === section.line_id);
          if (!source) {
            throw new LineError(`贯通交路「${service.name}」引用了不存在的线路「${section.line_id}」`);
          }
          let start = source.stations.indexOf(section.from_station);
          let end = source.stations.indexOf(section.to_station);
          if (start < 0 || end < 0) {
            throw new LineError(`贯通交路「${service.name}」区段车站不在线路「${source.name}」内`);
          }
          if (start === end) {
            throw new LineError(`贯通交路「${service.name}」区段起终站不能相同`);
          }
          let indices;
          let minuteIndices;
          if (source.ring) {
            const count = (source.stations.length > 1
              && source.stations[0] === source.stations[source.stations.length - 1])
              ? source.stations.length - 1
              : source.stations.length;
            start %= count;
            end %= count;
            const sign = section.reverse ? -1 : 1;
            indices = [start];
            while (indices[indices.length - 1] !== end) {
              indices.push((indices[indices.length - 1] + sign + count) % count);
              if (indices.length > count) {
                throw new LineError(`贯通交路「${service.name}」环线区段无法到达终点`);
              }
            }
            minuteIndices = indices.slice(0, -1).map((index) => (
              sign > 0 ? index : (index - 1 + count) % count
            ));
          } else {
            if (section.reverse) {
              throw new LineError(`贯通交路「${service.name}」的 reverse 仅适用于环线区段`);
            }
            const sign = end > start ? 1 : -1;
            indices = [];
            for (let index = start; ; index += sign) {
              indices.push(index);
              if (index === end) break;
            }
            minuteIndices = indices.slice(0, -1).map((index) => (sign > 0 ? index : index - 1));
          }
          const segmentStations = indices.map((index) => source.stations[index]);
          const segmentMinutes = minuteIndices
            .filter((index) => index >= 0 && index < source.travel_minutes.length)
            .map((index) => Number(source.travel_minutes[index]));
          if (segmentMinutes.length !== segmentStations.length - 1) {
            throw new LineError(`贯通交路「${service.name}」区段缺少区间时长`);
          }
          if (stations.length && stations[stations.length - 1] !== segmentStations[0]) {
            throw new LineError(`贯通交路「${service.name}」相邻区段未在同一车站衔接`);
          }
          if (stations.length) stations.push(...segmentStations.slice(1));
          else stations.push(...segmentStations);
          travelMinutes.push(...segmentMinutes);
        }
        if (stations.length < 2) {
          throw new LineError(`贯通交路「${service.name}」至少需要两个连续区段车站`);
        }
        let system = "";
        for (const section of service.segments) {
          const source = expanded.lines.find((line) => line.id === section.line_id);
          if (source && source.system) {
            system = source.system;
            break;
          }
        }
        expanded.lines.push(new Line({
          id: service.id,
          name: service.name,
          short_name: service.short_name || service.name,
          system,
          type: service.type,
          color: service.color || "#888888",
          color2: service.color2,
          operator: service.operator,
          stations,
          travel_minutes: travelMinutes,
          headway_rush: service.headway_rush,
          headway_normal: service.headway_normal,
          directions: [
            new Direction({
              label: `${stations[stations.length - 1]}方向`,
              terminal: stations[stations.length - 1],
            }),
            new Direction({ label: `${stations[0]}方向`, terminal: stations[0] }),
          ],
          express: service.express.slice(),
        }));
      }
      return expanded;
    }

    /** 为组合中的非共站重名站添加城市后缀，并同步更新线路引用。 */
    static _qualifyStations(city, names) {
      const keys = Object.keys(names);
      if (!keys.length) return;

      const ordered = keys.slice().sort((a, b) => (b.length - a.length) || (a < b ? -1 : a > b ? 1 : 0));
      const pattern = new RegExp(ordered.map(escapeRegExp).join("|"), "g");
      const qualifyLabel = (label) => String(label).replace(pattern, (match) => names[match]);

      for (const line of city.lines) {
        line.stations = line.stations.map((station) => (has(names, station) ? names[station] : station));
        line.directions = line.directions.map((direction) => new Direction({
          label: qualifyLabel(direction.label),
          terminal: direction.terminal === null || direction.terminal === undefined
            ? null
            : (has(names, direction.terminal) ? names[direction.terminal] : direction.terminal),
          reverse: direction.reverse,
        }));
        for (const service of line.express) {
          service.stops = service.stops.map((station) => (has(names, station) ? names[station] : station));
        }
      }

      for (const service of city.through_services) {
        for (const section of service.segments) {
          if (has(names, section.from_station)) section.from_station = names[section.from_station];
          if (has(names, section.to_station)) section.to_station = names[section.to_station];
        }
        for (const express of service.express) {
          express.stops = express.stops.map((station) => (has(names, station) ? names[station] : station));
        }
      }

      city.transfers = city.transfers.map((group) => group.map((endpoint) => new TransferEndpoint({
        station: has(names, endpoint.station) ? names[endpoint.station] : endpoint.station,
        system: endpoint.system,
        legacy: endpoint.legacy,
      })));
      city.aliases = city.aliases.map((group) => group.map((station) => (
        has(names, station) ? names[station] : station
      )));
      const walks = {};
      for (const key of Object.keys(city.external_walks)) {
        const minutes = city.external_walks[key];
        const parts = String(key).split("|");
        const left = has(names, parts[0]) ? names[parts[0]] : parts[0];
        const name = parts.length > 1
          ? `${left}|${has(names, parts[1]) ? names[parts[1]] : parts[1]}`
          : left;
        walks[name] = minutes;
      }
      city.external_walks = walks;
    }

    /** 合并多座城市为一座虚拟城市，并按配置隔离不同城市的同名车站。 */
    _loadCombined(key, readDoc) {
      return this._loadParts(key, CityLibrary.COMBINED_CITIES[key], readDoc, true);
    }

    _loadParts(key, cityNames, readDoc, mergeDuplicateLines, sharedPartNames = null) {
      const merged = new City({
        name: key,
        region: mergeDuplicateLines ? "同城组合" : "跨城组合",
        version: "1.0",
      });
      const indexById = new Map();
      const indexByName = new Map();
      const lineIdMap = new Map();
      const lineSystemTargets = new Map();
      const pendingThrough = [];
      const loadedStems = new Set();
      const parts = [];
      for (const part of cityNames) {
        const stem = this.fileStem(part);
        if (loadedStems.has(stem)) continue;
        loadedStems.add(stem);
        const doc = readDoc(stem);
        if (doc === null || doc === undefined) continue;
        parts.push([part, City.fromDict(typeof doc === "string" ? JSON.parse(doc) : doc)]);
      }

      const lineDefinitionsById = new Map();
      for (const [part, city] of parts) {
        for (const line of city.lines) {
          if (!lineDefinitionsById.has(line.id)) lineDefinitionsById.set(line.id, new Map());
          lineDefinitionsById.get(line.id).set(part, JSON.stringify(line.toDict()));
        }
      }
      const sharedLineIds = new Set(
        [...lineDefinitionsById.entries()]
          .filter(([, definitions]) => definitions.size > 1
            && new Set(definitions.values()).size === 1)
          .map(([lineId]) => lineId),
      );

      const stationOwners = new Map();
      for (const [part, city] of parts) {
        for (const line of city.lines) {
          for (const station of line.stations) {
            if (!stationOwners.has(station)) stationOwners.set(station, new Set());
            stationOwners.get(station).add(part);
          }
        }
      }
      const sharedStations = new Set();
      for (const [part, city] of parts) {
        if (sharedPartNames && !sharedPartNames.has(part)) continue;
        for (const station of city.combined_shared_stations) sharedStations.add(station);
      }
      const stationSystemNames = new Set();
      for (const [, city] of parts) {
        for (const system of city.station_systems) stationSystemNames.add(system.name);
      }
      const qualifiedNames = new Map();

      for (const [part, c] of parts) {
        for (const line of c.lines) {
          line.system = `${part}::${line.system || "default"}`;
        }
        const isolatedNames = {};
        for (const [station, owners] of stationOwners) {
          if (owners.size > 1 && !sharedStations.has(station) && owners.has(part)) {
            isolatedNames[station] = `${station}（${part}）`;
          }
        }
        for (const [station, qualified] of Object.entries(isolatedNames)) {
          if (!qualifiedNames.has(station)) qualifiedNames.set(station, new Set());
          qualifiedNames.get(station).add(qualified);
        }
        CityLibrary._qualifyStations(c, isolatedNames);
        for (let ln of c.lines) {
          const originalId = ln.id;
          const originalSystem = ln.system.slice(`${part}::`.length);
          if (!mergeDuplicateLines && !sharedLineIds.has(originalId)) {
            ln.id = `${part}::${originalId}`;
          }
          let idx = indexById.get(ln.id);
          if (mergeDuplicateLines && idx === undefined && trimStr(ln.name)) {
            idx = indexByName.get(trimStr(ln.name));
          }
          if (idx !== undefined) {
            ln.system = merged.lines[idx].system;
            ln = mergeLines(merged.lines[idx], ln);
            merged.lines[idx] = ln;
          } else {
            idx = merged.lines.length;
            merged.lines.push(ln);
          }
          const targetKey = `${part}\u0000${originalSystem}`;
          if (!lineSystemTargets.has(targetKey)) lineSystemTargets.set(targetKey, new Set());
          lineSystemTargets.get(targetKey).add(ln.system);
          if (ln.system && !merged.systems.includes(ln.system)) merged.systems.push(ln.system);
          indexById.set(ln.id, idx);
          merged.line_cities[ln.id] = part;
          if (trimStr(ln.name)) indexByName.set(trimStr(ln.name), idx);
          lineIdMap.set(`${part}\u0000${originalId}`, ln.id);
        }
        for (const service of c.through_services) {
          if (!mergeDuplicateLines) service.id = `${part}::${service.id}`;
          pendingThrough.push([part, service]);
        }
        Object.assign(merged.external_walks, c.external_walks);
        for (const group of c.transfers) {
          for (const endpoint of group) {
            if (!endpoint.system || stationSystemNames.has(endpoint.system)) continue;
            const targets = lineSystemTargets.get(`${part}\u0000${endpoint.system}`);
            endpoint.system = targets && targets.size === 1
              ? [...targets][0]
              : `${part}::${endpoint.system}`;
          }
        }
        for (const grp of c.transfers) {
          if (!merged.transfers.some((item) => sameEndpointGroup(item, grp))) merged.transfers.push(grp);
        }
        for (const grp of c.aliases) {
          const signature = grp.join("\u0000");
          if (!merged.aliases.some((item) => item.join("\u0000") === signature)) {
            merged.aliases.push(grp);
          }
        }
      }

      const throughOwners = new Map();
      for (const [part, service] of pendingThrough) {
        if (merged.through_services.some((existing) => existing.id === service.id)) continue;
        for (const section of service.segments) {
          const mapped = lineIdMap.get(`${part}\u0000${section.line_id}`);
          if (mapped !== undefined) section.line_id = mapped;
        }
        merged.through_services.push(service);
        throughOwners.set(service.id, part);
      }

      for (const station of sharedStations) {
        const endpoints = [];
        for (const line of merged.lines) {
          if (!line.stations.includes(station)) continue;
          const endpoint = new TransferEndpoint({ station, system: line.system });
          if (!endpoints.some((item) => item.station === endpoint.station
            && item.system === endpoint.system)) {
            endpoints.push(endpoint);
          }
        }
        const systems = new Set(endpoints.map((endpoint) => endpoint.system));
        if (systems.size > 1 && !merged.transfers.some((item) => sameEndpointGroup(item, endpoints))) {
          merged.transfers.push(endpoints);
        }
      }

      for (const pair of CityLibrary.COMBINED_TRANSFERS[key] || []) {
        const endpoints = [];
        for (const [cityName, system, station] of pair) {
          const targets = lineSystemTargets.get(`${cityName}\u0000${system}`);
          const resolved = targets && targets.size === 1 ? [...targets][0] : `${cityName}::${system}`;
          const qualified = qualifiedNames.get(station);
          const name = qualified && qualified.size === 1 ? [...qualified][0] : station;
          const endpoint = new TransferEndpoint({ station: name, system: resolved });
          if (!endpoints.some((item) => item.station === endpoint.station
            && item.system === endpoint.system)) {
            endpoints.push(endpoint);
          }
        }
        if (endpoints.length > 1 && !merged.transfers.some((item) => sameEndpointGroup(item, endpoints))) {
          merged.transfers.push(endpoints);
        }
      }

      merged.station_systems = CityLibrary._mergeStationSystems(parts, qualifiedNames);
      const expanded = CityLibrary.withThroughServices(merged);
      for (const [lineId, owner] of throughOwners) {
        if (!has(expanded.line_cities, lineId)) expanded.line_cities[lineId] = owner;
      }
      return expanded;
    }

    /** 合并各城市的强互通系统：同名系统取并集，并补上被限定过的重名站写法。 */
    static _mergeStationSystems(parts, qualifiedNames) {
      const merged = new Map();
      for (const [, city] of parts) {
        for (const system of city.station_systems) {
          if (!merged.has(system.name)) {
            merged.set(system.name, new StationSystem({
              name: system.name, stations: [], type: system.type,
            }));
          }
          const target = merged.get(system.name);
          if (system.type && !target.type) target.type = system.type;
          for (const station of system.stations) {
            if (!target.stations.includes(station)) target.stations.push(station);
            const qualified = qualifiedNames.get(station);
            if (!qualified) continue;
            for (const name of qualified) {
              if (!target.stations.includes(name)) target.stations.push(name);
            }
          }
        }
      }
      return [...merged.values()];
    }
  }

  /** 同城组合：键 = 界面显示的城市名，值 = 参与合并的真实城市文件 */
  CityLibrary.COMBINED_CITIES = {
    "上海-苏州": ["上海", "苏州"],
    "杭州-绍兴": ["杭州", "绍兴"],
    "广州-佛山": ["广州", "佛山"],
    "深圳-香港": ["深圳", "香港"],
    "珠江三角洲": ["广州", "深圳", "佛山", "东莞"],
  };

  /** 同城组合的跨城转乘站对：按「城市, 系统, 站名」声明两端，合并时系统名自动加上城市前缀 */
  CityLibrary.COMBINED_TRANSFERS = {
    "深圳-香港": [
      [["香港", "地铁系统", "落馬洲"], ["深圳", "地铁系统", "福田口岸"]],
      [["香港", "地铁系统", "羅湖"], ["深圳", "地铁系统", "罗湖"]],
    ],
  };

  /** 多城共用一份线路库文件：城市名 -> 数据文件 stem */
  CityLibrary.SHARED_CITY_FILES = {
    "广州": "广州-佛山",
    "佛山": "广州-佛山",
    "马鞍山": "南京",
    "滁州": "南京",
    "资阳": "成都",
    "廊坊": "北京",
  };

  /** 共用文件的城市视图：该城市关注的线路排在线路库最前（其余仍按文件顺序） */
  CityLibrary.CITY_LINE_PRIORITY = {
    "马鞍山": ["nj_s2"],
    "滁州": ["nj_s4"],
    "资阳": ["cd_s3"],
    "廊坊": ["bj_m22"],
  };

  /** 共用文件中线路的归属：按线路 ID 前缀区分 */
  CityLibrary.CITY_LINE_PREFIXES = {
    "广州": "gz_",
    "佛山": "fs_",
  };

  // ---------------- 行程方案 ----------------

  class Step {
    constructor({
      line_id = "",
      direction_label = "",
      from_station = "",
      to_station = "",
      walk_minutes = null,
      manual = false,
      type = "",
      line_name = "",
      run_minutes = null,
      stops_text = "",
      color = "",
      color2 = "",
      note = "",
      headway_text = "",
      timetable = [],
      use_timetable = false,
      price = null,
      transfer = null,
      service = "",
      start_time = "",
      end_time = "",
      train_no = "",
      train_model = "",
      extras = [],
    } = {}) {
      this.line_id = line_id;
      this.direction_label = direction_label;
      this.from_station = from_station;
      this.to_station = to_station;
      this.walk_minutes = walk_minutes;
      this.manual = Boolean(manual);
      this.type = type;
      this.line_name = line_name;
      this.run_minutes = run_minutes;
      this.stops_text = stops_text;
      this.color = color;
      this.color2 = color2;
      this.note = note;
      this.headway_text = headway_text;
      this.timetable = timetable;
      this.use_timetable = Boolean(use_timetable);
      this.price = price;
      this.transfer = transfer;
      this.service = service;
      this.start_time = start_time;
      this.end_time = end_time;
      this.train_no = train_no;
      this.train_model = train_model;
      this.extras = extras;
    }

    toDict() {
      return {
        line_id: this.line_id,
        direction_label: this.direction_label,
        from_station: this.from_station,
        to_station: this.to_station,
        walk_minutes: this.walk_minutes,
        manual: this.manual,
        type: this.type,
        line_name: this.line_name,
        run_minutes: this.run_minutes,
        stops_text: this.stops_text,
        color: this.color,
        color2: this.color2,
        note: this.note,
        headway_text: this.headway_text,
        timetable: this.timetable,
        use_timetable: this.use_timetable,
        price: this.price,
        transfer: this.transfer,
        service: this.service,
        start_time: this.start_time,
        end_time: this.end_time,
        train_no: this.train_no,
        train_model: this.train_model,
        extras: this.extras,
      };
    }

    static fromDict(data) {
      const source = data || {};
      const get = (key, fallback) => (source[key] === undefined ? fallback : source[key]);
      return new Step({
        line_id: get("line_id", ""),
        direction_label: get("direction_label", ""),
        from_station: get("from_station", ""),
        to_station: get("to_station", ""),
        walk_minutes: get("walk_minutes", null),
        manual: get("manual", false),
        type: get("type", ""),
        line_name: get("line_name", ""),
        run_minutes: get("run_minutes", null),
        stops_text: get("stops_text", ""),
        color: get("color", ""),
        color2: get("color2", ""),
        note: get("note", ""),
        headway_text: get("headway_text", ""),
        timetable: get("timetable", []),
        use_timetable: get("use_timetable", false),
        price: get("price", null),
        transfer: get("transfer", null),
        service: get("service", ""),
        start_time: get("start_time", ""),
        end_time: get("end_time", ""),
        train_no: get("train_no", ""),
        train_model: get("train_model", ""),
        extras: get("extras", null) || [],
      });
    }
  }

  class Trip {
    constructor({
      name = "我的运转方案",
      date = "",
      city = "上海",
      note = "",
      transfer_walk_default = 5.0,
      paid_zone_mode = false,
      steps = [],
      fields = [],
    } = {}) {
      this.name = name;
      this.date = date;
      this.city = city;
      this.note = note;
      this.transfer_walk_default = transfer_walk_default;
      this.paid_zone_mode = Boolean(paid_zone_mode);
      this.steps = steps;
      this.fields = fields;
    }

    toDict() {
      return {
        name: this.name,
        date: this.date,
        city: this.city,
        note: this.note,
        transfer_walk_default: this.transfer_walk_default,
        paid_zone_mode: this.paid_zone_mode,
        steps: this.steps.map((step) => (step.toDict ? step.toDict() : step)),
        fields: this.fields,
      };
    }

    /** 容错解析：忽略 kind / version / segments 等非本结构的额外字段。 */
    static fromDict(data) {
      const source = Object.assign({}, data || {});
      const known = new Set(["name", "date", "city", "note", "transfer_walk_default",
        "paid_zone_mode", "steps", "fields"]);
      const steps = [];
      for (const step of (Array.isArray(source.steps) ? source.steps : [])) {
        if (step instanceof Step) steps.push(step);
        else if (step && typeof step === "object") steps.push(Step.fromDict(step));
      }
      source.steps = steps;
      const filtered = {};
      for (const key of Object.keys(source)) {
        if (known.has(key)) filtered[key] = source[key];
      }
      return new Trip(filtered);
    }
  }

  NS.TYPE_LABELS = TYPE_LABELS;
  NS.TYPE = {
    METRO: TYPE_METRO,
    SUBURBAN: TYPE_SUBURBAN,
    INTERCITY: TYPE_INTERCITY,
    TRAM: TYPE_TRAM,
    MONORAIL: TYPE_MONORAIL,
    CLOUDRAIL: TYPE_CLOUDRAIL,
    BUS: TYPE_BUS,
    RAIL: TYPE_RAIL,
    MAGLEV: TYPE_MAGLEV,
    FERRY: TYPE_FERRY,
    CABLEWAY: TYPE_CABLEWAY,
    APM: TYPE_APM,
  };
  NS.LineError = LineError;
  NS.Direction = Direction;
  NS.ExpressService = ExpressService;
  NS.ThroughSection = ThroughSection;
  NS.ThroughService = ThroughService;
  NS.Line = Line;
  NS.StationSystem = StationSystem;
  NS.TransferEndpoint = TransferEndpoint;
  NS.City = City;
  NS.CityLibrary = CityLibrary;
  NS.Step = Step;
  NS.Trip = Trip;
  NS.typeDisplay = typeDisplay;
  NS.allTypeKeys = allTypeKeys;
  NS.fmtMinutes = fmtMinutes;
  NS.pyRound = pyRound;
  NS.isNumber = isNumber;
  NS.trimStr = trimStr;
  NS.has = has;
  NS.mergeLines = mergeLines;
  NS.dedupeStrings = dedupeStrings;
  NS.sameEndpointGroup = sameEndpointGroup;
  NS.transferMergeClusters = transferMergeClusters;
  NS.mergeTransferGroups = mergeTransferGroups;
})(typeof globalThis !== "undefined" ? globalThis : this);
