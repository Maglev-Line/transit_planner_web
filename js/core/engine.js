/* 规划引擎：终点站方向解析、分段时长、经停站、换乘提示、全程汇总。
 *
 * 与 py/transit_planner/core/engine.py 一一对应；纯函数，不触碰任何 DOM。
 * 设计原则：纯手动串联（交通迷可自由绕路），本引擎只负责「算」与「提示」。
 */
(function (root) {
  "use strict";

  const NS = root.TPCore;
  const { Direction, Line, LineError, TYPE } = NS;

  const EPS = 1e-9;

  // ---------------- 转乘 / 同站异名 / 付费区 ----------------

  /** 返回与某站同站异名的全部站名（含自身）。 */
  function aliasNames(city, station, system) {
    if (city === null || city === undefined) return [station];
    for (const group of city.aliases) {
      if (group.includes(station)) return group.slice();
    }
    return [station];
  }

  function endpointMatches(endpoint, station, system) {
    return endpoint.station === station
      && (system === null || system === undefined || !endpoint.system || endpoint.system === system);
  }

  /** 返回明确关联的跨系统站点；空系统端点仅用于读取旧版数据。 */
  function transferTargets(city, station, system) {
    if (!city) return [];
    const targets = [];
    for (const group of city.transfers) {
      const sources = group.filter((endpoint) => endpointMatches(endpoint, station, system));
      for (const source of sources) {
        for (const target of group) {
          if (target === source || target.station === "") continue;
          if (target.station === station
            && (!target.system
              || (system !== null && system !== undefined && target.system === system))) {
            continue;
          }
          if (source.system && target.system && source.system === target.system) continue;
          if (!targets.some((item) => item.station === target.station
            && item.system === target.system)) {
            targets.push(target);
          }
        }
      }
    }
    return targets;
  }

  /** 返回同站异名及已声明转乘站中关联的站名。 */
  function relatedStationNames(city, station, system) {
    const groups = city.aliases;
    const names = [station];
    const seen = new Set([station]);
    const pending = [station];
    while (pending.length) {
      const current = pending.pop();
      for (const group of groups) {
        if (!group.includes(current)) continue;
        for (const name of group) {
          if (seen.has(name)) continue;
          seen.add(name);
          names.push(name);
          pending.push(name);
        }
      }
    }
    for (const endpoint of transferTargets(city, station, system)) {
      if (!seen.has(endpoint.station)) names.push(endpoint.station);
    }
    return names;
  }

  /** 返回关联站名中在线路上实际使用的名称（同站异名、已声明的转乘站对都算）。 */
  function stationNameOnLine(city, line, station) {
    for (const name of relatedStationNames(city, station)) {
      if (line.stations.includes(name)) return name;
    }
    return station;
  }

  /** 两站是否为同一车站（同名或同站异名），同付费系统不出闸。 */
  function stationsSame(city, a, b, aSystem, bSystem) {
    if (aSystem !== null && aSystem !== undefined
      && bSystem !== null && bSystem !== undefined && aSystem !== bSystem) {
      return false;
    }
    if (a === b) return true;
    if (!city) return false;
    for (const group of city.aliases) {
      if (group.includes(a) && group.includes(b)) return true;
    }
    return false;
  }

  /** 判断两个系统限定的车站是否在数据中声明为跨系统转乘站对。 */
  function isKnownTransfer(city, a, b, aSystem, bSystem) {
    if (!city) return false;
    const hasA = aSystem !== null && aSystem !== undefined;
    const hasB = bSystem !== null && bSystem !== undefined;
    for (const group of city.transfers) {
      const sources = group.filter((endpoint) => endpointMatches(endpoint, a, aSystem));
      const destinations = group.filter((endpoint) => endpointMatches(endpoint, b, bSystem));
      for (const source of sources) {
        for (const destination of destinations) {
          if (source === destination) continue;
          if (source.system && destination.system && source.system === destination.system) continue;
          if (hasA && hasB && aSystem === bSystem) {
            if (source.system && destination.system) continue;
          }
          return true;
        }
      }
    }
    return false;
  }

  /** 本段上车前是否跨系统转乘；用户强制指定优先。 */
  function stepIsTransfer(city, prevArrival, step, prevSystem, currentSystem) {
    if (step.transfer !== null && step.transfer !== undefined) return Boolean(step.transfer);
    if (prevSystem !== null && prevSystem !== undefined
      && currentSystem !== null && currentSystem !== undefined && prevSystem !== currentSystem) {
      return true;
    }
    if (prevArrival !== null && prevArrival !== undefined
      && prevSystem !== null && prevSystem !== undefined
      && currentSystem !== null && currentSystem !== undefined
      && isKnownTransfer(city, prevArrival, step.from_station, prevSystem, currentSystem)) {
      return true;
    }
    return false;
  }

  // ---------------- 站表 / 区间 ----------------

  /** 返回乘车方向沿站表的走向：+1 升序，-1 降序（环线按 reverse 决定）。 */
  function directionSign(line, direction) {
    if (line.direction_stops && Object.keys(line.direction_stops).length) {
      const own = line.stopList(direction.label);
      if (own.length) {
        // 上下行分离：第一个有站表的方向视为正向，其余视为反向（站表按各自行车顺序记录）
        const first = line.directions.find((item) => line.stopList(item.label).length);
        return first && direction.label === first.label ? 1 : -1;
      }
    }
    if (direction.terminal !== null && direction.terminal !== undefined) {
      const idx = line.stationIndex(direction.terminal);
      return idx === line.stations.length - 1 ? 1 : -1;
    }
    return direction.reverse ? -1 : 1;
  }

  /** 环线的真实站数（首尾重复记录闭合站时按 n-1 站走环）。 */
  function ringUniqueCount(line) {
    const n = line.stations.length;
    if (n >= 2 && line.stations[0] === line.stations[n - 1]) return n - 1;
    return n;
  }

  /** 求从 fromIdx 沿 sign 到 toIdx 的站序与运行分钟；环线允许绕行。 */
  function pathIndices(line, sign, fromIdx, toIdx) {
    const n = line.stations.length;
    if (line.ring) {
      const m = ringUniqueCount(line);
      fromIdx = ((fromIdx % m) + m) % m;
      toIdx = ((toIdx % m) + m) % m;
      const stops = [fromIdx];
      let cur = fromIdx;
      let minutes = 0;
      const fullLoop = fromIdx === toIdx;
      while (cur !== toIdx || (fullLoop && stops.length === 1)) {
        const nxt = ((cur + sign) % m + m) % m;
        minutes += Number(line.travel_minutes[sign > 0 ? cur : nxt]);
        cur = nxt;
        stops.push(cur);
        if (stops.length > m + 1) {
          throw new LineError(
            `线路 ${line.name} 中 ${line.stations[fromIdx]} 无法到达 ${line.stations[toIdx]}`,
          );
        }
      }
      return [stops, minutes];
    }
    const delta = toIdx - fromIdx;
    if (sign > 0 && delta <= 0) {
      throw new LineError(
        `在 ${line.name} 当前方向（${directionLabel(line, fromIdx)}）中，`
        + `无法从 ${line.stations[fromIdx]} 到 ${line.stations[toIdx]}`,
      );
    }
    if (sign < 0 && delta >= 0) {
      throw new LineError(
        `在 ${line.name} 当前方向中，无法从 ${line.stations[fromIdx]} 到 ${line.stations[toIdx]}`,
      );
    }
    const indices = [];
    for (let index = fromIdx; ; index += sign) {
      indices.push(index);
      if (index === toIdx) break;
    }
    let minutes = 0;
    for (let index = Math.min(fromIdx, toIdx); index < Math.max(fromIdx, toIdx); index += 1) {
      minutes += Number(line.travel_minutes[index]);
    }
    return [indices, minutes];
  }

  /** 给定当前站下标，返回驶向的方向标签（沿默认方向）。 */
  function directionLabel(line, stationIdx) {
    void stationIdx;
    if (line.directions.length === 2) return line.directions[1].label;
    return line.directions[0].label;
  }

  /** 线路上任意两站之间的基础运行分钟（含沿途全部中间区间）。 */
  function sectionMinutes(line, a, b) {
    const i = line.stationIndex(a);
    const j = line.stationIndex(b);
    const lo = Math.min(i, j);
    const hi = Math.max(i, j);
    let minutes = 0;
    for (let k = lo; k < hi; k += 1) minutes += Number(line.travel_minutes[k]);
    return minutes;
  }

  /** 方向停靠站表内两站之间的运行分钟：优先用该方向的区间分钟，缺失时退回总站表。 */
  function stopsSectionMinutes(line, direction, stops, fromI, toI) {
    const lo = Math.min(fromI, toI);
    const hi = Math.max(fromI, toI);
    const minutes = line.minutesList(direction.label);
    if (minutes.length >= hi) {
      let total = 0;
      for (let k = lo; k < hi; k += 1) total += minutes[k];
      return total;
    }
    return sectionMinutes(line, stops[lo], stops[hi]);
  }

  /** 快车从 a 到 b 的运行分钟。 */
  function expressSectionMinutes(line, service, a, b) {
    const i = service.stops.indexOf(a);
    const j = service.stops.indexOf(b);
    if (j > i && service.section_minutes.length > i) {
      return Number(service.section_minutes[i]);
    }
    if (j < i && service.section_minutes.length > j) {
      return Number(service.section_minutes[j]);
    }
    const base = sectionMinutes(line, a, b);
    const skipped = Math.max(0, Math.abs(line.stationIndex(b) - line.stationIndex(a)) - 1);
    const saving = Math.max(0, Number(service.skip_minutes)) * skipped;
    return Math.max(base * 0.35, base - saving);
  }

  /** 快车停靠站表中，从起点到终点的停靠站序列（环线允许绕行）。 */
  function servicePath(line, service, fromStation, toStation) {
    const stops = service.stops;
    const m = stops.length;
    if (m < 2) throw new LineError(`线路 ${line.name} 的「${service.name}」停靠站不足 2 个`);
    const fromI = stops.indexOf(fromStation);
    const toI = stops.indexOf(toStation);
    if (line.ring) {
      const path = [stops[fromI]];
      let cur = fromI;
      while (cur !== toI) {
        cur = (cur + 1) % m;
        path.push(stops[cur]);
        if (path.length > m) {
          throw new LineError(`「${service.name}」无法从 ${fromStation} 到达 ${toStation}`);
        }
      }
      return path;
    }
    if (fromI > toI) {
      const out = [];
      for (let k = fromI; k >= toI; k -= 1) out.push(stops[k]);
      return out;
    }
    return stops.slice(fromI, toI + 1);
  }

  /** 按快车（大站车）停靠站表计算一段行程。 */
  function computeServiceStep(line, direction, fromStation, toStation, serviceId) {
    const service = line.expressService(serviceId);
    const plainStops = new Set(service.stops);
    for (const station of [fromStation, toStation]) {
      if (!plainStops.has(station)) {
        throw new LineError(`「${service.name}」不停靠 ${station}`);
      }
    }
    const sign = directionSign(line, direction);
    const fromIdx = line.stationIndex(fromStation);
    const toIdx = line.stationIndex(toStation);
    if (sign > 0 && fromIdx > toIdx) {
      throw new LineError(`${fromStation} → ${toStation} 与当前方向不符`);
    }
    if (sign < 0 && fromIdx < toIdx) {
      throw new LineError(`${fromStation} → ${toStation} 与当前方向不符`);
    }
    const path = servicePath(line, service, fromStation, toStation);
    let minutes = 0;
    for (let k = 0; k < path.length - 1; k += 1) {
      minutes += expressSectionMinutes(line, service, path[k], path[k + 1]);
    }
    return [path, minutes];
  }

  /**
   * 计算一段行程。返回 [经停站列表(含起点终点), 运行分钟]。
   *
   * serviceId 非空时按该快车服务的停靠站表计算（只停大站、运行更快）。
   * 方向有自己的停靠站表（上下行不一致）时，只有表内的车站可以上下车。
   */
  function computeStep(line, direction, fromStation, toStation, serviceId) {
    const ownStops = line.stopList(direction.label);
    let stops;
    let minutes;
    if (serviceId) {
      [stops, minutes] = computeServiceStep(line, direction, fromStation, toStation, serviceId);
    } else if (ownStops.length) {
      if (!ownStops.includes(fromStation) || !ownStops.includes(toStation)) {
        const blocked = [fromStation, toStation].filter((s) => !ownStops.includes(s));
        throw new LineError(`「${direction.label}」不停靠 ${blocked.join("、")}`);
      }
      const fromI = ownStops.indexOf(fromStation);
      const toI = ownStops.indexOf(toStation);
      if (fromI === toI) throw new LineError("起点与终点相同");
      minutes = stopsSectionMinutes(line, direction, ownStops, fromI, toI);
      stops = fromI < toI
        ? ownStops.slice(fromI, toI + 1)
        : ownStops.slice(toI, fromI + 1).reverse();
      return [stops, minutes];
    } else {
      const fromIdx = line.stationIndex(fromStation);
      const toIdx = line.stationIndex(toStation);
      if (fromIdx === toIdx && !line.ring) throw new LineError("起点与终点相同");
      const sign = directionSign(line, direction);
      const [indices, run] = pathIndices(line, sign, fromIdx, toIdx);
      stops = indices.map((index) => line.stations[index]);
      minutes = run;
    }
    if (ownStops.length) {
      const served = new Set(ownStops);
      if (!served.has(fromStation) || !served.has(toStation)) {
        const blocked = [fromStation, toStation].filter((s) => !served.has(s));
        throw new LineError(`「${direction.label}」不停靠 ${blocked.join("、")}`);
      }
      stops = stops.filter((station) => served.has(station));
    }
    return [stops, minutes];
  }

  // ---------------- 结果结构 ----------------

  class SegmentResult {
    constructor({
      step = null,
      line = null,
      direction = null,
      stops = [],
      run_minutes = 0.0,
      walk_minutes = 0.0,
      stop_count = 0,
      manual = false,
      transfer = false,
      paid_zone_index = 0,
      service_name = "",
    } = {}) {
      this.step = step;
      this.line = line;
      this.direction = direction;
      this.stops = stops;
      this.run_minutes = run_minutes;
      this.walk_minutes = walk_minutes;
      this.stop_count = stop_count;
      this.manual = manual;
      this.transfer = transfer;
      this.paid_zone_index = paid_zone_index;
      this.service_name = service_name;
    }

    get segmentMinutes() {
      return this.walk_minutes + this.run_minutes;
    }
  }

  class PaidZone {
    constructor({ index = 0, entry_station = "", exit_station = "", segments = [], price = null } = {}) {
      this.index = index;
      this.entry_station = entry_station;
      this.exit_station = exit_station;
      this.segments = segments;
      this.price = price;
    }

    get runMinutes() {
      return this.segments.reduce((sum, seg) => sum + seg.run_minutes, 0);
    }
  }

  class TripResult {
    constructor({ segments = [] } = {}) {
      this.segments = segments;
    }

    get totalRun() {
      return this.segments.reduce((sum, seg) => sum + seg.run_minutes, 0);
    }

    get totalWalk() {
      return this.segments.reduce((sum, seg) => sum + seg.walk_minutes, 0);
    }

    get totalMinutes() {
      return this.totalRun + this.totalWalk;
    }

    // 仅统计同一系统内的换线；跨系统单独计为转乘。
    get transferCount() {
      let count = 0;
      for (let i = 1; i < this.segments.length; i += 1) {
        const current = this.segments[i];
        const previous = this.segments[i - 1];
        if (current.line.id !== previous.line.id
          && (current.manual || previous.manual || current.line.system === previous.line.system)
          && !current.transfer) {
          count += 1;
        }
      }
      return count;
    }

    // 「转乘」次数（跨线路系统）
    get fareTransferCount() {
      return this.segments.filter((seg) => seg.transfer).length;
    }

    get lineCount() {
      return new Set(this.segments.map((seg) => seg.line.id)).size;
    }

    /** 将行程段按付费区分组。 */
    get paidZones() {
      const groups = new Map();
      for (const seg of this.segments) {
        if (!groups.has(seg.paid_zone_index)) groups.set(seg.paid_zone_index, []);
        groups.get(seg.paid_zone_index).push(seg);
      }
      const out = [];
      for (const index of [...groups.keys()].sort((a, b) => a - b)) {
        const segs = groups.get(index);
        const price = segs.length ? segs[0].step.price : null;
        out.push(new PaidZone({
          index,
          entry_station: segs[0].step.from_station,
          exit_station: segs[segs.length - 1].step.to_station,
          segments: segs,
          price,
        }));
      }
      return out;
    }
  }

  // ---------------- 行程评估 ----------------

  /** 解析用户输入的经停站文本（顿号/逗号/箭头/空格分隔）。 */
  function parseStops(text) {
    if (!text) return [];
    return String(text).split(/[、，,/→>·\s]+/).map((part) => part.trim()).filter((part) => part !== "");
  }

  function resolveWalkInternal(step, prevArrival, defaultWalk, city, prevSystem, currentSystem) {
    if (prevArrival === null || prevArrival === undefined) {
      return step.walk_minutes !== null && step.walk_minutes !== undefined
        ? Number(step.walk_minutes) : 0.0;
    }
    if (step.walk_minutes !== null && step.walk_minutes !== undefined) {
      return Number(step.walk_minutes);
    }
    if (stationsSame(city, prevArrival, step.from_station, prevSystem, currentSystem)) {
      return 0.0;
    }
    return Number(defaultWalk);
  }

  /** 公开版换乘步行解析（供界面显示默认值使用）。 */
  function resolveWalk(step, prevArrival, defaultWalk, city, prevSystem, currentSystem) {
    return resolveWalkInternal(step, prevArrival, defaultWalk, city, prevSystem, currentSystem);
  }

  /** 返回数据库行程段的系统；手动段或未加载数据库时未知。 */
  function stepSystem(city, step) {
    if (!city || !step || step.manual) return null;
    try {
      return city.line(step.line_id).system;
    } catch (error) {
      if (error instanceof LineError) return null;
      throw error;
    }
  }

  /**
   * 根据起终点自动选择可乘坐的方向（数据库线路用）。
   *
   * 优先返回走向与行程一致的可行方向；环线等多解情形退回第一个可行方向。
   * 无法到达返回 null。serviceId 非空时按快车停靠站表判断可达性。
   */
  function pickDirection(line, fromStation, toStation, serviceId) {
    let fromIdx;
    let toIdx;
    try {
      fromIdx = line.stationIndex(fromStation);
      toIdx = line.stationIndex(toStation);
    } catch (error) {
      if (error instanceof LineError) return null;
      throw error;
    }
    if (fromIdx === toIdx && !line.ring) return null;
    const candidates = [];
    for (const direction of line.directions) {
      try {
        computeStep(line, direction, fromStation, toStation, serviceId || "");
        candidates.push(direction);
      } catch (error) {
        if (!(error instanceof LineError)) throw error;
      }
    }
    if (!candidates.length) return null;
    // 方向自带停靠站表时：该方向站表内的行车顺序就是行进方向，据此判断
    for (const direction of candidates) {
      const own = line.stopList(direction.label);
      if (own.includes(fromStation) && own.includes(toStation)
        && own.indexOf(fromStation) < own.indexOf(toStation)) {
        return direction;
      }
    }
    const ascending = toIdx > fromIdx;
    for (const direction of candidates) {
      let sign;
      try {
        sign = directionSign(line, direction);
      } catch (error) {
        if (!(error instanceof LineError)) throw error;
        continue;
      }
      if (line.ring || (sign > 0) === ascending) return direction;
    }
    return candidates[0];
  }

  /** 手动自选行程段：不依赖任何线路数据库。 */
  function evaluateManualStep(step, prevArrival, defaultWalk, city, prevSystem) {
    const lineName = step.line_name || "手动线路";
    const line = new Line({
      id: `manual_${lineName}`,
      name: lineName,
      short_name: lineName,
      type: step.type || TYPE.METRO,
      color: step.color || "#888888",
      color2: step.color2 || "",
      stations: [step.from_station, step.to_station],
      headway_rush: 1.0,
      headway_normal: 1.0,
    });
    const direction = new Direction({
      label: step.direction_label || "手动方向", terminal: null, reverse: false,
    });
    let stops = parseStops(step.stops_text);
    if (!stops.length) stops = [step.from_station, step.to_station];
    const run = Number(step.run_minutes || 0);
    const walk = resolveWalkInternal(step, prevArrival, defaultWalk, city, prevSystem, null);
    const stopCount = stops.length >= 2 ? Math.max(0, stops.length - 1) : 0;
    return new SegmentResult({
      step,
      line,
      direction,
      stops,
      run_minutes: run,
      walk_minutes: walk,
      stop_count: stopCount,
      manual: true,
    });
  }

  /**
   * 评估整个方案，逐段校验并计算时长/经停站/步行，并按付费区划分。
   *
   * city 可为 null（纯手动跨城方案时使用），但存在非手动行程段时会报错。
   */
  function evaluateTrip(city, trip) {
    const result = new TripResult();
    let prevArrival = null;
    let prevSystem = null;
    let zone = 0;
    for (let i = 0; i < trip.steps.length; i += 1) {
      const step = trip.steps[i];
      const currentSystem = stepSystem(city, step);
      const transfer = i > 0 && stepIsTransfer(city, prevArrival, step, prevSystem, currentSystem);
      if (transfer) zone += 1;
      let seg;
      if (step.manual) {
        seg = evaluateManualStep(step, prevArrival, trip.transfer_walk_default, city, prevSystem);
      } else {
        if (!city) {
          throw new LineError(
            "未加载线路库：非手动行程段需要城市线路数据，请切换城市或使用手动自选模式。",
          );
        }
        const line = city.line(step.line_id);
        const serviceId = step.service || "";
        if (serviceId) line.expressService(serviceId);
        const dirIdx = line.directionIndex(step.direction_label);
        const direction = line.directions[dirIdx];
        const [stops, minutes] = computeStep(
          line, direction, step.from_station, step.to_station, serviceId,
        );
        const walk = resolveWalkInternal(
          step, prevArrival, trip.transfer_walk_default, city, prevSystem, currentSystem,
        );
        seg = new SegmentResult({
          step,
          line,
          direction,
          stops,
          run_minutes: minutes,
          walk_minutes: walk,
          stop_count: stops.length - 1,
          manual: false,
          service_name: serviceId ? line.expressService(serviceId).name : "",
        });
      }
      seg.transfer = transfer;
      seg.paid_zone_index = zone;
      result.segments.push(seg);
      prevArrival = step.to_station;
      prevSystem = currentSystem;
    }
    return result;
  }

  /** 付费区票价明细：[[序号, 进闸站, 出闸站, 票价]]（仅统计已填写票价）。 */
  function zonePrices(trip, result) {
    void trip;
    const out = [];
    for (const zone of result.paidZones) {
      if (zone.price !== null && zone.price !== undefined) {
        out.push([zone.index + 1, zone.entry_station, zone.exit_station, Number(zone.price)]);
      }
    }
    return out;
  }

  /**
   * 全程总票价。
   *
   * 付费区模式：按「进闸站→出闸站」一次计费，只累加每个付费区进闸段填写的票价；
   * 否则累加每段票价。
   */
  function priceTotal(trip, result) {
    if (trip.paid_zone_mode) {
      return zonePrices(trip, result).reduce((sum, item) => sum + item[3], 0);
    }
    return result.segments
      .filter((seg) => seg.step.price !== null && seg.step.price !== undefined)
      .reduce((sum, seg) => sum + seg.step.price, 0);
  }

  /** 换乘提示：某站关联的可换乘线路及方向，可排除刚乘坐的线路。 */
  function transferHints(city, station, excludeLineId) {
    const sourceLine = excludeLineId
      ? city.lines.find((line) => line.id === excludeLineId) : undefined;
    const sourceSystem = sourceLine ? sourceLine.system : null;
    const seen = new Set();
    const out = [];
    for (const s of aliasNames(city, station, sourceSystem)) {
      for (const ln of city.linesServing(s)) {
        if (sourceSystem !== null && sourceSystem !== undefined && ln.system !== sourceSystem) continue;
        if (ln.id === excludeLineId || seen.has(ln.id)) continue;
        seen.add(ln.id);
        out.push([ln, ln.directions]);
      }
    }
    for (const endpoint of transferTargets(city, station, sourceSystem)) {
      for (const ln of city.linesServing(endpoint.station)) {
        if (endpoint.system && ln.system !== endpoint.system) continue;
        if (ln.id === excludeLineId || seen.has(ln.id)) continue;
        seen.add(ln.id);
        out.push([ln, ln.directions]);
      }
    }
    return out;
  }

  /**
   * 当前站、当前方向下，可以到达的后续站点列表（供界面选择）。
   *
   * serviceId 非空时只返回该快车服务停靠的后续车站。
   * 方向有自己的停靠站表时，按该表顺序返回后续车站（表外车站不服务）。
   */
  function reachableFrom(city, line, direction, fromStation, serviceId) {
    void city;
    const ownStops = line.stopList(direction.label);
    if (ownStops.length) {
      if (!ownStops.includes(fromStation)) {
        throw new LineError(`「${direction.label}」不停靠 ${fromStation}`);
      }
      const served = new Set(ownStops);
      let out = ownStops.slice(ownStops.indexOf(fromStation) + 1);
      if (serviceId) {
        const stalls = new Set(line.expressService(serviceId).stops);
        out = out.filter((station) => stalls.has(station) && served.has(station));
      }
      return out;
    }
    if (serviceId) {
      const stops = line.expressService(serviceId).stops;
      if (!stops.includes(fromStation)) {
        throw new LineError(`「${serviceId}」不停靠 ${fromStation}`);
      }
      const m = stops.length;
      const i = stops.indexOf(fromStation);
      let forward;
      if (line.ring) {
        forward = [];
        for (let k = 1; k < m; k += 1) forward.push(stops[(i + k) % m]);
      } else {
        forward = stops.slice(i + 1);
      }
      return directionSign(line, direction) > 0 ? forward : forward.slice().reverse();
    }
    const sign = directionSign(line, direction);
    let fromIdx = line.stationIndex(fromStation);
    if (line.ring) {
      const m = ringUniqueCount(line);
      fromIdx = ((fromIdx % m) + m) % m;
      const out = [];
      for (let k = 1; k < m; k += 1) out.push(line.stations[((fromIdx + sign * k) % m + m) % m]);
      return out;
    }
    if (sign > 0) return line.stations.slice(fromIdx + 1);
    return line.stations.slice(0, fromIdx).reverse();
  }

  /**
   * 强互通系统提示：某站可转乘的、只登记车站名的系统。
   *
   * 返回 [[系统名, 该站在此系统中的站名列表, 交通类型]]；同一系统只出现一次。
   */
  function stationSystemHints(city, station, sourceSystem) {
    const out = [];
    const seen = new Set();
    const names = aliasNames(city, station, sourceSystem);
    for (const name of names) {
      for (const system of city.stationSystemsAt(name)) {
        if (seen.has(system.name)) continue;
        seen.add(system.name);
        out.push([system.name, [name], system.type]);
      }
    }
    const endpoints = [];
    for (const name of names) {
      for (const endpoint of transferTargets(city, name, sourceSystem)) {
        if (!endpoints.some((item) => item.station === endpoint.station)) endpoints.push(endpoint);
      }
    }
    for (const endpoint of endpoints) {
      for (const system of city.stationSystemsAt(endpoint.station)) {
        if (seen.has(system.name)) continue;
        seen.add(system.name);
        out.push([system.name, [endpoint.station], system.type]);
      }
    }
    return out;
  }

  /** 城市内全部站点的去重有序列表。 */
  function allStations(city) {
    const seen = new Set();
    const out = [];
    for (const line of city.lines) {
      for (const station of line.stations) {
        if (seen.has(station)) continue;
        seen.add(station);
        out.push(station);
      }
    }
    return out;
  }

  NS.engine = {
    EPS,
    aliasNames,
    transferTargets,
    relatedStationNames,
    stationNameOnLine,
    stationsSame,
    isKnownTransfer,
    stepIsTransfer,
    directionSign,
    ringUniqueCount,
    pathIndices,
    directionLabel,
    sectionMinutes,
    expressSectionMinutes,
    servicePath,
    computeServiceStep,
    computeStep,
    SegmentResult,
    PaidZone,
    TripResult,
    parseStops,
    resolveWalk,
    stepSystem,
    pickDirection,
    evaluateManualStep,
    evaluateTrip,
    zonePrices,
    priceTotal,
    transferHints,
    reachableFrom,
    stationSystemHints,
    allStations,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
