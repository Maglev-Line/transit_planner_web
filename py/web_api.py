# -*- coding: utf-8 -*-
"""Python 参考内核的调用入口：把共享规划内核的纯函数包装成 JSON 接口。

浏览器实际运行的是 `js/core/`（纯 JS 实现，接口与返回结构与此文件一一对应）；
本文件保留作两用：
- `tools/smoke_test.py` 的行为基准；
- `tools/parity_test.py` 用它和 JS 内核逐项对拍，防止两套实现漂移。

约定：
- 本文件属于 Web 项目，**不要**把业务规则写在这里；所有计算都必须经 `transit_planner.core.engine`
  （与规划内核共用同一份权威实现，避免两套逻辑漂移）。
- 每个 api_* 函数都返回 JSON 字符串（成功 `{"ok": true, ...}`，失败 `{"ok": false, "error": "..."}`），
  这样 JS 侧永远拿到结构化结果，不会因异常中断。
"""
from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path

from transit_planner.core import engine
from transit_planner.core.models import (
    TYPE_LABELS,
    City,
    CityLibrary,
    Direction,
    Line,
    LineError,
    Step,
    Trip,
    transfer_merge_clusters,
    type_display,
)

DATA_DIR = "/data"

_lib: CityLibrary | None = None
_city_name: str | None = None
_city: City | None = None


# ---------------- 内部工具 ----------------

def _library() -> CityLibrary:
    """延迟创建 CityLibrary（其构造函数会建目录，避免导入即产生副作用）。"""
    global _lib
    if _lib is None:
        _lib = CityLibrary(DATA_DIR)
    return _lib

def _ok(**kw) -> str:
    return json.dumps({"ok": True, **kw}, ensure_ascii=False)


def _err(message: str) -> str:
    return json.dumps({"ok": False, "error": message}, ensure_ascii=False)


def _ordered_lines(city_name: str, lines: list) -> list:
    """共用线路库的城市视图：把该城市关注的线路排在最前，其余保持文件顺序。"""
    priority = CityLibrary.CITY_LINE_PRIORITY.get(city_name, ())
    if not priority:
        return list(lines)
    front = [ln for line_id in priority for ln in lines if ln.id == line_id]
    return front + [ln for ln in lines if ln.id not in priority]


def _direction_stops_detail(ln: Line) -> tuple[bool, list[dict]]:
    """上下行停靠站不一致时，逐方向给出停靠站表（按行车顺序）与区间运行分钟。

    未声明停靠站表的方向按线路站表停靠全部车站；各方向都与站表一致时返回
    `(False, [])`，界面继续用一条站表显示。
    """
    if not ln.direction_stops or not ln.directions:
        return False, []
    rows: list[dict] = []
    split = False
    for direction in ln.directions:
        sign = engine.direction_sign(ln, direction)
        plain = list(ln.stations) if sign > 0 else list(reversed(ln.stations))
        served = ln.stop_list(direction.label) or plain
        if served != plain:
            split = True
        served_set = set(served)
        minutes = ln.minutes_list(direction.label)
        rows.append({
            "label": direction.label,
            "stops": [
                {
                    "station": name,
                    "minutes": round(
                        minutes[i] if i < len(minutes)
                        else (engine.section_minutes(ln, name, served[i + 1])
                              if i + 1 < len(served) else 0),
                        1,
                    ),
                }
                for i, name in enumerate(served)
            ],
            "skipped": [name for name in plain if name not in served_set],
        })
    return split, rows


def _line_summary(ln: Line, brief: bool = False) -> dict:
    d = {
        "id": ln.id,
        "name": ln.name,
        "shortName": ln.short_name,
        "system": ln.system,
        "type": ln.type,
        "typeLabel": type_display(ln.type),
        "color": ln.color,
        "color2": ln.color2,
        "operator": ln.operator,
        "ring": ln.ring,
        "stationCount": len(ln.stations),
        "headwayText": ln.headway_text,
        "firstTrain": ln.first_train,
        "lastTrain": ln.last_train,
        "directions": [x.label for x in ln.directions],
        "express": _service_summaries(ln),
        "directionSkips": {
            label: list(stations) for label, stations in (ln.direction_stops or {}).items()
        },
    }
    if not brief:
        d["stations"] = list(ln.stations)
        d["travelMinutes"] = list(ln.travel_minutes)
        split, direction_rows = _direction_stops_detail(ln)
        d["directionSplit"] = split
        if split:
            d["directionStops"] = direction_rows
    return d


def _require_city() -> City:
    if _city is None:
        raise LineError("尚未加载城市线路库")
    return _city


def _step_headway(seg) -> str:
    """发车班次：手动段用填写文字，数据库段用线路（或快车服务）班次。"""
    if seg.manual:
        return seg.step.headway_text or "不定班"
    service_id = getattr(seg.step, "service", "") or ""
    if service_id:
        try:
            svc = seg.line.express_service(service_id)
            if svc.headway_text:
                return svc.headway_text
        except LineError:
            pass
    return seg.line.headway_text


def _service_summaries(ln: Line) -> list[dict]:
    """线路的快车服务摘要（供界面显示车种选择）。"""
    return [
        {
            "id": svc.id,
            "name": svc.name,
            "stops": list(svc.stops),
            "stopCount": len(svc.stops),
            "headwayText": svc.headway_text or ln.headway_text,
        }
        for svc in ln.express
    ]


def _segment_payload(seg) -> dict:
    ln = seg.line
    return {
        "manual": seg.manual,
        "transfer": bool(seg.transfer),
        "paidZone": seg.paid_zone_index,
        "lineId": ln.id,
        "lineName": ln.name,
        "shortName": ln.short_name,
        "system": ln.system,
        "type": ln.type,
        "typeLabel": type_display(ln.type),
        "color": ln.color or "#888888",
        "color2": ln.color2 or "",
        "direction": (seg.step.direction_label or "手动方向") if seg.manual else seg.direction.label,
        "from": seg.step.from_station,
        "to": seg.step.to_station,
        "run": round(seg.run_minutes, 1),
        "walk": round(seg.walk_minutes, 1),
        "stopCount": seg.stop_count,
        "stops": list(seg.stops),
        "headway": _step_headway(seg),
        "firstTrain": "" if seg.manual else ln.first_train,
        "lastTrain": "" if seg.manual else ln.last_train,
        "note": seg.step.note,
        "price": seg.step.price,
        "timetable": seg.step.timetable,
        "useTimetable": bool(seg.step.use_timetable),
        "service": getattr(seg.step, "service", "") or "",
        "serviceName": getattr(seg, "service_name", "") or "",
    }


def _result_payload(trip: Trip, result) -> dict:
    segments = []
    for i, seg in enumerate(result.segments):
        payload = _segment_payload(seg)
        previous_step = trip.steps[i - 1] if i > 0 else None
        prev = previous_step.to_station if previous_step else None
        prev_system = engine.step_system(_city, previous_step)
        current_system = engine.step_system(_city, seg.step)
        # 默认换乘步行：忽略用户已填值，按「同站 0 / 其余取默认」给出建议值
        payload["walkDefault"] = round(
            engine.resolve_walk(
                replace(seg.step, walk_minutes=None), prev, trip.transfer_walk_default,
                _city, prev_system, current_system,
            ), 1
        )
        # 库中自动判定的转乘（与用户强制指定无关），供界面提示
        payload["transferAuto"] = bool(prev is not None and engine.is_known_transfer(
            _city, prev, seg.step.from_station, prev_system, current_system
        ))
        segments.append(payload)
    zones = [
        {
            "index": z.index + 1,
            "entry": z.entry_station,
            "exit": z.exit_station,
            "run": round(z.run_minutes, 1),
            "price": z.price,
            "segmentCount": len(z.segments),
        }
        for z in result.paid_zones
    ]
    return {
        "segments": segments,
        "totals": {
            "run": round(result.total_run, 1),
            "walk": round(result.total_walk, 1),
            "minutes": round(result.total_minutes, 1),
            "transferCount": result.transfer_count,
            "fareTransferCount": result.fare_transfer_count,
            "systemTransferCount": result.fare_transfer_count,
            "lineCount": result.line_count,
            "stopCount": sum(s.stop_count for s in result.segments),
            "price": round(engine.price_total(trip, result), 2),
        },
        "paidZones": zones,
        "zonePrices": [[n, a, b, round(p, 2)] for n, a, b, p in engine.zone_prices(trip, result)],
        "paidZoneMode": trip.paid_zone_mode,
    }


# ---------------- 接口 ----------------

def _manifest_catalog(manifest: dict) -> list[dict]:
    """数据清单里的城市目录（含地区）；旧清单没有该字段时返回空列表。"""
    raw = manifest.get("cities")
    if not isinstance(raw, list):
        return []
    catalog: list[dict] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        parts = [str(p).strip() for p in item.get("parts") or [] if str(p).strip()]
        catalog.append({
            "name": name,
            "file": str(item.get("file") or "").strip(),
            "region": str(item.get("region") or "").strip(),
            "parts": parts,
        })
    return catalog


def api_init() -> str:
    """启动信息：内核版本、交通类型表、城市目录。

    城市目录优先取数据清单（含地区、同城组合的组成城市），这样浏览器
    只加载所选城市的数据文件时，仍能列出全部城市。
    """
    from transit_planner import APP_NAME, __version__

    manifest_path = Path("/py/manifest.json")
    manifest = {}
    if manifest_path.exists():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    catalog = _manifest_catalog(manifest)
    if catalog:
        cities = sorted({item["name"] for item in catalog} | set(CityLibrary.COMBINED_CITIES))
        city_files = {
            item["name"]: (item["file"] or f"{item['name']}.json").removesuffix(".json")
            for item in catalog
        }
        city_regions = {item["name"]: item["region"] for item in catalog}
    else:
        library = _library()
        cities = library.list_cities()
        city_files = {name: library.file_stem(name) for name in cities}
        city_regions = {}
    return _ok(
        appName=APP_NAME,
        version=__version__,
        syncedAt=manifest.get("syncedAt", ""),
        typeLabels=TYPE_LABELS,
        cities=cities,
        cityFiles=city_files,
        cityRegions=city_regions,
        cityCatalog=catalog,
        combinedCities={k: list(v) for k, v in CityLibrary.COMBINED_CITIES.items()},
    )


def api_load_city(name: str) -> str:
    """加载城市（或同城组合），返回线路库摘要。"""
    global _city, _city_name
    try:
        if not name:
            _city, _city_name = None, None
            return _ok(city=None, lines=[])
        city = _library().load(name)
        _city, _city_name = city, name
        line_summaries = [_line_summary(ln, brief=True) for ln in _ordered_lines(name, city.lines)]
        if CityLibrary.is_combined(name):
            for summary in line_summaries:
                summary["cityName"] = city.line_cities.get(summary["id"], "")
        return _ok(
            city={
                "name": city.name,
                "region": city.region,
                "combined": CityLibrary.is_combined(name),
                "parts": list(CityLibrary.COMBINED_CITIES.get(name, ())),
                "systems": list(city.systems),
                "lineCount": len(city.lines),
                "stationCount": len(engine.all_stations(city)),
                "transferGroups": city.to_dict()["transfers"],
                "aliasGroups": city.aliases,
                "stationSystems": [
                    {
                        "name": system.name,
                        "type": system.type,
                        "typeLabel": type_display(system.type) if system.type else "",
                        "stationCount": len(system.stations),
                    }
                    for system in city.station_systems
                ],
                "throughServiceIds": [service.id for service in city.through_services],
            },
            lines=line_summaries,
        )
    except Exception as exc:  # noqa: BLE001 - 统一转成 JSON 错误返回界面
        return _err(f"加载线路库失败：{exc}")


def api_city_json(name: str) -> str:
    """城市原始 JSON（供「线路数据工坊」编辑）。

    读取的是浏览器虚拟文件系统里的数据文件：桥接层在启动时已把
    「审核通过」的覆盖数据写入 `/data`，因此这里拿到的就是当前生效版本。
    """
    try:
        if not name:
            return _err("缺少城市名")
        stem = _library().file_stem(name)
        path = Path(DATA_DIR) / f"{stem}.json"
        if not path.exists():
            return _err(f"未找到城市数据文件：{path.name}")
        doc = json.loads(path.read_text(encoding="utf-8"))
        return _ok(city=doc, fileName=f"{stem}.json", stem=stem)
    except Exception as exc:  # noqa: BLE001
        return _err(f"读取城市数据失败：{exc}")


def _is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def api_validate_city(doc_json: str) -> str:
    """用内核数据模型校验城市 JSON（编辑器提交前的最后一道关）。

    返回 `{"ok": true, "valid": bool, "errors": [...], "warnings": [...], "stats": {...}, "city": 规范化后的文档}`
    —— `ok` 表示接口调用成功，`valid` 才是数据是否可用。
    """
    errors: list[str] = []
    warnings: list[str] = []
    stats = {"lines": 0, "stations": 0, "segments": 0}
    if len(doc_json) > 2_000_000:
        return _err("城市数据过大（上限约 2 MB）")
    try:
        data = json.loads(doc_json)
    except Exception as exc:  # noqa: BLE001
        return _ok(valid=False, errors=[f"JSON 解析失败：{exc}"], warnings=[], stats=stats, city=None)
    if not isinstance(data, dict):
        return _ok(valid=False, errors=["城市数据必须是一个 JSON 对象"], warnings=[], stats=stats, city=None)

    raw_lines = data.get("lines")
    if not isinstance(raw_lines, list):
        return _ok(valid=False, errors=["缺少线路列表（lines 必须是数组）"], warnings=[], stats=stats, city=None)
    for i, raw in enumerate(raw_lines, 1):
        if not isinstance(raw, dict):
            errors.append(f"第 {i} 条线路不是对象")
    if errors:
        return _ok(valid=False, errors=errors[:40], warnings=[], stats=stats, city=None)

    try:
        source_city = City.from_dict(data)
        city = CityLibrary.with_through_services(source_city)
    except Exception as exc:  # noqa: BLE001
        return _ok(valid=False, errors=[f"数据结构错误：{exc}"], warnings=[], stats=stats, city=None)

    try:
        system_catalog: set[str] | None = None
        if "systems" in data:
            raw_systems = data["systems"]
            if not isinstance(raw_systems, list):
                errors.append("systems 必须是字符串数组")
            else:
                system_catalog = set()
                for i, system in enumerate(raw_systems, 1):
                    if not isinstance(system, str) or not system.strip():
                        errors.append(f"第 {i} 个系统名称必须是非空字符串")
                    elif system.strip() in system_catalog:
                        errors.append(f"系统名称「{system.strip()}」重复")
                    else:
                        system_catalog.add(system.strip())

        if not isinstance(city.name, str) or not city.name.strip():
            errors.append("缺少城市名（city 字段）")
        if not city.lines:
            errors.append("至少需要一条线路")

        seen_ids: dict[str, int] = {}
        all_stations: set[str] = set()
        for i, ln in enumerate(city.lines, 1):
            label = f"「{ln.name}」" if isinstance(ln.name, str) and ln.name.strip() else f"第 {i} 条线路"
            if not isinstance(ln.id, str) or not ln.id.strip():
                errors.append(f"第 {i} 条线路缺少线路 ID（id）")
            elif ln.id in seen_ids:
                errors.append(f"线路 ID「{ln.id}」重复（第 {seen_ids[ln.id]} 条与第 {i} 条）")
            else:
                seen_ids[ln.id] = i
            if not isinstance(ln.name, str) or not ln.name.strip():
                errors.append(f"第 {i} 条线路缺少线路名称（name）")
            if not isinstance(ln.type, str) or not ln.type.strip():
                errors.append(f"{label}缺少交通类型（type）")
            if not isinstance(ln.system, str):
                errors.append(f"{label}所属系统（system）必须是字符串")
            elif system_catalog is not None and (
                (system_catalog and ln.system.strip() not in system_catalog)
                or (not system_catalog and ln.system.strip())
            ):
                errors.append(f"{label}所属系统「{ln.system}」未在 systems 中声明")

            color2_dir = str(getattr(ln, "color2_dir", "") or "").strip()
            if color2_dir not in ("", "h", "v"):
                warnings.append(
                    f"{label}的双色方向（color2_dir）只能是「h」（横向一段一色）"
                    "或「v」（纵向上下分带）"
                )

            if not isinstance(ln.stations, list):
                errors.append(f"{label}站表（stations）必须是数组")
                continue
            if len(ln.stations) < 2:
                errors.append(f"{label}至少需要 2 个车站")
            split_line = ln.direction_split
            if not isinstance(ln.travel_minutes, list):
                errors.append(f"{label}区间时长（travel_minutes）必须是数组")
            elif not split_line:
                closes_loop = (
                    getattr(ln, "ring", False)
                    and len(ln.stations) >= 2
                    and ln.stations[0] == ln.stations[-1]
                )
                required = len(ln.stations) if getattr(ln, "ring", False) and not closes_loop else max(0, len(ln.stations) - 1)
                if len(ln.travel_minutes) < required:
                    warnings.append(f"{label}区间时长不足（{len(ln.travel_minutes)}/{required} 段），部分区段暂时无法计算")
                elif len(ln.travel_minutes) > required + 1:
                    warnings.append(f"{label}区间时长比站表多 {len(ln.travel_minutes) - required} 段，内核会忽略多余部分")

            for j, station in enumerate(ln.stations, 1):
                if not isinstance(station, str) or not station.strip():
                    errors.append(f"{label}第 {j} 个车站名称为空")
                else:
                    all_stations.add(station)
            for j, minutes in enumerate(ln.travel_minutes if isinstance(ln.travel_minutes, list) else [], 1):
                if split_line:
                    break
                if not _is_number(minutes):
                    errors.append(f"{label}第 {j} 段时长不是数字")
                elif minutes < 0:
                    errors.append(f"{label}第 {j} 段时长为负数")
                elif minutes > 300:
                    warnings.append(f"{label}第 {j} 段时长超过 300 分钟，请确认")

            # 快车 / 大站车等只停部分车站的服务
            if ln.express:
                station_order = {s: k for k, s in enumerate(ln.stations)}
                seen_services: dict[str, int] = {}
                for si, svc in enumerate(ln.express, 1):
                    svc_label = f"{label}的第 {si} 个快车服务"
                    name = getattr(svc, "name", "")
                    if not isinstance(name, str) or not name.strip():
                        errors.append(f"{svc_label}缺少名称（name）")
                    sid = getattr(svc, "id", "") or ""
                    if sid in seen_services:
                        errors.append(f"{label}快车服务 ID「{sid}」重复（第 {seen_services[sid]} 个与第 {si} 个）")
                    else:
                        seen_services[sid] = si
                    stops = getattr(svc, "stops", [])
                    if not isinstance(stops, list) or len(stops) < 2:
                        errors.append(f"{svc_label}至少需要 2 个停靠站（stops）")
                        continue
                    missing = [s for s in stops if s not in station_order]
                    if missing:
                        errors.append(f"{svc_label}的停靠站不在本站表内：{'、'.join(map(str, missing[:5]))}")
                        continue
                    positions = [station_order[s] for s in stops]
                    if positions != sorted(positions) or len(set(positions)) != len(positions):
                        errors.append(f"{svc_label}的停靠站需按站表顺序排列且不重复")
                    if len(stops) >= len(ln.stations):
                        warnings.append(f"{svc_label}停靠全部车站，与普通车没有区别")
                    sections = getattr(svc, "section_minutes", [])
                    if sections:
                        if not isinstance(sections, list) or len(sections) != len(stops) - 1:
                            errors.append(f"{svc_label}的 section_minutes 长度应为 {len(stops) - 1}")
                        elif any(not _is_number(x) or x < 0 for x in sections):
                            errors.append(f"{svc_label}的 section_minutes 必须是不小于 0 的数字")
                    skip = getattr(svc, "skip_minutes", 0.0)
                    if not _is_number(skip) or skip < 0:
                        errors.append(f"{svc_label}的 skip_minutes 必须是不小于 0 的数字")

            # 上下行停靠站不一致：方向 label → 该方向的停靠站表
            if ln.direction_stops:
                direction_labels = {d.label for d in ln.directions}
                station_order = {s: k for k, s in enumerate(ln.stations)}
                raw_direction_minutes = data.get("direction_minutes")
                if raw_direction_minutes is not None and not isinstance(raw_direction_minutes, dict):
                    errors.append(f"{label}的分方向区间分钟（direction_minutes）必须是对象")
                    raw_direction_minutes = None
                for dir_label, stations in ln.direction_stops.items():
                    if dir_label not in direction_labels:
                        warnings.append(f"{label}的「{dir_label}」停靠站表没有对应的方向")
                    if len(stations) < 2:
                        errors.append(f"{label}的「{dir_label}」至少需要 2 个停靠站")
                    for station in stations:
                        if station not in station_order:
                            errors.append(f"{label}的「{dir_label}」停靠站「{station}」不在本站表内")
                    raw_minutes = (raw_direction_minutes or {}).get(dir_label)
                    if raw_minutes is None:
                        if split_line and not ln.minutes_list(dir_label):
                            warnings.append(
                                f"{label}的「{dir_label}」缺少区间分钟（direction_minutes），"
                                "将按总站表区间估算"
                            )
                        continue
                    if not isinstance(raw_minutes, list):
                        errors.append(f"{label}的「{dir_label}」区间分钟（direction_minutes）必须是数组")
                        continue
                    if len(raw_minutes) != len(stations) - 1:
                        errors.append(
                            f"{label}的「{dir_label}」区间分钟（direction_minutes）"
                            f"长度应为 {len(stations) - 1}"
                        )
                    for j, value in enumerate(raw_minutes, 1):
                        if not _is_number(value):
                            errors.append(f"{label}的「{dir_label}」第 {j} 段时长不是数字")
                        elif value < 0:
                            errors.append(f"{label}的「{dir_label}」第 {j} 段时长为负数")

            stats["lines"] += 1
            stats["segments"] += max(0, len(ln.stations) - 1)

        raw_transfers = data.get("transfers", [])
        if not isinstance(raw_transfers, list):
            errors.append("transfers 必须是数组")
        else:
            for gi, group in enumerate(raw_transfers, 1):
                if not isinstance(group, list) or len(group) < 2:
                    errors.append(f"transfers 第 {gi} 组至少需要 2 个站点端点")
                    continue
                explicit_systems: set[str] = set()
                has_legacy_endpoint = False
                for endpoint in group:
                    if isinstance(endpoint, str):
                        has_legacy_endpoint = True
                        if endpoint.strip():
                            warnings.append(
                                f"transfers 第 {gi} 组包含旧格式站名「{endpoint}」，"
                                "建议补充 system 与 station 字段"
                            )
                        else:
                            errors.append(f"transfers 第 {gi} 组包含空站名")
                        continue
                    if not isinstance(endpoint, dict):
                        errors.append(f"transfers 第 {gi} 组的端点必须是对象")
                        continue
                    station = endpoint.get("station")
                    system = endpoint.get("system")
                    if not isinstance(station, str) or not station.strip():
                        errors.append(f"transfers 第 {gi} 组的端点缺少 station")
                        continue
                    if not isinstance(system, str) or not system.strip():
                        errors.append(f"transfers 第 {gi} 组的「{station}」端点缺少 system")
                        continue
                    explicit_systems.add(system)
                    if not any(
                        line.system == system and station in line.stations
                        for line in city.lines
                    ) and not any(
                        item.name == system and station in item.stations
                        for item in city.station_systems
                    ):
                        errors.append(
                            f"transfers 第 {gi} 组的端点「{system}|{station}」"
                            "无法匹配到线路或强互通系统车站"
                        )
                if not has_legacy_endpoint and len(explicit_systems) < 2:
                    errors.append(f"transfers 第 {gi} 组的端点必须跨越至少 2 个系统")
            for members in transfer_merge_clusters(city.transfers):
                labels = "、".join(str(index + 1) for index in members)
                warnings.append(
                    f"transfers 第 {labels} 组可合并为一组（共享端点且各端点分属不同系统）"
                )

        raw_aliases = data.get("aliases", [])
        if not isinstance(raw_aliases, list):
            errors.append("aliases 必须是数组")
        else:
            for gi, group in enumerate(raw_aliases, 1):
                if not isinstance(group, list) or len(group) < 2:
                    errors.append(f"aliases 第 {gi} 组至少需要 2 个站名")
                elif any(not isinstance(x, str) or not x.strip() for x in group):
                    errors.append(f"aliases 第 {gi} 组包含空的站名")

        raw_shared = data.get("combined_shared_stations")
        if raw_shared is not None:
            if not isinstance(raw_shared, list):
                errors.append("combined_shared_stations 必须是字符串数组")
            else:
                for i, name in enumerate(raw_shared, 1):
                    if not isinstance(name, str) or not name.strip():
                        errors.append(f"第 {i} 个同城组合共用车站必须是非空字符串")
                    elif name not in all_stations:
                        warnings.append(f"同城组合共用车站「{name}」不在本城市站表中，组合时不会生效")

        raw_station_systems = data.get("station_systems")
        if raw_station_systems is not None:
            if not isinstance(raw_station_systems, (dict, list)):
                errors.append("station_systems 必须是对象（系统名 → 车站数组）")
            else:
                for system in city.station_systems:
                    label = f"强互通系统「{system.name}」"
                    if system.name in (system_catalog or set()):
                        errors.append(f"{label}与线路系统同名，请改名以示区分")
                    if not system.stations:
                        warnings.append(f"{label}没有登记车站")
                    seen_stations: set[str] = set()
                    for station in system.stations:
                        if station in seen_stations:
                            warnings.append(f"{label}的车站「{station}」重复")
                        seen_stations.add(station)

        if not isinstance(city.external_walks, dict):
            errors.append("external_walks 必须是对象")
        else:
            for key, value in city.external_walks.items():
                if "|" not in str(key):
                    warnings.append(f"external_walks 的键「{key}」建议写成「站A|站B」")
                if not _is_number(value) or value < 0:
                    errors.append(f"external_walks「{key}」必须是不小于 0 的数字")
    except Exception as exc:  # noqa: BLE001
        errors.append(f"数据检查失败：{exc}")

    stats["stations"] = len(all_stations)
    errors = list(dict.fromkeys(errors))
    warnings = list(dict.fromkeys(warnings))
    return _ok(
        valid=not errors,
        errors=errors[:40],
        warnings=warnings[:40],
        stats=stats,
        city=source_city.to_dict() if not errors else None,
    )


def api_line(line_id: str) -> str:
    """线路详情（含完整站表与区间时长）。"""
    try:
        ln = _require_city().line(line_id)
        return _ok(line=_line_summary(ln))
    except Exception as exc:  # noqa: BLE001
        return _err(str(exc))


def api_stations() -> str:
    """当前城市全部站点（去重，用于输入推荐）。"""
    try:
        return _ok(stations=engine.all_stations(_require_city()))
    except Exception as exc:  # noqa: BLE001
        return _err(str(exc))


def api_search_lines(keyword: str, limit: int = 20) -> str:
    """按关键词搜索线路（名称 / 简称 / id 模糊匹配）。"""
    try:
        city = _require_city()
        kw = (keyword or "").strip().lower()
        out = []
        for ln in city.lines:
            hay = f"{ln.name} {ln.short_name} {ln.id}".lower()
            if not kw or kw in hay:
                out.append(_line_summary(ln, brief=True))
        return _ok(lines=out[: max(1, int(limit))])
    except Exception as exc:  # noqa: BLE001
        return _err(str(exc))


def api_pick_direction(line_id: str, from_station: str, to_station: str, service: str = "") -> str:
    """按起终点自动选择方向，返回方向名（不可达返回 null）。service 为空表示各站停。"""
    try:
        ln = _require_city().line(line_id)
        d = engine.pick_direction(ln, from_station, to_station, service or "")
        return _ok(direction=d.label if d else None)
    except Exception as exc:  # noqa: BLE001
        return _err(str(exc))


def api_reachable(line_id: str, direction_label: str, from_station: str, service: str = "") -> str:
    """当前站、当前方向下可到达的后续站点（可按快车服务过滤）。"""
    try:
        ln = _require_city().line(line_id)
        d = ln.directions[ln.direction_index(direction_label)]
        return _ok(stations=engine.reachable_from(_require_city(), ln, d, from_station, service or ""))
    except Exception as exc:  # noqa: BLE001
        return _err(str(exc))


def api_reachable_any(line_id: str, from_station: str, service: str = "") -> str:
    """不限方向：从某站出发可到达的全部后续站点（供先选起终点、再自动定方向的录入方式）。

    按线路方向表顺序合并两个方向的站表，重复站只保留首次出现的位置。
    service 非空时只返回该快车服务停靠的后续车站。
    """
    try:
        city = _require_city()
        ln = city.line(line_id)
        out: list[str] = []
        served = False
        for d in ln.directions:
            try:
                stations = engine.reachable_from(city, ln, d, from_station, service or "")
            except LineError:
                continue  # 该方向不停靠此站（上下行停靠站不一致）
            served = True
            for station in stations:
                if station not in out:
                    out.append(station)
        if not served:
            raise LineError(f"「{ln.name}」不停靠 {from_station}")
        return _ok(stations=out)
    except Exception as exc:  # noqa: BLE001
        return _err(str(exc))


def api_transfer_hints(station: str, exclude_line_id: str = "") -> str:
    """某站可换乘的线路与方向。

    返回两类：
    - 系统内换乘（`transfer: false`）：同系统内同站或同站异名线路；
    - 跨系统转乘（`transfer: true`）：仅按 `city.transfers` 中的系统+站名端点匹配。

    另外返回 `stationSystems`：该站的「强互通系统」（如广东城际系统、国家铁路系统），
    这类系统只登记车站名，界面据此给出转乘提示；`type=national_rail` 时可直达国铁查询。
    """
    try:
        city = _require_city()
        if not station:
            return _ok(hints=[], stationSystems=[])
        hints: list[dict] = []
        source_line = next((line for line in city.lines if line.id == exclude_line_id), None)
        if source_line and station in source_line.stations:
            hints.append({
                **_line_summary(source_line, brief=True),
                "directions": [direction.label for direction in source_line.directions],
                "current": True,
                "transfer": False,
                "boardStation": station,
                "transferStation": "",
            })
        for ln, directions in engine.transfer_hints(city, station, exclude_line_id or None):
            board_station = engine.station_name_on_line(city, ln, station)
            is_transfer = bool(source_line and engine.is_known_transfer(
                city, station, board_station, source_line.system, ln.system
            ))
            hints.append({
                **_line_summary(ln, brief=True),
                "directions": [direction.label for direction in directions],
                "current": ln.id == exclude_line_id,
                "transfer": is_transfer,
                "boardStation": board_station,
                "transferStation": board_station if is_transfer else "",
            })
        hints.sort(key=lambda h: h["transfer"])  # 先同系统换乘，再跨系统转乘
        station_systems = [
            {
                "system": name,
                "station": stations[0] if stations else station,
                "type": system_type,
                "typeLabel": type_display(system_type) if system_type else "",
            }
            for name, stations, system_type in engine.station_system_hints(
                city, station, source_line.system if source_line else None
            )
        ]
        return _ok(hints=hints, stationSystems=station_systems)
    except Exception as exc:  # noqa: BLE001
        return _err(str(exc))


def api_plan_routes(params_json: str) -> str:
    """智能规划：按换乘次数与出行时间返回若干最优方案。

    params：
      mode: "station"（前往车站）或 "line"（乘坐指定线路）；
      origin: 起点站；
      target: 到达站名或线路 id；
      transferWalk: 默认换乘/站外步行分钟（可选，默认 5）；
      limit: 最多返回方案数（可选，1~5）。
    """
    try:
        from route_planner import plan_routes

        params = json.loads(params_json or "{}")
        return _ok(**plan_routes(
            _require_city(),
            origin=str(params.get("origin") or ""),
            mode=str(params.get("mode") or "station"),
            target=str(params.get("target") or ""),
            transfer_walk=float(params.get("transferWalk") or 5.0),
            limit=int(params.get("limit") or 5),
        ))
    except Exception as exc:  # noqa: BLE001
        return _err(f"智能规划失败：{exc}")


def api_evaluate(trip_json: str) -> str:
    """评估整个方案。

    逐段容错：若第 k 段无法计算，则只返回前 k 段的完整结果，并给出错误段落与原因，
    界面可继续显示（而不是整页报错）。
    """
    try:
        trip = Trip.from_dict(json.loads(trip_json))
    except Exception as exc:  # noqa: BLE001
        return _err(f"方案数据格式错误：{exc}")

    last_ok = 0
    result = None
    error_message = ""
    for k in range(len(trip.steps), -1, -1):
        try:
            result = engine.evaluate_trip(_city, replace(trip, steps=trip.steps[:k]))
            last_ok = k
            break
        except LineError as exc:
            error_message = str(exc)
        except Exception as exc:  # noqa: BLE001
            error_message = f"{type(exc).__name__}: {exc}"

    payload = _result_payload(replace(trip, steps=trip.steps[:last_ok]), result)
    payload["evaluatedSteps"] = last_ok
    payload["failedStep"] = last_ok if last_ok < len(trip.steps) else None
    payload["error"] = error_message
    payload["ok"] = True
    return json.dumps(payload, ensure_ascii=False)


def api_walk_suggestion(trip_json: str, index: int) -> str:
    """第 index 段的上车前步行分钟默认值（同站 0，其余用默认值）。"""
    try:
        trip = Trip.from_dict(json.loads(trip_json))
        if index <= 0 or index >= len(trip.steps):
            return _ok(walk=0.0)
        prev = trip.steps[index - 1].to_station
        step = trip.steps[index]
        previous_step = trip.steps[index - 1]
        return _ok(walk=engine.resolve_walk(
            step, prev, trip.transfer_walk_default, _city,
            engine.step_system(_city, previous_step),
            engine.step_system(_city, step),
        ))
    except Exception as exc:  # noqa: BLE001
        return _err(str(exc))


def api_manual_types() -> str:
    """内置交通类型的选择项。"""
    return _ok(types=[{"key": k, "label": v} for k, v in TYPE_LABELS.items()])


def api_default_step() -> str:
    """新建行程段的默认值。"""
    return _ok(step=Step().to_dict(), trip=Trip().to_dict())


def api_new_trip(city: str = "") -> str:
    trip = Trip(city=city or _city_name or "上海")
    return _ok(trip=trip.to_dict())
