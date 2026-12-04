# -*- coding: utf-8 -*-
"""本地冒烟测试：不启动浏览器，直接用本机 Python 验证桥接层（py/web_api.py）。

用途：在把内核交给 Pyodide 之前，先确认「内核 → JSON 接口」这一层没有接线错误；
界面问题与内核问题可以据此快速区分。

用法：python tools/smoke_test.py
"""
from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "py"))

import web_api  # noqa: E402
from transit_planner.core.models import City, CityLibrary  # noqa: E402
from transit_planner.core.models import Direction, Line, LineError, TransferEndpoint  # noqa: E402
from transit_planner.core import engine  # noqa: E402
from route_planner import plan_routes  # noqa: E402

web_api.DATA_DIR = str(ROOT / "py" / "data")   # 本地测试直接用仓库里的数据目录


def call(name: str, *args) -> dict:
    res = json.loads(getattr(web_api, name)(*args))
    if not res.get("ok"):
        raise SystemExit(f"[×] {name} 返回错误：{res.get('error')}")
    return res


def check_system_transfers() -> None:
    """系统内同站可换乘；系统间仅允许明确配置的站点对转乘。"""
    source = Line(
        id="system_a", name="系统 A", system="A", stations=["起点", "共站"],
        travel_minutes=[2], directions=[Direction(label="共站方向", terminal="共站")],
    )
    target = Line(
        id="system_b", name="系统 B", system="B", stations=["共站", "终点"],
        travel_minutes=[3], directions=[Direction(label="终点方向", terminal="终点")],
    )
    city = City(name="测试", lines=[source, target])
    try:
        plan_routes(city, "起点", "station", "终点")
    except LineError:
        pass
    else:
        raise AssertionError("同名跨系统站在未配置转乘站对时不应连通")

    city.transfers = [[
        TransferEndpoint(station="共站", system="A"),
        TransferEndpoint(station="共站", system="B"),
    ]]
    cross = plan_routes(city, "起点", "station", "终点")["plans"][0]
    assert cross["transfers"] == 0 and cross["systemTransfers"] == 1
    assert cross["legs"][1]["transfer"] and cross["legs"][1]["walk"] == 5

    target.system = "A"
    city.transfers = []
    same = plan_routes(city, "起点", "station", "终点")["plans"][0]
    assert same["transfers"] == 1 and same["systemTransfers"] == 0
    assert same["legs"][1]["interchange"] and not same["legs"][1]["transfer"]


def main() -> int:
    info = call("api_init")
    print(f"[√] 内核 v{info['version']}（同步于 {info['syncedAt']}）")
    cities = info["cities"]
    print(f"[√] 城市：{'、'.join(cities)}")
    print(f"[√] 同城组合：{'、'.join(info['combinedCities'])}")
    assert info.get("cityFiles", {}).get("广州") == "广州-佛山", "共用文件城市应映射到 广州-佛山.json"
    print("[√] 城市文件映射：广州 / 佛山 → 广州-佛山.json")

    # 数据工坊：读取原始 JSON → 内核校验 → 故意制造错误
    raw = call("api_city_json", "上海")
    assert raw["fileName"] == "上海.json" and raw["city"]["city"] == "上海"
    checked = call("api_validate_city", json.dumps(raw["city"], ensure_ascii=False))
    assert checked["valid"] and checked["stats"]["lines"] == len(raw["city"]["lines"])
    print(f"[√] 数据工坊：读取上海 JSON 并通过校验（{checked['stats']['lines']} 条线路、"
          f"{checked['stats']['stations']} 站、{len(checked['warnings'])} 条提醒）")
    shanghai_systems = {line["system"] for line in raw["city"]["lines"]}
    assert shanghai_systems == {
        "地铁系统", "磁浮系统", "松江有轨电车系统", "金山铁路系统", "公交系统",
    }, f"上海线路系统分类不完整：{shanghai_systems}"
    assert all(
        isinstance(endpoint, dict) and endpoint.get("station") and endpoint.get("system")
        for group in raw["city"]["transfers"] for endpoint in group
    ), "上海转乘站对的每个端点都必须同时声明站名和系统"
    print(f"[√] 上海数据库：{len(shanghai_systems)} 个线路系统，"
          f"{len(raw['city']['transfers'])} 组精确转乘站对")

    broken_doc = json.loads(json.dumps(raw["city"], ensure_ascii=False))
    broken_doc["lines"][0]["travel_minutes"] = ["不是数字"]
    broken = call("api_validate_city", json.dumps(broken_doc, ensure_ascii=False))
    assert not broken["valid"] and broken["errors"], "非法区间时长应被内核校验拦下"
    print(f"[√] 数据工坊：非法数据被拦下（{broken['errors'][0][:24]}…）")

    city_name = "上海" if "上海" in cities else cities[0]
    city = call("api_load_city", city_name)
    print(f"[√] {city_name}：{city['city']['lineCount']} 条线路、{city['city']['stationCount']} 站")
    check_system_transfers()
    shanghai_hints = call("api_transfer_hints", "莘庄", "sh_m1")["hints"]
    jinshan_hint = next(h for h in shanghai_hints if h["id"] == "sh_rail_jinshan")
    assert jinshan_hint["transfer"] and jinshan_hint["boardStation"] == "莘庄"
    print("[√] 上海莘庄：地铁与金山铁路同名站被识别为跨系统转乘")
    metro_direction = call(
        "api_pick_direction", "sh_m1", "莘庄", "上海南站"
    )["direction"]
    rail_direction = call(
        "api_pick_direction", "sh_rail_jinshan", "上海南", "金山卫"
    )["direction"]
    transfer_trip = call("api_evaluate", json.dumps({
        "city": "上海",
        "transfer_walk_default": 5,
        "steps": [
            {"line_id": "sh_m1", "direction_label": metro_direction,
             "from_station": "莘庄", "to_station": "上海南站"},
            {"line_id": "sh_rail_jinshan", "direction_label": rail_direction,
             "from_station": "上海南", "to_station": "金山卫"},
        ],
    }, ensure_ascii=False))
    assert transfer_trip["totals"]["transferCount"] == 0
    assert transfer_trip["totals"]["systemTransferCount"] == 1
    assert transfer_trip["segments"][1]["walk"] == 5
    print("[√] 跨系统行程统计为转乘，且同名转乘站按默认步行时间计算")

    lines = call("api_search_lines", "1号线")["lines"]
    line = lines[0]
    detail = call("api_line", line["id"])["line"]
    print(f"[√] 线路详情：{detail['name']}（{detail['typeLabel']}），{detail['stationCount']} 站，"
          f"{detail['headwayText']}，方向 {detail['directions']}")

    a, b = detail["stations"][0], detail["stations"][3]
    direction = call("api_pick_direction", line["id"], a, b)["direction"]
    reachable = call("api_reachable", line["id"], direction, a)["stations"]
    assert b in reachable, "可达站列表里应包含目标站"
    print(f"[√] {a} → {b} 自动选方向「{direction}」，可达 {len(reachable)} 站")

    # 不限方向的可达站（界面：先选起点/到达站，方向自动判定）
    any_from_head = call("api_reachable_any", line["id"], a)["stations"]
    assert b in any_from_head, "不限方向时应包含目标站"
    assert a not in any_from_head, "不限方向的可达站不应包含起点站自身"
    assert set(any_from_head) == set(detail["stations"]) - {a}, "不限方向时应覆盖本线其余全部站点"
    any_from_tail = call("api_reachable_any", line["id"], detail["stations"][-1])["stations"]
    assert any_from_tail and detail["stations"][-2] in any_from_tail, "末站应能反向到达前一站"
    print(f"[√] 不限方向：{a} 可达 {len(any_from_head)} 站；末站可达 {len(any_from_tail)} 站")

    trip = {
        "name": "冒烟测试", "date": "2026-01-01", "city": city_name, "note": "",
        "transfer_walk_default": 5.0, "paid_zone_mode": False,
        "steps": [
            {"line_id": line["id"], "direction_label": direction, "from_station": a, "to_station": b,
             "manual": False, "price": 4.0},
            {"line_id": "", "direction_label": "手动方向", "from_station": b, "to_station": "某不存在站",
             "manual": True, "line_name": "手动测试线", "run_minutes": 12.5, "type": "bus",
             "stops_text": f"{b}、中间站、某不存在站", "headway_text": "高峰8分钟一班", "price": 2.0,
             "timetable": [["G123", "07:00", "07:12"]], "use_timetable": True},
        ],
    }
    res = call("api_evaluate", json.dumps(trip, ensure_ascii=False))
    assert res["evaluatedSteps"] == 2 and res["failedStep"] is None, "两段都应可计算"
    first = res["segments"][0]
    print(f"[√] 第 1 段：{first['lineName']} {first['from']} → {first['to']}，"
          f"运行 {first['run']} 分钟 / {first['stopCount']} 站，经停 {len(first['stops'])} 站，"
          f"默认步行 {first['walkDefault']} 分钟")
    assert res["totals"]["price"] == 6.0, "票价合计应为 6.0"
    assert res["totals"]["transferCount"] == 1
    assert res["totals"]["systemTransferCount"] == 0
    print(f"[√] 统计：总时长 {res['totals']['minutes']} 分钟（运行 {res['totals']['run']} + "
          f"步行 {res['totals']['walk']}）、换乘 {res['totals']['transferCount']} 次、"
          f"线路 {res['totals']['lineCount']} 条、票价 ¥{res['totals']['price']}")

    # 付费区模式：同站折返两段（不转乘）应属于同一付费区
    trip["paid_zone_mode"] = True
    zone = call("api_evaluate", json.dumps(trip, ensure_ascii=False))
    zones = zone["paidZones"]
    assert len(zones) == 1 and zones[0]["segmentCount"] == 2, f"应合并为 1 个付费区，实际 {zones}"
    print(f"[√] 付费区模式：付费区 1（{zones[0]['entry']} → {zones[0]['exit']}，"
          f"{zones[0]['segmentCount']} 段，票价 ¥{zones[0]['price']}）")

    # 容错：故意把第 2 段起点写成该线路不存在的站
    broken = json.loads(json.dumps(trip, ensure_ascii=False))
    broken["steps"][0]["to_station"] = "不存在的站"
    bad = call("api_evaluate", json.dumps(broken, ensure_ascii=False))
    assert bad["failedStep"] == 0 and bad["error"], "应报告第 1 段计算失败"
    print(f"[√] 容错：第 {bad['failedStep'] + 1} 段失败并返回原因 → {bad['error']}")

    hints = call("api_transfer_hints", b, line["id"])["hints"]
    assert hints and all(h.get("boardStation") for h in hints), "换乘提示应附带实际可上车站名 boardStation"
    print(f"[√] {b} 可换乘 {len(hints)} 条线路"
          + (f"，例如 {hints[1]['name']} {hints[1]['directions']}" if len(hints) > 1 else ""))

    check_express()
    check_routes()
    check_network_services()
    check_combined_city()
    check_wuhu()
    check_nantong()
    check_luoyang()
    check_changzhou()
    check_guiyang()
    check_tianjin()
    check_jinhua()

    print("\n全部检查通过。")
    return 0


def check_combined_city() -> None:
    """同城组合只合并明确配置的跨城同站，其余重名站保持独立。"""
    shanghai = call("api_city_json", "上海")["city"]
    suzhou = call("api_city_json", "苏州")["city"]
    original_names = [
        {station for line in doc["lines"] for station in line["stations"]}
        for doc in (shanghai, suzhou)
    ]
    shared_names = original_names[0] & original_names[1]
    assert "花桥" in shared_names, "上海与苏州的同城配置应包含花桥站"

    combined = call("api_load_city", "上海-苏州")
    assert combined["city"]["combined"], "上海-苏州应以同城组合模式加载"
    stations_by_city = {"上海": set(), "苏州": set()}
    line_cities = {}
    for summary in combined["lines"]:
        city_name = summary["cityName"]
        assert city_name in stations_by_city, f"线路 {summary['id']} 应标记所属城市"
        line_cities[summary["id"]] = city_name
        line = call("api_line", summary["id"])["line"]
        stations_by_city[city_name].update(line["stations"])
    assert line_cities["sh_m11"] == "上海" and line_cities["sz_m11"] == "苏州"
    through_ids = {"sz_through_m3_m11", "sz_through_m4_m7"}
    assert through_ids.issubset(line_cities), "同城组合不应丢失参与城市的跨线交路"
    assert through_ids.issubset(set(combined["city"]["throughServiceIds"]))
    assert all(line_cities[line_id] == "苏州" for line_id in through_ids)
    assert "花桥" in stations_by_city["上海"] and "花桥" in stations_by_city["苏州"], \
        "配置为同座车站的花桥应在两地线路中保持同名"
    for station in shared_names - {"花桥"}:
        assert f"{station}（上海）" in stations_by_city["上海"]
        assert f"{station}（苏州）" in stations_by_city["苏州"]
        assert station not in stations_by_city["上海"] | stations_by_city["苏州"]
    combined_city = CityLibrary(ROOT / "py" / "data").load("上海-苏州")
    shanghai_system = combined_city.line("sh_m11").system
    suzhou_system = combined_city.line("sz_m11").system
    assert shanghai_system != suzhou_system
    assert any(
        endpoint.station == "花桥" and endpoint.system == suzhou_system
        for endpoint in engine.transfer_targets(combined_city, "花桥", shanghai_system)
    ), "同城组合应仅将配置的花桥站声明为跨系统共站"
    print(f"[√] 上海-苏州同城组合：{len(shared_names)} 个重名站中仅花桥共站")

    # 共用车站由参与城市的数据声明（数据工坊可编辑），任一城市声明即生效
    with tempfile.TemporaryDirectory() as tmp:
        data_dir = Path(tmp)
        def write_city(name: str, stations: list[str], shared: list[str] | None = None) -> None:
            doc = {
                "city": name,
                "systems": ["地铁系统"],
                "lines": [{
                    "id": f"{name}_m1", "name": f"{name}1号线", "system": "地铁系统",
                    "stations": stations, "travel_minutes": [2] * (len(stations) - 1),
                }],
            }
            if shared is not None:
                doc["combined_shared_stations"] = shared
            (data_dir / f"{name}.json").write_text(
                json.dumps(doc, ensure_ascii=False), encoding="utf-8"
            )

        write_city("上海", ["甲", "交界"], shared=["交界"])
        write_city("苏州", ["交界", "乙"])
        library = CityLibrary(data_dir)
        merged = library.load("上海-苏州")
        assert "交界" in merged.line("上海_m1").stations, "声明的共用车站应保留原名"
        assert "交界" in merged.line("苏州_m1").stations, "声明的共用车站应保留原名"
        assert any(
            endpoint.station == "交界"
            for endpoint in engine.transfer_targets(
                merged, "交界", merged.line("上海_m1").system,
            )
        ), "声明的共用车站应自动成为跨系统转乘站"

        write_city("上海", ["甲", "交界"])
        isolated = CityLibrary(data_dir).load("上海-苏州")
        assert "交界（上海）" in isolated.line("上海_m1").stations, "未声明的重名站应按城市区分"
        assert not engine.transfer_targets(
            isolated, "交界（上海）", isolated.line("上海_m1").system,
        ), "未声明的重名站不应自动转乘"
    print("[√] 同城组合共用车站由数据声明，可在数据工坊中编辑")


def check_network_services() -> None:
    """跨线贯通与线路内快车都能校验、搜索并计算。"""
    beijing_doc = call("api_city_json", "北京")["city"]
    beijing_check = call("api_validate_city", json.dumps(beijing_doc, ensure_ascii=False))
    assert beijing_check["valid"], f"北京贯通交路应通过校验：{beijing_check['errors']}"
    assert (
        beijing_check["city"]["through_services"][0]["id"]
        == beijing_doc["through_services"][0]["id"]
        and [
            (section["line_id"], section["from_station"], section["to_station"])
            for section in beijing_check["city"]["through_services"][0]["segments"]
        ] == [
            (section["line_id"], section["from_station"], section["to_station"])
            for section in beijing_doc["through_services"][0]["segments"]
        ]
    ), "数据工坊校验结果应保留可编辑的 through_services 配置"

    beijing = call("api_load_city", "北京")
    through = next(
        line for line in beijing["lines"] if line["id"] == "bj_through_m9_mfs"
    )
    assert through["stationCount"] == 24, "北京贯通交路应包含两区段的连续站点"
    assert "bj_through_m9_mfs" in beijing["city"]["throughServiceIds"]
    plans = call("api_plan_routes", json.dumps({
        "mode": "station", "origin": "国家图书馆", "target": "阎村东", "limit": 5,
    }, ensure_ascii=False))["plans"]
    assert all(
        leg["lineId"] != "bj_through_m9_mfs"
        for plan in plans for leg in plan["legs"]
    ), "智能规划不应展示班次较少的跨线贯通交路"
    blocked_through_goal = json.loads(web_api.api_plan_routes(json.dumps({
        "mode": "line", "origin": "国家图书馆", "target": "bj_through_m9_mfs",
    }, ensure_ascii=False)))
    assert not blocked_through_goal["ok"], "跨线交路不能作为智能规划的乘坐线路目标"

    through_direction = call(
        "api_pick_direction", "bj_through_m9_mfs", "国家图书馆", "阎村东"
    )["direction"]
    evaluated = call("api_evaluate", json.dumps({
        "city": "北京",
        "steps": [{
            "line_id": "bj_through_m9_mfs",
            "direction_label": through_direction,
            "from_station": "国家图书馆",
            "to_station": "阎村东",
            "manual": False,
        }],
    }, ensure_ascii=False))
    assert evaluated["failedStep"] is None, f"贯通交路仍应可手动计算：{evaluated.get('error')}"
    assert "郭公庄" in evaluated["segments"][0]["stops"]

    through_fast_doc = json.loads(json.dumps(beijing_doc, ensure_ascii=False))
    through_fast_doc["through_services"][0]["express"] = [{
        "id": "test_rapid",
        "name": "跨线直快车",
        "stops": ["国家图书馆", "郭公庄", "阎村东"],
        "section_minutes": [],
        "skip_minutes": 0.4,
        "headway_text": "",
    }]
    fast_check = call("api_validate_city", json.dumps(through_fast_doc, ensure_ascii=False))
    assert fast_check["valid"], f"跨线快车服务应通过校验：{fast_check['errors']}"
    web_api._city = CityLibrary.with_through_services(City.from_dict(through_fast_doc))
    fast_plans = call("api_plan_routes", json.dumps({
        "mode": "station", "origin": "国家图书馆", "target": "阎村东", "limit": 5,
    }, ensure_ascii=False))["plans"]
    assert all(
        leg["lineId"] != "bj_through_m9_mfs"
        for plan in fast_plans for leg in plan["legs"]
    ), "快车班次较少时，智能规划也不应展示跨线交路"
    fast_direction = call(
        "api_pick_direction", "bj_through_m9_mfs", "国家图书馆", "阎村东", "test_rapid"
    )["direction"]
    evaluated_fast = call("api_evaluate", json.dumps({
        "city": "北京",
        "steps": [{
            "line_id": "bj_through_m9_mfs",
            "direction_label": fast_direction,
            "from_station": "国家图书馆",
            "to_station": "阎村东",
            "manual": False,
            "service": "test_rapid",
        }],
    }, ensure_ascii=False))
    assert evaluated_fast["failedStep"] is None, "跨线快车步骤应可由运转内核计算"

    shanghai_doc = call("api_city_json", "上海")["city"]
    shanghai_check = call("api_validate_city", json.dumps(shanghai_doc, ensure_ascii=False))
    assert shanghai_check["valid"], f"上海快车数据应通过校验：{shanghai_check['errors']}"
    call("api_load_city", "上海")
    line16 = call("api_line", "sh_m16")["line"]
    assert [service["name"] for service in line16["express"]] == ["大站车", "直达车"]
    for service_id, service_name, expected_stops in [
        ("rapid", "大站车", ["龙阳路", "罗山路", "新场", "惠南", "临港大道", "滴水湖"]),
        ("direct", "直达车", ["龙阳路", "滴水湖"]),
    ]:
        direction = call("api_pick_direction", "sh_m16", "龙阳路", "滴水湖", service_id)["direction"]
        result = call("api_evaluate", json.dumps({
            "city": "上海",
            "steps": [{
                "line_id": "sh_m16", "direction_label": direction,
                "from_station": "龙阳路", "to_station": "滴水湖",
                "manual": False, "service": service_id,
            }],
        }, ensure_ascii=False))
        segment = result["segments"][0]
        assert segment["serviceName"] == service_name and segment["stops"] == expected_stops
    express_route = call("api_plan_routes", json.dumps({
        "mode": "station", "origin": "龙阳路", "target": "滴水湖", "limit": 1,
    }, ensure_ascii=False))["plans"][0]
    assert any(
        leg["lineId"] == "sh_m16" and leg["service"] == "direct"
        for leg in express_route["legs"]
    ), "智能规划应能使用更快的直达车服务"

    chongqing_doc = call("api_city_json", "重庆")["city"]
    chongqing_check = call("api_validate_city", json.dumps(chongqing_doc, ensure_ascii=False))
    assert chongqing_check["valid"], f"重庆快车数据应通过校验：{chongqing_check['errors']}"
    call("api_load_city", "重庆")
    line15 = next(line for line in call("api_load_city", "重庆")["lines"] if line["id"] == "cq_m15")
    assert line15["type"] == "suburban", "重庆15号线应标记为市域铁路"
    line10 = call("api_line", "cq_m10")["line"]
    assert [service["id"] for service in line10["express"]] == ["direct_fast"]
    expected_direct_stops = [
        "王家庄", "中央公园西", "江北机场T2航站楼", "江北机场T3航站楼",
        "上湾路", "重庆北站北广场", "重庆北站南广场", "红土地",
        "鲤鱼池", "曾家岩", "大礼堂", "七星岗", "万寿路", "兰花路",
    ]
    direction = call(
        "api_pick_direction", "cq_m10", expected_direct_stops[0], expected_direct_stops[-1], "direct_fast"
    )["direction"]
    result = call("api_evaluate", json.dumps({
        "city": "重庆",
        "steps": [{
            "line_id": "cq_m10", "direction_label": direction,
            "from_station": expected_direct_stops[0], "to_station": expected_direct_stops[-1],
            "manual": False, "service": "direct_fast",
        }],
    }, ensure_ascii=False))
    assert result["segments"][0]["stops"] == expected_direct_stops
    assert "南坪" not in result["segments"][0]["stops"]
    cq_through_id = "cq_through_m5_m0_m4"
    assert cq_through_id in {service["id"] for service in chongqing_doc["through_services"]}
    cq_through = call("api_line", cq_through_id)["line"]
    expected_cq_stops = [
        "跳磴", "华岩中心", "金建路", "重庆西站", "上桥", "重庆图书馆",
        "沙坪坝", "冉家坝", "民安大道", "重庆北站北广场", "头塘", "唐家沱",
    ]
    assert [service["name"] for service in cq_through["express"]] == ["直快车"]
    assert cq_through["color"] == "#B35A20"
    assert cq_through["headwayText"] == "高峰10分钟一班 / 平峰15分钟一班"
    assert cq_through["express"][0]["headwayText"] == "30分钟一班"
    assert len(cq_through["stations"]) > len(expected_cq_stops), \
        "跨线交路默认应按站站停运行，站表应多于直快车停靠站"
    editable_chongqing = json.loads(json.dumps(chongqing_doc, ensure_ascii=False))
    editable_service = editable_chongqing["through_services"][0]
    editable_service["color"] = "#B35A20"
    editable_service["headway_rush"] = 30
    editable_service["headway_normal"] = 30
    editable_service["express"][0]["headway_text"] = "30分钟一班"
    edit_check = call(
        "api_validate_city", json.dumps(editable_chongqing, ensure_ascii=False)
    )
    assert edit_check["valid"], f"数据工坊修改跨线交路后应通过校验：{edit_check['errors']}"
    saved_service = edit_check["city"]["through_services"][0]
    assert saved_service["color"] == "#B35A20"
    assert saved_service["headway_rush"] == saved_service["headway_normal"] == 30
    assert saved_service["express"][0]["headway_text"] == "30分钟一班"
    assert saved_service["express"][0]["stops"] == expected_cq_stops
    cq_direction = call(
        "api_pick_direction", cq_through_id, expected_cq_stops[0], expected_cq_stops[-1],
        "cq_direct_fast",
    )["direction"]
    cq_result = call("api_evaluate", json.dumps({
        "city": "重庆",
        "steps": [{
            "line_id": cq_through_id,
            "direction_label": cq_direction,
            "from_station": expected_cq_stops[0],
            "to_station": expected_cq_stops[-1],
            "manual": False,
            "service": "cq_direct_fast",
        }],
    }, ensure_ascii=False))
    assert cq_result["failedStep"] is None, f"重庆跨线直快车应可计算：{cq_result.get('error')}"
    assert cq_result["segments"][0]["stops"] == expected_cq_stops
    assert cq_result["segments"][0]["serviceName"] == "直快车"
    cq_local_direction = call(
        "api_pick_direction", cq_through_id, cq_through["stations"][0], cq_through["stations"][-1],
    )["direction"]
    cq_local_result = call("api_evaluate", json.dumps({
        "city": "重庆",
        "steps": [{
            "line_id": cq_through_id,
            "direction_label": cq_local_direction,
            "from_station": cq_through["stations"][0],
            "to_station": cq_through["stations"][-1],
            "manual": False,
        }],
    }, ensure_ascii=False))
    assert cq_local_result["failedStep"] is None, \
        f"重庆跨线车应可按站站停计算：{cq_local_result.get('error')}"
    assert cq_local_result["segments"][0]["stops"] == cq_through["stations"]
    assert cq_local_result["segments"][0]["serviceName"] == ""
    cq_smart_routes = call("api_plan_routes", json.dumps({
        "mode": "station", "origin": "跳磴", "target": "唐家沱", "limit": 5,
    }, ensure_ascii=False))["plans"]
    assert all(
        leg["lineId"] != cq_through_id
        for plan in cq_smart_routes for leg in plan["legs"]
    ), "班次较少的重庆跨线直快车不应进入智能规划"
    call("api_load_city", "上海")
    print("[√] 北京贯通/跨线快车、上海16号线快车、重庆跨线直快车均可配置和计算")
    suzhou_doc = call("api_city_json", "苏州")["city"]
    suzhou_check = call("api_validate_city", json.dumps(suzhou_doc, ensure_ascii=False))
    assert suzhou_check["valid"], f"苏州线路数据应通过校验：{suzhou_check['errors']}"
    suzhou_systems = {"地铁系统", "有轨电车系统", "智轨系统"}
    assert set(suzhou_doc["systems"]) == suzhou_systems
    assert all(line["system"] in suzhou_systems for line in suzhou_doc["lines"])
    assert all(line["type"] != "national_rail" for line in suzhou_doc["lines"])
    duplicate_station_systems = {}
    for line in suzhou_doc["lines"]:
        for station in line["stations"]:
            duplicate_station_systems.setdefault(station, set()).add(line["system"])
    expected_transfer_groups = {
        frozenset((station, system) for system in systems)
        for station, systems in duplicate_station_systems.items()
        if len(systems) > 1
    }
    configured_transfer_groups = {
        frozenset((endpoint["station"], endpoint["system"]) for endpoint in group)
        for group in suzhou_doc["transfers"]
        if not any(endpoint["system"] in (suzhou_doc.get("station_systems") or {}) for endpoint in group)
    }
    assert configured_transfer_groups == expected_transfer_groups, (
        "苏州应且仅应声明所有跨系统同名车站为转乘站"
    )
    suzhou_rail_pairs = {
        (group[0]["station"], group[1]["station"])
        for group in suzhou_doc["transfers"]
        if group[1]["system"] == "国家铁路系统"
    }
    assert ("苏州火车站", "苏州") in suzhou_rail_pairs, f"苏州火车站应登记国铁转乘：{suzhou_rail_pairs}"
    invalid_system_doc = json.loads(json.dumps(suzhou_doc, ensure_ascii=False))
    invalid_system_doc["systems"].remove("智轨系统")
    invalid_system_check = call(
        "api_validate_city", json.dumps(invalid_system_doc, ensure_ascii=False)
    )
    assert not invalid_system_check["valid"], "删除仍被线路引用的系统应无法通过校验"
    suzhou = call("api_load_city", "苏州")
    suzhou_line = call("api_line", "sz_m11")["line"]
    assert suzhou_line["system"] == "地铁系统"
    suzhou_hints = call("api_transfer_hints", "狮子山", "sz_m1")["hints"]
    tram_hint = next(hint for hint in suzhou_hints if hint["id"] == "sz_tram_t1")
    assert tram_hint["transfer"] and tram_hint["boardStation"] == "狮子山"
    metro_direction = call("api_pick_direction", "sz_m1", "狮子山", "塔园路")["direction"]
    tram_direction = call("api_pick_direction", "sz_tram_t1", "狮子山", "新区公园")["direction"]
    suzhou_transfer = call("api_evaluate", json.dumps({
        "city": "苏州",
        "steps": [
            {"line_id": "sz_m1", "direction_label": metro_direction,
             "from_station": "狮子山", "to_station": "塔园路"},
            {"line_id": "sz_tram_t1", "direction_label": tram_direction,
             "from_station": "狮子山", "to_station": "新区公园"},
        ],
    }, ensure_ascii=False))
    assert suzhou_transfer["totals"]["transferCount"] == 0
    assert suzhou_transfer["totals"]["systemTransferCount"] == 1
    print("[√] 苏州狮子山：地铁与有轨电车按指定同名站转乘")
    assert suzhou_line["stations"][0] == "唯亭" and suzhou_line["stations"][-1] == "花桥"
    assert "金厍桥" not in suzhou_line["stations"]
    assert len(suzhou_line["travelMinutes"]) == len(suzhou_line["stations"]) - 1
    assert suzhou_line["directions"] == ["花桥方向", "唯亭方向"]
    through_ids = {"sz_through_m3_m11", "sz_through_m4_m7"}
    assert through_ids.issubset(set(suzhou["city"]["throughServiceIds"]))
    for line_id, origin, target, junction in [
        ("sz_through_m3_m11", "花桥", "金厍桥", "唯亭"),
        ("sz_through_m4_m7", "龙道浜", "木里", "红庄"),
    ]:
        through_line = call("api_line", line_id)["line"]
        assert through_line["system"] == "地铁系统"
        assert through_line["stations"][0] == origin and through_line["stations"][-1] == target
        assert through_line["stations"].count(junction) == 1
        assert len(through_line["travelMinutes"]) == len(through_line["stations"]) - 1
        direction = call("api_pick_direction", line_id, origin, target)["direction"]
        result = call("api_evaluate", json.dumps({
            "city": "苏州",
            "steps": [{
                "line_id": line_id,
                "direction_label": direction,
                "from_station": origin,
                "to_station": target,
                "manual": False,
            }],
        }, ensure_ascii=False))
        assert result["failedStep"] is None, f"{through_line['name']}应可计算：{result.get('error')}"
        assert result["segments"][0]["stops"] == through_line["stations"]
        assert result["segments"][0]["system"] == "地铁系统"
    smart_suzhou_route = call("api_plan_routes", json.dumps({
        "mode": "station", "origin": "花桥", "target": "金厍桥", "limit": 5,
    }, ensure_ascii=False))["plans"]
    assert all(
        leg["lineId"] not in through_ids
        for plan in smart_suzhou_route for leg in plan["legs"]
    ), "苏州智能规划不应使用低频跨线交路"
    print("[√] 苏州3/11号线与4/7号线贯通车可配置和计算，智能规划不纳入")

    shenzhen_doc = call("api_city_json", "深圳")["city"]
    shenzhen_check = call("api_validate_city", json.dumps(shenzhen_doc, ensure_ascii=False))
    assert shenzhen_check["valid"], f"深圳线路数据应通过校验：{shenzhen_check['errors']}"
    shenzhen = call("api_load_city", "深圳")
    assert "szn_m8" not in {line["id"] for line in shenzhen["lines"]}
    shenzhen_line = next(line for line in shenzhen["lines"] if line["id"] == "szn_m2")
    assert shenzhen_line["name"] == "深圳地铁2/8号线"
    assert shenzhen_line["shortName"] == "2/8号线"
    print("[√] 苏州11号线缩至唯亭—花桥，深圳8号线并入2/8号线")


def check_wuhu() -> None:
    """芜湖：两条单轨线路、站内换乘与国家铁路转乘。"""
    doc = call("api_city_json", "芜湖")["city"]
    check = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert check["valid"], f"芜湖线路数据应通过校验：{check['errors']}"
    city = call("api_load_city", "芜湖")
    assert city["city"]["lineCount"] == 2, "芜湖应有两条单轨线路"
    lines = {line["id"]: line for line in city["lines"]}
    assert lines["wuhu_m1"]["type"] == "monorail" and lines["wuhu_m2"]["type"] == "monorail"
    assert lines["wuhu_m1"]["stationCount"] == 25 and lines["wuhu_m2"]["stationCount"] == 11
    assert lines["wuhu_m1"]["headwayText"] == "高峰5分钟一班 / 平峰10分钟一班"
    direction = call("api_pick_direction", "wuhu_m1", "保顺路", "白马山")["direction"]
    result = call("api_evaluate", json.dumps({
        "city": "芜湖",
        "steps": [{
            "line_id": "wuhu_m1", "direction_label": direction,
            "from_station": "保顺路", "to_station": "白马山", "manual": False,
        }],
    }, ensure_ascii=False))
    assert result["failedStep"] is None, f"芜湖1号线应可计算：{result.get('error')}"
    assert result["segments"][0]["stopCount"] == 24
    for station, rail_station in (("芜湖南站", "芜湖南"), ("芜湖火车站", "芜湖")):
        hints = call("api_transfer_hints", station, "")
        systems = {item["system"]: item for item in hints["stationSystems"]}
        assert systems["国家铁路系统"]["station"] == rail_station, \
            f"{station} 应提示转乘国家铁路 {rail_station}"
    print("[√] 芜湖：2 条单轨线路、35 站，芜湖南站 / 芜湖火车站可转乘国家铁路")


def check_nantong() -> None:
    """南通：1／2 号线同站换乘，三处轨道车站可转乘国家铁路。"""
    doc = call("api_city_json", "南通")["city"]
    check = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert check["valid"], f"南通线路数据应通过校验：{check['errors']}"
    assert doc["systems"] == ["南通轨道交通系统"], "南通只应有一个轨道交通系统"
    city = call("api_load_city", "南通")
    assert city["city"]["lineCount"] == 2, "南通应有两条轨道交通线路"
    assert [line["id"] for line in city["lines"]] == ["nt_m1", "nt_m2"]
    lines = {line["id"]: line for line in city["lines"]}
    for line_id, color, count, directions in (
        ("nt_m1", "#F92137", 28, ["振兴路方向", "平潮方向"]),
        ("nt_m2", "#018BD7", 17, ["先锋方向", "幸福方向"]),
    ):
        line = lines[line_id]
        assert line["type"] == "metro" and line["system"] == "南通轨道交通系统"
        assert line["color"] == color and line["stationCount"] == count
        assert line["headwayText"] == "高峰3分钟一班 / 平峰6分钟一班"
        assert line["directions"] == directions
    assert call("api_pick_direction", "nt_m1", "平潮", "振兴路")["direction"] == "振兴路方向"
    assert call("api_pick_direction", "nt_m2", "先锋", "幸福")["direction"] == "幸福方向"
    m1 = call("api_evaluate", json.dumps({
        "city": "南通",
        "steps": [{
            "line_id": "nt_m1", "direction_label": "振兴路方向",
            "from_station": "平潮", "to_station": "振兴路", "manual": False,
        }],
    }, ensure_ascii=False))
    assert m1["failedStep"] is None, f"1 号线应可计算：{m1.get('error')}"
    assert m1["segments"][0]["stopCount"] == 27
    m2 = call("api_evaluate", json.dumps({
        "city": "南通",
        "steps": [{
            "line_id": "nt_m2", "direction_label": "幸福方向",
            "from_station": "先锋", "to_station": "南通火车站", "manual": False,
        }],
    }, ensure_ascii=False))
    assert m2["failedStep"] is None, f"2 号线应可计算：{m2.get('error')}"
    assert m2["segments"][0]["stopCount"] == 15
    # 和平桥 / 文峰：同系统同名站，按同站换乘（不出闸）处理
    for station in ("和平桥", "文峰"):
        hints = {hint["id"]: hint for hint in call("api_transfer_hints", station, "nt_m1")["hints"]}
        assert {"nt_m1", "nt_m2"} <= set(hints), f"{station} 应可换乘 1／2 号线"
        assert hints["nt_m2"]["transfer"] is False, f"{station} 换乘 2 号线不应出闸"
    for station, rail_station in (("南通西站", "南通西"), ("南通火车站", "南通"), ("南通东站", "南通东")):
        systems = {
            item["system"]: item for item in call("api_transfer_hints", station, "")["stationSystems"]
        }
        assert systems["国家铁路系统"]["station"] == rail_station, \
            f"{station} 应提示转乘国家铁路 {rail_station}"
    print("[√] 南通：2 条轨道交通线路、43 站，和平桥 / 文峰同站换乘，3 站可转乘国家铁路")


def check_luoyang() -> None:
    """洛阳：1／2 号线在解放路同站换乘，洛阳火车站 / 龙门高铁站可转乘国家铁路。"""
    doc = call("api_city_json", "洛阳")["city"]
    check = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert check["valid"], f"洛阳线路数据应通过校验：{check['errors']}"
    assert doc["systems"] == ["洛阳地铁系统"], "洛阳只应有一个地铁系统"
    city = call("api_load_city", "洛阳")
    assert city["city"]["lineCount"] == 2, "洛阳应有两条地铁线路"
    assert [line["id"] for line in city["lines"]] == ["ly_m1", "ly_m2"]
    lines = {line["id"]: line for line in city["lines"]}
    for line_id, color, count, directions in (
        ("ly_m1", "#E45CA7", 19, ["杨湾方向", "红山方向"]),
        ("ly_m2", "#77A92C", 15, ["八里堂方向", "二乔路方向"]),
    ):
        line = lines[line_id]
        assert line["type"] == "metro" and line["system"] == "洛阳地铁系统"
        assert line["color"] == color and line["stationCount"] == count
        assert line["headwayText"] == "高峰4分钟一班 / 平峰8分钟一班"
        assert line["directions"] == directions
    assert call("api_pick_direction", "ly_m1", "红山", "杨湾")["direction"] == "杨湾方向"
    assert call("api_pick_direction", "ly_m2", "八里堂", "二乔路")["direction"] == "二乔路方向"
    for line_id, label, start, end, stop_count in (
        ("ly_m1", "杨湾方向", "红山", "杨湾", 18),
        ("ly_m2", "八里堂方向", "二乔路", "八里堂", 14),
    ):
        result = call("api_evaluate", json.dumps({
            "city": "洛阳",
            "steps": [{
                "line_id": line_id, "direction_label": label,
                "from_station": start, "to_station": end, "manual": False,
            }],
        }, ensure_ascii=False))
        assert result["failedStep"] is None, f"{line_id} 应可计算：{result.get('error')}"
        assert result["segments"][0]["stopCount"] == stop_count
    # 解放路：同系统同名站，按同站换乘（不出闸）处理
    hints = {hint["id"]: hint for hint in call("api_transfer_hints", "解放路", "ly_m1")["hints"]}
    assert {"ly_m1", "ly_m2"} <= set(hints), "解放路应可换乘 1／2 号线"
    assert hints["ly_m2"]["transfer"] is False, "解放路换乘 2 号线不应出闸"
    for station, rail_station in (("洛阳火车站", "洛阳"), ("龙门高铁站", "洛阳龙门")):
        systems = {
            item["system"]: item for item in call("api_transfer_hints", station, "")["stationSystems"]
        }
        assert systems["国家铁路系统"]["station"] == rail_station, \
            f"{station} 应提示转乘国家铁路 {rail_station}"
    print("[√] 洛阳：2 条地铁线路、33 站，解放路同站换乘，2 站可转乘国家铁路")


def check_changzhou() -> None:
    """常州：1／2 号线在文化宫同站换乘，三处轨道车站可转乘国家铁路；
    B1／B10／B11／B12／B13／B15／B18／B22／B23 快速公交可转乘地铁与国铁，
    B2／B10／B11／B12／B13／B15／B18／B22／B23 快速公交上下行分离。"""
    doc = call("api_city_json", "常州")["city"]
    check = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert check["valid"], f"常州线路数据应通过校验：{check['errors']}"
    assert doc["systems"] == ["常州地铁系统", "常州快速公交系统"], "常州应按轨道—公交排列系统"
    city = call("api_load_city", "常州")
    assert city["city"]["lineCount"] == 12, "常州应有两条地铁线路与十条快速公交线路"
    assert [line["id"] for line in city["lines"]] == [
        "cz_m1", "cz_m2", "cz_bus_b1", "cz_bus_b2", "cz_bus_b10", "cz_bus_b11",
        "cz_bus_b12", "cz_bus_b13", "cz_bus_b15", "cz_bus_b18", "cz_bus_b22", "cz_bus_b23",
    ]
    lines = {line["id"]: line for line in city["lines"]}
    for line_id, color, count, directions in (
        ("cz_m1", "#F34948", 29, ["南夏墅方向", "森林公园方向"]),
        ("cz_m2", "#06A3CD", 15, ["五一路方向", "青枫公园方向"]),
        ("cz_bus_b1", "#54C0FF", 29, ["武进公交中心方向", "常州北站方向"]),
        ("cz_bus_b2", "#54C0FF", 41, ["西林公园方向", "天宁教育小镇方向"]),
        ("cz_bus_b10", "#54C0FF", 31, ["常州北站方向", "常州客运中心方向"]),
        ("cz_bus_b11", "#54C0FF", 45, ["武进方向", "火车站方向"]),
        ("cz_bus_b12", "#54C0FF", 39, ["香树湾方向", "六院方向"]),
        ("cz_bus_b13", "#54C0FF", 27, ["锦海星城方向", "火车站方向"]),
        ("cz_bus_b15", "#54C0FF", 40, ["嘉泽方向", "花园街方向"]),
        ("cz_bus_b18", "#54C0FF", 41, ["白荡河方向", "公交二公司方向"]),
        ("cz_bus_b22", "#54C0FF", 21, ["西林公园方向", "常州客运中心方向"]),
        ("cz_bus_b23", "#54C0FF", 41, ["钟楼方向", "虹景金桂园方向"]),
    ):
        line = lines[line_id]
        expected_system = "常州快速公交系统" if line_id.startswith("cz_bus") else "常州地铁系统"
        assert line["system"] == expected_system
        assert line["color"] == color and line["stationCount"] == count
        assert line["directions"] == directions
        if line_id == "cz_bus_b1":
            assert line["type"] == "bus" and line["headwayText"] == "高峰5分钟一班 / 平峰10分钟一班"
            assert line["firstTrain"] == "05:10" and line["lastTrain"] == "22:30"
        elif line_id == "cz_bus_b2":
            assert line["type"] == "bus"
            assert line["firstTrain"] == "05:40" and line["lastTrain"] == "21:30"
        elif line_id == "cz_bus_b10":
            assert line["type"] == "bus"
            assert line["firstTrain"] == "06:00" and line["lastTrain"] == "20:20"
        elif line_id == "cz_bus_b11":
            assert line["type"] == "bus"
            assert line["firstTrain"] == "05:20" and line["lastTrain"] == "21:00"
        elif line_id == "cz_bus_b12":
            assert line["type"] == "bus"
            assert line["firstTrain"] == "04:50" and line["lastTrain"] == "22:25"
        elif line_id == "cz_bus_b13":
            assert line["type"] == "bus"
            assert line["firstTrain"] == "05:30" and line["lastTrain"] == "22:05"
        elif line_id == "cz_bus_b15":
            assert line["type"] == "bus"
            assert line["firstTrain"] == "06:00" and line["lastTrain"] == "21:30"
        elif line_id == "cz_bus_b18":
            assert line["type"] == "bus"
            assert line["firstTrain"] == "06:00" and line["lastTrain"] == "21:00"
        elif line_id == "cz_bus_b22":
            assert line["type"] == "bus"
            assert line["firstTrain"] == "05:40" and line["lastTrain"] == "21:50"
        elif line_id == "cz_bus_b23":
            assert line["type"] == "bus"
            assert line["firstTrain"] == "05:00" and line["lastTrain"] == "23:20"
        else:
            assert line["type"] == "metro" and line["headwayText"] == "高峰4分钟一班 / 平峰8分钟一班"
            assert line["firstTrain"] == "06:00" and line["lastTrain"] == "22:00"
    assert call("api_pick_direction", "cz_m1", "南夏墅", "森林公园")["direction"] == "森林公园方向"
    assert call("api_pick_direction", "cz_m2", "五一路", "青枫公园")["direction"] == "青枫公园方向"
    assert call("api_pick_direction", "cz_bus_b1", "武进公交中心", "常州北站")["direction"] == "常州北站方向"
    assert call("api_pick_direction", "cz_bus_b2", "天宁教育小镇", "西林公园公交枢纽")["direction"] \
        == "西林公园方向"
    assert call("api_pick_direction", "cz_bus_b10", "常州客运中心", "常州北站")["direction"] \
        == "常州北站方向"
    assert call("api_pick_direction", "cz_bus_b11", "火车站东公交枢纽", "沿江高铁武进站")["direction"] \
        == "武进方向"
    assert call("api_pick_direction", "cz_bus_b12", "市儿童医院（六院）西", "香树湾")["direction"] \
        == "香树湾方向"
    assert call("api_pick_direction", "cz_bus_b13", "火车站公交中心站", "锦海星城")["direction"] \
        == "锦海星城方向"
    assert call("api_pick_direction", "cz_bus_b15", "花园街聚湖路", "嘉泽公交中心站")["direction"] \
        == "嘉泽方向"
    assert call("api_pick_direction", "cz_bus_b18", "公交二公司", "白荡河公交中心站")["direction"] \
        == "白荡河方向"
    assert call("api_pick_direction", "cz_bus_b22", "常州客运中心", "西林公园公交枢纽")["direction"] \
        == "西林公园方向"
    assert call("api_pick_direction", "cz_bus_b23", "虹景金桂园", "钟楼公交中心站")["direction"] \
        == "钟楼方向"
    for line_id, label, start, end, stop_count in (
        ("cz_m1", "南夏墅方向", "森林公园", "南夏墅", 28),
        ("cz_m2", "五一路方向", "青枫公园", "五一路", 14),
        ("cz_bus_b1", "武进公交中心方向", "常州北站", "武进公交中心", 28),
        ("cz_bus_b2", "西林公园方向", "天宁教育小镇", "西林公园公交枢纽", 32),
        ("cz_bus_b2", "天宁教育小镇方向", "西林公园公交枢纽", "天宁教育小镇", 37),
        ("cz_bus_b10", "常州北站方向", "常州客运中心", "常州北站", 28),
        ("cz_bus_b10", "常州客运中心方向", "常州北站", "常州客运中心", 29),
        ("cz_bus_b11", "武进方向", "火车站东公交枢纽", "沿江高铁武进站", 37),
        ("cz_bus_b11", "火车站方向", "沿江高铁武进站", "火车站东公交枢纽", 36),
        ("cz_bus_b12", "香树湾方向", "市儿童医院（六院）西", "香树湾", 31),
        ("cz_bus_b12", "六院方向", "香树湾", "市儿童医院（六院）西", 33),
        ("cz_bus_b13", "锦海星城方向", "火车站公交中心站", "锦海星城", 24),
        ("cz_bus_b13", "火车站方向", "锦海星城", "火车站公交中心站", 25),
        ("cz_bus_b15", "嘉泽方向", "花园街聚湖路", "嘉泽公交中心站", 33),
        ("cz_bus_b15", "花园街方向", "嘉泽公交中心站", "花园街聚湖路", 34),
        ("cz_bus_b18", "白荡河方向", "公交二公司", "白荡河公交中心站", 34),
        ("cz_bus_b18", "公交二公司方向", "白荡河公交中心站", "公交二公司", 32),
        ("cz_bus_b22", "西林公园方向", "常州客运中心", "西林公园公交枢纽", 19),
        ("cz_bus_b22", "常州客运中心方向", "西林公园公交枢纽", "常州客运中心", 18),
        ("cz_bus_b23", "钟楼方向", "虹景金桂园", "钟楼公交中心站", 35),
        ("cz_bus_b23", "虹景金桂园方向", "钟楼公交中心站", "虹景金桂园", 28),
    ):
        result = call("api_evaluate", json.dumps({
            "city": "常州",
            "steps": [{
                "line_id": line_id, "direction_label": label,
                "from_station": start, "to_station": end, "manual": False,
            }],
        }, ensure_ascii=False))
        assert result["failedStep"] is None, f"{line_id} 应可计算：{result.get('error')}"
        assert result["segments"][0]["stopCount"] == stop_count
    # B2 路上下行分离：两个方向各有自己的停靠站表，只在单向停靠的车站不能反向上下车
    detail = call("api_line", "cz_bus_b2")["line"]
    assert detail["directionSplit"] is True, "B2 路应识别为上下行停靠站不一致"
    split = {row["label"]: row for row in detail["directionStops"]}
    assert len(split["西林公园方向"]["stops"]) == 33
    assert len(split["天宁教育小镇方向"]["stops"]) == 38
    assert set(split["西林公园方向"]["skipped"]) == {
        "弘诚路青柳路", "弘诚路弘汇路", "弘汇路弘德路", "青洋路竹林路",
        "紫荆公园", "天宁行政服务中心", "康瑞世纪医院", "新世纪商城（光大国旅）",
    }
    assert set(split["天宁教育小镇方向"]["skipped"]) == {
        "新世纪商城", "飞龙路竹林路", "竹林路青洋路",
    }
    blocked = call("api_evaluate", json.dumps({
        "city": "常州",
        "steps": [{
            "line_id": "cz_bus_b2", "direction_label": "天宁教育小镇方向",
            "from_station": "竹林路青洋路", "to_station": "青龙苑", "manual": False,
        }],
    }, ensure_ascii=False))
    assert blocked["failedStep"] == 0 and "不停靠" in (blocked.get("error") or ""), \
        "单向停靠站不应能反向上下车"
    b10 = call("api_line", "cz_bus_b10")["line"]
    assert b10["directionSplit"] is True, "B10 路应识别为上下行停靠站不一致"
    b10_split = {row["label"]: row for row in b10["directionStops"]}
    assert len(b10_split["常州北站方向"]["stops"]) == 29
    assert len(b10_split["常州客运中心方向"]["stops"]) == 30
    assert set(b10_split["常州北站方向"]["skipped"]) == {"武进医院", "永宁花园"}
    assert set(b10_split["常州客运中心方向"]["skipped"]) == {"武进医院北"}
    b10_blocked = call("api_evaluate", json.dumps({
        "city": "常州",
        "steps": [{
            "line_id": "cz_bus_b10", "direction_label": "常州北站方向",
            "from_station": "常州客运中心", "to_station": "武进医院", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b10_blocked["failedStep"] == 0 and "不停靠" in (b10_blocked.get("error") or ""), \
        "B10 路的单向停靠站不应能反向上下车"
    b11 = call("api_line", "cz_bus_b11")["line"]
    assert b11["directionSplit"] is True, "B11 路应识别为上下行停靠站不一致"
    b11_split = {row["label"]: row for row in b11["directionStops"]}
    assert len(b11_split["武进方向"]["stops"]) == 38
    assert len(b11_split["火车站方向"]["stops"]) == 37
    assert set(b11_split["武进方向"]["skipped"]) == {
        "和平路延陵路", "广化桥", "兰园", "定安路花园街",
        "路劲·又一城", "府东路花园街", "花园街滆湖路",
    }
    assert set(b11_split["火车站方向"]["skipped"]) == {
        "和平路文化路", "文化宫", "劳动路广化街", "湖塘湾里校区",
        "长虹路花园街", "府东路环府路", "花园街府东路", "滆湖路花园街",
    }
    b11_blocked = call("api_evaluate", json.dumps({
        "city": "常州",
        "steps": [{
            "line_id": "cz_bus_b11", "direction_label": "武进方向",
            "from_station": "火车站东公交枢纽", "to_station": "和平路延陵路", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b11_blocked["failedStep"] == 0 and "不停靠" in (b11_blocked.get("error") or ""), \
        "B11 路单向停靠站不应能反向上下车"
    b12 = call("api_line", "cz_bus_b12")["line"]
    assert b12["directionSplit"] is True, "B12 路应识别为上下行停靠站不一致"
    b12_split = {row["label"]: row for row in b12["directionStops"]}
    assert len(b12_split["香树湾方向"]["stops"]) == 32
    assert len(b12_split["六院方向"]["stops"]) == 34
    assert set(b12_split["香树湾方向"]["skipped"]) == {
        "中吴大道青洋路", "市儿童医院（六院）", "新世纪商城（光大国旅）",
        "瞿秋白纪念馆", "交通银行（通江路飞龙路）", "惠国路龙城大道", "奥体中心北",
    }
    assert set(b12_split["六院方向"]["skipped"]) == {
        "新世纪商城", "怀德路延陵路", "金百国际", "晋陵路龙锦路", "汉江路晋陵路",
    }
    b12_blocked = call("api_evaluate", json.dumps({
        "city": "常州",
        "steps": [{
            "line_id": "cz_bus_b12", "direction_label": "香树湾方向",
            "from_station": "市儿童医院（六院）西", "to_station": "中吴大道青洋路", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b12_blocked["failedStep"] == 0 and "不停靠" in (b12_blocked.get("error") or ""), \
        "B12 路单向停靠站不应能反向上下车"
    b13 = call("api_line", "cz_bus_b13")["line"]
    assert b13["directionSplit"] is True, "B13 路应识别为上下行停靠站不一致"
    b13_split = {row["label"]: row for row in b13["directionStops"]}
    assert len(b13_split["锦海星城方向"]["stops"]) == 25
    assert len(b13_split["火车站方向"]["stops"]) == 26
    assert set(b13_split["锦海星城方向"]["skipped"]) == {"火车站", "长江路嫩江路"}
    assert set(b13_split["火车站方向"]["skipped"]) == {"嫩江路长江路"}
    b13_blocked = call("api_evaluate", json.dumps({
        "city": "常州",
        "steps": [{
            "line_id": "cz_bus_b13", "direction_label": "锦海星城方向",
            "from_station": "火车站公交中心站", "to_station": "火车站", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b13_blocked["failedStep"] == 0 and "不停靠" in (b13_blocked.get("error") or ""), \
        "B13 路单向停靠站不应能反向上下车"
    b15 = call("api_line", "cz_bus_b15")["line"]
    assert b15["directionSplit"] is True, "B15 路应识别为上下行停靠站不一致"
    b15_split = {row["label"]: row for row in b15["directionStops"]}
    assert len(b15_split["嘉泽方向"]["stops"]) == 34
    assert len(b15_split["花园街方向"]["stops"]) == 35
    assert set(b15_split["嘉泽方向"]["skipped"]) == {
        "范家桥东", "聚湖路兰陵路", "兰陵路延政路",
        "延政大道新秀路", "南京医科大学常州校区", "丰泽路环湖路",
    }
    assert set(b15_split["花园街方向"]["skipped"]) == {
        "花园街大通路", "人民商场", "延政大道兰陵路", "省武高", "环湖路丰泽路",
    }
    b15_blocked = call("api_evaluate", json.dumps({
        "city": "常州",
        "steps": [{
            "line_id": "cz_bus_b15", "direction_label": "嘉泽方向",
            "from_station": "花园街聚湖路", "to_station": "范家桥东", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b15_blocked["failedStep"] == 0 and "不停靠" in (b15_blocked.get("error") or ""), \
        "B15 路单向停靠站不应能反向上下车"
    b18 = call("api_line", "cz_bus_b18")["line"]
    assert b18["directionSplit"] is True, "B18 路应识别为上下行停靠站不一致"
    b18_split = {row["label"]: row for row in b18["directionStops"]}
    assert len(b18_split["白荡河方向"]["stops"]) == 35
    assert len(b18_split["公交二公司方向"]["stops"]) == 33
    assert set(b18_split["白荡河方向"]["skipped"]) == {
        "海湖路凤栖路", "凤栖路武南路", "科教城南",
        "花园街广电路", "玉塘路人民路", "金鸡路长江路（聚湖家园西）",
    }
    assert set(b18_split["公交二公司方向"]["skipped"]) == {
        "凤栖路海湖路", "大学新村菜场", "机电学院", "花园街永胜路",
        "广电路花园街", "人民路玉塘路", "聚湖家园西", "长江路紫荆路",
    }
    b18_blocked = call("api_evaluate", json.dumps({
        "city": "常州",
        "steps": [{
            "line_id": "cz_bus_b18", "direction_label": "白荡河方向",
            "from_station": "公交二公司", "to_station": "海湖路凤栖路", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b18_blocked["failedStep"] == 0 and "不停靠" in (b18_blocked.get("error") or ""), \
        "B18 路单向停靠站不应能反向上下车"
    b22 = call("api_line", "cz_bus_b22")["line"]
    assert b22["directionSplit"] is True, "B22 路应识别为上下行停靠站不一致"
    b22_split = {row["label"]: row for row in b22["directionStops"]}
    assert len(b22_split["西林公园方向"]["stops"]) == 20
    assert len(b22_split["常州客运中心方向"]["stops"]) == 19
    assert set(b22_split["西林公园方向"]["skipped"]) == {"太平桥路博爱路"}
    assert set(b22_split["常州客运中心方向"]["skipped"]) == {"鹤园路局前街", "北大街"}
    b22_blocked = call("api_evaluate", json.dumps({
        "city": "常州",
        "steps": [{
            "line_id": "cz_bus_b22", "direction_label": "西林公园方向",
            "from_station": "常州客运中心", "to_station": "太平桥路博爱路", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b22_blocked["failedStep"] == 0 and "不停靠" in (b22_blocked.get("error") or ""), \
        "B22 路单向停靠站不应能反向上下车"
    b23 = call("api_line", "cz_bus_b23")["line"]
    assert b23["directionSplit"] is True, "B23 路应识别为上下行停靠站不一致"
    b23_split = {row["label"]: row for row in b23["directionStops"]}
    assert len(b23_split["钟楼方向"]["stops"]) == 36
    assert len(b23_split["虹景金桂园方向"]["stops"]) == 29
    assert set(b23_split["钟楼方向"]["skipped"]) == {
        "虹景路翠虹路", "凯旋城", "竹林路虹景路",
        "竹林路庙湾路", "康瑞世纪医院",
    }
    assert set(b23_split["虹景金桂园方向"]["skipped"]) == {
        "青龙路虹景路", "常青村委", "三角场", "红梅文化站", "红梅东村",
        "竹林路飞龙路", "北大街", "新世纪商城", "勤业四村", "莱茵花苑",
        "勤业路盛麟路", "星港路玫瑰路",
    }
    b23_blocked = call("api_evaluate", json.dumps({
        "city": "常州",
        "steps": [{
            "line_id": "cz_bus_b23", "direction_label": "钟楼方向",
            "from_station": "虹景金桂园", "to_station": "虹景路翠虹路", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b23_blocked["failedStep"] == 0 and "不停靠" in (b23_blocked.get("error") or ""), \
        "B23 路单向停靠站不应能反向上下车"
    # 文化宫：同系统同名站，按同站换乘（不出闸）处理
    hints = {hint["id"]: hint for hint in call("api_transfer_hints", "文化宫", "cz_m1")["hints"]}
    assert {"cz_m1", "cz_m2"} <= set(hints), "文化宫应可换乘 1／2 号线"
    assert hints["cz_m2"]["transfer"] is False, "文化宫换乘 2 号线不应出闸"
    # B1 路：常州北站同站转乘 1 号线与国铁，辽河路两站与机电学院转乘 1 号线
    for station, metro_station in (
        ("常州北站", "常州北站"), ("辽河路华山路", "北郊中学"),
        ("辽河路衡山路", "外国语学校"), ("机电学院", "科教城南"),
    ):
        hints = call("api_transfer_hints", station, "cz_bus_b1")
        assert any(
            hint["id"] == "cz_m1" and hint["transfer"] and hint["boardStation"] == metro_station
            for hint in hints["hints"]
        ), f"{station} 应可转乘 1 号线 {metro_station}"
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "常州北"
        for item in call("api_transfer_hints", "常州北站", "cz_bus_b1")["stationSystems"]
    ), "常州北站公交站应提示可转乘国家铁路常州北"
    # B2 路：沿线与 2 号线三角场 / 五角场 / 红梅公园 / 文化宫 / 南大街 / 怀德转乘
    for station, metro_station in (
        ("红梅新村", "三角场"), ("五角场新村", "五角场"), ("江苏银行（文笔塔）", "红梅公园"),
        ("文化宫", "文化宫"), ("新世纪商城（光大国旅）", "南大街"), ("新世纪商城", "南大街"),
        ("怀德桥西", "怀德"),
    ):
        hints = call("api_transfer_hints", station, "cz_bus_b2")
        assert any(
            hint["id"] == "cz_m2" and hint["transfer"] and hint["boardStation"] == metro_station
            for hint in hints["hints"]
        ), f"{station} 应可转乘 2 号线 {metro_station}"
    for station, metro_station in (
        ("常州客运中心", "常州火车站"), ("永宁路飞龙路（东）", "翠竹"),
        ("龙锦路晋陵路", "奥体中心"), ("地铁新桥站", "新桥"),
    ):
        hints = call("api_transfer_hints", station, "cz_bus_b10")
        assert any(
            hint["id"] == "cz_m1" and hint["transfer"] and hint["boardStation"] == metro_station
            for hint in hints["hints"]
        ), f"{station} 应可转乘 1 号线 {metro_station}"
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "常州"
        for item in call("api_transfer_hints", "常州客运中心", "cz_bus_b10")["stationSystems"]
    ), "常州客运中心应提示可转乘国家铁路常州"
    for station, metro_station in (
        ("新丰桥南", "博爱路"), ("湖塘湾里校区", "湖塘"),
        ("定安路花园街", "湖塘"), ("花园街广电路", "新天地公园"),
        ("长虹路花园街", "长虹路"), ("路劲·又一城", "长虹路"),
        ("花园街延政大道", "延政大道"), ("滆湖路花园街", "科教城北"),
        ("花园街滆湖路", "科教城北"),
    ):
        hints = call("api_transfer_hints", station, "cz_bus_b11")
        assert any(
            hint["id"] == "cz_m1" and hint["transfer"] and hint["boardStation"] == metro_station
            for hint in hints["hints"]
        ), f"{station} 应可转乘 1 号线 {metro_station}"
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "武进"
        for item in call("api_transfer_hints", "沿江高铁武进站", "cz_bus_b11")["stationSystems"]
    ), "沿江高铁武进站应提示可转乘国家铁路武进"
    for station, metro_station in (
        ("市政务服务中心西", "市民广场"),
        ("晋陵路龙锦路", "奥体中心"), ("奥体中心北", "奥体中心"),
        ("珠江花园", "河海"), ("汉江路晋陵路", "新区公园"),
    ):
        hints = call("api_transfer_hints", station, "cz_bus_b12")
        assert any(
            hint["id"] == "cz_m1" and hint["transfer"] and hint["boardStation"] == metro_station
            for hint in hints["hints"]
        ), f"{station} 应可转乘 1 号线 {metro_station}"
    b13_station_hints = call("api_transfer_hints", "火车站公交中心站", "cz_bus_b13")
    assert any(
        hint["id"] == "cz_m1" and hint["transfer"] and hint["boardStation"] == "常州火车站"
        for hint in b13_station_hints["hints"]
    ), "火车站公交中心站应可转乘地铁常州火车站"
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "常州"
        for item in b13_station_hints["stationSystems"]
    ), "火车站公交中心站应提示可转乘国家铁路常州"
    b13_phoenix_hints = call("api_transfer_hints", "凤凰名城", "cz_bus_b13")
    assert any(
        hint["id"] == "cz_m1" and hint["transfer"] and hint["boardStation"] == "北郊中学"
        for hint in b13_phoenix_hints["hints"]
    ), "凤凰名城应可转乘地铁北郊中学"
    b15_transfer_hints = call("api_transfer_hints", "花园街聚湖路", "cz_bus_b15")
    assert any(
        hint["id"] == "cz_m1" and hint["transfer"] and hint["boardStation"] == "聚湖路"
        for hint in b15_transfer_hints["hints"]
    ), "花园街聚湖路应可转乘地铁聚湖路"
    for station, metro_station in (
        ("大学新村菜场", "科教城南"), ("科教城南", "科教城南"),
        ("花园街延政大道", "延政大道"),
        ("路劲·又一城（花园街长虹路）", "长虹路"),
        ("新天地广场", "新天地公园"),
    ):
        hints = call("api_transfer_hints", station, "cz_bus_b18")
        assert any(
            hint["id"] == "cz_m1" and hint["transfer"] and hint["boardStation"] == metro_station
            for hint in hints["hints"]
        ), f"{station} 应可转乘 1 号线 {metro_station}"
    b18_transfer_hints = call("api_transfer_hints", "地铁沿江城际站", "cz_bus_b18")
    assert any(
        hint["id"] == "cz_m1" and hint["transfer"] and hint["boardStation"] == "武进沿江城际"
        for hint in b18_transfer_hints["hints"]
    ), "地铁沿江城际站应可转乘武进沿江城际"
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "武进"
        for item in b18_transfer_hints["stationSystems"]
    ), "地铁沿江城际站应提示可转乘国家铁路武进"
    b22_transfer_hints = call("api_transfer_hints", "常州客运中心", "cz_bus_b22")
    assert any(
        hint["id"] == "cz_m1" and hint["transfer"] and hint["boardStation"] == "常州火车站"
        for hint in b22_transfer_hints["hints"]
    ), "B22 路常州客运中心站应可转乘地铁常州火车站"
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "常州"
        for item in b22_transfer_hints["stationSystems"]
    ), "B22 路常州客运中心站应提示可转乘国家铁路常州"
    for station, metro_line, metro_station in (
        ("常青村委", "cz_m2", "三角场"), ("椿庭桥", "cz_m1", "博爱路"),
        ("新世纪商城", "cz_m2", "南大街"), ("怀德桥西", "cz_m2", "怀德"),
        ("勤业路长江路", "cz_m2", "勤业"), ("地铁五星站", "cz_m2", "五星"),
        ("地铁海棠路站", "cz_m2", "海棠路"), ("星港路茶花路", "cz_m2", "青枫公园"),
    ):
        hints = call("api_transfer_hints", station, "cz_bus_b23")
        assert any(
            hint["id"] == metro_line and hint["transfer"] and hint["boardStation"] == metro_station
            for hint in hints["hints"]
        ), f"{station} 应可转乘 {metro_line} 的 {metro_station}"
    for station, rail_station in (
        ("常州北站", "常州北"), ("常州火车站", "常州"), ("武进沿江城际", "武进"),
    ):
        systems = {
            item["system"]: item for item in call("api_transfer_hints", station, "")["stationSystems"]
        }
        assert systems["国家铁路系统"]["station"] == rail_station, \
            f"{station} 应提示转乘国家铁路 {rail_station}"
    print("[√] 常州：2 条地铁 + B1／B2／B10／B11／B12／B13／B15／B18／B22／B23 快速公交，"
          "B10／B11／B12／B13／B15／B18／B22／B23 路上下行分离，"
          "沿线换乘、国铁转乘均正常")


def check_tianjin() -> None:
    """天津：8 号线贯通原 6 号线二期，与 6 号线在渌水道 / 鞍山西道同站换乘。"""
    doc = call("api_city_json", "天津")["city"]
    check = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert check["valid"], f"天津线路数据应通过校验：{check['errors']}"
    assert not any("6号线二期" in line["name"] for line in doc["lines"]), "6 号线二期应已删除"
    city = call("api_load_city", "天津")
    lines = {line["id"]: line for line in city["lines"]}
    assert "tj_m6b" not in lines and "tj_m8" in lines, f"8 号线应替换 6 号线二期：{list(lines)}"
    metro8 = lines["tj_m8"]
    assert metro8["name"] == "天津地铁8号线" and metro8["type"] == "metro"
    assert metro8["color"] == "#5b2e88" and metro8["stationCount"] == 30
    assert metro8["directions"] == ["咸水沽西方向", "中北方向"]
    assert metro8["headwayText"] == "高峰10分钟一班 / 平峰15分钟一班"
    detail = call("api_line", "tj_m8")["line"]
    assert detail["stations"][0] == "中北" and detail["stations"][-1] == "咸水沽西"
    for station in ("渌水道", "双港", "天津大学北洋园校区", "海河教育园区", "南开大学津南校区", "和慧南路"):
        assert station in detail["stations"], f"8 号线应包含 {station}"
    assert "和慧西路" not in detail["stations"], "8 号线用的是和慧南路"
    assert all(station in detail["stations"] for station in
               ("南珠桥", "沂山路", "长泰河东", "梅江道东", "人民公园", "下瓦房", "成都道", "西康路")), \
        "8 号线应包含市区段车站"
    ride = call("api_evaluate", json.dumps({
        "city": "天津",
        "steps": [{
            "line_id": "tj_m8", "direction_label": "咸水沽西方向",
            "from_station": "中北", "to_station": "咸水沽西", "manual": False,
        }],
    }, ensure_ascii=False))
    assert ride["failedStep"] is None, f"8 号线全线应可计算：{ride.get('error')}"
    assert len(ride["segments"][0]["stops"]) == 30, "8 号线全程应经停 30 站"
    assert ride["segments"][0]["run"] == 87, f"29 段 × 3 分钟应为 87 分钟，实际 {ride['segments'][0]['run']}"
    for station, line_ids in (
        ("渌水道", {"tj_m6"}),
        ("鞍山西道", {"tj_m6"}),
        ("下瓦房", {"tj_m1", "tj_m5"}),
    ):
        hints = call("api_transfer_hints", station, "tj_m8")
        ids = {hint["id"] for hint in hints["hints"]}
        assert line_ids <= ids, f"{station} 应可换乘 {line_ids}，实际 {ids}"
    print("[√] 天津：8 号线贯通原 6 号线二期（30 站，与 6 号线在渌水道 / 鞍山西道换乘）")


def check_jinhua() -> None:
    """金华：金义东线分两段收录，在秦塘同站换乘，并转乘国家铁路；公交 B1 路可转乘轨道。"""
    doc = call("api_city_json", "金华")["city"]
    check = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert check["valid"], f"金华线路数据应通过校验：{check['errors']}"
    assert doc["systems"] == ["金华轨道交通系统", "快速公交系统"], "金华应按轨道—公交排列系统"
    city = call("api_load_city", "金华")
    lines = {line["id"]: line for line in city["lines"]}
    assert set(lines) == {"jh_jyd_jinyi", "jh_jyd_yidong", "jh_bus_b1", "jh_bus_b1b",
                          "jh_bus_b2", "jh_bus_b2b", "jh_bus_b3", "jh_bus_b4",
                          "jh_bus_b5"}, \
        f"金华应有金义段、义东段与 BRT B1～B5（含两条支线）：{list(lines)}"
    jinyi, yidong = lines["jh_jyd_jinyi"], lines["jh_jyd_yidong"]
    assert jinyi["name"] == "金华金义东线金义段" and yidong["name"] == "金华金义东线义东段"
    assert jinyi["type"] == "suburban" and yidong["type"] == "suburban"
    assert jinyi["color"] == "#D83355" and yidong["color"] == "#D83355"
    assert jinyi["stationCount"] == 16 and yidong["stationCount"] == 14
    assert jinyi["directions"] == ["秦塘方向", "金华站方向"]
    assert yidong["directions"] == ["明清宫方向", "义乌高铁站方向"]
    ride = call("api_evaluate", json.dumps({
        "city": "金华",
        "steps": [{
            "line_id": "jh_jyd_jinyi", "direction_label": "秦塘方向",
            "from_station": "金华站", "to_station": "秦塘", "manual": False,
        }],
    }, ensure_ascii=False))
    assert ride["failedStep"] is None, f"金义段全线应可计算：{ride.get('error')}"
    assert len(ride["segments"][0]["stops"]) == 16 and ride["segments"][0]["run"] == 45
    assert call("api_pick_direction", "jh_jyd_yidong", "义乌高铁站", "明清宫")["direction"] \
        == "明清宫方向"
    assert call("api_pick_direction", "jh_jyd_yidong", "明清宫", "秦塘")["direction"] \
        == "义乌高铁站方向"
    # 秦塘同时属于两段，同系统同名站自动同站换乘
    qintang = call("api_transfer_hints", "秦塘", "jh_jyd_jinyi")
    assert any(hint["id"] == "jh_jyd_yidong" and not hint["transfer"] for hint in qintang["hints"]), \
        "秦塘应可在金义段与义东段之间换乘"
    for station, board in (("金华站", "金华"), ("金华南站", "金华南"),
                           ("义乌高铁站", "义乌"), ("横店高铁站", "横店")):
        hints = call("api_transfer_hints", station, "")
        assert any(
            item["system"] == "国家铁路系统" and item["station"] == board
            for item in hints["stationSystems"]
        ), f"{station} 应提示可转乘国家铁路 {board}"
    # BRT B1 路与 B1 支线：同一主干，末端分岔
    bus1 = lines["jh_bus_b1"]
    assert bus1["type"] == "bus" and bus1["system"] == "快速公交系统"
    assert bus1["color"] == "#54C0FF", "快速公交应使用浅蓝色"
    assert bus1["stationCount"] == 14
    assert bus1["directions"] == ["浙师大公交站方向", "市体育中心方向"]
    bus1b = lines["jh_bus_b1b"]
    assert bus1b["type"] == "bus" and bus1b["system"] == "快速公交系统"
    assert bus1b["color"] == "#54C0FF"
    assert bus1b["name"] == "金华公交B1路支线" and bus1b["stationCount"] == 16
    assert bus1b["directions"] == ["金华山游客中心方向", "市体育中心方向"]
    assert call("api_pick_direction", "jh_bus_b1", "市体育中心", "浙师大公交站")["direction"] \
        == "浙师大公交站方向"
    assert call("api_pick_direction", "jh_bus_b1", "浙师大公交站", "汽车南站")["direction"] \
        == "市体育中心方向"
    assert call("api_pick_direction", "jh_bus_b1b", "市体育中心", "金华山游客中心")["direction"] \
        == "金华山游客中心方向"
    bus_ride = call("api_evaluate", json.dumps({
        "city": "金华",
        "steps": [{
            "line_id": "jh_bus_b1", "direction_label": "浙师大公交站方向",
            "from_station": "八一南街李渔路口", "to_station": "人民广场", "manual": False,
        }],
    }, ensure_ascii=False))
    assert bus_ride["failedStep"] is None, f"B1 路应可计算：{bus_ride.get('error')}"
    assert bus_ride["segments"][0]["stops"] == [
        "八一南街李渔路口", "八一南街宾虹路口", "八一南街双溪西路", "人民广场",
    ]
    branch_ride = call("api_evaluate", json.dumps({
        "city": "金华",
        "steps": [{
            "line_id": "jh_bus_b1b", "direction_label": "金华山游客中心方向",
            "from_station": "北苑小区", "to_station": "金华山游客中心", "manual": False,
        }],
    }, ensure_ascii=False))
    assert branch_ride["failedStep"] is None, f"B1 支线应可计算：{branch_ride.get('error')}"
    assert branch_ride["segments"][0]["stops"] == [
        "北苑小区", "迎宾大道玉泉路口", "沪昆高速路口", "快速公交公司", "尖峰山", "金华山游客中心",
    ]
    bus_hint = call("api_transfer_hints", "八一南街李渔路口", "jh_bus_b1")
    assert any(
        item["id"] == "jh_jyd_jinyi" and item["transfer"] and item["boardStation"] == "八一南街"
        for item in bus_hint["hints"]
    ), "八一南街李渔路口应可转乘金义段八一南街"
    # BRT B2 路：婺城公交站—火车南站，沿线 4 处可转乘轨道 / 国铁
    bus2 = lines["jh_bus_b2"]
    assert bus2["type"] == "bus" and bus2["system"] == "快速公交系统"
    assert bus2["color"] == "#54C0FF" and bus2["stationCount"] == 21
    assert bus2["directions"] == ["火车南站方向", "婺城公交站方向"]
    assert call("api_pick_direction", "jh_bus_b2", "婺城公交站", "火车南站")["direction"] \
        == "火车南站方向"
    assert call("api_pick_direction", "jh_bus_b2", "火车南站", "市政府")["direction"] \
        == "婺城公交站方向"
    bus2_ride = call("api_evaluate", json.dumps({
        "city": "金华",
        "steps": [{
            "line_id": "jh_bus_b2", "direction_label": "火车南站方向",
            "from_station": "李渔路八一南街口", "to_station": "金东区政府", "manual": False,
        }],
    }, ensure_ascii=False))
    assert bus2_ride["failedStep"] is None, f"B2 路应可计算：{bus2_ride.get('error')}"
    assert bus2_ride["segments"][0]["stops"] == [
        "李渔路八一南街口", "李渔路东阳街口", "李渔东路东市街口", "李渔东路望府街口", "金东区政府",
    ]
    for station, line_id, board in (
        ("李渔路八一南街口", "jh_jyd_jinyi", "八一南街"),
        ("李渔东路东市街口", "jh_jyd_jinyi", "万达广场"),
        ("李渔东路康济街口", "jh_jyd_jinyi", "大堰河街"),
        ("火车南站", "jh_jyd_jinyi", "金华南站"),
    ):
        hints = call("api_transfer_hints", station, "jh_bus_b2")
        assert any(
            hint["id"] == line_id and hint["transfer"] and hint["boardStation"] == board
            for hint in hints["hints"]
        ), f"{station} 应可转乘 {line_id} 的 {board}"
    south_hint = call("api_transfer_hints", "火车南站", "jh_bus_b2")
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "金华南"
        for item in south_hint["stationSystems"]
    ), "火车南站应提示可转乘国家铁路金华南"
    # B2 支线：缤虹星城—火车南站，与 B2 共用主干
    bus2b = lines["jh_bus_b2b"]
    assert bus2b["name"] == "金华公交B2路支线" and bus2b["system"] == "快速公交系统"
    assert bus2b["color"] == "#54C0FF" and bus2b["stationCount"] == 23
    assert bus2b["directions"] == ["火车南站方向", "缤虹星城方向"]
    assert call("api_pick_direction", "jh_bus_b2b", "缤虹星城", "火车南站")["direction"] \
        == "火车南站方向"
    assert call("api_pick_direction", "jh_bus_b2b", "火车南站", "婺城公交站")["direction"] \
        == "缤虹星城方向"
    branch2_ride = call("api_evaluate", json.dumps({
        "city": "金华",
        "steps": [{
            "line_id": "jh_bus_b2b", "direction_label": "火车南站方向",
            "from_station": "缤虹星城", "to_station": "市政府", "manual": False,
        }],
    }, ensure_ascii=False))
    assert branch2_ride["failedStep"] is None, f"B2 支线应可计算：{branch2_ride.get('error')}"
    assert branch2_ride["segments"][0]["stops"][:3] == ["缤虹星城", "万里扬", "婺城公交站"]
    assert branch2_ride["segments"][0]["stops"][-1] == "市政府"
    # 支线上的「李渔东路康济路口」与 B2 的「李渔东路康济街口」都可在同一转乘组转乘 3 号线
    for station in ("李渔东路康济街口", "李渔东路康济路口"):
        hints = call("api_transfer_hints", station, "jh_bus_b2")
        assert any(
            hint["id"] == "jh_jyd_jinyi" and hint["transfer"] and hint["boardStation"] == "大堰河街"
            for hint in hints["hints"]
        ), f"{station} 应可转乘金义段大堰河街"
    # B3 路：傅村—金华火车站北广场，可转乘综保区与金华站（含国铁金华）
    bus3 = lines["jh_bus_b3"]
    assert bus3["type"] == "bus" and bus3["system"] == "快速公交系统"
    assert bus3["color"] == "#54C0FF" and bus3["stationCount"] == 10
    assert bus3["directions"] == ["金华火车站北广场方向", "傅村方向"]
    assert call("api_pick_direction", "jh_bus_b3", "傅村", "金华火车站北广场")["direction"] \
        == "金华火车站北广场方向"
    assert call("api_pick_direction", "jh_bus_b3", "金华火车站北广场", "塘雅")["direction"] \
        == "傅村方向"
    bus3_ride = call("api_evaluate", json.dumps({
        "city": "金华",
        "steps": [{
            "line_id": "jh_bus_b3", "direction_label": "金华火车站北广场方向",
            "from_station": "傅村", "to_station": "金华火车站", "manual": False,
        }],
    }, ensure_ascii=False))
    assert bus3_ride["failedStep"] is None, f"B3 路应可计算：{bus3_ride.get('error')}"
    assert bus3_ride["segments"][0]["stops"] == [
        "傅村", "金义都市新区", "菜鸟新城", "综合保税区", "传化公路港",
        "塘雅", "公交东站", "河上桥", "金华火车站",
    ]
    baoshui = call("api_transfer_hints", "综合保税区", "jh_bus_b3")
    assert any(
        hint["id"] == "jh_jyd_jinyi" and hint["transfer"] and hint["boardStation"] == "综保区"
        for hint in baoshui["hints"]
    ), "综合保税区应可转乘金义段综保区"
    for station in ("金华火车站", "金华火车站北广场"):
        hints = call("api_transfer_hints", station, "jh_bus_b3")
        assert any(
            hint["id"] == "jh_jyd_jinyi" and hint["transfer"] and hint["boardStation"] == "金华站"
            for hint in hints["hints"]
        ), f"{station} 应可转乘金义段金华站"
        assert any(
            item["system"] == "国家铁路系统" and item["station"] == "金华"
            for item in hints["stationSystems"]
        ), f"{station} 应提示可转乘国家铁路金华"
    # B4 路：金华火车站北广场—金西客运枢纽站，两处双龙街站台转乘轨道
    bus4 = lines["jh_bus_b4"]
    assert bus4["type"] == "bus" and bus4["system"] == "快速公交系统"
    assert bus4["color"] == "#54C0FF" and bus4["stationCount"] == 24
    assert bus4["directions"] == ["金西客运枢纽站方向", "金华火车站北广场方向"]
    assert call("api_pick_direction", "jh_bus_b4", "金华火车站北广场", "金西客运枢纽站")["direction"] \
        == "金西客运枢纽站方向"
    assert call("api_pick_direction", "jh_bus_b4", "金西客运枢纽站", "婺城公交站")["direction"] \
        == "金华火车站北广场方向"
    bus4_ride = call("api_evaluate", json.dumps({
        "city": "金华",
        "steps": [{
            "line_id": "jh_bus_b4", "direction_label": "金西客运枢纽站方向",
            "from_station": "金华火车站北广场", "to_station": "塔水桥", "manual": False,
        }],
    }, ensure_ascii=False))
    assert bus4_ride["failedStep"] is None, f"B4 路应可计算：{bus4_ride.get('error')}"
    assert bus4_ride["segments"][0]["stops"] == [
        "金华火车站北广场", "双龙北街解放路口", "双龙南街双溪路口", "市政府",
        "李渔路婺州街口", "李渔路环城西路口", "金衢路秋涛街口", "秋高新村", "塔水桥",
    ]
    for station, board in (("双龙北街解放路口", "金华站"), ("双龙南街双溪路口", "双溪西路")):
        hints = call("api_transfer_hints", station, "jh_bus_b4")
        assert any(
            hint["id"] == "jh_jyd_jinyi" and hint["transfer"] and hint["boardStation"] == board
            for hint in hints["hints"]
        ), f"{station} 应可转乘金义段 {board}"
    north_hint = call("api_transfer_hints", "双龙北街解放路口", "jh_bus_b4")
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "金华"
        for item in north_hint["stationSystems"]
    ), "双龙北街解放路口应提示可转乘国家铁路金华"
    # B5 路：金华火车站—仙源湖总站，与 B1 共站湖海塘 / 市体育中心
    bus5 = lines["jh_bus_b5"]
    assert bus5["type"] == "bus" and bus5["system"] == "快速公交系统"
    assert bus5["color"] == "#54C0FF" and bus5["stationCount"] == 22
    assert bus5["directions"] == ["仙源湖总站方向", "金华火车站方向"]
    assert call("api_pick_direction", "jh_bus_b5", "金华火车站", "仙源湖总站")["direction"] \
        == "仙源湖总站方向"
    assert call("api_pick_direction", "jh_bus_b5", "仙源湖总站", "苏孟")["direction"] \
        == "金华火车站方向"
    bus5_ride = call("api_evaluate", json.dumps({
        "city": "金华",
        "steps": [{
            "line_id": "jh_bus_b5", "direction_label": "仙源湖总站方向",
            "from_station": "金华火车站", "to_station": "市政府", "manual": False,
        }],
    }, ensure_ascii=False))
    assert bus5_ride["failedStep"] is None, f"B5 路应可计算：{bus5_ride.get('error')}"
    assert bus5_ride["segments"][0]["stops"] == [
        "金华火车站", "双龙北街解放路口", "双龙南街双溪路口", "市政府",
    ]
    for station in ("金华火车站", "双龙北街解放路口"):
        hints = call("api_transfer_hints", station, "jh_bus_b5")
        assert any(
            hint["id"] == "jh_jyd_jinyi" and hint["transfer"] and hint["boardStation"] == "金华站"
            for hint in hints["hints"]
        ), f"{station} 应可转乘金义段金华站"
    for station in ("湖海塘", "市体育中心"):
        hints = call("api_transfer_hints", station, "jh_bus_b5")
        ids = {hint["id"] for hint in hints["hints"]}
        assert {"jh_bus_b1", "jh_bus_b1b"} <= ids, f"{station} 应与 B1 / B1 支线同站换乘"
    print("[√] 金华：金义东线分金义段 / 义东段收录，秦塘同站换乘，4 站可转乘国家铁路；"
          "BRT B1～B5（含 B1／B2 支线）均可在沿线转乘轨道 / 国铁")

def check_guiyang() -> None:
    """贵阳：线路按地铁—公交排列；1 号线、B1～B4 快速公交与 B292 大站快车均可计算。"""
    doc = call("api_city_json", "贵阳")["city"]
    check = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert check["valid"], f"贵阳线路数据应通过校验：{check['errors']}"
    assert doc["systems"] == ["地铁系统", "快速公交系统", "贵阳城际系统"], \
        "贵阳线路系统应按地铁—公交—铁路排序"
    city = call("api_load_city", "贵阳")
    assert city["city"]["lineCount"] == 23, "贵阳应有 4 条轨道交通线路、18 条公交线路与 1 条环线铁路"
    lines = {line["id"]: line for line in city["lines"]}
    assert [line["id"] for line in city["lines"]] == [
        "gy_m1", "gy_m2", "gy_m3", "gy_s1",
        "gy_brt_b1", "gy_brt_b2", "gy_brt_b3", "gy_brt_b4",
        "gy_brt_b5", "gy_brt_b6", "gy_brt_b7", "gy_brt_b8", "gy_bus_b224",
        "gy_bus_b234", "gy_bus_b236", "gy_bus_b247", "gy_bus_b259", "gy_bus_b262",
        "gy_bus_b267", "gy_bus_b272", "gy_bus_b292", "gy_bus_b292_express", "gy_ring_rail",
    ], "贵阳线路应按地铁—公交—铁路排序"
    metro = lines["gy_m1"]
    assert metro["type"] == "metro" and metro["system"] == "地铁系统"
    assert metro["color"] == "#6CB93A" and metro["stationCount"] == 25
    assert metro["headwayText"] == "高峰4分钟一班 / 平峰8分钟一班"
    assert metro["firstTrain"] == "06:00" and metro["lastTrain"] == "23:00"
    metro2 = lines["gy_m2"]
    assert metro2["type"] == "metro" and metro2["system"] == "地铁系统"
    assert metro2["color"] == "#062262" and metro2["stationCount"] == 32
    assert metro2["headwayText"] == "高峰4分钟一班 / 平峰8分钟一班"
    metro_direction = call("api_pick_direction", "gy_m1", "窦官", "小孟工业园")["direction"]
    metro_result = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_m1", "direction_label": metro_direction,
            "from_station": "窦官", "to_station": "小孟工业园", "manual": False,
        }],
    }, ensure_ascii=False))
    assert metro_result["failedStep"] is None, f"1 号线应可计算：{metro_result.get('error')}"
    assert metro_result["segments"][0]["stopCount"] == 24
    metro2_direction = call("api_pick_direction", "gy_m2", "白云北路", "中兴路")["direction"]
    metro2_result = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_m2", "direction_label": metro2_direction,
            "from_station": "白云北路", "to_station": "中兴路", "manual": False,
        }],
    }, ensure_ascii=False))
    assert metro2_result["failedStep"] is None, f"2 号线应可计算：{metro2_result.get('error')}"
    assert metro2_result["segments"][0]["stopCount"] == 31
    metro3 = lines["gy_m3"]
    assert metro3["type"] == "metro" and metro3["color"] == "#F02943"
    assert metro3["stationCount"] == 29
    metro3_direction = call("api_pick_direction", "gy_m3", "洛湾", "桐木岭（省委党校）")["direction"]
    metro3_result = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_m3", "direction_label": metro3_direction,
            "from_station": "洛湾", "to_station": "桐木岭（省委党校）", "manual": False,
        }],
    }, ensure_ascii=False))
    assert metro3_result["failedStep"] is None, f"3 号线应可计算：{metro3_result.get('error')}"
    assert metro3_result["segments"][0]["stopCount"] == 28
    s1 = lines["gy_s1"]
    assert s1["type"] == "suburban" and s1["color"] == "#8F2777"
    assert s1["stationCount"] == 13
    s1_direction = call("api_pick_direction", "gy_s1", "望城坡", "皂角坝")["direction"]
    s1_result = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_s1", "direction_label": s1_direction,
            "from_station": "望城坡", "to_station": "皂角坝", "manual": False,
        }],
    }, ensure_ascii=False))
    assert s1_result["failedStep"] is None, f"S1 线应可计算：{s1_result.get('error')}"
    assert s1_result["segments"][0]["stopCount"] == 12
    ring = lines["gy_ring_rail"]
    assert ring["type"] == "intercity" and ring["system"] == "贵阳城际系统"
    assert ring["ring"] and ring["color"] == "#1A1A1A" and ring["color2"] == "#FFFFFF"
    assert ring["stationCount"] == 18
    ring_detail = call("api_line", "gy_ring_rail")["line"]
    assert "花溪南站" not in ring_detail["stations"] and "花溪南" in ring_detail["stations"], \
        "环线铁路站名应去掉「站」字"
    assert ring_detail["stations"][0] == "双龙南" == ring_detail["stations"][-1]
    assert ring["directions"] == ["顺时针", "逆时针"]
    ring_result = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_ring_rail", "direction_label": "顺时针",
            "from_station": "双龙南", "to_station": "花溪南", "manual": False,
        }],
    }, ensure_ascii=False))
    assert ring_result["failedStep"] is None, f"环线铁路应可计算：{ring_result.get('error')}"
    assert ring_result["segments"][0]["stops"] == ["双龙南", "孟关", "花溪南"]
    reverse_result = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_ring_rail", "direction_label": "逆时针",
            "from_station": "双龙南", "to_station": "龙洞堡", "manual": False,
        }],
    }, ensure_ascii=False))
    assert reverse_result["failedStep"] is None
    assert reverse_result["segments"][0]["stops"] == ["双龙南", "龙洞堡"]
    # 1、2 号线同系统同名站可同站换乘
    same_system = call("api_transfer_hints", "喷水池", "gy_m1")
    assert {hint["id"] for hint in same_system["hints"]} >= {"gy_m1", "gy_m2"}
    yanan = call("api_transfer_hints", "延安西路", "gy_m3")
    assert {hint["id"] for hint in yanan["hints"]} >= {"gy_m2", "gy_m3"}
    huaxi = call("api_transfer_hints", "花溪南站", "gy_m3")
    huaxi_systems = {item["system"]: item for item in huaxi["stationSystems"]}
    assert huaxi_systems["国家铁路系统"]["station"] == "花溪南"
    laowantang = call("api_transfer_hints", "老湾塘", "gy_m1")
    laowantang_systems = {item["system"]: item for item in laowantang["stationSystems"]}
    assert laowantang_systems["国家铁路系统"]["station"] == "金阳"
    guian = call("api_transfer_hints", "贵安站", "gy_s1")
    guian_systems = {item["system"]: item for item in guian["stationSystems"]}
    assert guian_systems["国家铁路系统"]["station"] == "贵安"
    # S1 线与 1／3 号线同属地铁系统，同名站自动同站换乘
    wangchengpo = call("api_transfer_hints", "望城坡", "gy_m1")
    assert {hint["id"] for hint in wangchengpo["hints"]} >= {"gy_m1", "gy_s1"}
    # 环线铁路：环线站也在国家铁路系统站表中，并加入已有的国铁转乘组
    rail_stations = set(doc["station_systems"]["国家铁路系统"]["stations"])
    ring_names = {"双龙南", "孟关", "花溪南", "花溪大学城", "党武", "天河潭", "湖潮东", "芦官",
                  "贵安", "花溪西", "金华镇", "金阳南", "金阳", "白云西", "白云北", "贵阳东", "龙洞堡"}
    assert ring_names <= rail_stations, f"环线铁路车站应写入国家铁路系统：{ring_names - rail_stations}"
    transfer_groups = [
        {(endpoint["system"], endpoint["station"]) for endpoint in group}
        for group in city["city"]["transferGroups"]
    ]
    for station, metro_station in (("花溪南", "花溪南站"), ("金阳", "老湾塘"), ("贵安", "贵安站"),
                                   ("龙洞堡", "龙洞堡机场")):
        group = next(group for group in transfer_groups if ("地铁系统", metro_station) in group)
        assert ("贵阳城际系统", station) in group, f"{station} 的转乘组应加入贵阳城际系统"
        assert ("国家铁路系统", station) in group
    airport = call("api_transfer_hints", "龙洞堡机场", "gy_m2")
    assert any(
        hint["id"] == "gy_ring_rail" and hint["transfer"] and hint["boardStation"] == "龙洞堡"
        for hint in airport["hints"]
    ), "龙洞堡机场应可跨系统转乘环线铁路"
    # 天河潭未声明转乘：S1 与环线铁路的同名站互不连通
    tianhetan = call("api_transfer_hints", "天河潭", "gy_s1")
    assert all(hint["id"] != "gy_ring_rail" for hint in tianhetan["hints"]), \
        "天河潭未声明转乘，不应自动连通环线铁路"
    ring_hint = call("api_transfer_hints", "双龙南", "gy_ring_rail")
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "双龙南"
        for item in ring_hint["stationSystems"]
    )
    # 富源北路（2 号线）与富源路（快速公交）为声明的跨系统转乘
    fuyuan = call("api_transfer_hints", "富源北路", "gy_m2")
    brt_hints = {hint["id"]: hint for hint in fuyuan["hints"] if hint["id"].startswith("gy_brt_")}
    assert brt_hints, "富源北路应可跨系统转乘快速公交"
    assert all(hint["transfer"] and hint["boardStation"] == "富源路" for hint in brt_hints.values())
    for line_id in ("gy_brt_b1", "gy_brt_b2", "gy_brt_b3", "gy_brt_b4"):
        line = lines[line_id]
        assert line["type"] == "bus" and line["system"] == "快速公交系统"
        assert line["ring"] and line["directions"] == ["单向环行"]
        assert line["headwayText"] == "高峰15分钟一班 / 平峰30分钟一班"
        assert line["firstTrain"] == "06:30" and line["lastTrain"] == "22:00"
    for line_id in ("gy_brt_b5", "gy_brt_b6"):
        line = lines[line_id]
        assert line["type"] == "bus" and line["ring"] and line["directions"] == ["单向环行"]
        assert line["firstTrain"] == "06:40" and line["lastTrain"] == "20:00"
    # B7：双向线路，两个方向各有停靠站表
    b7 = lines["gy_brt_b7"]
    assert b7["type"] == "bus" and not b7["ring"]
    assert b7["directions"] == ["观府壹号方向", "轨道长江路方向"]
    assert b7["stationCount"] == 43
    assert b7["firstTrain"] == "06:30" and b7["lastTrain"] == "19:00"
    # B8：工作日高峰车，双向均停全部 10 站
    b8 = lines["gy_brt_b8"]
    assert b8["type"] == "bus" and not b8["ring"]
    assert b8["directions"] == ["贵阳北站方向", "黔江路方向"]
    assert b8["stationCount"] == 10
    assert b8["firstTrain"] == "06:35" and b8["lastTrain"] == "17:30"
    b8_direction = call("api_pick_direction", "gy_brt_b8", "黔江路", "贵阳北站")["direction"]
    assert b8_direction == "贵阳北站方向"
    b8_result = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_brt_b8", "direction_label": b8_direction,
            "from_station": "黔江路", "to_station": "贵阳北站", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b8_result["failedStep"] is None, f"B8 应可计算：{b8_result.get('error')}"
    assert b8_result["segments"][0]["stops"] == [
        "黔江路", "沙冲路", "玉厂路", "艺校立交", "兰花广场",
        "五里冲", "松花路", "黔春路", "阳关城市花园", "贵阳北站",
    ]
    # B224：双向线路，按方向区分单向停靠站
    b224 = lines["gy_bus_b224"]
    assert b224["type"] == "bus" and not b224["ring"]
    assert b224["directions"] == ["金阳客站方向", "火车站方向"]
    assert b224["stationCount"] == 27
    assert b224["firstTrain"] == "06:30" and b224["lastTrain"] == "22:00"
    b224_detail = call("api_line", "gy_bus_b224")["line"]
    jinyang_stops = b224_detail["directionSkips"]["金阳客站方向"]
    station_stops = b224_detail["directionSkips"]["火车站方向"]
    assert "湘雅村②" in jinyang_stops and "湘雅村①" not in jinyang_stops
    assert "宾阳大道①" in jinyang_stops and "宾阳大道" not in jinyang_stops
    assert "商城西路" in jinyang_stops and "商城东路" not in jinyang_stops
    assert "湘雅村①" in station_stops and "湘雅村②" not in station_stops
    assert "宾阳大道" in station_stops and "宾阳大道①" not in station_stops
    assert "商城东路" in station_stops and "站前广场" not in station_stops
    assert call("api_pick_direction", "gy_bus_b224", "火车站", "金阳客站")["direction"] == "金阳客站方向"
    assert call("api_pick_direction", "gy_bus_b224", "金阳客站", "火车站")["direction"] == "火车站方向"
    b224_result = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_bus_b224", "direction_label": "火车站方向",
            "from_station": "金阳客站", "to_station": "石林西路", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b224_result["failedStep"] is None, f"B224 火车站方向应可计算：{b224_result.get('error')}"
    assert b224_result["segments"][0]["stops"] == [
        "金阳客站", "商城东路", "宾阳大道", "石林西路",
    ]
    station_hint = call("api_transfer_hints", "火车站", "gy_bus_b224")
    assert any(
        hint["id"] == "gy_m1" and hint["transfer"] and hint["boardStation"] == "贵阳火车站"
        for hint in station_hint["hints"]
    ), "火车站应可转乘 1 号线贵阳火车站"
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "贵阳"
        for item in station_hint["stationSystems"]
    )
    # B234：双向线路，两个方向各停各的（单向停靠站带 ①／② 等标注）
    b234 = lines["gy_bus_b234"]
    assert b234["type"] == "bus" and not b234["ring"]
    assert b234["directions"] == ["景云山方向", "延安西路方向"]
    assert b234["stationCount"] == 28
    assert b234["color"] == "#54C0FF"
    assert b234["firstTrain"] == "07:00" and b234["lastTrain"] == "22:00"
    b234_detail = call("api_line", "gy_bus_b234")["line"]
    assert b234_detail["directionSplit"] is True
    b234_dirs = {
        row["label"]: [stop["station"] for stop in row["stops"]]
        for row in b234_detail["directionStops"]
    }
    jingyun_stops = b234_dirs["景云山方向"]
    yanan_stops = b234_dirs["延安西路方向"]
    assert jingyun_stops[0] == "延安西路③" and jingyun_stops[-1] == "景云山"
    assert yanan_stops[0] == "景云山" and yanan_stops[-1] == "延安西路①"
    assert len(jingyun_stops) == 21 and len(yanan_stops) == 23
    for station in ("师大①", "渔安隧道", "冒沙井②"):
        assert station in jingyun_stops and station not in yanan_stops
    for station in ("师大③", "渔安隧道②", "冒沙井①", "新添立交", "轨道喷水池站", "紫林庵（延安西路）"):
        assert station in yanan_stops and station not in jingyun_stops
    assert call("api_pick_direction", "gy_bus_b234", "延安西路③", "景云山")["direction"] == "景云山方向"
    assert call("api_pick_direction", "gy_bus_b234", "景云山", "延安西路①")["direction"] == "延安西路方向"
    b234_out = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_bus_b234", "direction_label": "景云山方向",
            "from_station": "延安西路③", "to_station": "贵州日报社", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b234_out["failedStep"] is None, f"B234 景云山方向应可计算：{b234_out.get('error')}"
    assert b234_out["segments"][0]["stops"] == ["延安西路③", "紫林庵", "延安东路", "师大①", "贵州日报社"]
    b234_back = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_bus_b234", "direction_label": "延安西路方向",
            "from_station": "景云山", "to_station": "延安东路", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b234_back["failedStep"] is None, f"B234 延安西路方向应可计算：{b234_back.get('error')}"
    assert b234_back["segments"][0]["stops"][-3:] == ["贵州日报社", "师大③", "延安东路"]
    for station, line_id, board in (
        ("延安西路③", "gy_m3", "延安西路"),
        ("紫林庵", "gy_m1", "喷水池"),
        ("轨道喷水池站", "gy_m1", "喷水池"),
        ("轨道顺海站", "gy_m3", "顺海"),
        ("轨道新添站", "gy_m3", "新添"),
        ("万江机电", "gy_m3", "高新路"),
    ):
        hints = call("api_transfer_hints", station, "gy_bus_b234")
        assert any(
            hint["id"] == line_id and hint["boardStation"] == board for hint in hints["hints"]
        ), f"{station} 应可转乘 {line_id} 的 {board}"
    # 起终点候选要按方向合并：只被一个方向停靠的车站同样能作为起点
    reach = call("api_reachable_any", "gy_bus_b234", "延安西路③")["stations"]
    assert len(reach) == 20 and reach[0] == "紫林庵" and reach[-1] == "景云山", \
        f"延安西路③ 应能选择景云山方向的后续车站：{reach[:3]}…"
    assert "延安西路①" not in reach, "延安西路① 只被反方向停靠"
    assert call("api_reachable_any", "gy_bus_b234", "紫林庵（延安西路）")["stations"] == ["延安西路①"]
    # B236：方向名用终点站全称，单向停靠站按 ①②／（东）（南）（北）区分
    b236 = lines["gy_bus_b236"]
    assert b236["type"] == "bus" and not b236["ring"]
    assert b236["directions"] == ["贵铝文体首末站方向", "花果园双子塔（北）方向"]
    assert b236["stationCount"] == 31
    assert b236["color"] == "#54C0FF"
    assert b236["firstTrain"] == "06:30" and b236["lastTrain"] == "21:00"
    b236_detail = call("api_line", "gy_bus_b236")["line"]
    assert b236_detail["directionSplit"] is True
    b236_dirs = {
        row["label"]: [stop["station"] for stop in row["stops"]]
        for row in b236_detail["directionStops"]
    }
    guilv_stops = b236_dirs["贵铝文体首末站方向"]
    huaguoyuan_stops = b236_dirs["花果园双子塔（北）方向"]
    assert guilv_stops[0] == "花果园双子塔（北）" and guilv_stops[-1] == "贵铝文体首末站"
    assert huaguoyuan_stops[0] == "贵铝文体首末站" and huaguoyuan_stops[-1] == "花果园双子塔（北）"
    assert len(guilv_stops) == 25 and len(huaguoyuan_stops) == 23
    for station in ("花果园大街", "花果园大街（中）", "花果园购物中心", "花果园双子塔", "野猫井",
                    "贵州金融城", "贵州金融城（北）", "数博大道云博路"):
        assert station in guilv_stops and station not in huaguoyuan_stops
    for station in ("公园中路", "都会大街", "都会大街（东）", "贵州金融城（南）",
                    "贵州金融城②", "数博大道云博路②"):
        assert station in huaguoyuan_stops and station not in guilv_stops
    assert call("api_pick_direction", "gy_bus_b236", "花果园双子塔（北）", "贵铝文体首末站")["direction"] \
        == "贵铝文体首末站方向"
    assert call("api_pick_direction", "gy_bus_b236", "贵铝文体首末站", "花果园双子塔（北）")["direction"] \
        == "花果园双子塔（北）方向"
    b236_out = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_bus_b236", "direction_label": "贵铝文体首末站方向",
            "from_station": "花果园双子塔（北）", "to_station": "野猫井", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b236_out["failedStep"] is None, f"B236 贵铝文体首末站方向应可计算：{b236_out.get('error')}"
    assert b236_out["segments"][0]["stops"] == [
        "花果园双子塔（北）", "花果园大街", "花果园大街（中）", "花果园购物中心",
        "花果园双子塔", "野猫井",
    ]
    b236_back = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_bus_b236", "direction_label": "花果园双子塔（北）方向",
            "from_station": "五里冲", "to_station": "公园中路", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b236_back["failedStep"] is None, f"B236 花果园双子塔（北）方向应可计算：{b236_back.get('error')}"
    assert b236_back["segments"][0]["stops"] == ["五里冲", "都会大街（东）", "都会大街", "公园中路"]
    for station, line_id, board in (
        ("花果园购物中心", "gy_m3", "松花路"),
        ("花果园双子塔", "gy_m3", "花果园"),
        ("贵州金融城", "gy_m1", "国际生态会议中心"),
        ("贵州金融城（南）", "gy_m1", "国际生态会议中心"),
        ("大山洞", "gy_m2", "白云中路"),
    ):
        hints = call("api_transfer_hints", station, "gy_bus_b236")
        assert any(
            hint["id"] == line_id and hint["boardStation"] == board for hint in hints["hints"]
        ), f"{station} 应可转乘 {line_id} 的 {board}"
    # B247：方向名用终点站全称；单向停靠站按 ① 区分
    b247 = lines["gy_bus_b247"]
    assert b247["type"] == "bus" and not b247["ring"]
    assert b247["directions"] == ["兴隆花园首末站方向", "轨道大营坡站方向"]
    assert b247["stationCount"] == 26
    assert b247["color"] == "#54C0FF"
    assert b247["firstTrain"] == "06:30" and b247["lastTrain"] == "22:00"
    b247_detail = call("api_line", "gy_bus_b247")["line"]
    assert b247_detail["directionSplit"] is True
    b247_dirs = {
        row["label"]: [stop["station"] for stop in row["stops"]]
        for row in b247_detail["directionStops"]
    }
    xinglong_stops = b247_dirs["兴隆花园首末站方向"]
    dayingpo_stops = b247_dirs["轨道大营坡站方向"]
    assert xinglong_stops[0] == "轨道大营坡站①" and xinglong_stops[-1] == "兴隆花园首末站"
    assert dayingpo_stops[0] == "兴隆花园首末站" and dayingpo_stops[-1] == "轨道大营坡站"
    assert len(xinglong_stops) == 23 and len(dayingpo_stops) == 23
    for station in ("茶店", "新添立交"):
        assert station in xinglong_stops and station not in dayingpo_stops
    for station in ("茶店①", "小河平桥", "轨道大营坡站"):
        assert station in dayingpo_stops and station not in xinglong_stops
    assert call("api_pick_direction", "gy_bus_b247", "轨道大营坡站①", "兴隆花园首末站")["direction"] \
        == "兴隆花园首末站方向"
    assert call("api_pick_direction", "gy_bus_b247", "兴隆花园首末站", "省二医")["direction"] \
        == "轨道大营坡站方向"
    b247_ride = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_bus_b247", "direction_label": "轨道大营坡站方向",
            "from_station": "兴隆花园首末站", "to_station": "油榨街", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b247_ride["failedStep"] is None, f"B247 轨道大营坡站方向应可计算：{b247_ride.get('error')}"
    assert b247_ride["segments"][0]["stops"] == [
        "兴隆花园首末站", "兴隆寨", "小河平桥", "三江口", "一八三厂", "二戈寨",
        "市六医", "龙家寨", "商储建材园", "兴华小学", "东站宿舍区", "油榨街",
    ]
    for station, board in (("轨道大营坡站①", "大营坡"), ("轨道大营坡站", "大营坡"),
                           ("轨道茶店站", "茶店")):
        hints = call("api_transfer_hints", station, "gy_bus_b247")
        assert any(
            hint["id"] == "gy_m3" and hint["transfer"] and hint["boardStation"] == board
            for hint in hints["hints"]
        ), f"{station} 应可转乘 3 号线 {board}"
    # B259：方向名用终点站全称；未给运营时段，班次仍按快速公交默认
    b259 = lines["gy_bus_b259"]
    assert b259["type"] == "bus" and not b259["ring"]
    assert b259["directions"] == ["万科城首末站方向", "松山南路方向"]
    assert b259["stationCount"] == 33
    assert b259["color"] == "#54C0FF"
    assert b259["firstTrain"] == "06:30" and b259["lastTrain"] == "20:00"
    assert b259["headwayText"] == "高峰15分钟一班 / 平峰30分钟一班"
    b259_detail = call("api_line", "gy_bus_b259")["line"]
    assert b259_detail["directionSplit"] is True
    b259_dirs = {
        row["label"]: [stop["station"] for stop in row["stops"]]
        for row in b259_detail["directionStops"]
    }
    wanke_stops = b259_dirs["万科城首末站方向"]
    songshan_stops = b259_dirs["松山南路方向"]
    assert wanke_stops[0] == "松山南路" and wanke_stops[-1] == "万科城首末站"
    assert songshan_stops[0] == "万科城首末站" and songshan_stops[-1] == "松山南路"
    assert len(wanke_stops) == 25 and len(songshan_stops) == 26
    for station in ("松山南路口", "花果园购物中心", "花果园双子塔", "野猫井",
                    "数博大道长岭南路", "黔灵山路（西）①", "万科城②"):
        assert station in wanke_stops and station not in songshan_stops
    for station in ("兰花广场", "花果园大街（西）", "都会大街（东）", "数博大道长岭南路②",
                    "数博大道黔灵山路口", "观山小区", "金阳南路（中）", "万科城"):
        assert station in songshan_stops and station not in wanke_stops
    assert call("api_pick_direction", "gy_bus_b259", "松山南路", "万科城首末站")["direction"] \
        == "万科城首末站方向"
    assert call("api_pick_direction", "gy_bus_b259", "万科城首末站", "兰花广场")["direction"] \
        == "松山南路方向"
    b259_ride = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_bus_b259", "direction_label": "万科城首末站方向",
            "from_station": "松山南路", "to_station": "五里冲", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b259_ride["failedStep"] is None, f"B259 万科城首末站方向应可计算：{b259_ride.get('error')}"
    assert b259_ride["segments"][0]["stops"] == [
        "松山南路", "松山南路口", "花果园购物中心", "花果园双子塔", "野猫井", "五里冲",
    ]
    hint = call("api_transfer_hints", "轨道北京西路站", "gy_bus_b259")
    assert any(
        item["id"] == "gy_m2" and item["transfer"] and item["boardStation"] == "北京西路"
        for item in hint["hints"]
    ), "轨道北京西路站应可转乘 2 号线北京西路"
    # B262：市区南北向，两方向各停各的站台（①／②、不同路名的同名站）
    b262 = lines["gy_bus_b262"]
    assert b262["type"] == "bus" and not b262["ring"]
    assert b262["directions"] == ["龙洞堡客站方向", "贵阳北站方向"]
    assert b262["stationCount"] == 37
    assert b262["firstTrain"] == "06:30" and b262["lastTrain"] == "21:00"
    b262_detail = call("api_line", "gy_bus_b262")["line"]
    assert b262_detail["directionSplit"] is True
    b262_dirs = {
        row["label"]: [stop["station"] for stop in row["stops"]]
        for row in b262_detail["directionStops"]
    }
    longdong_stops = b262_dirs["龙洞堡客站方向"]
    beizhan_stops = b262_dirs["贵阳北站方向"]
    assert longdong_stops[0] == "贵阳北站" and longdong_stops[-1] == "龙洞堡客站"
    assert beizhan_stops[0] == "龙洞堡客站" and beizhan_stops[-1] == "贵阳北站"
    assert len(longdong_stops) == 24 and len(beizhan_stops) == 26
    for station in ("贵开路①", "友谊路①", "文昌北路", "莲花坡", "东门", "大南门（文昌南路）",
                    "纪念塔（新华路）", "市南路口", "龙水路（南）", "学堂东路口", "树人路"):
        assert station in longdong_stops and station not in beizhan_stops
    for station in ("世纪园小区", "大营坡②", "贵开路", "师大①", "富水北路", "小十字", "富水南路",
                    "大南门（富水南路）", "纪念塔（新华路）②", "市南路口①", "龙水路（南）①",
                    "兴龙北路口", "学堂东路"):
        assert station in beizhan_stops and station not in longdong_stops
    assert call("api_pick_direction", "gy_bus_b262", "贵阳北站", "龙洞堡客站")["direction"] \
        == "龙洞堡客站方向"
    assert call("api_pick_direction", "gy_bus_b262", "龙洞堡客站", "市南路")["direction"] \
        == "贵阳北站方向"
    b262_ride = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_bus_b262", "direction_label": "贵阳北站方向",
            "from_station": "龙洞堡客站", "to_station": "市南路", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b262_ride["failedStep"] is None, f"B262 贵阳北站方向应可计算：{b262_ride.get('error')}"
    assert b262_ride["segments"][0]["stops"] == [
        "龙洞堡客站", "龙洞堡大道口", "龙腾路口", "树人路口", "学堂东路",
        "兴龙北路口", "龙水路（南）①", "兴业街（中）", "首开紫郡", "市委党校",
        "市南路口①", "市南路",
    ]
    for station, line_id, board in (
        ("南垭路口", "gy_m1", "南垭路"),
        ("大营坡②", "gy_m3", "大营坡"),
        ("首开紫郡", "gy_m2", "森林公园"),
        ("龙洞堡客站", "gy_m2", "中兴路"),
    ):
        hints = call("api_transfer_hints", station, "gy_bus_b262")
        assert any(
            hint["id"] == line_id and hint["transfer"] and hint["boardStation"] == board
            for hint in hints["hints"]
        ), f"{station} 应可转乘 {line_id} 的 {board}"
    # B267：贵阳北站—洛平公交枢纽，单向停靠只差大职路立交（①）与中铁城
    b267 = lines["gy_bus_b267"]
    assert b267["type"] == "bus" and not b267["ring"]
    assert b267["directions"] == ["洛平公交枢纽方向", "贵阳北站方向"]
    assert b267["stationCount"] == 20
    assert b267["firstTrain"] == "06:30" and b267["lastTrain"] == "20:00"
    b267_detail = call("api_line", "gy_bus_b267")["line"]
    assert b267_detail["directionSplit"] is True
    b267_dirs = {
        row["label"]: [stop["station"] for stop in row["stops"]]
        for row in b267_detail["directionStops"]
    }
    luoping_stops = b267_dirs["洛平公交枢纽方向"]
    beizhan_stops = b267_dirs["贵阳北站方向"]
    assert luoping_stops[0] == "贵阳北站" and luoping_stops[-1] == "洛平公交枢纽"
    assert beizhan_stops[0] == "洛平公交枢纽" and beizhan_stops[-1] == "贵阳北站"
    assert len(luoping_stops) == 18 and len(beizhan_stops) == 19
    assert "大职路立交①" in luoping_stops and "大职路立交①" not in beizhan_stops
    for station in ("大职路立交", "中铁城"):
        assert station in beizhan_stops and station not in luoping_stops
    assert call("api_pick_direction", "gy_bus_b267", "贵阳北站", "洛平公交枢纽")["direction"] \
        == "洛平公交枢纽方向"
    assert call("api_pick_direction", "gy_bus_b267", "洛平公交枢纽", "五里冲")["direction"] \
        == "贵阳北站方向"
    b267_ride = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_bus_b267", "direction_label": "贵阳北站方向",
            "from_station": "洛平公交枢纽", "to_station": "贵州大学西校区", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b267_ride["failedStep"] is None, f"B267 贵阳北站方向应可计算：{b267_ride.get('error')}"
    assert b267_ride["segments"][0]["stops"] == [
        "洛平公交枢纽", "明珠大道", "花桐北路", "花桐北路口", "花溪平桥",
        "贵州省职工医院", "贵州大学西校区",
    ]
    hint = call("api_transfer_hints", "五里冲", "gy_bus_b267")
    assert any(
        item["id"] == "gy_m3" and item["transfer"] and item["boardStation"] == "五里冲"
        for item in hint["hints"]
    ), "五里冲应可转乘 3 号线五里冲"
    # B272：火车站—贵阳东站，东站可转乘国铁与城际
    b272 = lines["gy_bus_b272"]
    assert b272["type"] == "bus" and not b272["ring"]
    assert b272["directions"] == ["贵阳东站方向", "火车站方向"]
    assert b272["stationCount"] == 20
    assert b272["firstTrain"] == "08:00" and b272["lastTrain"] == "19:00"
    b272_detail = call("api_line", "gy_bus_b272")["line"]
    assert b272_detail["directionSplit"] is True
    b272_dirs = {
        row["label"]: [stop["station"] for stop in row["stops"]]
        for row in b272_detail["directionStops"]
    }
    east_stops = b272_dirs["贵阳东站方向"]
    station_stops = b272_dirs["火车站方向"]
    assert east_stops[0] == "火车站" and east_stops[-1] == "贵阳东站"
    assert station_stops[0] == "贵阳东站" and station_stops[-1] == "火车站"
    assert len(east_stops) == 15 and len(station_stops) == 17
    for station in ("邮电大楼", "蟠桃宫", "汤巴关路"):
        assert station in east_stops and station not in station_stops
    for station in ("邮电大楼③", "万东桥", "中环路东段", "杨柳井", "火石坡立交"):
        assert station in station_stops and station not in east_stops
    assert call("api_pick_direction", "gy_bus_b272", "火车站", "贵阳东站")["direction"] \
        == "贵阳东站方向"
    assert call("api_pick_direction", "gy_bus_b272", "贵阳东站", "红岩")["direction"] \
        == "火车站方向"
    b272_ride = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_bus_b272", "direction_label": "火车站方向",
            "from_station": "贵阳东站", "to_station": "红岩", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b272_ride["failedStep"] is None, f"B272 火车站方向应可计算：{b272_ride.get('error')}"
    assert b272_ride["segments"][0]["stops"] == [
        "贵阳东站", "东站广场", "火石坡立交", "北二环路", "杨柳井",
        "新添立交", "登高云山", "未来方舟", "渔安", "红岩",
    ]
    east_hint = call("api_transfer_hints", "贵阳东站", "gy_bus_b272")
    assert any(
        item["id"] == "gy_ring_rail" and item["transfer"] and item["boardStation"] == "贵阳东"
        for item in east_hint["hints"]
    ), "贵阳东站应可转乘贵阳环线铁路的贵阳东"
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "贵阳东"
        for item in east_hint["stationSystems"]
    ), "贵阳东站应提示可转乘国家铁路贵阳东"
    # B292：碧海商业广场—兴隆花园首末站，单程 40 站，两个方向各停各的
    b292 = lines["gy_bus_b292"]
    assert b292["type"] == "bus" and not b292["ring"]
    assert b292["directions"] == ["兴隆花园首末站方向", "碧海商业广场方向"]
    assert b292["stationCount"] == 40
    assert b292["firstTrain"] == "06:30" and b292["lastTrain"] == "20:00"
    b292_detail = call("api_line", "gy_bus_b292")["line"]
    assert b292_detail["directionSplit"] is True
    b292_dirs = {
        row["label"]: [stop["station"] for stop in row["stops"]]
        for row in b292_detail["directionStops"]
    }
    xinglong_stops = b292_dirs["兴隆花园首末站方向"]
    bihai_stops = b292_dirs["碧海商业广场方向"]
    assert xinglong_stops[0] == "碧海商业广场" and xinglong_stops[-1] == "兴隆花园首末站"
    assert bihai_stops[0] == "兴隆花园首末站" and bihai_stops[-1] == "碧海商业广场"
    assert len(xinglong_stops) == 35 and len(bihai_stops) == 34
    for station in ("八匹马（南）", "阳关大道口", "贵阳人才城①", "野猫井", "太慈桥", "三五厂生活区②"):
        assert station in xinglong_stops and station not in bihai_stops
    for station in ("贵阳人才城", "艺校立交②", "新村①", "西南环路", "矿山宿舍区"):
        assert station in bihai_stops and station not in xinglong_stops
    assert call("api_pick_direction", "gy_bus_b292", "碧海商业广场", "兴隆花园首末站")["direction"] \
        == "兴隆花园首末站方向"
    assert call("api_pick_direction", "gy_bus_b292", "兴隆花园首末站", "四方河")["direction"] \
        == "碧海商业广场方向"
    b292_ride = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_bus_b292", "direction_label": "兴隆花园首末站方向",
            "from_station": "碧海商业广场", "to_station": "阳关大道（东）", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b292_ride["failedStep"] is None, f"B292 兴隆花园首末站方向应可计算：{b292_ride.get('error')}"
    assert b292_ride["segments"][0]["stops"] == [
        "碧海商业广场", "碧水云天", "新瑞商业中心", "黎阳花园", "八匹马（南）", "鉴湖路口",
        "贵阳一中（西）", "贵阳一中（南）", "金谷苑", "阳关大道口", "阳关大道",
        "贵阳人才城①", "阳关大道（中）", "阳关大道（东）",
    ]
    for station, line_id, board in (
        ("新瑞商业中心", "gy_m2", "观山西路"),
        ("四方河路口", "gy_m3", "四方河（省中医院）"),
        ("轨道小河站", "gy_s1", "小河"),
        ("小河平桥", "gy_s1", "锦江路"),
    ):
        hints = call("api_transfer_hints", station, "gy_bus_b292")
        assert any(
            hint["id"] == line_id and hint["transfer"] and hint["boardStation"] == board
            for hint in hints["hints"]
        ), f"{station} 应可转乘 {line_id} 的 {board}"
    # B292 大站快车：贵阳一中（南）—小河平桥，上下行各停各的站台
    b292e = lines["gy_bus_b292_express"]
    assert b292e["type"] == "bus" and not b292e["ring"]
    assert b292e["directions"] == ["小河平桥方向", "贵阳一中方向"]
    assert b292e["stationCount"] == 27
    assert b292e["color"] == "#54C0FF"
    assert b292e["firstTrain"] == "06:30" and b292e["lastTrain"] == "20:00"
    b292e_detail = call("api_line", "gy_bus_b292_express")["line"]
    assert b292e_detail["directionSplit"] is True
    b292e_dirs = {
        row["label"]: [stop["station"] for stop in row["stops"]]
        for row in b292e_detail["directionStops"]
    }
    xiaohe_stops = b292e_dirs["小河平桥方向"]
    yizhong_stops = b292e_dirs["贵阳一中方向"]
    assert xiaohe_stops[0] == "贵阳一中（南）" and xiaohe_stops[-1] == "小河平桥"
    assert yizhong_stops[0] == "小河平桥" and yizhong_stops[-1] == "贵阳一中（南）"
    assert len(xiaohe_stops) == 22 and len(yizhong_stops) == 21
    for station in ("贵阳人才城①", "野猫井", "太慈桥", "轨道皂角井站", "三五厂生活区②"):
        assert station in xiaohe_stops and station not in yizhong_stops
    for station in ("贵阳人才城", "凤凰翠堤", "艺校立交②", "轨道皂角井站②", "新村③"):
        assert station in yizhong_stops and station not in xiaohe_stops
    assert call("api_pick_direction", "gy_bus_b292_express", "贵阳一中（南）", "小河平桥")["direction"] \
        == "小河平桥方向"
    assert call("api_pick_direction", "gy_bus_b292_express", "小河平桥", "贵阳一中（南）")["direction"] \
        == "贵阳一中方向"
    b292e_out = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_bus_b292_express", "direction_label": "小河平桥方向",
            "from_station": "太慈桥", "to_station": "四方河路口", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b292e_out["failedStep"] is None, f"B292 大站快车小河平桥方向应可计算：{b292e_out.get('error')}"
    assert b292e_out["segments"][0]["stops"] == ["太慈桥", "轨道皂角井站", "四方河路口"]
    assert b292e_out["segments"][0]["run"] == 12, "应跳过艺校立交②、凤凰翠堤并计入通过时间"
    b292e_back = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_bus_b292_express", "direction_label": "贵阳一中方向",
            "from_station": "四方河路口", "to_station": "艺校立交②", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b292e_back["failedStep"] is None, f"B292 大站快车贵阳一中方向应可计算：{b292e_back.get('error')}"
    assert b292e_back["segments"][0]["stops"] == [
        "四方河路口", "轨道皂角井站②", "凤凰翠堤", "艺校立交②",
    ]
    assert b292e_back["segments"][0]["run"] == 10, "应跳过轨道皂角井站并计入通过时间"
    b7_detail = call("api_line", "gy_brt_b7")["line"]
    assert set(b7_detail["directionSkips"]) == {"观府壹号方向", "轨道长江路方向"}
    assert "沙冲路" in b7_detail["directionSkips"]["轨道长江路方向"]
    assert "干休所" in b7_detail["directionSkips"]["观府壹号方向"]
    b7_forward = call("api_pick_direction", "gy_brt_b7", "轨道长江路站", "观府壹号")["direction"]
    assert b7_forward == "观府壹号方向"
    b7_backward = call("api_pick_direction", "gy_brt_b7", "观府壹号", "轨道长江路站")["direction"]
    assert b7_backward == "轨道长江路方向"
    b7_back_eval = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_brt_b7", "direction_label": "轨道长江路方向",
            "from_station": "玉厂路", "to_station": "轨道长江路站", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b7_back_eval["failedStep"] is None, f"B7 反向应可计算：{b7_back_eval.get('error')}"
    assert b7_back_eval["segments"][0]["stops"] == [
        "玉厂路", "沙冲路", "黔江路", "新寨路首末站②", "省建四公司",
        "沙冲东路口①", "珠江路北口", "轨道望城坡站", "兴隆珠江湾畔", "珠江路",
        "珠江路（南）", "轨道长江路站",
    ]
    b7_forward_eval = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_brt_b7", "direction_label": "观府壹号方向",
            "from_station": "轨道长江路站", "to_station": "玉厂路", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b7_forward_eval["segments"][0]["stops"] == [
        "轨道长江路站", "珠江路（南）", "珠江路口", "珠江路", "兴隆珠江湾畔",
        "轨道望城坡站", "珠江路北口", "沙冲东路口", "省建四公司", "上朝阳洞路",
        "干休所", "玉厂路",
    ]
    expected_b1 = [
        "贵阳北站", "阳关城市花园", "黔春路", "松花路", "五里冲",
        "兰花广场", "艺校立交", "玉厂路", "沙冲路",
    ]
    b1_direction = call("api_pick_direction", "gy_brt_b1", "贵阳北站", "沙冲路")["direction"]
    b1_result = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_brt_b1", "direction_label": b1_direction,
            "from_station": "贵阳北站", "to_station": "沙冲路", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b1_result["failedStep"] is None, f"B1 应可计算：{b1_result.get('error')}"
    assert b1_result["segments"][0]["stops"] == expected_b1
    b1_close_direction = call("api_pick_direction", "gy_brt_b1", "黔灵村", "贵阳北站")["direction"]
    b1_close = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_brt_b1", "direction_label": b1_close_direction,
            "from_station": "黔灵村", "to_station": "贵阳北站", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b1_close["segments"][0]["stops"] == ["黔灵村", "阳关城市花园（回程）", "贵阳北站"]
    b2_direction = call("api_pick_direction", "gy_brt_b2", "贵阳北站", "沙冲路")["direction"]
    b2_result = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_brt_b2", "direction_label": b2_direction,
            "from_station": "贵阳北站", "to_station": "沙冲路", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b2_result["failedStep"] is None, f"B2 应可计算：{b2_result.get('error')}"
    b2_stops = b2_result["segments"][0]["stops"]
    assert b2_stops[0] == "贵阳北站" and b2_stops[-1] == "沙冲路"
    assert "阳关城市花园（回程）" in b2_stops and "黔灵村" in b2_stops

    b3_line = call("api_line", "gy_brt_b3")["line"]
    b4_line = call("api_line", "gy_brt_b4")["line"]
    b3_stations = set(b3_line["stations"])
    b4_stations = set(b4_line["stations"])
    assert "水东路" in b3_stations and "尚礼南路（东）" not in b3_stations
    assert "升子岩" in b3_stations
    assert "水东路" not in b4_stations and "尚礼南路（东）" in b4_stations
    assert "升子岩" not in b4_stations
    b3_direction = call("api_pick_direction", "gy_brt_b3", "渔安公交枢纽", "中天未来中心")["direction"]
    b3_result = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_brt_b3", "direction_label": b3_direction,
            "from_station": "渔安公交枢纽", "to_station": "中天未来中心", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b3_result["failedStep"] is None, f"B3 应可计算：{b3_result.get('error')}"
    assert b3_result["segments"][0]["stops"] == [
        "渔安公交枢纽", "尚礼南路口", "尚礼南路", "尚礼东路", "水东路", "中天未来中心",
    ]
    b4_direction = call("api_pick_direction", "gy_brt_b4", "渔安公交枢纽", "中天未来中心")["direction"]
    b4_result = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_brt_b4", "direction_label": b4_direction,
            "from_station": "渔安公交枢纽", "to_station": "中天未来中心", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b4_result["failedStep"] is None, f"B4 应可计算：{b4_result.get('error')}"
    b4_stops = b4_result["segments"][0]["stops"]
    assert b4_stops[:3] == ["渔安公交枢纽", "尚礼南路口（回程）", "尚礼西路口"]
    assert b4_stops[-2:] == ["中天未来方舟", "中天未来中心"]
    for station in ("尚礼西路", "博学北路", "云岩区政务中心", "未来方舟", "云岩区政务中心（回程）", "博学北路（回程）"):
        assert station in b4_stops, f"B4 应停靠 {station}"
    assert "水东路" not in b4_stops and "升子岩" not in b4_stops
    # B5 / B6：同一环线的两个单向运行方向，单向停靠站不同
    b5_line = call("api_line", "gy_brt_b5")["line"]
    b6_line = call("api_line", "gy_brt_b6")["line"]
    b5_stations = set(b5_line["stations"])
    b6_stations = set(b6_line["stations"])
    assert "大十字" in b5_stations and "大十字①" not in b5_stations
    assert "轨道喷水池站" in b5_stations and "紫林庵（延安中路）" in b5_stations
    assert "大十字①" in b6_stations and "大十字" not in b6_stations
    assert "甲秀北路（中）" in b6_stations and "轨道喷水池站" not in b6_stations
    assert "紫林庵" in b5_stations and "紫林庵" in b6_stations
    b5_result_line = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_brt_b5", "direction_label": "单向环行",
            "from_station": "贵惠路口", "to_station": "紫林庵", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b5_result_line["failedStep"] is None
    assert b5_result_line["segments"][0]["stops"] == [
        "贵惠路口", "文化路口", "市一医②", "大十字", "喷水池②",
        "轨道喷水池站", "紫林庵（延安中路）", "紫林庵",
    ]
    b6_result_line = call("api_evaluate", json.dumps({
        "city": "贵阳",
        "steps": [{
            "line_id": "gy_brt_b6", "direction_label": "单向环行",
            "from_station": "紫林庵", "to_station": "贵惠路口", "manual": False,
        }],
    }, ensure_ascii=False))
    assert b6_result_line["failedStep"] is None, f"B6 应可计算：{b6_result_line.get('error')}"
    b6_segment = b6_result_line["segments"][0]["stops"]
    assert b6_segment[1:] == ["喷水池③", "大十字①", "市一医②", "文化路口", "贵惠路口"]
    alias_groups = {frozenset(group) for group in city["city"]["aliasGroups"]}
    assert frozenset(("尚礼南路口", "尚礼南路口（回程）")) in alias_groups
    assert frozenset(("云岩区政务中心", "云岩区政务中心（回程）")) in alias_groups
    assert frozenset(("贵阳北站", "贵阳北站（回程）")) in alias_groups
    assert frozenset(("观山开磷城", "观山开磷城（回程）")) in alias_groups

    hints = call("api_transfer_hints", "贵阳北站", "")
    systems = {item["system"]: item for item in hints["stationSystems"]}
    assert systems["国家铁路系统"]["station"] == "贵阳北"
    assert {hint["id"] for hint in hints["hints"]} >= {"gy_m1", "gy_brt_b1", "gy_brt_b2"}
    rail_hints = call("api_transfer_hints", "贵阳火车站", "")
    rail_systems = {item["system"]: item for item in rail_hints["stationSystems"]}
    assert rail_systems["国家铁路系统"]["station"] == "贵阳"
    shachong = call("api_transfer_hints", "沙冲路", "")
    assert {hint["id"] for hint in shachong["hints"]} >= {"gy_m1", "gy_brt_b1", "gy_brt_b2"}
    print("[√] 贵阳：1／2／3 号线、S1 线、B1～B8 与 B224／B234／B236／B247／B259／B262／B267／B272／B292 公交"
          "（含 B292 大站快车）、环线铁路，转乘国家铁路 / 贵阳城际")


def check_routes() -> None:
    """智能规划：前往车站 / 乘坐线路两种模式都能给出可计算的方案。"""
    city = call("api_load_city", "上海")
    lines = [
        ln for ln in city["lines"]
        if not ln.get("ring") and ln["stationCount"] >= 5 and not ln["name"].endswith("支线")
    ]
    assert len(lines) >= 2, "智能规划测试需要至少两条非环线线路"
    first = call("api_line", lines[0]["id"])["line"]
    second = call("api_line", lines[1]["id"])["line"]
    origin = first["stations"][0]
    target = second["stations"][-1]
    assert origin != target, "测试起点与终点不应相同"

    params = {"mode": "station", "origin": origin, "target": target, "transferWalk": 5, "limit": 5}
    plans = call("api_plan_routes", json.dumps(params, ensure_ascii=False))["plans"]
    assert plans, "前往车站模式应给出方案"
    for plan in plans:
        assert plan["transfers"] + plan["systemTransfers"] == max(0, len(plan["legs"]) - 1), "换乘与转乘之和应与乘车段数一致"
        assert abs(plan["minutes"] - sum(leg["run"] + leg["walk"] for leg in plan["legs"])) < 0.3
        evaluated = call("api_evaluate", json.dumps({"city": "上海", "steps": plan["steps"]}, ensure_ascii=False))
        assert evaluated["failedStep"] is None, f"方案步骤应可被内核计算：{evaluated.get('error')}"
    print(f"[√] 智能规划（前往车站）：{origin} → {target}，{len(plans)} 个方案，"
          f"推荐 {plans[0]['minutes']} 分钟 / 换乘 {plans[0]['transfers']} 次")

    params = {"mode": "line", "origin": origin, "target": second["id"], "transferWalk": 5, "limit": 5}
    plans = call("api_plan_routes", json.dumps(params, ensure_ascii=False))["plans"]
    assert plans, "乘坐线路模式应给出方案"
    for plan in plans:
        assert plan["legs"][-1]["lineId"] == second["id"], "方案最后一段应乘坐所选线路"
        assert abs(plan["minutes"] - sum(leg["run"] + leg["walk"] for leg in plan["legs"])) < 0.3
    print(f"[√] 智能规划（乘坐线路）：{second['name']}，{len(plans)} 个方案，"
          f"推荐 {plans[0]['minutes']} 分钟 / 换乘 {plans[0]['transfers']} 次")

    # 环线允许同站起终点表示单方向完整乘坐一圈，并可经首尾相接处到达下一站
    ring_summary = next(ln for ln in city["lines"] if ln["id"] == "sh_m4")
    ring = call("api_line", ring_summary["id"])["line"]
    ring_origin = ring["stations"][0]
    ring_plans = call("api_plan_routes", json.dumps({
        "mode": "line", "origin": ring_origin, "target": ring["id"], "limit": 5,
    }, ensure_ascii=False))["plans"]
    assert ring_plans, "从环线闭合站出发应能规划乘坐环线"
    for plan in ring_plans:
        ring_legs = [leg for leg in plan["legs"] if leg["lineId"] == ring["id"]]
        assert len(ring_legs) == 1, "每个乘坐线路方案应只乘坐所选线路的一个方向"
        assert len(ring_legs[0]["stops"]) == len(ring["stations"]), "环线一圈应经过去重后的全线车站并回到起点"
        evaluated = call("api_evaluate", json.dumps({
            "city": "上海", "steps": plan["steps"],
        }, ensure_ascii=False))
        assert evaluated["failedStep"] is None, f"环线方案应可被计算：{evaluated.get('error')}"
    print(f"[√] 智能规划（环线）：{ring_origin} 出发可单向乘坐一圈并通过行程校验")

    cross_closure = call("api_plan_routes", json.dumps({
        "mode": "station", "origin": "上海体育馆", "target": "虹桥路", "limit": 5,
    }, ensure_ascii=False))["plans"]
    closure_plan = next((
        plan for plan in cross_closure
        if plan["legs"][0]["lineId"] == ring["id"]
        and plan["legs"][0]["stops"][:3] == ["上海体育馆", "宜山路", "虹桥路"]
    ), None)
    assert closure_plan, "应能经宜山路闭合站跨越线路站表首尾"
    evaluated = call("api_evaluate", json.dumps({
        "city": "上海", "steps": closure_plan["steps"],
    }, ensure_ascii=False))
    assert evaluated["failedStep"] is None, f"跨越环线闭合站的方案应可计算：{evaluated.get('error')}"
    print("[√] 智能规划：上海体育馆可经宜山路跨越4号线站表首尾到达虹桥路")

    same = json.loads(web_api.api_plan_routes(json.dumps({
        "mode": "station", "origin": origin, "target": origin,
    }, ensure_ascii=False)))
    assert not same["ok"] and same["error"], "起点与终点相同时应返回错误"


def check_express() -> None:
    """快车（大站快车）在数据库 JSON 中定义，规划与记录都能识别。"""
    city = call("api_city_json", "上海")["city"]
    target = next(ln for ln in city["lines"] if len(ln["stations"]) >= 6)
    stations = target["stations"]
    express_stops = [stations[0], stations[2], stations[-1]]
    doc = json.loads(json.dumps(city, ensure_ascii=False))
    for ln in doc["lines"]:
        if ln["id"] == target["id"]:
            ln["express"] = [{
                "id": "rapid",
                "name": "大站车",
                "stops": express_stops,
                "section_minutes": [],
                "skip_minutes": 0.4,
                "headway_text": "高峰 20 分钟一班",
            }]

    check = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert check["ok"] and check["valid"], f"含快车服务的城市数据应通过校验：{check.get('errors')}"
    print(f"[√] 快车数据校验通过：{target['name']} 的「大站车」停 {len(express_stops)} 站")

    bad = json.loads(json.dumps(doc, ensure_ascii=False))
    for ln in bad["lines"]:
        if ln["id"] == target["id"]:
            ln["express"][0]["stops"] = [stations[-1], stations[0]]
    bad_check = call("api_validate_city", json.dumps(bad, ensure_ascii=False))
    assert not bad_check["valid"], "停靠站顺序倒置应被校验拦下"
    print("[√] 快车停靠站乱序会被校验拦下")

    # 写入数据目录并重新加载城市，验证规划内核端到端识别快车
    data_path = Path(web_api.DATA_DIR) / "上海.json"
    original = data_path.read_text(encoding="utf-8")
    try:
        data_path.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")
        call("api_load_city", "上海")
        line_id = target["id"]
        normal = call("api_evaluate", json.dumps({
            "name": "t", "city": "上海", "steps": [{
                "line_id": line_id, "direction_label": target["directions"][0]["label"],
                "from_station": stations[0], "to_station": stations[-1], "manual": False,
            }],
        }, ensure_ascii=False))["segments"][0]
        rapid = call("api_evaluate", json.dumps({
            "name": "t", "city": "上海", "steps": [{
                "line_id": line_id, "direction_label": target["directions"][0]["label"],
                "from_station": stations[0], "to_station": stations[-1], "manual": False, "service": "rapid",
            }],
        }, ensure_ascii=False))["segments"][0]
        assert rapid["serviceName"] == "大站车", f"应返回车种名，实际 {rapid.get('serviceName')}"
        assert rapid["stopCount"] < normal["stopCount"], "快车停站数应少于各站停"
        assert rapid["run"] < normal["run"], "快车运行时长应短于各站停"
        assert rapid["headway"] == "高峰 20 分钟一班", f"应使用快车自己的班次文字，实际 {rapid['headway']}"
        assert [s for s in rapid["stops"]] == express_stops, f"快车经停站应为 {express_stops}，实际 {rapid['stops']}"
        print(f"[√] 快车识别：{rapid['stopCount']} 站 / {rapid['run']} 分钟，"
              f"普通车 {normal['stopCount']} 站 / {normal['run']} 分钟")

        reach = call("api_reachable_any", line_id, stations[0], "rapid")["stations"]
        assert reach and all(s in express_stops for s in reach), f"快车可达站应只在停靠站内，实际 {reach}"
        direction = call("api_pick_direction", line_id, stations[0], stations[-1], "rapid")["direction"]
        assert direction, "快车应能自动判定方向"
        print(f"[√] 快车可达站与方向判定正常（{direction}）")

        # 规划与记录 JSON 结构互通：记录字段（起止时间等）不影响内核计算
        record_like = call("api_evaluate", json.dumps({
            "kind": "record", "version": 2, "name": "记录", "city": "上海",
            "fields": [{"label": "天气", "value": "晴"}],
            "steps": [{
                "line_id": line_id, "direction_label": direction,
                "from_station": stations[0], "to_station": stations[-1], "manual": False,
                "start_time": "07:30", "end_time": "08:00", "train_no": "1234",
                "train_model": "A 型车", "extras": [{"label": "座位号", "value": "1-2"}],
            }],
        }, ensure_ascii=False))
        assert record_like["ok"] and record_like["evaluatedSteps"] == 1, "记录格式的方案应能被内核计算"
        assert record_like["totals"]["run"] > 0
        print("[√] 运转记录格式（含起止时间与自定义字段）可直接被内核计算")
    finally:
        data_path.write_text(original, encoding="utf-8")
        call("api_load_city", "上海")

    check_direction_stops()
    check_station_systems()

    print("\n全部检查通过。")
    return 0


def check_direction_stops() -> None:
    """上下行停靠站不一致：按方向计算时长与经停站，穿越不服务站但不作为终点。"""
    call("api_load_city", "北京")
    line = call("api_line", "bj_msdjc")["line"]
    stops = line["directionSkips"]
    assert set(stops) == {"2号航站楼方向", "北新桥方向"}, f"首都机场线应有两个方向的停靠表：{stops}"
    assert stops["北新桥方向"] == ["2号航站楼", "三元桥", "东直门", "北新桥"], \
        f"北新桥方向应跳过 3号航站楼，实际 {stops['北新桥方向']}"

    def ride(direction: str, origin: str, target: str) -> dict:
        payload = {
            "city": "北京",
            "steps": [{
                "line_id": "bj_msdjc", "direction_label": direction,
                "from_station": origin, "to_station": target, "manual": False,
            }],
        }
        res = call("api_evaluate", json.dumps(payload, ensure_ascii=False))
        assert res["ok"], f"{origin} → {target}（{direction}）应可计算：{res.get('error')}"
        return res["segments"][0]

    outbound = ride("2号航站楼方向", "北新桥", "2号航站楼")
    inbound = ride("北新桥方向", "2号航站楼", "北新桥")
    assert outbound["stops"] == ["北新桥", "东直门", "三元桥", "3号航站楼", "2号航站楼"], \
        f"2号航站楼方向应停靠全部车站，实际 {outbound['stops']}"
    assert inbound["stops"] == ["2号航站楼", "三元桥", "东直门", "北新桥"], \
        f"北新桥方向不应停靠 3号航站楼，实际 {inbound['stops']}"
    assert len(outbound["stops"]) == 5 and len(inbound["stops"]) == 4

    blocked = call("api_evaluate", json.dumps({
        "city": "北京",
        "steps": [{
            "line_id": "bj_msdjc", "direction_label": "北新桥方向",
            "from_station": "3号航站楼", "to_station": "北新桥", "manual": False,
        }],
    }, ensure_ascii=False))
    assert blocked["evaluatedSteps"] == 0 and blocked["failedStep"] == 0, "北新桥方向不应在 3号航站楼办客"
    assert "不停靠" in blocked["error"], f"应提示该方向不停靠：{blocked['error']}"

    # 智能规划可以让列车穿过不服务站，但不能在该站上下车
    plan = call("api_plan_routes", json.dumps({
        "origin": "2号航站楼", "target": "东直门", "mode": "station", "limit": 1,
    }, ensure_ascii=False))
    assert plan["ok"] and plan["plans"], f"2号航站楼 应能直达 东直门：{plan.get('error')}"
    assert plan["plans"][0]["legs"][0]["stops"] == ["2号航站楼", "三元桥", "东直门"], \
        f"应穿过 3号航站楼但不停靠：{plan['plans'][0]['legs'][0]['stops']}"
    no_plan = json.loads(web_api.api_plan_routes(json.dumps({
        "origin": "3号航站楼", "target": "东直门", "mode": "station", "limit": 1,
    }, ensure_ascii=False)))
    assert not no_plan["ok"], "3号航站楼 不在北新桥方向停靠，不应规划出反向方案"

    # 详情接口按方向给出站表（含区间分钟），供线路库分方向展示
    assert line["directionSplit"] is True, "首都机场线上下行停靠站不一致，应标记 directionSplit"
    tables = line["directionStops"]
    assert [row["label"] for row in tables] == ["2号航站楼方向", "北新桥方向"], \
        f"应按方向给出两份站表：{[row['label'] for row in tables]}"
    outbound_dir, inbound_dir = tables
    assert [row["station"] for row in outbound_dir["stops"]] == outbound["stops"]
    assert [row["station"] for row in inbound_dir["stops"]] == inbound["stops"]
    assert inbound_dir["skipped"] == ["3号航站楼"], f"北新桥方向应跳过 3号航站楼：{inbound_dir['skipped']}"
    assert inbound_dir["stops"][-1]["minutes"] == 0, "末站之后不应再有区间时长"
    assert round(sum(row["minutes"] for row in outbound_dir["stops"]), 1) == \
        round(sum(line["travelMinutes"]), 1), "分方向站表的区间时长合计应等于全线运行时长"
    plain = call("api_line", "bj_m2")
    assert plain["line"].get("directionSplit") is False, "站站停线路不应出现分方向站表"

    # 只声明一个方向时，另一方向按站表停靠全部车站
    call("api_load_city", "武汉")
    tram = call("api_line", "wh_tram_t1")["line"]
    assert tram["directionSplit"] is True, "有轨电车T1 上下行停靠站不一致"
    by_label = {row["label"]: row for row in tram["directionStops"]}
    hz_stops = [row["station"] for row in by_label["华中大方向"]["stops"]]
    assert hz_stops == [name for name in reversed(tram["stations"]) if name in set(hz_stops)], \
        f"已声明的方向应按站表逆序展示：{hz_stops}"
    assert set(by_label["华中大方向"]["skipped"]) == set(tram["stations"]) - set(hz_stops), \
        "跳过车站应为站表里本方向不服务的车站"
    assert [row["station"] for row in by_label["佛祖岭方向"]["stops"]] == list(tram["stations"]), \
        "未声明的方向应按站表停靠全部车站"
    assert by_label["佛祖岭方向"]["skipped"] == [], "未声明的方向不跳站"

    print(f"[√] 上下行停靠站：正向 {len(outbound['stops'])} 站 / 反向 {len(inbound['stops'])} 站，"
          "反向不停靠的车站无法上下车，智能规划可穿过但不停靠；"
          "详情接口按方向给出站表（含跳过车站与区间分钟）")


def check_station_systems() -> None:
    """强互通系统：只登记站名的城际 / 国铁系统出现在转乘提示中，不进入线路库。"""
    city = call("api_load_city", "珠江三角洲")
    systems = {item["name"]: item for item in city["city"]["stationSystems"]}
    assert systems["广东城际系统"]["type"] == "intercity", "广东城际系统应以 intercity 类型登记"
    assert systems["国家铁路系统"]["type"] == "national_rail", "国家铁路系统应以 national_rail 类型登记"
    assert all(line["system"] not in systems for line in city["lines"]), "强互通系统不应出现在线路库中"

    hints = call("api_transfer_hints", "广州南站", "gz_m2")
    names = {item["system"]: item for item in hints["stationSystems"]}
    assert names["广东城际系统"]["station"] == "广州南", f"应提示转乘广东城际系统的广州南站：{names}"
    assert names["国家铁路系统"]["typeLabel"] == "国家铁路", "国铁系统提示应带类型文字"
    assert not any(hint.get("system") in names for hint in hints["hints"]), "强互通系统不应作为可乘坐线路返回"

    dongguan = call("api_city_json", "东莞")["city"]
    stations = {s for line in dongguan["lines"] for s in line["stations"]}
    transfer_names = {
        endpoint["station"] for pair in dongguan["transfers"] for endpoint in pair
        if endpoint["station"] not in stations
    }
    declared = set(dongguan["station_systems"]["广东城际系统"]["stations"])
    assert transfer_names <= declared, \
        f"无所属系统的转乘站应全部登记为广东城际系统：{transfer_names - declared}"

    # 同站异名的写法同样要继承国铁提示（汉口站北广场 → 汉口火车站 → 国铁汉口）
    call("api_load_city", "武汉")
    wuhan_hints = call("api_transfer_hints", "汉口站北广场", "")
    wuhan_names = {item["system"]: item for item in wuhan_hints["stationSystems"]}
    assert wuhan_names["国家铁路系统"]["station"] == "汉口", \
        f"异名车站应继承国铁转乘提示：{wuhan_names}"
    print("[√] 强互通系统：转乘提示可用、不进线路库，珠三角无所属系统的转乘站已登记为广东城际系统")


if __name__ == "__main__":
    raise SystemExit(main())
