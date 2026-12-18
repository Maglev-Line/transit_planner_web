/* 智能规划：按换乘次数与出行时间给出若干最优方案。
 *
 * 与 py/route_planner.py 一一对应，复用 models / engine 的城市数据、方向判定与区间时长。
 *
 * 搜索模型：
 * - 节点 = （线路, 站表下标）；
 * - 乘车边 = 线路上相邻两站，耗时取 travel_minutes；
 * - 换乘边 = 同一系统内同站或同站异名换乘耗时 0；跨系统转乘按默认步行分钟计；
 * - 状态额外记录已换乘次数，从而得到「不同换乘次数下的最短时间」，
 *   再按 (时间 + 换乘折算分钟 × 换乘次数) 排序，并提供最快 / 少换乘等方案。
 */
(function (root) {
  "use strict";

  const NS = root.TPCore;
  const engine = NS.engine;
  const { Direction, LineError } = NS;
  const pyRound = NS.pyRound;

  const TRANSFER_PENALTY = 4.0; // 每次换乘折算的分钟数，仅用于综合排序
  const MAX_TRANSFERS = 6; // 搜索时允许的最大换乘次数
  const MAX_PLANS = 5; // 最多返回的方案数

  const SEP = "\u0000";
  const nodeKey = (node) => `${node[0]}${SEP}${node[1]}`;
  const lastKey = (last) => `${last[0]}${SEP}${last[1]}`;
  const labelKey = (node, transfers, last) => (
    `${nodeKey(node)}${SEP}${transfers}${SEP}${lastKey(last)}`
  );

  function makeEdge(kind, start, end, minutes, sign, isTransfer, service) {
    return {
      kind,
      start,
      end,
      minutes,
      sign: sign || 0,
      is_transfer: Boolean(isTransfer),
      service: service || "",
    };
  }

  /** 最小堆：按 (minutes, 插入序号) 排序，与 Python heapq 的元组比较一致。 */
  class MinHeap {
    constructor() {
      this.items = [];
    }

    get size() {
      return this.items.length;
    }

    push(item) {
      const items = this.items;
      items.push(item);
      let index = items.length - 1;
      while (index > 0) {
        const parent = (index - 1) >> 1;
        if (!less(items[index], items[parent])) break;
        [items[index], items[parent]] = [items[parent], items[index]];
        index = parent;
      }
    }

    pop() {
      const items = this.items;
      const top = items[0];
      const last = items.pop();
      if (items.length) {
        items[0] = last;
        let index = 0;
        for (;;) {
          const left = index * 2 + 1;
          const right = left + 1;
          let smallest = index;
          if (left < items.length && less(items[left], items[smallest])) smallest = left;
          if (right < items.length && less(items[right], items[smallest])) smallest = right;
          if (smallest === index) break;
          [items[index], items[smallest]] = [items[smallest], items[index]];
          index = smallest;
        }
      }
      return top;
    }
  }

  function less(a, b) {
    if (a.minutes !== b.minutes) return a.minutes < b.minutes;
    return a.counter < b.counter;
  }

  /** 环线闭合站去重后的真实站数（与内核保持一致）。 */
  function uniqueCount(line) {
    const n = line.stations.length;
    if (line.ring && n >= 2 && line.stations[0] === line.stations[n - 1]) return n - 1;
    return n;
  }

  function throughServiceIds(city) {
    return new Set(city.through_services.map((service) => service.id));
  }

  /** 站名 → 停靠线路与站表下标（环线闭合站只保留一个下标）。 */
  function stationLines(city) {
    const out = new Map();
    const throughIds = throughServiceIds(city);
    for (const line of city.lines) {
      if (throughIds.has(line.id)) continue;
      const count = uniqueCount(line);
      for (let idx = 0; idx < count; idx += 1) {
        const station = line.stations[idx];
        if (!out.has(station)) out.set(station, []);
        out.get(station).push([line, idx]);
      }
    }
    return out;
  }

  /** 按行驶走向返回「通过不停靠」的站集合：[正向, 反向]。 */
  function directionSkips(line) {
    const forward = new Set();
    const reverse = new Set();
    for (const direction of line.directions) {
      const skipped = line.skippedStations(direction.label);
      if (!skipped.length) continue;
      if (engine.directionSign(line, direction) > 0) {
        for (const station of skipped) forward.add(station);
      } else {
        for (const station of skipped) reverse.add(station);
      }
    }
    return [forward, reverse];
  }

  /** 构建普通车和快车停靠站之间的双向乘车边。 */
  function rideEdges(city) {
    const edges = new Map();
    const throughIds = throughServiceIds(city);
    const add = (from, to, minutes, sign, service) => {
      const key = nodeKey(from);
      if (!edges.has(key)) edges.set(key, []);
      edges.get(key).push(makeEdge("ride", from, to, minutes, sign, false, service));
    };
    for (const line of city.lines) {
      if (throughIds.has(line.id)) continue;
      const count = uniqueCount(line);
      if (count < 2) continue;
      if (line.directionSplit && !line.ring) {
        // 上下行分离：按各方向自己的停靠站表与区间分钟建边
        for (const direction of line.directions) {
          const stops = line.stopList(direction.label);
          if (stops.length < 2) continue;
          const minutes = line.minutesList(direction.label);
          const sign = engine.directionSign(line, direction);
          for (let k = 0; k < stops.length - 1; k += 1) {
            const from = line.stationIndex(stops[k]);
            const to = line.stationIndex(stops[k + 1]);
            const value = k < minutes.length ? Number(minutes[k]) : 3;
            if (value < 0) continue;
            add([line.id, from], [line.id, to], value, sign, "");
            add([line.id, to], [line.id, from], value, -sign, "");
          }
        }
        continue;
      }
      if (line.ring) {
        for (let i = 0; i < count; i += 1) {
          const j = (i + 1) % count;
          if (i >= line.travel_minutes.length) continue;
          const minutes = Number(line.travel_minutes[i]);
          if (minutes < 0) continue;
          add([line.id, i], [line.id, j], minutes, 1, "");
          add([line.id, j], [line.id, i], minutes, -1, "");
        }
      } else {
        for (let i = 0; i < count - 1; i += 1) {
          if (i >= line.travel_minutes.length) continue;
          const minutes = Number(line.travel_minutes[i]);
          if (minutes < 0) continue;
          add([line.id, i], [line.id, i + 1], minutes, 1, "");
          add([line.id, i + 1], [line.id, i], minutes, -1, "");
        }
        for (const service of line.express) {
          for (let k = 0; k < service.stops.length - 1; k += 1) {
            const startStation = service.stops[k];
            const endStation = service.stops[k + 1];
            const startIndex = line.stationIndex(startStation);
            const endIndex = line.stationIndex(endStation);
            const minutes = engine.expressSectionMinutes(line, service, startStation, endStation);
            add([line.id, startIndex], [line.id, endIndex], minutes, 1, service.id);
            add([line.id, endIndex], [line.id, startIndex], minutes, -1, service.id);
          }
        }
      }
    }
    return edges;
  }

  /** 返回一个函数：节点 → 可换乘的边。结果按节点缓存。 */
  function transferOptions(city, stationLinesMap, lineById, defaultWalk) {
    const cache = new Map();
    return function options(node) {
      const key = nodeKey(node);
      if (cache.has(key)) return cache.get(key);
      const line = lineById.get(node[0]);
      const station = line.stations[node[1]];
      const best = new Map();

      const add = (otherLine, otherIdx, minutes, isTransfer) => {
        const target = [otherLine.id, otherIdx];
        if (nodeKey(target) === key) return;
        const targetKey = nodeKey(target);
        const prev = best.get(targetKey);
        if (!prev
          || minutes < prev.minutes
          || (minutes === prev.minutes && !isTransfer && prev.is_transfer)) {
          best.set(targetKey, makeEdge("transfer", node, target, minutes, 0, isTransfer, ""));
        }
      };

      const names = new Set(engine.aliasNames(city, station, line.system));
      for (const name of names) {
        for (const [otherLine, otherIdx] of (stationLinesMap.get(name) || [])) {
          if (otherLine.id !== line.id && otherLine.system === line.system) {
            add(otherLine, otherIdx, 0.0, false);
          }
        }
      }
      for (const endpoint of engine.transferTargets(city, station, line.system)) {
        for (const [otherLine, otherIdx] of (stationLinesMap.get(endpoint.station) || [])) {
          if (endpoint.system && otherLine.system !== endpoint.system) continue;
          if (otherLine.id !== line.id) {
            add(otherLine, otherIdx, defaultWalk, true);
          }
        }
      }
      const list = [...best.values()];
      cache.set(key, list);
      return list;
    };
  }

  /** 线路 ID → [正向通过不停靠站, 反向通过不停靠站]。 */
  function skipIndex(city) {
    const out = new Map();
    for (const line of city.lines) {
      if (!line.direction_stops || !Object.keys(line.direction_stops).length) continue;
      out.set(line.id, directionSkips(line));
    }
    return out;
  }

  /** 该站是否在本方向「通过但不停靠」（不能上下车）。 */
  function isSkipped(skips, lineId, station, sign) {
    const entry = skips.get(lineId);
    if (!entry || !sign) return false;
    return (sign > 0 ? entry[0] : entry[1]).has(station);
  }

  /**
   * 多标签 Dijkstra：键 = (节点, 换乘次数, 最后一步类型)。
   *
   * 返回 { labels, rideLabels }：
   * - labels 用于继续搜索；
   * - rideLabels 只记录「最后一步是乘车」的标签，供方案终点使用。
   */
  function dijkstra({
    starts, rideEdges: edgeMap, transferOptions: optionsFn, maxTransfers,
    excludeLineId = "", stationOf = () => "", skips = new Map(),
  }) {
    const labels = new Map();
    const rideLabels = new Map();
    const heap = new MinHeap();
    let counter = 0;

    const push = (node, transfers, minutes, prevKey, edge, last) => {
      // 先记录乘车终点，即使该状态随后被同时间的换乘标签占位
      if (edge && edge.kind === "ride") {
        if (!isSkipped(skips, edge.end[0], stationOf(edge.end), edge.sign)) {
          const rideKey = labelKey(node, transfers, last);
          const current = rideLabels.get(rideKey);
          if (!current || minutes < current.minutes - engine.EPS) {
            rideLabels.set(rideKey, { minutes, prev: prevKey, edge });
          }
        }
      }

      const key = labelKey(node, transfers, last);
      const current = labels.get(key);
      if (current && current.minutes <= minutes + engine.EPS) return;
      // 只与「来向相同」的标签比较，避免不同来向的等时标签互相挤出
      for (let t = 0; t <= transfers; t += 1) {
        const other = labels.get(labelKey(node, t, last));
        if (other && other.minutes <= minutes + engine.EPS) return;
      }
      labels.set(key, { minutes, prev: prevKey, edge });
      counter += 1;
      heap.push({ minutes, counter, node, transfers, last });
    };

    for (const node of starts) push(node, 0, 0.0, null, null, ["start", 0]);

    while (heap.size) {
      const item = heap.pop();
      const { node, transfers, last } = item;
      const key = labelKey(node, transfers, last);
      const label = labels.get(key);
      if (!label || label.minutes + engine.EPS < item.minutes) continue;
      const parentEdge = label.edge;
      const boarding = !parentEdge || parentEdge.kind !== "ride";
      for (const edge of (edgeMap.get(nodeKey(node)) || [])) {
        if (excludeLineId && edge.end[0] === excludeLineId) continue;
        if (edge.end[0] !== node[0]) continue;
        // 在本方向「通过不停靠」的车站不能上车（但可以随车穿过）
        if (boarding && isSkipped(skips, edge.start[0], stationOf(edge.start), edge.sign)) continue;
        // 同一条线路上原地折返永远不会更优，直接剪掉
        if (parentEdge && parentEdge.kind === "ride"
          && parentEdge.end[0] === edge.start[0]
          && parentEdge.sign && edge.sign === -parentEdge.sign) {
          continue;
        }
        push(edge.end, transfers, item.minutes + edge.minutes, key, edge, ["ride", edge.sign]);
      }
      if (transfers >= maxTransfers) continue;
      // 在「通过但不停靠」的车站不能下车换乘
      if (last[0] === "ride" && isSkipped(skips, node[0], stationOf(node), last[1])) continue;
      for (const edge of optionsFn(node)) {
        if (excludeLineId && edge.end[0] === excludeLineId) continue;
        push(edge.end, transfers + 1, item.minutes + edge.minutes, key, edge, ["transfer", 0]);
      }
    }

    return { labels, rideLabels };
  }

  /** 按乘车走向选择方向标签。 */
  function directionFor(line, sign, fromStation, toStation) {
    for (const direction of line.directions) {
      try {
        if (engine.directionSign(line, direction) === sign) return direction;
      } catch (error) {
        if (!(error instanceof LineError)) throw error;
      }
    }
    const picked = engine.pickDirection(line, fromStation, toStation);
    if (picked) return picked;
    if (line.directions.length) return line.directions[0];
    return new Direction({ label: "手动方向" });
  }

  /** 环线从 startIdx 沿 sign 走一整圈，返回 [含起终点的站序, 运行分钟]。 */
  function ringLoop(line, startIdx, sign) {
    const count = uniqueCount(line);
    const stops = [];
    for (let k = 0; k <= count; k += 1) {
      stops.push(line.stations[(((startIdx + k * sign) % count) + count) % count]);
    }
    let minutes = 0;
    for (let k = 0; k < count; k += 1) {
      const index = (((startIdx + k * sign) % count) + count) % count;
      const segment = sign > 0 ? index : ((index - 1) % count + count) % count;
      if (segment < line.travel_minutes.length) minutes += Number(line.travel_minutes[segment]);
    }
    return [stops, minutes];
  }

  /** 从「最后一步是乘车」的标签回溯完整路径。 */
  function edgesFromRide(labels, rideLabels, key) {
    const label = rideLabels.get(key);
    const edges = label.edge ? [label.edge] : [];
    let prev = label.prev;
    let startKey = key;
    while (prev !== null && prev !== undefined) {
      const parent = labels.get(prev);
      if (!parent) break;
      if (parent.edge) edges.push(parent.edge);
      startKey = prev;
      prev = parent.prev;
    }
    return [[startKey.split(SEP)[0], Number(startKey.split(SEP)[1])], edges.reverse()];
  }

  /** 把节点/边路径压缩成「乘车段」列表。 */
  function pathToLegs(city, lineById, startNode, edges, defaultWalk) {
    void city;
    void startNode;
    void defaultWalk;
    const raw = [];
    let current = null;
    let pendingWalk = 0.0;
    let pendingTransfer = false;

    for (const edge of edges) {
      if (edge.kind === "ride") {
        const line = lineById.get(edge.start[0]);
        if (current && current.line.id === line.id && current.sign === edge.sign) {
          if (current.service === edge.service) {
            current.indices.push(edge.end[1]);
            current.minutes += edge.minutes;
          } else {
            raw.push(current);
            current = {
              line,
              sign: edge.sign,
              indices: [edge.start[1], edge.end[1]],
              minutes: edge.minutes,
              walk: 0.0,
              is_transfer: false,
              service: edge.service,
            };
          }
        } else {
          if (current) raw.push(current);
          current = {
            line,
            sign: edge.sign,
            indices: [edge.start[1], edge.end[1]],
            minutes: edge.minutes,
            walk: pendingWalk,
            is_transfer: pendingTransfer,
            service: edge.service,
          };
          pendingWalk = 0.0;
          pendingTransfer = false;
        }
      } else {
        if (current) {
          raw.push(current);
          current = null;
        }
        pendingWalk += edge.minutes;
        pendingTransfer = pendingTransfer || edge.is_transfer;
      }
    }
    if (current) raw.push(current);

    const legs = [];
    for (const leg of raw) {
      const line = leg.line;
      const startIdx = leg.indices[0];
      const endIdx = leg.indices[leg.indices.length - 1];
      const fromStation = line.stations[startIdx];
      const toStation = line.stations[endIdx];
      const direction = directionFor(line, leg.sign, fromStation, toStation);
      let stops;
      let minutes;
      if (line.ring && fromStation === toStation) {
        [stops, minutes] = ringLoop(line, startIdx, leg.sign);
      } else {
        [stops, minutes] = engine.computeStep(
          line, direction, fromStation, toStation, leg.service,
        );
      }
      legs.push({
        lineId: line.id,
        lineName: line.name,
        shortName: line.short_name,
        system: line.system,
        type: line.type,
        typeLabel: line.typeLabel,
        color: line.color || "#888888",
        color2: line.color2 || "",
        direction: direction.label,
        from: fromStation,
        to: toStation,
        run: pyRound(minutes, 1),
        walk: pyRound(leg.walk, 1),
        stopCount: Math.max(0, stops.length - 1),
        stops,
        transfer: Boolean(leg.is_transfer),
        service: leg.service,
        serviceName: leg.service ? line.expressService(leg.service).name : "",
        _first: false,
      });
    }
    legs.forEach((leg, index) => {
      if (index === 0) {
        leg.interchange = false;
        return;
      }
      const previous = legs[index - 1];
      const changedLine = previous.lineId !== leg.lineId;
      leg.interchange = changedLine && previous.system === leg.system && !leg.transfer;
    });
    if (legs.length) legs[0]._first = true;
    return legs;
  }

  function stepsFromLegs(legs) {
    return legs.map((leg) => ({
      line_id: leg.lineId,
      direction_label: leg.direction,
      from_station: leg.from,
      to_station: leg.to,
      walk_minutes: leg.walk,
      manual: false,
      type: leg.type,
      line_name: leg.lineName,
      run_minutes: null,
      stops_text: "",
      color: leg.color,
      color2: leg.color2,
      note: "",
      headway_text: "",
      timetable: [],
      use_timetable: false,
      price: null,
      transfer: leg.transfer ? true : null,
      service: leg.service || "",
    }));
  }

  function signatureOf(legs) {
    return JSON.stringify(legs.map((leg) => [
      leg.lineId, leg.direction, leg.from, leg.to, leg.service || "", pyRound(leg.walk, 1),
    ]));
  }

  function makePlan(legs, mode, note) {
    const cleanLegs = legs.map((leg) => {
      const copy = {};
      for (const key of Object.keys(leg)) {
        if (!key.startsWith("_")) copy[key] = leg[key];
      }
      return copy;
    });
    if (cleanLegs.length) cleanLegs[0].transfer = false; // 第一段之前只有步行，不存在换乘
    cleanLegs.forEach((leg, index) => {
      if (index === 0) {
        leg.interchange = false;
        return;
      }
      const previous = cleanLegs[index - 1];
      leg.interchange = previous.lineId !== leg.lineId
        && previous.system === leg.system
        && !leg.transfer;
    });
    const totalRun = cleanLegs.reduce((sum, leg) => sum + leg.run, 0);
    const totalWalk = cleanLegs.reduce((sum, leg) => sum + leg.walk, 0);
    const minutes = totalRun + totalWalk;
    let systemTransfers = 0;
    let transfers = 0;
    for (let i = 1; i < cleanLegs.length; i += 1) {
      const previous = cleanLegs[i - 1];
      const current = cleanLegs[i];
      if (previous.lineId === current.lineId) continue;
      if (previous.system !== current.system || current.transfer) systemTransfers += 1;
      else if (!current.transfer) transfers += 1;
    }
    const lines = [];
    const seen = new Set();
    for (const leg of cleanLegs) {
      if (seen.has(leg.lineId)) continue;
      seen.add(leg.lineId);
      lines.push({
        id: leg.lineId,
        name: leg.lineName,
        color: leg.color,
        color2: leg.color2,
        system: leg.system,
        from: leg.from,
        to: leg.to,
      });
    }
    return {
      mode,
      minutes: pyRound(minutes, 1),
      run: pyRound(totalRun, 1),
      walk: pyRound(totalWalk, 1),
      transfers,
      systemTransfers,
      totalTransfers: transfers + systemTransfers,
      lines,
      lineCount: lines.length,
      stopCount: cleanLegs.reduce((sum, leg) => sum + leg.stopCount, 0),
      legs: cleanLegs,
      steps: stepsFromLegs(cleanLegs),
      note: note || "",
      _signature: signatureOf(cleanLegs),
    };
  }

  /** 只保留「换乘更少且不慢于其它方案」的 Pareto 方案。 */
  function pareto(plans) {
    const ordered = plans.slice().sort((a, b) => (
      a.totalTransfers - b.totalTransfers || a.minutes - b.minutes
    ));
    const out = [];
    let best = Infinity;
    for (const plan of ordered) {
      if (plan.minutes < best - engine.EPS) {
        out.push(plan);
        best = plan.minutes;
      }
    }
    return out;
  }

  function dedupe(plans) {
    const seen = new Set();
    const out = [];
    for (const plan of plans) {
      if (seen.has(plan._signature)) continue;
      seen.add(plan._signature);
      out.push(plan);
    }
    return out;
  }

  function rankPlans(plans, limit) {
    let list = dedupe(plans);
    if (!list.length) return [];
    for (const plan of list) {
      plan.score = pyRound(plan.minutes + TRANSFER_PENALTY * plan.totalTransfers, 1);
    }

    const bySignature = new Map();
    for (const plan of list) bySignature.set(plan._signature, plan);

    let fastest = list[0];
    for (const plan of list) {
      if (plan.minutes < fastest.minutes
        || (plan.minutes === fastest.minutes && plan.totalTransfers < fastest.totalTransfers)) {
        fastest = plan;
      }
    }
    let fewest = list[0];
    for (const plan of list) {
      if (plan.totalTransfers < fewest.totalTransfers
        || (plan.totalTransfers === fewest.totalTransfers && plan.minutes < fewest.minutes)) {
        fewest = plan;
      }
    }
    const chosen = [];
    for (const signature of [fastest._signature, fewest._signature]) {
      if (chosen.length >= limit) break;
      const plan = bySignature.get(signature);
      if (!chosen.some((item) => item._signature === signature)) chosen.push(plan);
    }
    const sorted = list.slice().sort((a, b) => (
      (a.score - b.score) || (a.minutes - b.minutes) || (a.totalTransfers - b.totalTransfers)
    ));
    for (const plan of sorted) {
      if (chosen.length >= limit) break;
      if (!chosen.some((item) => item._signature === plan._signature)) chosen.push(plan);
    }
    const ordered = chosen.slice().sort((a, b) => (
      (a.score - b.score) || (a.minutes - b.minutes) || (a.totalTransfers - b.totalTransfers)
    ));
    const recommended = ordered.length ? ordered[0]._signature : null;

    for (const plan of ordered) {
      const tags = [];
      if (plan._signature === recommended) tags.push("推荐");
      if (plan._signature === fastest._signature && !tags.includes("最快")) tags.push("最快");
      if (plan._signature === fewest._signature && !tags.includes("少换乘")) tags.push("少换乘");
      plan.tag = tags.length ? tags.join(" · ") : "备选";
    }
    return ordered;
  }

  function stripInternal(plans) {
    return plans.map((plan) => {
      const copy = {};
      for (const key of Object.keys(plan)) {
        if (!key.startsWith("_")) copy[key] = plan[key];
      }
      return copy;
    });
  }

  function planStationMode(city, startNames, target, defaultWalk) {
    const lineById = new Map(city.lines.map((line) => [line.id, line]));
    const stationLinesMap = stationLines(city);
    const edgeMap = rideEdges(city);
    const options = transferOptions(city, stationLinesMap, lineById, defaultWalk);

    const stationOf = (node) => {
      const line = lineById.get(node[0]);
      return node[1] >= 0 && node[1] < line.stations.length ? line.stations[node[1]] : "";
    };
    const starts = [];
    for (const name of startNames) {
      for (const [line, index] of (stationLinesMap.get(name) || [])) starts.push([line.id, index]);
    }
    if (!starts.length) {
      throw new LineError(`起点站「${startNames.length ? startNames[0] : ""}」不在当前线路库中`);
    }

    const goalNames = new Set(engine.aliasNames(city, target));
    if (![...goalNames].some((name) => stationLinesMap.has(name))) {
      throw new LineError(`车站「${target}」不在当前线路库中`);
    }
    const { labels, rideLabels } = dijkstra({
      starts,
      rideEdges: edgeMap,
      transferOptions: options,
      maxTransfers: MAX_TRANSFERS,
      stationOf,
      skips: skipIndex(city),
    });

    const bestAtTransfers = new Map();
    for (const [key, label] of rideLabels) {
      const parts = key.split(SEP);
      const lineId = parts[0];
      const index = Number(parts[1]);
      const transfers = Number(parts[2]);
      const line = lineById.get(lineId);
      if (index >= line.stations.length) continue;
      if (!goalNames.has(line.stations[index])) continue;
      const current = bestAtTransfers.get(transfers);
      if (!current || label.minutes < current[0] - engine.EPS) {
        bestAtTransfers.set(transfers, [label.minutes, key]);
      }
    }

    const plans = [];
    const transferKeys = [...bestAtTransfers.keys()].sort((a, b) => a - b);
    for (const transfers of transferKeys) {
      const key = bestAtTransfers.get(transfers)[1];
      const [startNode, edges] = edgesFromRide(labels, rideLabels, key);
      if (!edges.length) continue;
      const legs = pathToLegs(city, lineById, startNode, edges, defaultWalk);
      if (!legs.length) continue;
      plans.push(makePlan(legs, "station"));
    }
    return pareto(plans);
  }

  /** 从起点到目标线路某站的上车方案（不含目标线路乘车段）。 */
  function lineBoardingOptions(city, station, targetLine, originNames, defaultWalk) {
    const options = [];
    if (originNames.has(station)) {
      options.push({ minutes: 0.0, transfers: 0, walk: 0.0, transfer: false, key: null });
      return options;
    }
    // 起点与目标线路车站属于已声明的转乘站对时，直接步行过去上车。
    if (engine.transferTargets(city, station, targetLine.system)
      .some((endpoint) => originNames.has(endpoint.station))) {
      options.push({
        minutes: defaultWalk, transfers: 0, walk: defaultWalk, transfer: true, key: null,
      });
    }
    return options;
  }

  function planLineMode(city, origin, lineId, defaultWalk) {
    const lineById = new Map(city.lines.map((line) => [line.id, line]));
    const targetLine = lineById.get(lineId);
    if (!targetLine) throw new LineError("所选线路不在当前线路库中");
    if (throughServiceIds(city).has(lineId)) throw new LineError("跨线交路不参与智能规划");
    const stationLinesMap = stationLines(city);
    const edgeMap = rideEdges(city);
    const skips = skipIndex(city);
    const options = transferOptions(city, stationLinesMap, lineById, defaultWalk);

    const stationOf = (node) => {
      const line = lineById.get(node[0]);
      return node[1] >= 0 && node[1] < line.stations.length ? line.stations[node[1]] : "";
    };

    const originNames = new Set(engine.aliasNames(city, origin));
    const starts = [];
    for (const name of originNames) {
      for (const [line, index] of (stationLinesMap.get(name) || [])) {
        if (line.id !== targetLine.id) starts.push([line.id, index]);
      }
    }

    // 不含目标线路的前置里程；到目标线路各站上车的最后一小段单独处理
    const search = starts.length
      ? dijkstra({
        starts,
        rideEdges: edgeMap,
        transferOptions: options,
        maxTransfers: MAX_TRANSFERS,
        excludeLineId: targetLine.id,
        stationOf,
        skips,
      })
      : { labels: new Map(), rideLabels: new Map() };
    const { labels, rideLabels } = search;

    const targetStations = [];
    for (let i = 0; i < uniqueCount(targetLine); i += 1) {
      const station = targetLine.stations[i];
      if (!targetStations.includes(station)) targetStations.push(station);
    }

    const candidates = [];

    for (const station of targetStations) {
      const preOptions = lineBoardingOptions(
        city, station, targetLine, originNames, defaultWalk,
      );
      // 从前置路径的终点换乘 / 同站换乘到目标线路
      const stationAliases = new Set(engine.aliasNames(city, station, targetLine.system));
      for (const [key, label] of rideLabels) {
        const parts = key.split(SEP);
        const sourceLine = lineById.get(parts[0]);
        const index = Number(parts[1]);
        if (index >= sourceLine.stations.length) continue;
        const sourceStation = sourceLine.stations[index];
        let walk;
        let isTransfer;
        if (sourceLine.system === targetLine.system && stationAliases.has(sourceStation)) {
          walk = 0.0;
          isTransfer = false;
        } else if (engine.isKnownTransfer(
          city, sourceStation, station, sourceLine.system, targetLine.system,
        )) {
          walk = defaultWalk;
          isTransfer = true;
        } else {
          continue;
        }
        preOptions.push({
          minutes: label.minutes + walk,
          transfers: Number(parts[2]) + 1,
          walk,
          transfer: isTransfer,
          key,
        });
      }

      // 同一上车站在同一换乘次数下只保留最快的方案
      const bestPre = new Map();
      for (const option of preOptions) {
        const current = bestPre.get(option.transfers);
        if (!current || option.minutes < current.minutes - engine.EPS) {
          bestPre.set(option.transfers, option);
        }
      }

      const boardIdx = targetLine.stations.indexOf(station);
      const services = [["", null]];
      for (const service of targetLine.express) services.push([service.id, service]);
      for (const direction of targetLine.directions) {
        let sign;
        try {
          sign = engine.directionSign(targetLine, direction);
        } catch (error) {
          if (!(error instanceof LineError)) throw error;
          continue;
        }
        for (const [serviceId, service] of services) {
          if (service && !service.stops.includes(station)) continue;
          let stops;
          let run;
          let toStation;
          if (targetLine.ring) {
            [stops, run] = ringLoop(targetLine, boardIdx, sign);
            toStation = station;
          } else {
            let terminal = direction.terminal;
            if (!terminal) {
              terminal = sign > 0
                ? targetLine.stations[targetLine.stations.length - 1]
                : targetLine.stations[0];
            }
            if (station === terminal || originNames.has(terminal)) continue; // 坐到起点站没有意义
            try {
              [stops, run] = engine.computeStep(targetLine, direction, station, terminal, serviceId);
            } catch (error) {
              if (!(error instanceof LineError)) throw error;
              continue;
            }
            toStation = terminal;
          }
          const finalLeg = {
            lineId: targetLine.id,
            lineName: targetLine.name,
            shortName: targetLine.short_name,
            system: targetLine.system,
            type: targetLine.type,
            typeLabel: targetLine.typeLabel,
            color: targetLine.color || "#888888",
            color2: targetLine.color2 || "",
            direction: direction.label,
            from: station,
            to: toStation,
            run: pyRound(run, 1),
            walk: 0.0,
            stopCount: Math.max(0, stops.length - 1),
            stops,
            transfer: false,
            service: serviceId,
            serviceName: service ? service.name : "",
            _first: false,
          };
          for (const [transfers, option] of bestPre) {
            if (transfers > MAX_TRANSFERS) continue;
            let preLegs;
            if (option.key === null) {
              preLegs = [];
            } else {
              const [startNode, edges] = edgesFromRide(labels, rideLabels, option.key);
              preLegs = pathToLegs(city, lineById, startNode, edges, defaultWalk);
            }
            const walk = option.walk;
            let legs;
            if (preLegs.length) {
              const finalCopy = Object.assign({}, finalLeg);
              finalCopy.walk = pyRound(walk, 1);
              finalCopy.transfer = Boolean(option.transfer);
              legs = [...preLegs, finalCopy];
            } else if (walk > 0) {
              // 起点头部步行到目标线路：记在第一段之前，不增加换乘次数
              const finalCopy = Object.assign({}, finalLeg);
              finalCopy.walk = pyRound(walk, 1);
              finalCopy.transfer = Boolean(option.transfer);
              legs = [finalCopy];
            } else {
              legs = [Object.assign({}, finalLeg)];
            }
            if (legs.length) legs[0]._first = true;
            candidates.push(makePlan(legs, "line", `乘坐 ${targetLine.name}`));
          }
        }
      }
    }

    // 乘坐线路模式下，「坐到哪个终点」本身就是有意义的选择：
    // 先按终点/环行方向分组，再在各组内做换乘次数与时间的 Pareto 筛选。
    const grouped = new Map();
    for (const plan of candidates) {
      const last = plan.legs[plan.legs.length - 1];
      const key = `${last.direction}${SEP}${last.to}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(plan);
    }
    const result = [];
    for (const group of grouped.values()) result.push(...pareto(group));
    return result;
  }

  /**
   * 智能规划入口。
   *
   * mode="station"：target 为到达站；
   * mode="line"：target 为想乘坐的线路 id（坐到该线终点 / 环线一圈）。
   */
  function planRoutes(city, origin, mode, target, transferWalk, limit) {
    origin = NS.trimStr(origin);
    target = NS.trimStr(target);
    if (!origin) throw new LineError("请选择起点站");
    if (!target) throw new LineError("请选择想去的车站或想坐的线路");
    const defaultWalk = Math.max(0.0, Number(transferWalk || 0.0));
    let maxPlans = Math.trunc(Number(limit || MAX_PLANS)) || MAX_PLANS;
    maxPlans = Math.max(1, Math.min(maxPlans, MAX_PLANS));

    let plans;
    if (mode === "line") {
      plans = planLineMode(city, origin, target, defaultWalk);
    } else {
      const originNames = new Set(engine.aliasNames(city, origin));
      if (originNames.has(target)) throw new LineError("起点站与到达站相同，请重新选择");
      plans = planStationMode(city, engine.aliasNames(city, origin), target, defaultWalk);
    }

    plans = rankPlans(plans, maxPlans);
    if (!plans.length) throw new LineError("没有找到可行的方案，请检查起点、目标或城市数据是否完整");
    return {
      mode: mode === "line" ? "line" : "station",
      origin,
      target,
      transferPenalty: TRANSFER_PENALTY,
      plans: stripInternal(plans),
    };
  }

  NS.routePlanner = {
    TRANSFER_PENALTY,
    MAX_TRANSFERS,
    MAX_PLANS,
    planRoutes,
    // 供测试使用的内部工具
    _internals: {
      uniqueCount, stationLines, directionSkips, rideEdges, transferOptions, skipIndex,
      dijkstra, pathToLegs, makePlan, pareto, dedupe, rankPlans, ringLoop,
    },
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
