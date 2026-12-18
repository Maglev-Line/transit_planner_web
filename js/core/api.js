/* 浏览器端调用入口：把内核的纯函数包装成 JSON 接口。
 *
 * 与 py/web_api.py 一一对应（函数名保持 snake_case，便于与 Python 版本逐项对拍）。
 * 约定：每个 api_* 函数都返回 JSON 字符串（成功 {"ok": true, ...}，失败 {"ok": false, "error": "..."}），
 * 这样界面侧永远拿到结构化结果，不会因异常中断。
 */
(function (root) {
  "use strict";

  const NS = root.TPCore;
  const engine = NS.engine;
  const routePlanner = NS.routePlanner;
  const {
    City, CityLibrary, LineError, Step, Trip, typeDisplay, TYPE_LABELS,
    isNumber, trimStr, has, pyRound, transferMergeClusters,
  } = NS;

  // 内核版本（与 py/transit_planner/__init__.py 保持一致；同步内核时一并更新）
  const CORE_VERSION = "1.4.2";
  const APP_NAME = "运转计划助手";

  // ---------------- 城市数据注册表 ----------------

  /** stem（不含 .json）→ 原始文档对象或 JSON 文本 */
  const docs = new Map();
  const extraStems = new Set();
  let reader = null;
  let manifest = null;

  const data = {
    /** 注册一个城市数据文件（stem 不含 .json）。 */
    setCityDoc(stem, doc) {
      docs.set(String(stem), doc);
    },
    getCityDoc(stem) {
      return docs.has(String(stem)) ? docs.get(String(stem)) : null;
    },
    hasCityDoc(stem) {
      return docs.has(String(stem));
    },
    /** 登记「存在但尚未取回」的数据文件（按需读取时用）。 */
    addStem(stem) {
      extraStems.add(String(stem));
    },
    /** 按需读取器：stem → 文档（不存在时返回 null）；浏览器与测试脚本各自注入。 */
    setReader(fn) {
      reader = typeof fn === "function" ? fn : null;
    },
    /** 已注册的数据文件 stem（排序后）。 */
    listStems() {
      return [...new Set([...docs.keys(), ...extraStems])].sort();
    },
    setManifest(value) {
      manifest = value || null;
    },
    getManifest() {
      return manifest;
    },
    clear() {
      docs.clear();
      extraStems.clear();
      manifest = null;
      _city = null;
      _cityName = null;
    },
  };

  // ---------------- 内部状态 / 工具 ----------------

  const DATA_DIR = "/data";

  let _city = null;
  let _cityName = null;

  const readDoc = (stem) => {
    if (docs.has(String(stem))) return docs.get(String(stem));
    return reader ? reader(String(stem)) : null;
  };

  function library() {
    return new CityLibrary(DATA_DIR);
  }

  function ok(fields) {
    return JSON.stringify(Object.assign({ ok: true }, fields || {}));
  }

  function err(message) {
    return JSON.stringify({ ok: false, error: message });
  }

  const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

  /** 共用线路库的城市视图：把该城市关注的线路排在最前，其余保持文件顺序。 */
  function orderedLines(cityName, lines) {
    const priority = CityLibrary.CITY_LINE_PRIORITY[cityName] || [];
    if (!priority.length) return lines.slice();
    const front = [];
    for (const lineId of priority) {
      for (const line of lines) if (line.id === lineId) front.push(line);
    }
    return front.concat(lines.filter((line) => !priority.includes(line.id)));
  }

  /** 上下行停靠站不一致时，逐方向给出停靠站表（按行车顺序）与区间运行分钟。 */
  function directionStopsDetail(line) {
    if (!Object.keys(line.direction_stops || {}).length || !line.directions.length) {
      return [false, []];
    }
    const rows = [];
    let split = false;
    for (const direction of line.directions) {
      const sign = engine.directionSign(line, direction);
      const plain = sign > 0 ? line.stations.slice() : line.stations.slice().reverse();
      const served = line.stopList(direction.label).length
        ? line.stopList(direction.label) : plain;
      if (served.join("\u0000") !== plain.join("\u0000")) split = true;
      const servedSet = new Set(served);
      const ownMinutes = line.minutesList(direction.label);
      rows.push({
        label: direction.label,
        stops: served.map((name, i) => ({
          station: name,
          minutes: i < ownMinutes.length
            ? pyRound(ownMinutes[i], 1)
            : (i + 1 < served.length
              ? pyRound(engine.sectionMinutes(line, name, served[i + 1]), 1) : 0),
        })),
        skipped: plain.filter((name) => !servedSet.has(name)),
      });
    }
    return [split, rows];
  }

  function serviceSummaries(line) {
    return line.express.map((service) => ({
      id: service.id,
      name: service.name,
      stops: service.stops.slice(),
      stopCount: service.stops.length,
      headwayText: service.headway_text || line.headwayText,
    }));
  }

  function lineSummary(line, brief) {
    const d = {
      id: line.id,
      name: line.name,
      shortName: line.short_name,
      system: line.system,
      type: line.type,
      typeLabel: typeDisplay(line.type),
      color: line.color,
      color2: line.color2,
      operator: line.operator,
      ring: line.ring,
      stationCount: line.stations.length,
      headwayText: line.headwayText,
      firstTrain: line.first_train,
      lastTrain: line.last_train,
      directions: line.directions.map((direction) => direction.label),
      express: serviceSummaries(line),
      directionSkips: {},
    };
    for (const [label, stations] of Object.entries(line.direction_stops || {})) {
      d.directionSkips[label] = stations.slice();
    }
    if (!brief) {
      d.stations = line.stations.slice();
      d.travelMinutes = line.travel_minutes.slice();
      const [split, directionRows] = directionStopsDetail(line);
      d.directionSplit = split;
      if (split) d.directionStops = directionRows;
    }
    return d;
  }

  function requireCity() {
    if (!_city) throw new LineError("尚未加载城市线路库");
    return _city;
  }

  /** 发车班次：手动段用填写文字，数据库段用线路（或快车服务）班次。 */
  function stepHeadway(seg) {
    if (seg.manual) return seg.step.headway_text || "不定班";
    const serviceId = seg.step.service || "";
    if (serviceId) {
      try {
        const service = seg.line.expressService(serviceId);
        if (service.headway_text) return service.headway_text;
      } catch (error) {
        if (!(error instanceof LineError)) throw error;
      }
    }
    return seg.line.headwayText;
  }

  function segmentPayload(seg) {
    const line = seg.line;
    return {
      manual: seg.manual,
      transfer: Boolean(seg.transfer),
      paidZone: seg.paid_zone_index,
      lineId: line.id,
      lineName: line.name,
      shortName: line.short_name,
      system: line.system,
      type: line.type,
      typeLabel: typeDisplay(line.type),
      color: line.color || "#888888",
      color2: line.color2 || "",
      direction: seg.manual ? (seg.step.direction_label || "手动方向") : seg.direction.label,
      from: seg.step.from_station,
      to: seg.step.to_station,
      run: pyRound(seg.run_minutes, 1),
      walk: pyRound(seg.walk_minutes, 1),
      stopCount: seg.stop_count,
      stops: seg.stops.slice(),
      headway: stepHeadway(seg),
      firstTrain: seg.manual ? "" : line.first_train,
      lastTrain: seg.manual ? "" : line.last_train,
      note: seg.step.note,
      price: seg.step.price,
      timetable: seg.step.timetable,
      useTimetable: Boolean(seg.step.use_timetable),
      service: seg.step.service || "",
      serviceName: seg.service_name || "",
    };
  }

  /** 与 Python dataclasses.replace 等价：复制对象并覆盖指定字段。 */
  function withFields(target, fields) {
    return Object.assign(Object.create(Object.getPrototypeOf(target)), target, fields);
  }

  function resultPayload(trip, result) {
    const segments = [];
    result.segments.forEach((seg, i) => {
      const payload = segmentPayload(seg);
      const previousStep = i > 0 ? trip.steps[i - 1] : null;
      const prev = previousStep ? previousStep.to_station : null;
      const prevSystem = engine.stepSystem(_city, previousStep);
      const currentSystem = engine.stepSystem(_city, seg.step);
      // 默认换乘步行：忽略用户已填值，按「同站 0 / 其余取默认」给出建议值
      payload.walkDefault = pyRound(engine.resolveWalk(
        withFields(seg.step, { walk_minutes: null }),
        prev, trip.transfer_walk_default, _city, prevSystem, currentSystem,
      ), 1);
      // 库中自动判定的转乘（与用户强制指定无关），供界面提示
      payload.transferAuto = Boolean(prev !== null && engine.isKnownTransfer(
        _city, prev, seg.step.from_station, prevSystem, currentSystem,
      ));
      segments.push(payload);
    });
    const zones = result.paidZones.map((zone) => ({
      index: zone.index + 1,
      entry: zone.entry_station,
      exit: zone.exit_station,
      run: pyRound(zone.runMinutes, 1),
      price: zone.price,
      segmentCount: zone.segments.length,
    }));
    return {
      segments,
      totals: {
        run: pyRound(result.totalRun, 1),
        walk: pyRound(result.totalWalk, 1),
        minutes: pyRound(result.totalMinutes, 1),
        transferCount: result.transferCount,
        fareTransferCount: result.fareTransferCount,
        systemTransferCount: result.fareTransferCount,
        lineCount: result.lineCount,
        stopCount: result.segments.reduce((sum, seg) => sum + seg.stop_count, 0),
        price: pyRound(engine.priceTotal(trip, result), 2),
      },
      paidZones: zones,
      zonePrices: engine.zonePrices(trip, result).map((item) => [
        item[0], item[1], item[2], pyRound(item[3], 2),
      ]),
      paidZoneMode: trip.paid_zone_mode,
    };
  }

  // ---------------- 接口 ----------------

  /** 数据清单里的城市目录（含地区）；旧清单没有该字段时返回空列表。 */
  function manifestCatalog(value) {
    const raw = value && value.cities;
    if (!Array.isArray(raw)) return [];
    const catalog = [];
    for (const item of raw) {
      if (!isObject(item)) continue;
      const name = trimStr(item.name);
      if (!name) continue;
      const parts = (Array.isArray(item.parts) ? item.parts : [])
        .map((part) => trimStr(part)).filter((part) => part !== "");
      catalog.push({
        name,
        file: trimStr(item.file),
        region: trimStr(item.region),
        parts,
      });
    }
    return catalog;
  }

  function api_init() {
    const current = data.getManifest() || {};
    const catalog = manifestCatalog(current);
    let cities;
    let cityFiles;
    let cityRegions;
    if (catalog.length) {
      cities = [...new Set(catalog.map((item) => item.name)
        .concat(Object.keys(CityLibrary.COMBINED_CITIES)))].sort();
      cityFiles = {};
      for (const item of catalog) {
        const file = item.file || `${item.name}.json`;
        cityFiles[item.name] = file.endsWith(".json") ? file.slice(0, -5) : file;
      }
      cityRegions = {};
      for (const item of catalog) cityRegions[item.name] = item.region;
    } else {
      const cityLibrary = library();
      cities = cityLibrary.listCities(data.listStems());
      cityFiles = {};
      for (const name of cities) cityFiles[name] = cityLibrary.fileStem(name);
      cityRegions = {};
    }
    const combinedCities = {};
    for (const [name, parts] of Object.entries(CityLibrary.COMBINED_CITIES)) {
      combinedCities[name] = parts.slice();
    }
    return ok({
      appName: APP_NAME,
      version: current.sourceVersion || CORE_VERSION,
      syncedAt: current.syncedAt === undefined ? "" : current.syncedAt,
      typeLabels: TYPE_LABELS,
      cities,
      cityFiles,
      cityRegions,
      cityCatalog: catalog,
      combinedCities,
    });
  }

  function loadedCityResult(name, city, parts = []) {
    const combined = CityLibrary.isCombined(name) || parts.length > 1;
    const lineSummaries = orderedLines(name, city.lines)
      .map((line) => lineSummary(line, true));
    if (combined) {
      for (const summary of lineSummaries) {
        summary.cityName = city.line_cities[summary.id] || "";
      }
    }
    return ok({
      city: {
        name: city.name,
        region: city.region,
        combined,
        parts: parts.length ? parts.slice() : (CityLibrary.COMBINED_CITIES[name] || []).slice(),
        systems: city.systems.slice(),
        lineCount: city.lines.length,
        stationCount: engine.allStations(city).length,
        transferGroups: city.toDict().transfers,
        aliasGroups: city.aliases,
        stationSystems: city.station_systems.map((system) => ({
          name: system.name,
          type: system.type,
          typeLabel: system.type ? typeDisplay(system.type) : "",
          stationCount: system.stations.length,
        })),
        throughServiceIds: city.through_services.map((service) => service.id),
      },
      lines: lineSummaries,
    });
  }

  function api_load_city(name) {
    try {
      if (!name) {
        _city = null;
        _cityName = null;
        return ok({ city: null, lines: [] });
      }
      _city = library().load(name, readDoc);
      _cityName = name;
      return loadedCityResult(name, _city);
    } catch (error) {
      return err(`加载线路库失败：${error.message || error}`);
    }
  }

  function api_load_cities(namesJson) {
    try {
      const names = JSON.parse(String(namesJson || "[]"));
      if (!Array.isArray(names)) return err("城市选择必须是数组");
      const selected = [...new Set(names.map((name) => trimStr(name)).filter(Boolean))];
      if (selected.length < 2) return api_load_city(selected[0] || "");
      _city = library().loadSelected(selected, readDoc);
      _cityName = selected.join("、");
      return loadedCityResult(_cityName, _city, selected);
    } catch (error) {
      return err(`加载跨城线路库失败：${error.message || error}`);
    }
  }

  function api_city_json(name) {
    try {
      if (!name) return err("缺少城市名");
      const stem = library().fileStem(name);
      const doc = readDoc(stem);
      if (doc === null || doc === undefined) {
        return err(`未找到城市数据文件：${stem}.json`);
      }
      return ok({
        city: typeof doc === "string" ? JSON.parse(doc) : doc,
        fileName: `${stem}.json`,
        stem,
      });
    } catch (error) {
      return err(`读取城市数据失败：${error.message || error}`);
    }
  }

  function api_validate_city(docJson) {
    let errors = [];
    let warnings = [];
    const stats = { lines: 0, stations: 0, segments: 0 };
    const text = docJson === null || docJson === undefined ? "" : String(docJson);
    if (text.length > 2000000) return err("城市数据过大（上限约 2 MB）");

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      return ok({
        valid: false,
        errors: [`JSON 解析失败：${error.message}`],
        warnings: [],
        stats,
        city: null,
      });
    }
    if (!isObject(parsed)) {
      return ok({
        valid: false, errors: ["城市数据必须是一个 JSON 对象"], warnings: [], stats, city: null,
      });
    }
    const rawLines = parsed.lines;
    if (!Array.isArray(rawLines)) {
      return ok({
        valid: false,
        errors: ["缺少线路列表（lines 必须是数组）"],
        warnings: [],
        stats,
        city: null,
      });
    }
    rawLines.forEach((raw, index) => {
      if (!isObject(raw)) errors.push(`第 ${index + 1} 条线路不是对象`);
    });
    if (errors.length) {
      return ok({ valid: false, errors: errors.slice(0, 40), warnings: [], stats, city: null });
    }

    let sourceCity;
    let city;
    try {
      sourceCity = City.fromDict(parsed);
      city = CityLibrary.withThroughServices(sourceCity);
    } catch (error) {
      return ok({
        valid: false,
        errors: [`数据结构错误：${error.message}`],
        warnings: [],
        stats,
        city: null,
      });
    }

    try {
      let systemCatalog = null;
      if (has(parsed, "systems")) {
        const rawSystems = parsed.systems;
        if (!Array.isArray(rawSystems)) {
          errors.push("systems 必须是字符串数组");
        } else {
          systemCatalog = new Set();
          rawSystems.forEach((system, index) => {
            if (typeof system !== "string" || !system.trim()) {
              errors.push(`第 ${index + 1} 个系统名称必须是非空字符串`);
            } else if (systemCatalog.has(system.trim())) {
              errors.push(`系统名称「${system.trim()}」重复`);
            } else {
              systemCatalog.add(system.trim());
            }
          });
        }
      }

      if (typeof city.name !== "string" || !city.name.trim()) {
        errors.push("缺少城市名（city 字段）");
      }
      if (!city.lines.length) errors.push("至少需要一条线路");

      const seenIds = new Map();
      const allStations = new Set();
      city.lines.forEach((ln, index) => {
        const i = index + 1;
        const label = typeof ln.name === "string" && ln.name.trim()
          ? `「${ln.name}」` : `第 ${i} 条线路`;
        if (typeof ln.id !== "string" || !ln.id.trim()) {
          errors.push(`第 ${i} 条线路缺少线路 ID（id）`);
        } else if (seenIds.has(ln.id)) {
          errors.push(`线路 ID「${ln.id}」重复（第 ${seenIds.get(ln.id)} 条与第 ${i} 条）`);
        } else {
          seenIds.set(ln.id, i);
        }
        if (typeof ln.name !== "string" || !ln.name.trim()) {
          errors.push(`第 ${i} 条线路缺少线路名称（name）`);
        }
        if (typeof ln.type !== "string" || !ln.type.trim()) {
          errors.push(`${label}缺少交通类型（type）`);
        }
        if (typeof ln.system !== "string") {
          errors.push(`${label}所属系统（system）必须是字符串`);
        } else if (systemCatalog !== null && (
          (systemCatalog.size && !systemCatalog.has(ln.system.trim()))
          || (!systemCatalog.size && ln.system.trim())
        )) {
          errors.push(`${label}所属系统「${ln.system}」未在 systems 中声明`);
        }

        const color2Dir = String(ln.color2_dir || "").trim();
        if (color2Dir !== "" && color2Dir !== "h" && color2Dir !== "v") {
          warnings.push(
            `${label}的双色方向（color2_dir）只能是「h」（横向一段一色）`
            + "或「v」（纵向上下分带）",
          );
        }

        if (!Array.isArray(ln.stations)) {
          errors.push(`${label}站表（stations）必须是数组`);
          return;
        }
        if (ln.stations.length < 2) errors.push(`${label}至少需要 2 个车站`);
        const splitLine = ln.directionSplit;
        if (!Array.isArray(ln.travel_minutes)) {
          errors.push(`${label}区间时长（travel_minutes）必须是数组`);
        } else if (!splitLine) {
          const closesLoop = ln.ring && ln.stations.length >= 2
            && ln.stations[0] === ln.stations[ln.stations.length - 1];
          const required = ln.ring && !closesLoop
            ? ln.stations.length : Math.max(0, ln.stations.length - 1);
          if (ln.travel_minutes.length < required) {
            warnings.push(
              `${label}区间时长不足（${ln.travel_minutes.length}/${required} 段），部分区段暂时无法计算`,
            );
          } else if (ln.travel_minutes.length > required + 1) {
            warnings.push(
              `${label}区间时长比站表多 ${ln.travel_minutes.length - required} 段，内核会忽略多余部分`,
            );
          }
        }

        ln.stations.forEach((station, stationIndex) => {
          if (typeof station !== "string" || !station.trim()) {
            errors.push(`${label}第 ${stationIndex + 1} 个车站名称为空`);
          } else {
            allStations.add(station);
          }
        });
        if (!splitLine) {
          (Array.isArray(ln.travel_minutes) ? ln.travel_minutes : [])
            .forEach((minutes, minuteIndex) => {
              const j = minuteIndex + 1;
              if (!isNumber(minutes)) errors.push(`${label}第 ${j} 段时长不是数字`);
              else if (minutes < 0) errors.push(`${label}第 ${j} 段时长为负数`);
              else if (minutes > 300) warnings.push(`${label}第 ${j} 段时长超过 300 分钟，请确认`);
            });
        }

        // 快车 / 大站车等只停部分车站的服务
        if (ln.express.length) {
          const stationOrder = new Map(ln.stations.map((station, k) => [station, k]));
          const seenServices = new Map();
          ln.express.forEach((svc, serviceIndex) => {
            const si = serviceIndex + 1;
            const svcLabel = `${label}的第 ${si} 个快车服务`;
            if (typeof svc.name !== "string" || !svc.name.trim()) {
              errors.push(`${svcLabel}缺少名称（name）`);
            }
            const sid = svc.id || "";
            if (seenServices.has(sid)) {
              errors.push(
                `${label}快车服务 ID「${sid}」重复（第 ${seenServices.get(sid)} 个与第 ${si} 个）`,
              );
            } else {
              seenServices.set(sid, si);
            }
            const stops = svc.stops;
            if (!Array.isArray(stops) || stops.length < 2) {
              errors.push(`${svcLabel}至少需要 2 个停靠站（stops）`);
              return;
            }
            const missing = stops.filter((station) => !stationOrder.has(station));
            if (missing.length) {
              errors.push(
                `${svcLabel}的停靠站不在本站表内：${missing.slice(0, 5).map(String).join("、")}`,
              );
              return;
            }
            const positions = stops.map((station) => stationOrder.get(station));
            const sortedPositions = positions.slice().sort((a, b) => a - b);
            if (positions.join(",") !== sortedPositions.join(",")
              || new Set(positions).size !== positions.length) {
              errors.push(`${svcLabel}的停靠站需按站表顺序排列且不重复`);
            }
            if (stops.length >= ln.stations.length) {
              warnings.push(`${svcLabel}停靠全部车站，与普通车没有区别`);
            }
            const sections = svc.section_minutes;
            if (sections && sections.length) {
              if (!Array.isArray(sections) || sections.length !== stops.length - 1) {
                errors.push(`${svcLabel}的 section_minutes 长度应为 ${stops.length - 1}`);
              } else if (sections.some((x) => !isNumber(x) || x < 0)) {
                errors.push(`${svcLabel}的 section_minutes 必须是不小于 0 的数字`);
              }
            }
            const skip = svc.skip_minutes;
            if (!isNumber(skip) || skip < 0) {
              errors.push(`${svcLabel}的 skip_minutes 必须是不小于 0 的数字`);
            }
          });
        }

        // 上下行停靠站不一致：方向 label → 该方向的停靠站表
        if (Object.keys(ln.direction_stops || {}).length) {
          const directionLabels = new Set(ln.directions.map((direction) => direction.label));
          const stationOrder = new Set(ln.stations);
          const rawMinutes = parsed.direction_minutes === undefined ? {} : parsed.direction_minutes;
          if (rawMinutes !== null && typeof rawMinutes !== "object") {
            errors.push(`${label}的分方向区间分钟（direction_minutes）必须是对象`);
          }
          const minutesMap = rawMinutes && typeof rawMinutes === "object" && !Array.isArray(rawMinutes)
            ? rawMinutes : {};
          for (const [dirLabel, stations] of Object.entries(ln.direction_stops)) {
            if (!directionLabels.has(dirLabel)) {
              warnings.push(`${label}的「${dirLabel}」停靠站表没有对应的方向`);
            }
            if (stations.length < 2) {
              errors.push(`${label}的「${dirLabel}」至少需要 2 个停靠站`);
            }
            for (const station of stations) {
              if (!stationOrder.has(station)) {
                errors.push(`${label}的「${dirLabel}」停靠站「${station}」不在本站表内`);
              }
            }
            const minutes = minutesMap[dirLabel];
            if (minutes === undefined) {
              if (splitLine && !ln.minutesList(dirLabel).length) {
                warnings.push(
                  `${label}的「${dirLabel}」缺少区间分钟（direction_minutes），将按总站表区间估算`,
                );
              }
              continue;
            }
            if (!Array.isArray(minutes)) {
              errors.push(`${label}的「${dirLabel}」区间分钟（direction_minutes）必须是数组`);
              continue;
            }
            if (minutes.length !== stations.length - 1) {
              errors.push(
                `${label}的「${dirLabel}」区间分钟（direction_minutes）长度应为 ${stations.length - 1}`,
              );
            }
            minutes.forEach((value, minuteIndex) => {
              const j = minuteIndex + 1;
              if (!isNumber(value)) errors.push(`${label}的「${dirLabel}」第 ${j} 段时长不是数字`);
              else if (value < 0) errors.push(`${label}的「${dirLabel}」第 ${j} 段时长为负数`);
            });
          }
        }

        stats.lines += 1;
        stats.segments += Math.max(0, ln.stations.length - 1);
      });

      const rawTransfers = parsed.transfers === undefined ? [] : parsed.transfers;
      if (!Array.isArray(rawTransfers)) {
        errors.push("transfers 必须是数组");
      } else {
        rawTransfers.forEach((group, groupIndex) => {
          const gi = groupIndex + 1;
          if (!Array.isArray(group) || group.length < 2) {
            errors.push(`transfers 第 ${gi} 组至少需要 2 个站点端点`);
            return;
          }
          const explicitSystems = new Set();
          let hasLegacyEndpoint = false;
          for (const endpoint of group) {
            if (typeof endpoint === "string") {
              hasLegacyEndpoint = true;
              if (endpoint.trim()) {
                warnings.push(
                  `transfers 第 ${gi} 组包含旧格式站名「${endpoint}」，建议补充 system 与 station 字段`,
                );
              } else {
                errors.push(`transfers 第 ${gi} 组包含空站名`);
              }
              continue;
            }
            if (!isObject(endpoint)) {
              errors.push(`transfers 第 ${gi} 组的端点必须是对象`);
              continue;
            }
            const station = endpoint.station;
            const system = endpoint.system;
            if (typeof station !== "string" || !station.trim()) {
              errors.push(`transfers 第 ${gi} 组的端点缺少 station`);
              continue;
            }
            if (typeof system !== "string" || !system.trim()) {
              errors.push(`transfers 第 ${gi} 组的「${station}」端点缺少 system`);
              continue;
            }
            explicitSystems.add(system);
            if (!city.lines.some((line) => line.system === system && line.stations.includes(station))
              && !city.station_systems.some(
                (item) => item.name === system && item.stations.includes(station),
              )) {
              errors.push(
                `transfers 第 ${gi} 组的端点「${system}|${station}」无法匹配到线路或强互通系统车站`,
              );
            }
          }
          if (!hasLegacyEndpoint && explicitSystems.size < 2) {
            errors.push(`transfers 第 ${gi} 组的端点必须跨越至少 2 个系统`);
          }
        });
        for (const members of transferMergeClusters(city.transfers)) {
          const labels = members.map((index) => String(index + 1)).join("、");
          warnings.push(
            `transfers 第 ${labels} 组可合并为一组（共享端点且各端点分属不同系统）`,
          );
        }
      }

      const rawAliases = parsed.aliases === undefined ? [] : parsed.aliases;
      if (!Array.isArray(rawAliases)) {
        errors.push("aliases 必须是数组");
      } else {
        rawAliases.forEach((group, groupIndex) => {
          const gi = groupIndex + 1;
          if (!Array.isArray(group) || group.length < 2) {
            errors.push(`aliases 第 ${gi} 组至少需要 2 个站名`);
          } else if (group.some((x) => typeof x !== "string" || !x.trim())) {
            errors.push(`aliases 第 ${gi} 组包含空的站名`);
          }
        });
      }

      const rawShared = parsed.combined_shared_stations;
      if (rawShared !== null && rawShared !== undefined) {
        if (!Array.isArray(rawShared)) {
          errors.push("combined_shared_stations 必须是字符串数组");
        } else {
          rawShared.forEach((name, index) => {
            if (typeof name !== "string" || !name.trim()) {
              errors.push(`第 ${index + 1} 个同城组合共用车站必须是非空字符串`);
            } else if (!allStations.has(name)) {
              warnings.push(`同城组合共用车站「${name}」不在本城市站表中，组合时不会生效`);
            }
          });
        }
      }

      const rawStationSystems = parsed.station_systems;
      if (rawStationSystems !== null && rawStationSystems !== undefined) {
        if (!isObject(rawStationSystems) && !Array.isArray(rawStationSystems)) {
          errors.push("station_systems 必须是对象（系统名 → 车站数组）");
        } else {
          for (const system of city.station_systems) {
            const label = `强互通系统「${system.name}」`;
            if (systemCatalog && systemCatalog.has(system.name)) {
              errors.push(`${label}与线路系统同名，请改名以示区分`);
            }
            if (!system.stations.length) warnings.push(`${label}没有登记车站`);
            const seenStations = new Set();
            for (const station of system.stations) {
              if (seenStations.has(station)) warnings.push(`${label}的车站「${station}」重复`);
              seenStations.add(station);
            }
          }
        }
      }

      if (!isObject(city.external_walks)) {
        errors.push("external_walks 必须是对象");
      } else {
        for (const [key, value] of Object.entries(city.external_walks)) {
          if (!String(key).includes("|")) {
            warnings.push(`external_walks 的键「${key}」建议写成「站A|站B」`);
          }
          if (!isNumber(value) || value < 0) {
            errors.push(`external_walks「${key}」必须是不小于 0 的数字`);
          }
        }
      }
    } catch (error) {
      errors.push(`数据检查失败：${error.message || error}`);
    }

    stats.stations = new Set([...city.lines.flatMap((line) => line.stations)]).size;
    errors = [...new Set(errors)];
    warnings = [...new Set(warnings)];
    return ok({
      valid: errors.length === 0,
      errors: errors.slice(0, 40),
      warnings: warnings.slice(0, 40),
      stats,
      city: errors.length ? null : sourceCity.toDict(),
    });
  }

  function api_line(lineId) {
    try {
      return ok({ line: lineSummary(requireCity().line(lineId), false) });
    } catch (error) {
      return err(String(error.message || error));
    }
  }

  function api_stations() {
    try {
      return ok({ stations: engine.allStations(requireCity()) });
    } catch (error) {
      return err(String(error.message || error));
    }
  }

  function api_search_lines(keyword, limit) {
    try {
      const city = requireCity();
      const kw = trimStr(keyword).toLowerCase();
      const out = [];
      for (const line of city.lines) {
        const hay = `${line.name} ${line.short_name} ${line.id}`.toLowerCase();
        if (!kw || hay.includes(kw)) out.push(lineSummary(line, true));
      }
      const max = Math.max(1, Math.trunc(Number(limit === undefined ? 20 : limit)));
      return ok({ lines: out.slice(0, max) });
    } catch (error) {
      return err(String(error.message || error));
    }
  }

  function api_pick_direction(lineId, fromStation, toStation, service) {
    try {
      const line = requireCity().line(lineId);
      const direction = engine.pickDirection(line, fromStation, toStation, service || "");
      return ok({ direction: direction ? direction.label : null });
    } catch (error) {
      return err(String(error.message || error));
    }
  }

  function api_reachable(lineId, directionLabel, fromStation, service) {
    try {
      const line = requireCity().line(lineId);
      const direction = line.directions[line.directionIndex(directionLabel)];
      return ok({
        stations: engine.reachableFrom(requireCity(), line, direction, fromStation, service || ""),
      });
    } catch (error) {
      return err(String(error.message || error));
    }
  }

  function api_reachable_any(lineId, fromStation, service) {
    try {
      const city = requireCity();
      const line = city.line(lineId);
      const out = [];
      let served = false;
      for (const direction of line.directions) {
        let stations;
        try {
          stations = engine.reachableFrom(city, line, direction, fromStation, service || "");
        } catch (error) {
          if (!(error instanceof LineError)) throw error;
          continue; // 该方向不停靠此站（上下行停靠站不一致）
        }
        served = true;
        for (const station of stations) {
          if (!out.includes(station)) out.push(station);
        }
      }
      if (!served) throw new LineError(`「${line.name}」不停靠 ${fromStation}`);
      return ok({ stations: out });
    } catch (error) {
      return err(String(error.message || error));
    }
  }

  function api_transfer_hints(station, excludeLineId) {
    try {
      const city = requireCity();
      if (!station) return ok({ hints: [], stationSystems: [] });
      const hints = [];
      const sourceLine = excludeLineId
        ? city.lines.find((line) => line.id === excludeLineId) : undefined;
      if (sourceLine && sourceLine.stations.includes(station)) {
        hints.push(Object.assign(lineSummary(sourceLine, true), {
          directions: sourceLine.directions.map((direction) => direction.label),
          current: true,
          transfer: false,
          boardStation: station,
          transferStation: "",
        }));
      }
      for (const [line, directions] of engine.transferHints(
        city, station, excludeLineId || null,
      )) {
        const boardStation = engine.stationNameOnLine(city, line, station);
        const isTransfer = Boolean(sourceLine && engine.isKnownTransfer(
          city, station, boardStation, sourceLine.system, line.system,
        ));
        hints.push(Object.assign(lineSummary(line, true), {
          directions: directions.map((direction) => direction.label),
          current: line.id === excludeLineId,
          transfer: isTransfer,
          boardStation,
          transferStation: isTransfer ? boardStation : "",
        }));
      }
      hints.sort((a, b) => Number(a.transfer) - Number(b.transfer)); // 先同系统换乘，再跨系统转乘
      const stationSystems = engine.stationSystemHints(
        city, station, sourceLine ? sourceLine.system : null,
      ).map(([name, stations, systemType]) => ({
        system: name,
        station: stations.length ? stations[0] : station,
        type: systemType,
        typeLabel: systemType ? typeDisplay(systemType) : "",
      }));
      return ok({ hints, stationSystems });
    } catch (error) {
      return err(String(error.message || error));
    }
  }

  function api_plan_routes(paramsJson) {
    try {
      const params = JSON.parse(paramsJson || "{}");
      return ok(routePlanner.planRoutes(
        requireCity(),
        String(params.origin || ""),
        String(params.mode || "station"),
        String(params.target || ""),
        Number(params.transferWalk || 5.0),
        Math.trunc(Number(params.limit || 5)),
      ));
    } catch (error) {
      return err(`智能规划失败：${error.message || error}`);
    }
  }

  function api_evaluate(tripJson) {
    let trip;
    try {
      trip = Trip.fromDict(JSON.parse(tripJson));
    } catch (error) {
      return err(`方案数据格式错误：${error.message || error}`);
    }

    let lastOk = 0;
    let result = null;
    let errorMessage = "";
    for (let k = trip.steps.length; k >= 0; k -= 1) {
      try {
        result = engine.evaluateTrip(_city, withFields(trip, { steps: trip.steps.slice(0, k) }));
        lastOk = k;
        break;
      } catch (error) {
        if (error instanceof LineError) errorMessage = String(error.message);
        else errorMessage = `${error.name}: ${error.message}`;
      }
    }

    const payload = resultPayload(
      withFields(trip, { steps: trip.steps.slice(0, lastOk) }), result,
    );
    payload.evaluatedSteps = lastOk;
    payload.failedStep = lastOk < trip.steps.length ? lastOk : null;
    payload.error = errorMessage;
    payload.ok = true;
    return JSON.stringify(payload);
  }

  function api_walk_suggestion(tripJson, index) {
    try {
      const trip = Trip.fromDict(JSON.parse(tripJson));
      if (index <= 0 || index >= trip.steps.length) return ok({ walk: 0.0 });
      const previousStep = trip.steps[index - 1];
      const step = trip.steps[index];
      return ok({
        walk: engine.resolveWalk(
          step,
          previousStep.to_station,
          trip.transfer_walk_default,
          _city,
          engine.stepSystem(_city, previousStep),
          engine.stepSystem(_city, step),
        ),
      });
    } catch (error) {
      return err(String(error.message || error));
    }
  }

  function api_manual_types() {
    return ok({
      types: Object.entries(TYPE_LABELS).map(([key, label]) => ({ key, label })),
    });
  }

  function api_default_step() {
    return ok({ step: new Step().toDict(), trip: new Trip().toDict() });
  }

  function api_new_trip(city) {
    return ok({ trip: new Trip({ city: city || _cityName || "上海" }).toDict() });
  }

  /**
   * 仅供内核迁移对拍使用：用城市 JSON 直接替换当前线路库，
   * 等价于 Python 侧在测试中直接给 web_api._city 赋值。
   */
  function _set_city_doc(docJson) {
    const doc = typeof docJson === "string" ? JSON.parse(docJson) : docJson;
    _city = CityLibrary.withThroughServices(City.fromDict(doc));
    _cityName = doc && doc.city ? doc.city : null;
    return ok({ city: _city.name });
  }

  NS.api = {
    api_init,
    api_load_city,
    api_load_cities,
    api_city_json,
    api_validate_city,
    api_line,
    api_stations,
    api_search_lines,
    api_pick_direction,
    api_reachable,
    api_reachable_any,
    api_transfer_hints,
    api_plan_routes,
    api_evaluate,
    api_walk_suggestion,
    api_manual_types,
    api_default_step,
    api_new_trip,
    _set_city_doc,
  };
  NS.data = data;
  NS.CORE_VERSION = CORE_VERSION;
  NS.APP_NAME = APP_NAME;
  NS.DATA_DIR = DATA_DIR;
})(typeof globalThis !== "undefined" ? globalThis : this);
