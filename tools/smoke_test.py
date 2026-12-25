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
from transit_planner.core.models import merge_transfer_groups, transfer_merge_clusters  # noqa: E402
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
    assert info.get("cityFiles", {}).get("廊坊") == "北京", "廊坊应复用北京的数据文件"
    assert info.get("cityFiles", {}).get("嘉兴") == "嘉兴", "嘉兴应映射到独立数据文件"
    assert info.get("cityFiles", {}).get("南昌") == "南昌", "南昌应映射到独立数据文件"
    assert info.get("cityFiles", {}).get("厦门") == "厦门", "厦门应映射到独立数据文件"
    assert info.get("cityFiles", {}).get("绍兴") == "绍兴", "绍兴应映射到独立数据文件"
    assert "杭州-绍兴" in info["combinedCities"], "应注册杭州-绍兴同城组合"
    print("[√] 城市文件映射：广州 / 佛山 → 广州-佛山.json")

    # 数据工坊：读取原始 JSON → 内核校验 → 故意制造错误
    raw = call("api_city_json", "上海")
    assert raw["fileName"] == "上海.json" and raw["city"]["city"] == "上海"
    checked = call("api_validate_city", json.dumps(raw["city"], ensure_ascii=False))
    assert checked["valid"] and checked["stats"]["lines"] == len(raw["city"]["lines"])
    rapid_bus = next(line for line in raw["city"]["lines"] if line["id"] == "sh_bus_71")
    assert rapid_bus["color"] == "#54C0FF", "上海中运量71路应使用统一快速公交标志色"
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
    check_wuxi()
    check_wenzhou()
    check_hangzhou()
    check_nanchang()
    check_xiamen()
    check_hongkong()
    check_macao()
    check_jinan()
    check_opening_20261225()
    check_chengdu()
    check_color2_direction_and_transfer_merge()
    check_jiaxing()
    check_shaoxing()
    check_luoyang()
    check_xuzhou()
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

    shenzhen_hongkong = call("api_load_city", "深圳-香港")
    assert shenzhen_hongkong["city"]["combined"], "深圳-香港应以同城组合模式加载"
    assert shenzhen_hongkong["city"]["parts"] == ["深圳", "香港"]
    for station, line_id, other_line_id, transfer_station in (
        ("落馬洲", "hk_m_eastrail_branch", "szn_m4", "福田口岸"),
        ("罗湖", "szn_m1", "hk_m_eastrail", "羅湖"),
    ):
        hints = call("api_transfer_hints", station, line_id)["hints"]
        assert any(
            item["id"] == other_line_id and item["transfer"]
            and item["transferStation"] == transfer_station
            for item in hints
        ), f"{station} 应可跨城转乘至 {transfer_station}"
    print("[√] 深圳-香港同城组合：落馬洲↔福田口岸、羅湖↔罗湖可跨城转乘")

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
    configured_transfer_groups = set()
    suzhou_rail_systems = set(suzhou_doc.get("station_systems") or {})
    for group in suzhou_doc["transfers"]:
        pairs = frozenset(
            (endpoint["station"], endpoint["system"])
            for endpoint in group
            if endpoint["system"] not in suzhou_rail_systems
        )
        if len(pairs) > 1:
            configured_transfer_groups.add(pairs)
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
    for station, line_id, intercity_station in (
        ("机场", "szn_m11", "深圳机场"),
        ("机场北", "szn_m11", "深圳机场北"),
    ):
        station_systems = call("api_transfer_hints", station, line_id)["stationSystems"]
        assert any(
            item["system"] == "广东城际系统" and item["station"] == intercity_station
            for item in station_systems
        ), f"深圳{station}应提示转乘广东城际{intercity_station}"
    print("[√] 苏州11号线缩至唯亭—花桥，深圳8号线并入2/8号线；深圳机场/机场北可转乘广东城际")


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


def check_wuxi() -> None:
    """无锡地铁1/S1、2、3、4号线：验证站序、统一班距、区间及换乘。"""
    doc = call("api_city_json", "无锡")["city"]
    check = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert check["valid"], f"无锡线路数据应通过校验：{check['errors']}"
    assert doc["systems"] == ["无锡地铁系统"], "无锡应登记一个地铁系统"
    city = call("api_load_city", "无锡")
    assert city["city"]["lineCount"] == 4, "无锡应有四条地铁线路"
    lines = {line["id"]: line for line in city["lines"]}
    line = lines["wx_m1"]
    line2 = lines["wx_m2"]
    line3 = lines["wx_m3"]
    line4 = lines["wx_m4"]
    assert line["type"] == "metro" and line["color"] == "#DA0A17" and line["stationCount"] == 36
    assert line["firstTrain"] == "06:00" and line["lastTrain"] == "22:30"
    assert line2["type"] == "metro" and line2["color"] == "#01A63C" and line2["stationCount"] == 21
    assert line2["headwayText"] == "高峰4分钟一班 / 平峰8分钟一班"
    assert line2["firstTrain"] == "06:00" and line2["lastTrain"] == "22:30"
    assert line3["type"] == "metro" and line3["color"] == "#11B2CB" and line3["stationCount"] == 21
    assert line3["firstTrain"] == "06:00" and line3["lastTrain"] == "22:30"
    assert line4["type"] == "metro" and line4["color"] == "#B14CC1" and line4["stationCount"] == 24
    assert line4["firstTrain"] == "06:00" and line4["lastTrain"] == "22:30"
    assert all(
        line["headwayText"] == "高峰4分钟一班 / 平峰8分钟一班"
        for line in (line, line2, line3, line4)
    ), "无锡四条地铁线路班距应统一为高峰4分钟、平峰8分钟"
    stations = doc["lines"][0]["stations"]
    assert stations[0] == "南方泉" and stations[-1] == "江阴外滩"
    assert stations[26] == "堰桥", "堰桥应为分段区间时长的分界站"
    assert doc["lines"][0]["travel_minutes"][:26] == [3.0] * 26
    assert doc["lines"][0]["travel_minutes"][26:] == [6.0] * 9
    result = call("api_evaluate", json.dumps({
        "city": "无锡",
        "steps": [{
            "line_id": "wx_m1", "direction_label": "江阴外滩方向",
            "from_station": "堰桥", "to_station": "江阴外滩", "manual": False,
        }],
    }, ensure_ascii=False))
    assert result["failedStep"] is None and result["segments"][0]["run"] == 54, \
        "堰桥至江阴外滩应按9段、每段6分钟计算"
    assert doc["lines"][1]["stations"] == [
        "梅园开原寺", "荣巷", "小桃源", "河埒口", "大王基", "梁溪大桥", "五爱广场",
        "三阳广场", "东林广场", "上马墩", "靖海", "广益", "柏庄", "东亭", "庄桥",
        "云林", "九里河公园", "查桥", "映月湖公园", "迎宾广场", "无锡东站",
    ], "无锡地铁2号线站序应与提供的清单一致"
    assert doc["lines"][1]["travel_minutes"] == [3.0] * 20
    assert doc["lines"][2]["stations"] == [
        "苏庙", "钱桥", "龙山梢", "石门路", "盛岸", "吴桥", "北栅口", "无锡火车站",
        "广瑞", "靖海", "东风", "叙丰", "太湖花园", "新光路", "旺庄路", "黄山路",
        "高浪东路", "周泾巷", "无锡新区站", "长江南路", "硕放机场",
    ], "无锡地铁3号线站序应与提供的清单一致"
    assert doc["lines"][2]["color"] == "#11B2CB"
    assert doc["lines"][2]["travel_minutes"] == [3.0] * 20
    assert doc["lines"][3]["stations"] == [
        "刘潭", "广石路", "黄巷", "盛岸", "惠山古镇", "青山湾荣院", "河埒口",
        "西园弄", "体育中心", "夏家边", "蠡湖大桥", "大剧院", "五湖大道", "周新苑",
        "市民中心", "吴都路", "丰润道", "博览中心",
        "瑞景道", "华庄", "交响音乐厅", "新安", "无锡新区", "锡士路",
    ], "无锡地铁4号线站序应与提供的清单一致"
    assert doc["lines"][3]["directions"][0]["label"] == "锡士路方向"
    assert doc["lines"][3]["travel_minutes"] == [3.0] * 23
    interchange_hints = {
        hint["id"]: hint
        for hint in call("api_transfer_hints", "三阳广场", "wx_m1")["hints"]
    }
    assert "wx_m2" in interchange_hints and not interchange_hints["wx_m2"]["transfer"], \
        "三阳广场应支持1/S1号线与2号线同站换乘"
    interchange_hints = {
        hint["id"]: hint
        for hint in call("api_transfer_hints", "靖海", "wx_m2")["hints"]
    }
    assert "wx_m3" in interchange_hints and not interchange_hints["wx_m3"]["transfer"], \
        "靖海应支持2、3号线同站换乘"
    for station, source_line in (
        ("刘潭", "wx_m1"),
        ("盛岸", "wx_m3"),
        ("河埒口", "wx_m2"),
        ("市民中心", "wx_m1"),
    ):
        interchange_hints = {
            hint["id"]: hint
            for hint in call("api_transfer_hints", station, source_line)["hints"]
        }
        assert "wx_m4" in interchange_hints and not interchange_hints["wx_m4"]["transfer"], \
            f"{station} 应支持无锡地铁4号线同站换乘"
    for station, rail_station in (
        ("无锡火车站", "无锡"),
        ("江阴高铁站", "江阴"),
        ("无锡东站", "无锡东"),
        ("无锡新区站", "无锡新区"),
    ):
        systems = {
            item["system"]: item
            for item in call("api_transfer_hints", station, "")["stationSystems"]
        }
        assert systems["国家铁路系统"]["station"] == rail_station, \
            f"{station} 应提示转乘国家铁路 {rail_station}"
    print("[√] 无锡：1/S1、2、3、4号线共102站，班距统一为高峰4/平峰8分钟，4站可转乘国家铁路")


def check_wenzhou() -> None:
    """温州S1、S2线和快速公交B1、B3、B5、B6、B8：验证方向停站与跨系统换乘。"""
    doc = call("api_city_json", "温州")["city"]
    check = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert check["valid"], f"温州线路数据应通过校验：{check['errors']}"
    assert doc["systems"] == ["市域铁系统", "快速公交系统"], "温州应登记市域铁与快速公交系统"
    city = call("api_load_city", "温州")
    assert city["city"]["lineCount"] == 7, "温州应有S1、S2线和B1、B3、B5、B6、B8路"
    lines = {line["id"]: line for line in city["lines"]}
    line = lines["wz_s1"]
    line2 = lines["wz_s2"]
    bus = lines["wz_bus_b1"]
    bus3 = lines["wz_bus_b3"]
    bus5 = lines["wz_bus_b5"]
    bus6 = lines["wz_bus_b6"]
    bus8 = lines["wz_bus_b8"]
    assert line["id"] == "wz_s1" and line["type"] == "suburban"
    assert line["color"] == "#025CA7" and line["stationCount"] == 18
    assert line["headwayText"] == "高峰5分钟一班 / 平峰8分钟一班"
    assert line["firstTrain"] == "06:30" and line["lastTrain"] == "21:30"
    assert doc["lines"][0]["stations"] == [
        "双瓯大道", "瓯华", "瓯江口", "灵昆", "机场", "永中", "奥体中心", "瑶溪",
        "科技城", "龙腾路", "三垟湿地", "惠民路", "龙霞路", "德政", "新桥", "动车南站",
        "潘桥", "桐岭",
    ], "温州S1线站序应与提供的清单一致"
    assert doc["lines"][0]["travel_minutes"] == [3.0] * 17
    assert line2["type"] == "suburban" and line2["color"] == "#D0101E"
    assert line2["stationCount"] == 20
    assert line2["headwayText"] == "高峰5分钟一班 / 平峰8分钟一班"
    assert line2["firstTrain"] == "06:30" and line2["lastTrain"] == "21:30"
    assert doc["lines"][1]["stations"] == [
        "清东路", "旭阳路", "万岙", "盐盆", "新望", "翁垟", "柳市东", "灵昆", "机场",
        "永兴", "沙城", "天河", "海城", "鲍田", "大典下", "汀田", "莘塍", "上望",
        "上东路", "东山",
    ], "温州S2线站序应与提供的清单一致"
    assert doc["lines"][1]["travel_minutes"] == [3.0] * 19
    assert bus3["type"] == "bus" and bus3["color"] == "#54C0FF"
    assert bus3["firstTrain"] == "06:00" and bus3["lastTrain"] == "19:30"
    assert bus3["stationCount"] == 36
    bus3_detail = call("api_line", "wz_bus_b3")["line"]
    assert bus3_detail["directionSplit"] is True, "温州B3路应识别为上下行停靠站不一致"
    bus3_split = {row["label"]: row for row in bus3_detail["directionStops"]}
    outbound = [
        "温州北站公交枢纽", "金色嘉园", "千石村", "三江港头", "江宁锦苑", "中心大道口",
        "三江大道口", "江东大道口", "三江立体城购物中心", "三江立体城", "中心大道长岙路",
        "瓯越大桥北入口", "江滨西路口", "灰桥", "文景花苑", "蒲鞋市农贸市场",
        "市体育中心西", "桥儿头", "南浦桥", "南浦大厦", "南浦小学南校区", "王子花苑",
        "瓯江大厦", "月落垟", "东垟", "梧田河庄", "瓯越大道瓯海大道", "温州中学",
        "瓯越大道南湖路（横港头）", "三垟湿地西", "上蔡东", "附一医南白象院区东",
        "附一医南白象院区公交客运枢纽",
    ]
    inbound = [
        "附一医南白象院区公交客运枢纽", "附一医南白象院区东", "上蔡北", "三垟湿地西",
        "瓯越大道南湖路（横港头）", "温州中学", "梧田河庄", "东垟", "月落垟",
        "汽车南站西", "南浦小学南校区", "南浦大厦", "南浦桥", "桥儿头", "市体育中心西",
        "蒲鞋市农贸市场", "文景花苑", "灰桥", "车站大道北口", "中心大道长岙路",
        "三江立体城", "三江立体城购物中心", "江东大道口", "三江大道口", "中心大道口",
        "江宁锦苑", "三江港头", "千石村", "金色嘉园", "温州北站公交枢纽",
    ]
    outbound_stops = bus3_split["附一医南白象院区公交客运枢纽方向"]["stops"]
    inbound_stops = bus3_split["温州北站公交枢纽方向"]["stops"]
    assert [stop["station"] for stop in outbound_stops] == outbound
    assert [stop["station"] for stop in inbound_stops] == inbound
    assert all(stop["minutes"] > 0 for stop in outbound_stops[:-1])
    assert all(stop["minutes"] > 0 for stop in inbound_stops[:-1])
    assert outbound_stops[-1]["minutes"] == inbound_stops[-1]["minutes"] == 0
    assert set(bus3_split["附一医南白象院区公交客运枢纽方向"]["skipped"]) == {
        "汽车南站西", "车站大道北口", "上蔡北",
    }
    assert set(bus3_split["温州北站公交枢纽方向"]["skipped"]) == {
        "瓯越大桥北入口", "江滨西路口", "王子花苑", "瓯江大厦",
        "瓯越大道瓯海大道", "上蔡东",
    }
    blocked_b3 = call("api_evaluate", json.dumps({
        "city": "温州",
        "steps": [{
            "line_id": "wz_bus_b3", "direction_label": "温州北站公交枢纽方向",
            "from_station": "上蔡东", "to_station": "温州北站公交枢纽", "manual": False,
        }],
    }, ensure_ascii=False))
    assert blocked_b3["failedStep"] == 0 and "不停靠" in (blocked_b3.get("error") or ""), \
        "温州B3路北站方向不应停靠上蔡东"
    assert bus5["type"] == "bus" and bus5["color"] == "#54C0FF"
    assert bus5["firstTrain"] == "06:00" and bus5["lastTrain"] == "21:00"
    assert bus5["stationCount"] == 48
    bus5_detail = call("api_line", "wz_bus_b5")["line"]
    assert bus5_detail["directionSplit"] is True, "温州B5路应识别为上下行停靠站不一致"
    bus5_split = {row["label"]: row for row in bus5_detail["directionStops"]}
    outbound_b5 = [
        "火车南站公交枢纽", "鑫汇家园", "娄桥街道办事处",
        "景屿路南（瓯海眼镜小镇品牌街东）", "商汇路", "下洋桥", "瓯海区行政中心东",
        "半塘街北", "六虹锦苑", "温州科技职业学院", "六虹桥路永庆街", "市中医院六虹桥院区",
        "金会昌家园南", "划龙桥路过境路", "划龙桥路吴桥路", "东屿路", "南塘大桥",
        "南浦六区", "南浦二区", "龙野花园", "交行广场东", "市图书馆", "温州大剧院西",
        "府东路", "新城站", "温州广播电视中心", "汤家桥", "市交运集团", "上江",
        "汇金锦园", "屿田", "造船厂", "天鹅湖住宅区北", "状元", "前岩", "白楼下东",
        "南洋桥", "附二医龙湾院区北", "科技城双创新天地", "附二医康复中心", "龙湾一小北",
        "海棠湾东", "龙海景苑西", "万康锦园东", "万达广场东", "S1奥体中心",
        "S1奥体中心首末站",
    ]
    inbound_b5 = [
        "S1奥体中心首末站", "S1奥体中心", "万达广场东", "万康锦园东", "龙海景苑西",
        "海棠湾东", "龙湾一小北", "附二医康复中心", "科技城双创新天地", "附二医龙湾院区北",
        "南洋桥", "白楼下东", "前岩", "状元", "天鹅湖住宅区北", "造船厂", "屿田",
        "汇金锦园", "上江", "市交运集团", "汤家桥", "温州广播电视中心", "新城站", "府东路",
        "市图书馆", "交行广场东", "龙野花园", "南浦二区", "南浦六区", "南塘大桥",
        "划龙桥路吴桥路", "六虹桥路过境路", "金会昌家园南", "市中医院六虹桥院区",
        "六虹桥路永庆街", "温州科技职业学院", "六虹锦苑", "半塘街北", "瓯海区行政中心东",
        "下洋桥", "商汇路", "景屿路南（瓯海眼镜小镇品牌街东）", "娄桥街道办事处",
        "鑫汇家园", "火车南站公交枢纽",
    ]
    outbound_b5_stops = bus5_split["S1奥体中心首末站方向"]["stops"]
    inbound_b5_stops = bus5_split["火车南站公交枢纽方向"]["stops"]
    assert [stop["station"] for stop in outbound_b5_stops] == outbound_b5
    assert [stop["station"] for stop in inbound_b5_stops] == inbound_b5
    assert set(bus5_split["S1奥体中心首末站方向"]["skipped"]) == {"六虹桥路过境路"}
    assert set(bus5_split["火车南站公交枢纽方向"]["skipped"]) == {
        "温州大剧院西", "划龙桥路过境路", "东屿路",
    }
    blocked_b5 = call("api_evaluate", json.dumps({
        "city": "温州",
        "steps": [{
            "line_id": "wz_bus_b5", "direction_label": "火车南站公交枢纽方向",
            "from_station": "东屿路", "to_station": "火车南站公交枢纽", "manual": False,
        }],
    }, ensure_ascii=False))
    assert blocked_b5["failedStep"] == 0 and "不停靠" in (blocked_b5.get("error") or ""), \
        "温州B5路火车南站方向不应停靠东屿路"
    assert bus6["type"] == "bus" and bus6["color"] == "#54C0FF"
    assert bus6["firstTrain"] == "06:00" and bus6["lastTrain"] == "21:30"
    assert bus6["stationCount"] == 51
    bus6_detail = call("api_line", "wz_bus_b6")["line"]
    assert bus6_detail["directionSplit"] is True, "温州B6路应识别为上下行停靠站不一致"
    bus6_split = {row["label"]: row for row in bus6_detail["directionStops"]}
    outbound_b6 = [
        "火车南站公交枢纽", "火车南站广场", "鑫汇家园",
        "秀浦路南（瓯海眼镜小镇品牌街西）", "秀浦路北", "玕南锦园", "瓯海公安分局",
        "瓯海法院", "半塘街北", "国鼎路南", "六虹锦苑", "温州科技职业学院",
        "温州科技职业学院东", "雪山隧道南", "下桥北", "集新未来社区东", "广化桥",
        "半腰桥", "奥林匹克广场（好牙医口腔）", "西站（美美生活广场）", "妙果寺",
        "温州大厦", "大南门", "中山公园", "黎明西路", "文景花苑",
        "双井头（鹿城区教育局）", "学院大厦", "桃源居", "上陡门十组团", "人才大厦",
        "市青少年活动中心南（迪安美生体检中心）", "下陡门", "鲍州", "假日花园",
        "杨府山下涂", "市民中心南", "樟里", "瑞都锦园", "滨江首府", "万象天地",
        "高品街沙洲路", "老涂居民中心", "七彩路高品街", "七彩路智联街", "七都龙形公园",
    ]
    inbound_b6 = [
        "七都龙形公园", "七彩路智源街", "七彩路智联街", "高品街七彩路", "老涂居民中心",
        "沙洲路高品街", "万象天地", "滨江首府", "瑞都锦园", "七都子衿公园", "樟里",
        "市民中心南", "杨府山下涂", "假日花园", "鲍州", "下陡门",
        "市青少年活动中心南（迪安美生体检中心）", "人才大厦", "上陡门六组团", "桃源居",
        "学院大厦", "文景花苑", "黎明西路", "中山公园", "大南门", "温州大厦", "妙果寺",
        "西站（美美生活广场）", "奥林匹克广场（好牙医口腔）", "半腰桥", "集新未来社区东",
        "下桥北", "雪山隧道南", "温州科技职业学院东", "温州科技职业学院", "六虹锦苑",
        "半塘街北", "瓯海法院", "瓯海公安分局", "玕南锦园", "秀浦路北",
        "秀浦路南（瓯海眼镜小镇品牌街西）", "鑫汇家园", "火车南站公交枢纽",
    ]
    assert [stop["station"] for stop in bus6_split["七都龙形公园方向"]["stops"]] == outbound_b6
    assert [stop["station"] for stop in bus6_split["火车南站公交枢纽方向"]["stops"]] == inbound_b6
    assert set(bus6_split["七都龙形公园方向"]["skipped"]) == {
        "七彩路智源街", "高品街七彩路", "沙洲路高品街", "七都子衿公园", "上陡门六组团",
    }
    assert set(bus6_split["火车南站公交枢纽方向"]["skipped"]) == {
        "火车南站广场", "国鼎路南", "广化桥", "双井头（鹿城区教育局）",
        "上陡门十组团", "高品街沙洲路", "七彩路高品街",
    }
    blocked_b6 = call("api_evaluate", json.dumps({
        "city": "温州",
        "steps": [{
            "line_id": "wz_bus_b6", "direction_label": "火车南站公交枢纽方向",
            "from_station": "国鼎路南", "to_station": "火车南站公交枢纽", "manual": False,
        }],
    }, ensure_ascii=False))
    assert blocked_b6["failedStep"] == 0 and "不停靠" in (blocked_b6.get("error") or ""), \
        "温州B6路火车南站方向不应停靠国鼎路南"
    assert bus8["type"] == "bus" and bus8["color"] == "#54C0FF"
    assert bus8["firstTrain"] == "" and bus8["lastTrain"] == ""
    assert bus8["stationCount"] == 39
    bus8_detail = call("api_line", "wz_bus_b8")["line"]
    assert bus8_detail["directionSplit"] is True, "温州B8路应识别为上下行停靠站不一致"
    bus8_split = {row["label"]: row for row in bus8_detail["directionStops"]}
    outbound_b8 = [
        "双屿客运中心东", "温金路半垟东路", "过境路康华路", "过境路营楼路", "瓯浦垟",
        "集新未来社区南", "下桥东", "过境路振瓯路", "三维桥", "水心汇昌", "葡萄棚",
        "市车管所", "过境路牛山北路", "城西公交", "S1德政（十里亭）", "S1德政换乘站",
        "牛山南路双堡西路", "慈湖北村", "慈湖南村", "蟠凤前岸", "南湖路龙霞路",
        "瓯越大道南湖路（横港头）", "三垟湿地西", "上蔡东", "附一医南白象院区东",
        "附一医南白象院区公交客运枢纽", "徐岙大桥", "景观大道", "温州大学北校区",
        "温州职业技术学院", "温州大学南校区东", "高教园区派出所", "睦祥锦园", "南阳大桥",
        "高科锦园", "茶山立体车库首末站",
    ]
    inbound_b8 = [
        "茶山立体车库首末站", "高科锦园", "南阳大桥", "睦祥锦园", "高教园区派出所",
        "温州大学南校区东", "温州职业技术学院", "温州大学北校区", "景观大道", "徐岙大桥",
        "附一医南白象院区公交客运枢纽", "附一医南白象院区东", "上蔡北", "三垟湿地西",
        "南湖路瓯越大道", "南湖路龙霞路", "蟠凤前岸", "慈湖南村", "慈湖北村",
        "牛山南路双堡西路", "S1德政换乘站", "S1德政（十里亭）", "城西公交",
        "过境路牛山北路", "市车管所", "葡萄棚", "水心汇昌", "三维桥", "过境路振瓯路",
        "下桥东", "集新未来社区南", "瓯浦垟", "过境路营楼路", "过境路康华路",
        "温金路半垟东路", "双屿公交枢纽", "双屿客运中心东",
    ]
    assert [stop["station"] for stop in bus8_split["茶山立体车库首末站方向"]["stops"]] == outbound_b8
    assert [stop["station"] for stop in bus8_split["双屿客运中心东方向"]["stops"]] == inbound_b8
    assert set(bus8_split["茶山立体车库首末站方向"]["skipped"]) == {
        "双屿公交枢纽", "南湖路瓯越大道", "上蔡北",
    }
    assert set(bus8_split["双屿客运中心东方向"]["skipped"]) == {
        "瓯越大道南湖路（横港头）", "上蔡东",
    }
    blocked_b8 = call("api_evaluate", json.dumps({
        "city": "温州",
        "steps": [{
            "line_id": "wz_bus_b8", "direction_label": "双屿客运中心东方向",
            "from_station": "上蔡东", "to_station": "双屿客运中心东", "manual": False,
        }],
    }, ensure_ascii=False))
    assert blocked_b8["failedStep"] == 0 and "不停靠" in (blocked_b8.get("error") or ""), \
        "温州B8路双屿方向不应停靠上蔡东"
    assert bus["type"] == "bus" and bus["color"] == "#54C0FF"
    assert bus["firstTrain"] == "06:00" and bus["lastTrain"] == "23:00"
    bus_detail = call("api_line", "wz_bus_b1")["line"]
    assert bus_detail["directionSplit"] is True, "温州B1路应识别为上下行停靠站不一致"
    split = {row["label"]: row for row in bus_detail["directionStops"]}
    assert len(split["火车南站公交枢纽方向"]["stops"]) == 24
    assert len(split["S1惠民路首末站方向"]["stops"]) == 23
    assert set(split["火车南站公交枢纽方向"]["skipped"]) == {
        "江滨西路口", "火车温州站公交枢纽",
    }
    assert set(split["S1惠民路首末站方向"]["skipped"]) == {
        "S1惠民路南", "锦源路口", "车站大道北口",
    }
    blocked = call("api_evaluate", json.dumps({
        "city": "温州",
        "steps": [{
            "line_id": "wz_bus_b1", "direction_label": "S1惠民路首末站方向",
            "from_station": "S1惠民路南", "to_station": "S1惠民路首末站", "manual": False,
        }],
    }, ensure_ascii=False))
    assert blocked["failedStep"] == 0 and "不停靠" in (blocked.get("error") or ""), \
        "温州B1路反向不应停靠 S1惠民路南"
    for station in ("灵昆", "机场"):
        interchange_hints = {
            hint["id"]: hint
            for hint in call("api_transfer_hints", station, "wz_s1")["hints"]
        }
        assert "wz_s2" in interchange_hints and not interchange_hints["wz_s2"]["transfer"], \
            f"{station} 应支持S1、S2线同站换乘"
    systems = {
        item["system"]: item
        for item in call("api_transfer_hints", "动车南站", "")["stationSystems"]
    }
    assert systems["国家铁路系统"]["station"] == "温州南", \
        "动车南站应提示转乘国家铁路温州南站"
    first_terminal_hints = {
        item["id"]: item
        for item in call("api_transfer_hints", "S1惠民路首末站", "wz_bus_b1")["hints"]
    }
    assert first_terminal_hints["wz_s1"]["transferStation"] == "惠民路", \
        "S1惠民路首末站应提示转乘市域铁惠民路站"
    bus_transfer_hints = call("api_transfer_hints", "火车南站公交枢纽", "wz_bus_b1")
    assert bus_transfer_hints["stationSystems"][0]["station"] == "温州南"
    assert any(
        item["id"] == "wz_s1" and item["transferStation"] == "动车南站"
        for item in bus_transfer_hints["hints"]
    ), "火车南站公交枢纽应提示转乘市域铁动车南站"
    station_hints = {
        item["system"]: item
        for item in call("api_transfer_hints", "火车温州站公交枢纽", "wz_bus_b1")["stationSystems"]
    }
    assert station_hints["国家铁路系统"]["station"] == "温州"
    north_station_hints = {
        item["system"]: item
        for item in call("api_transfer_hints", "温州北站公交枢纽", "wz_bus_b3")["stationSystems"]
    }
    assert north_station_hints["国家铁路系统"]["station"] == "温州北"
    south_station_hints = call("api_transfer_hints", "火车南站公交枢纽", "wz_bus_b5")
    assert south_station_hints["stationSystems"][0]["station"] == "温州南"
    assert any(
        item["id"] == "wz_s1" and item["transferStation"] == "动车南站"
        for item in south_station_hints["hints"]
    ), "温州B5路火车南站公交枢纽应提示国铁与市域铁换乘"
    b6_station_hints = call("api_transfer_hints", "火车南站公交枢纽", "wz_bus_b6")
    assert b6_station_hints["stationSystems"][0]["station"] == "温州南"
    assert any(item["id"] == "wz_s1" for item in b6_station_hints["hints"])
    b8_station_hints = {
        item["id"]: item
        for item in call("api_transfer_hints", "S1德政换乘站", "wz_bus_b8")["hints"]
    }
    assert b8_station_hints["wz_s1"]["transferStation"] == "德政"
    olympic_station_hints = {
        item["id"]: item
        for item in call("api_transfer_hints", "S1奥体中心", "wz_bus_b5")["hints"]
    }
    assert olympic_station_hints["wz_s1"]["transferStation"] == "奥体中心"
    olympic_terminal_hints = {
        item["id"]: item
        for item in call("api_transfer_hints", "S1奥体中心首末站", "wz_bus_b5")["hints"]
    }
    assert olympic_terminal_hints["wz_s1"]["transferStation"] == "奥体中心"
    print("[√] 温州：S1、S2及B1、B3、B5、B6、B8正常（含上下行差异与铁路换乘）")


def check_hangzhou() -> None:
    """杭州：验证已录入的轨道线路与水上巴士、其余线路框架及运营商信息。"""
    doc = call("api_city_json", "杭州")["city"]
    assert doc["systems"] == ["地铁系统", "杭海城际系统", "水上巴士系统", "城际系统"]
    expected = [
        ("hz_m1", "杭州地铁1号线", "1号线", "metro", "#F1278B", "杭州杭港地铁有限公司", "地铁系统"),
        ("hz_m2", "杭州地铁2号线", "2号线", "metro", "#E85E01", "杭州市地铁集团有限责任公司", "地铁系统"),
        ("hz_m3", "杭州地铁3号线", "3号线", "metro", "#F6CF11", "杭州市地铁集团有限责任公司", "地铁系统"),
        ("hz_m3_branch", "杭州地铁3号线支线", "3号线支线", "metro", "#F6CF11", "杭州市地铁集团有限责任公司", "地铁系统"),
        ("hz_m4", "杭州地铁4号线", "4号线", "metro", "#59FF17", "杭州市地铁集团有限责任公司", "地铁系统"),
        ("hz_m5", "杭州地铁5号线", "5号线", "metro", "#40F3C6", "杭州杭港地铁有限公司", "地铁系统"),
        ("hz_m6", "杭州地铁6号线", "6号线", "metro", "#2882FE", "杭州市地铁集团有限责任公司", "地铁系统"),
        ("hz_m6_branch", "杭州地铁6号线支线", "6号线支线", "metro", "#2882FE", "杭州市地铁集团有限责任公司", "地铁系统"),
        ("hz_m7", "杭州地铁7号线", "7号线", "metro", "#5B01FA", "杭州市地铁集团有限责任公司", "地铁系统"),
        ("hz_m8", "杭州地铁8号线", "8号线", "metro", "#950064", "杭州市地铁集团有限责任公司", "地铁系统"),
        ("hz_m9", "杭州地铁9号线", "9号线", "metro", "#B43C01", "杭州市地铁集团有限责任公司", "地铁系统"),
        ("hz_m10", "杭州地铁10号线", "10号线", "metro", "#C9AE00", "杭州市地铁集团有限责任公司", "地铁系统"),
        ("hz_m16", "杭州地铁16号线", "16号线", "metro", "#FF9141", "杭州市地铁集团有限责任公司", "地铁系统"),
        ("hz_m19", "杭州地铁19号线", "19号线", "metro", "#5FFFDB", "杭州市地铁集团有限责任公司", "地铁系统"),
        ("hz_hanghaichengji", "杭海城际铁路", "杭海城际", "suburban", "#2FACFB", "浙江杭海城际铁路有限公司", "杭海城际系统"),
        ("hz_waterbus_1", "杭州水上巴士1号线", "水上巴士1号线", "ferry", "#54EBFF", "", "水上巴士系统"),
        ("hz_waterbus_2", "杭州水上巴士2号线", "水上巴士2号线", "ferry", "#54EBFF", "", "水上巴士系统"),
        ("hz_waterbus_3", "杭州水上巴士3号线", "水上巴士3号线", "ferry", "#54EBFF", "", "水上巴士系统"),
        ("hz_waterbus_7", "杭州水上巴士7号线", "水上巴士7号线", "ferry", "#54EBFF", "", "水上巴士系统"),
        ("hs_intercity", "绍兴轨道交通城际线", "绍兴轨道交通城际线", "suburban", "#000000", "", "城际系统"),
    ]
    actual = [
        (
            line["id"], line["name"], line["short_name"], line["type"], line["color"],
            line["operator"], line["system"],
        )
        for line in doc["lines"]
    ]
    assert actual == expected, "杭州线路名称、类型、颜色、运营商和系统应与框架一致"
    expected_stations = [
        "湘湖", "滨康路", "西兴", "滨和路", "江陵路", "近江", "婺江路", "城站", "定安路",
        "龙翔桥", "凤起路", "武林广场", "西湖文化广场", "打铁关", "闸弄口", "火车东站",
        "彭埠", "七堡", "九和路", "九堡", "客运中心", "下沙西", "金沙湖", "高沙路", "文泽路",
        "文海南路", "云水", "下沙江滨", "杭州大会展中心", "港城大道", "南阳", "向阳路",
        "萧山国际机场",
    ]
    assert doc["lines"][0]["stations"] == expected_stations
    assert doc["lines"][0]["travel_minutes"] == [3.0] * 32
    expected_stations_2 = [
        "良渚", "杜甫村", "白洋", "金家渡", "墩祥街", "三墩", "虾龙圩", "三坝", "文新", "丰潭路",
        "古翠路", "学院路", "下宁桥", "沈塘桥", "武林门", "凤起路", "中河北路", "建国北路",
        "庆菱路", "庆春广场", "钱江路", "钱江世纪城", "盈丰路", "飞虹路", "振宁路", "建设三路",
        "建设一路", "人民广场", "杭发厂", "人民路", "潘水", "曹家桥", "朝阳",
    ]
    assert doc["lines"][1]["stations"] == expected_stations_2
    assert doc["lines"][1]["travel_minutes"] == [3.0] * 32
    assert [direction["label"] for direction in doc["lines"][1]["directions"]] == [
        "朝阳方向", "良渚方向",
    ]
    expected_stations_3 = [
        "星桥", "黄鹤山", "华鹤街", "丁桥", "桃花湖公园", "同协路", "华丰路", "汽轮广场", "新天地街",
        "善贤", "大关", "香积寺", "潮王路", "西湖文化广场", "武林广场", "武林门", "黄龙洞",
        "黄龙体育中心", "古荡", "古荡新村", "古墩路", "东岳", "花坞", "西溪湿地南", "洪园", "联胜路",
        "高教路", "全丰", "绿汀路", "文一西路", "龙舟北路", "火车西站", "吴山前村",
    ]
    assert doc["lines"][2]["stations"] == expected_stations_3
    assert doc["lines"][2]["travel_minutes"] == [3.0] * 32
    assert [direction["label"] for direction in doc["lines"][2]["directions"]] == [
        "吴山前村方向", "星桥方向",
    ]
    expected_stations_3_branch = [
        "星桥", "黄鹤山", "华鹤街", "丁桥", "桃花湖公园", "同协路", "华丰路", "汽轮广场", "新天地街",
        "善贤", "大关", "香积寺", "潮王路", "西湖文化广场", "武林广场", "武林门", "黄龙洞",
        "黄龙体育中心", "古荡", "古荡新村", "古墩路", "东岳", "花坞", "西溪湿地南", "留下", "屏峰",
        "小和山", "石马",
    ]
    assert doc["lines"][3]["stations"] == expected_stations_3_branch
    assert doc["lines"][3]["travel_minutes"] == [3.0] * 27
    assert [direction["label"] for direction in doc["lines"][3]["directions"]] == [
        "石马方向", "星桥方向",
    ]
    expected_stations_4 = [
        "池华街", "金家渡", "好运街", "杭行路", "储运路", "平安桥", "独城生态公园", "吴家角港",
        "桃源街", "皋亭坝", "新天地街", "华中南路", "笕桥老街", "黎明", "明石路", "彭埠",
        "火车东站", "新风", "新塘", "景芳", "钱江路", "江锦路", "市民中心", "城星路", "近江",
        "甬江路", "南星桥", "复兴路", "水澄桥", "联庄", "中医药大学", "杨家墩", "浦沿",
    ]
    assert doc["lines"][4]["stations"] == expected_stations_4
    assert doc["lines"][4]["travel_minutes"] == [3.0] * 32
    assert [direction["label"] for direction in doc["lines"][4]["directions"]] == [
        "浦沿方向", "池华街方向",
    ]
    expected_stations_5 = [
        "南湖东", "金星", "绿汀路", "葛巷", "创景路", "良睦路", "杭师大仓前", "永福", "五常", "蒋村",
        "浙大紫金港", "三坝", "萍水街", "和睦", "大运河", "拱宸桥东", "善贤", "西文街", "东新园",
        "杭氧", "打铁关", "宝善桥", "建国北路", "万安桥", "城站", "江城路", "候潮门", "南星桥",
        "长河", "聚才路", "江晖路", "滨康路", "博奥路", "金鸡路", "人民广场", "育才北路",
        "通惠中路", "火车南站", "双桥", "姑娘桥",
    ]
    assert doc["lines"][5]["stations"] == expected_stations_5
    assert doc["lines"][5]["travel_minutes"] == [3.0] * 39
    assert [direction["label"] for direction in doc["lines"][5]["directions"]] == [
        "姑娘桥方向", "南湖东方向",
    ]
    expected_stations_6 = [
        "枸桔弄", "火车东站（东广场）", "元宝塘", "昙花庵路", "三堡", "亚运村", "丰北", "钱江世纪城",
        "博览中心", "奥体中心", "星民", "江陵路", "江汉路", "长河", "建业路", "诚业路", "伟业路",
        "中医药大学", "西浦路", "之江文化中心", "枫桦西路", "美院象山", "音乐学院", "中村",
        "野生动物园东", "银湖", "虎啸杏", "受降", "富阳客运中心", "高桥", "阳陂湖", "公望街", "桂花西路",
    ]
    assert doc["lines"][6]["stations"] == expected_stations_6
    assert doc["lines"][6]["travel_minutes"] == [3.0] * 32
    assert [direction["label"] for direction in doc["lines"][6]["directions"]] == [
        "桂花西路方向", "枸桔弄方向",
    ]
    assert ["火车东站（东广场）", "火车东站"] in doc["aliases"]
    metro_lines = [line for line in doc["lines"] if line["system"] == "地铁系统"]
    assert all(
        line["headway_rush"] == 3 and line["headway_normal"] == 5
        and line["first_train"] == "06:00" and line["last_train"] == "23:00"
        for line in metro_lines
    ), "杭州地铁线路应统一首末班时间及高峰/平峰班距"
    expected_stations_6_branch = [
        "枸桔弄", "火车东站（东广场）", "元宝塘", "昙花庵路", "三堡", "亚运村", "丰北", "钱江世纪城",
        "博览中心", "奥体中心", "星民", "江陵路", "江汉路", "长河", "建业路", "诚业路", "伟业路",
        "中医药大学", "西浦路", "之江文化中心", "枫桦西路", "美院象山", "霞鸣街", "科海路", "双浦",
    ]
    assert doc["lines"][7]["stations"] == expected_stations_6_branch
    assert doc["lines"][7]["travel_minutes"] == [3.0] * 24
    assert [direction["label"] for direction in doc["lines"][7]["directions"]] == [
        "双浦方向", "枸桔弄方向",
    ]
    expected_stations_7 = [
        "吴山广场", "江城路", "莫邪塘", "观音塘", "市民中心", "奥体中心", "兴议", "明星路", "建设三路",
        "新兴路", "新汉路", "新街", "合欢路", "盈中", "坎山", "新港", "萧山国际机场", "永盛路",
        "新镇路", "义蓬", "塘新线", "青六中路", "启成路", "江东二路",
    ]
    assert doc["lines"][8]["stations"] == expected_stations_7
    assert doc["lines"][8]["travel_minutes"] == [3.0] * 23
    assert [direction["label"] for direction in doc["lines"][8]["directions"]] == [
        "江东二路方向", "吴山广场方向",
    ]
    expected_stations_8 = [
        "文海南路", "工商大学云滨", "桥头堡", "河庄路", "青西三路", "青六中路", "仓北村", "冯娄村", "新湾路",
    ]
    assert doc["lines"][9]["stations"] == expected_stations_8
    assert doc["lines"][9]["travel_minutes"] == [3.0] * 8
    assert [direction["label"] for direction in doc["lines"][9]["directions"]] == [
        "新湾路方向", "文海南路方向",
    ]
    expected_stations_9 = [
        "观音塘", "新业路", "钱江路", "江河汇", "三堡", "御道", "五堡", "六堡", "红普南路", "九睦路",
        "客运中心", "乔司南", "乔司", "翁梅", "临平南高铁站", "南苑", "临平", "邱山大街", "荷禹路",
        "五洲路", "龙安",
    ]
    assert doc["lines"][10]["stations"] == expected_stations_9
    assert doc["lines"][10]["travel_minutes"] == [3.0] * 20
    assert [direction["label"] for direction in doc["lines"][10]["directions"]] == [
        "龙安方向", "观音塘方向",
    ]
    expected_stations_10 = [
        "逸盛路", "金德路", "杭行路", "祥园路", "渡驾桥", "花园岗", "和睦", "北大桥", "翠柏路",
        "学院路", "文三路", "黄龙体育中心",
    ]
    assert doc["lines"][11]["stations"] == expected_stations_10
    assert doc["lines"][11]["travel_minutes"] == [3.0] * 11
    assert [direction["label"] for direction in doc["lines"][11]["directions"]] == [
        "黄龙体育中心方向", "逸盛路方向",
    ]
    expected_stations_19 = [
        "火车西站", "创景路", "海创园", "荆长路", "西溪湿地北", "五联", "文三路", "沈塘桥", "西湖文化广场",
        "驿城路", "火车东站（东广场）", "御道", "平澜路", "耕文路", "知行路", "萧山国际机场", "永盛路",
    ]
    assert doc["lines"][13]["stations"] == expected_stations_19
    assert doc["lines"][13]["travel_minutes"] == [3.0] * 16
    assert [direction["label"] for direction in doc["lines"][13]["directions"]] == [
        "永盛路方向", "火车西站方向",
    ]
    assert all(
        line["stations"] == [] and line["travel_minutes"] == [] and line["directions"] == []
        for line in doc["lines"][12:13]
    ), "杭州未提供站点的地铁线路应保留空站序，等待后续站点清单"
    expected_stations_hanghaichengji = [
        "临平南高铁站", "许村", "海宁高铁西站", "长安（东方学院）", "长安东", "周王庙",
        "盐官", "桐九公路", "斜桥", "皮革城", "海昌路", "浙大国际校区",
    ]
    assert doc["lines"][14]["name"] == "杭海城际铁路"
    assert doc["lines"][14]["short_name"] == "杭海城际"
    assert doc["lines"][14]["stations"] == expected_stations_hanghaichengji
    assert doc["lines"][14]["travel_minutes"] == [3.0] * 11
    assert doc["lines"][14]["headway_rush"] == 5
    assert doc["lines"][14]["headway_normal"] == 10
    assert [direction["label"] for direction in doc["lines"][14]["directions"]] == [
        "浙大国际校区方向", "临平南高铁站方向",
    ]
    assert doc["lines"][15]["stations"] == [
        "运河天地", "拱宸桥", "信义坊", "武林门", "艮山门", "濮家",
    ]
    assert doc["lines"][15]["travel_minutes"] == [3.0] * 5
    assert doc["lines"][15]["type"] == "ferry"
    assert doc["lines"][15]["color"] == "#54EBFF"
    assert doc["lines"][15]["first_train"] == "07:00"
    assert doc["lines"][15]["last_train"] == "16:00"
    assert doc["lines"][15]["headway_rush"] == 0
    assert doc["lines"][15]["headway_normal"] == 0
    assert doc["lines"][16]["stations"] == [
        "信义坊", "北新关", "和睦", "古翠", "古墩", "紫荆花路", "浙大（紫金港校区）", "杨家桥", "蒋村",
    ]
    assert doc["lines"][16]["travel_minutes"] == [3.0] * 8
    assert doc["lines"][16]["first_train"] == "07:30"
    assert doc["lines"][16]["last_train"] == "16:10"
    assert doc["lines"][16]["headway_rush"] == 0
    assert doc["lines"][16]["headway_normal"] == 0
    assert doc["lines"][17]["stations"] == [
        "半山", "北景园", "杭玻", "欢喜永宁桥", "皋亭坝", "西文", "城北体育公园", "大关", "工大",
        "朝晖", "打铁关",
    ]
    assert doc["lines"][17]["travel_minutes"] == [3.0] * 10
    assert doc["lines"][17]["first_train"] == "08:10"
    assert doc["lines"][17]["last_train"] == "17:30"
    assert doc["lines"][17]["headway_rush"] == 0
    assert doc["lines"][17]["headway_normal"] == 0
    assert doc["lines"][18]["stations"] == [
        "坝子桥", "宝善桥", "广安新桥", "潮鸣寺巷", "菜市桥", "葵巷", "浙二医院", "城站火车站", "梅花碑",
    ]
    assert doc["lines"][18]["travel_minutes"] == [3.0] * 8
    assert doc["lines"][18]["first_train"] == "07:40"
    assert doc["lines"][18]["last_train"] == "17:00"
    assert doc["lines"][18]["headway_rush"] == 0
    assert doc["lines"][18]["headway_normal"] == 0
    city = call("api_load_city", "杭州")
    assert city["city"]["lineCount"] == 20 and city["city"]["stationCount"] == 294
    intercity = doc["lines"][19]
    assert intercity["color2"] == "#FFFFFF"
    assert intercity["stations"] == [
        "宁波", "余姚", "上虞", "迪荡", "绍兴", "柯桥", "钱清", "杭州南",
    ]
    assert intercity["travel_minutes"] == [3.0] * 7
    hangzhou_intercity_hints = call(
        "api_transfer_hints", "火车南站", "hz_m5"
    )["hints"]
    assert any(
        item["id"] == "hs_intercity" and item["transferStation"] == "杭州南"
        for item in hangzhou_intercity_hints
    ), "杭州火车南站应提示换乘绍兴轨道交通城际线"
    for station, rail_station, line_id in (
        ("城站", "杭州", "hz_m1"),
        ("火车东站", "杭州东", "hz_m1"),
        ("火车东站", "杭州东", "hz_m4"),
        ("火车西站", "杭州西", "hz_m3"),
        ("火车南站", "杭州南", "hz_m5"),
        ("火车东站（东广场）", "杭州东", "hz_m6"),
        ("火车东站（东广场）", "杭州东", "hz_m19"),
        ("临平南高铁站", "临平南", "hz_m9"),
        ("海宁高铁西站", "海宁西", "hz_hanghaichengji"),
    ):
        station_systems = call("api_transfer_hints", station, line_id)["stationSystems"]
        assert any(
            item["system"] == "国家铁路系统" and item["station"] == rail_station
            for item in station_systems
        ), f"{station} 应提示转乘国铁{rail_station}"
    linping_south_hints = call(
        "api_transfer_hints", "临平南高铁站", "hz_m9"
    )["hints"]
    assert any(
        item["id"] == "hz_hanghaichengji" and item["transfer"]
        and item["transferStation"] == "临平南高铁站"
        for item in linping_south_hints
    ), "临平南高铁站应提示转乘杭海城际"
    waterbus_hints = call("api_transfer_hints", "武林门", "hz_waterbus_1")["hints"]
    assert any(
        item["id"] == "hz_m1" and item["transfer"]
        and item["transferStation"] == "武林广场"
        for item in waterbus_hints
    ), "水上巴士武林门站应提示转乘地铁武林广场站"
    waterbus_2_hints = call("api_transfer_hints", "杨家桥", "hz_waterbus_2")["hints"]
    assert any(
        item["id"] == "hz_m5" and item["transfer"]
        and item["transferStation"] == "蒋村"
        for item in waterbus_2_hints
    ), "水上巴士杨家桥站应提示转乘地铁蒋村站"
    waterbus_7_baoshanqiao = call(
        "api_transfer_hints", "宝善桥", "hz_waterbus_7"
    )["hints"]
    assert any(
        item["id"] == "hz_m5" and item["transfer"]
        and item["transferStation"] == "宝善桥"
        for item in waterbus_7_baoshanqiao
    ), "水上巴士宝善桥站应提示转乘地铁宝善桥站"
    waterbus_7_chaoming = call(
        "api_transfer_hints", "潮鸣寺巷", "hz_waterbus_7"
    )["hints"]
    assert any(
        item["id"] == "hz_m2" and item["transfer"]
        and item["transferStation"] == "建国北路"
        for item in waterbus_7_chaoming
    ), "水上巴士潮鸣寺巷应提示转乘地铁建国北路站"
    waterbus_7_kuixiang = call(
        "api_transfer_hints", "葵巷", "hz_waterbus_7"
    )["hints"]
    assert any(
        item["id"] == "hz_m5" and item["transfer"]
        and item["transferStation"] == "万安桥"
        for item in waterbus_7_kuixiang
    ), "水上巴士葵巷应提示转乘地铁万安桥站"
    waterbus_7_chengzhan = call(
        "api_transfer_hints", "城站火车站", "hz_waterbus_7"
    )
    assert any(
        item["id"] == "hz_m1" and item["transfer"]
        and item["transferStation"] == "城站"
        for item in waterbus_7_chengzhan["hints"]
    ), "水上巴士城站火车站应提示转乘地铁城站"
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "杭州"
        for item in waterbus_7_chengzhan["stationSystems"]
    ), "水上巴士城站火车站应提示转乘国铁杭州站"
    fengqi_hints = call("api_transfer_hints", "凤起路", "hz_m2")["hints"]
    assert any(item["id"] == "hz_m1" and not item["transfer"] for item in fengqi_hints)
    west_lake_hints = call("api_transfer_hints", "西湖文化广场", "hz_m3")["hints"]
    assert any(item["id"] == "hz_m1" and not item["transfer"] for item in west_lake_hints)
    branch_interchange_hints = call(
        "api_transfer_hints", "西湖文化广场", "hz_m3_branch"
    )["hints"]
    assert any(
        item["id"] == "hz_m3" and not item["transfer"]
        for item in branch_interchange_hints
    )
    wulinmen_hints = call("api_transfer_hints", "武林门", "hz_m3")["hints"]
    assert any(item["id"] == "hz_m2" and not item["transfer"] for item in wulinmen_hints)
    jinjia_du_hints = call("api_transfer_hints", "金家渡", "hz_m4")["hints"]
    assert any(item["id"] == "hz_m2" and not item["transfer"] for item in jinjia_du_hints)
    chengzhan_hints = call("api_transfer_hints", "城站", "hz_m5")["hints"]
    assert any(item["id"] == "hz_m1" and not item["transfer"] for item in chengzhan_hints)
    east_station_hints = call(
        "api_transfer_hints", "火车东站（东广场）", "hz_m6"
    )["hints"]
    assert any(item["id"] == "hz_m1" and not item["transfer"] for item in east_station_hints)
    assert any(item["id"] == "hz_m4" and not item["transfer"] for item in east_station_hints)
    east_19_hints = call(
        "api_transfer_hints", "火车东站（东广场）", "hz_m19"
    )["hints"]
    assert any(item["id"] == "hz_m1" and not item["transfer"] for item in east_19_hints)
    assert any(item["id"] == "hz_m4" and not item["transfer"] for item in east_19_hints)
    branch_6_hints = call("api_transfer_hints", "奥体中心", "hz_m6_branch")["hints"]
    assert any(item["id"] == "hz_m6" and not item["transfer"] for item in branch_6_hints)
    city_center_hints = call("api_transfer_hints", "市民中心", "hz_m7")["hints"]
    assert any(item["id"] == "hz_m4" and not item["transfer"] for item in city_center_hints)
    qingliu_hints = call("api_transfer_hints", "青六中路", "hz_m8")["hints"]
    assert any(item["id"] == "hz_m7" and not item["transfer"] for item in qingliu_hints)
    he_mu_hints = call("api_transfer_hints", "和睦", "hz_m10")["hints"]
    assert any(item["id"] == "hz_m5" and not item["transfer"] for item in he_mu_hints)
    print("[√] 杭州：地铁、杭海城际、水上巴士及绍兴轨道交通城际线均正常")


def check_jiaxing() -> None:
    """嘉兴：验证有轨电车、复用的杭海城际及铁路换乘。"""
    doc = call("api_city_json", "嘉兴")["city"]
    assert doc["systems"] == ["有轨电车系统", "杭海城际系统"]
    tram = doc["lines"][0]
    assert tram["id"] == "jx_tram_1"
    assert tram["name"] == "有轨电车1号线"
    assert tram["type"] == "tram" and tram["color"] == "#F43D2A"
    assert tram["headway_rush"] == 10 and tram["headway_normal"] == 30
    assert tram["stations"] == [
        "中山东路安乐路", "中山东路禾兴南路", "中山东路建国南路（瓶山）", "人民公园", "嘉兴火车站",
        "纺工路滨河路", "纺工路景湖路", "纺工路南溪西路", "纺工路烟雨路", "嘉兴一中",
        "纺工路由拳路", "由拳路商务大道", "由拳路双溪路", "庆丰路长水路", "有轨电车庆丰路基地",
        "嘉兴南站",
    ]
    assert tram["travel_minutes"] == [3.0] * 15
    hanghaichengji = doc["lines"][1]
    assert hanghaichengji["id"] == "hz_hanghaichengji"
    source_doc = json.loads((ROOT / "py" / "data" / "杭州.json").read_text(encoding="utf-8"))
    source_line = next(line for line in source_doc["lines"] if line["id"] == "hz_hanghaichengji")
    assert hanghaichengji == source_line, "嘉兴杭海城际应复用杭州的线路定义"
    city = call("api_load_city", "嘉兴")
    assert city["city"]["lineCount"] == 2 and city["city"]["stationCount"] == 28
    for station, rail_station, line_id in (
        ("嘉兴火车站", "嘉兴", "jx_tram_1"),
        ("嘉兴南站", "嘉兴", "jx_tram_1"),
        ("临平南高铁站", "临平南", "hz_hanghaichengji"),
        ("海宁高铁西站", "海宁西", "hz_hanghaichengji"),
    ):
        station_systems = call("api_transfer_hints", station, line_id)["stationSystems"]
        assert any(
            item["system"] == "国家铁路系统" and item["station"] == rail_station
            for item in station_systems
        ), f"{station} 应提示转乘国铁{rail_station}"
    print("[√] 嘉兴：有轨电车1号线、杭海城际及国铁换乘正常")


def check_nanchang() -> None:
    """南昌：验证地铁线路站序、运营参数、区间时长及铁路换乘。"""
    doc = call("api_city_json", "南昌")["city"]
    result = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert result["valid"], f"南昌线路数据应通过校验：{result['errors']}"
    assert doc["systems"] == ["地铁系统"]
    line = doc["lines"][0]
    assert line["id"] == "nc_m1" and line["name"] == "南昌地铁1号线"
    assert line["type"] == "metro" and line["color"] == "#D71C3D"
    assert line["headway_rush"] == 5 and line["headway_normal"] == 9
    assert line["first_train"] == "06:00" and line["last_train"] == "23:00"
    assert line["stations"] == [
        "昌北机场", "汇贤大道", "建业大道", "定子山", "冠山", "南齿", "方志敏大道", "蛟桥", "双港",
        "孔目湖", "长江路", "珠江路", "庐山南大道", "绿茵路", "卫东", "地铁大厦", "秋水广场",
        "滕王阁", "万寿宫", "八一馆", "八一广场", "丁公路北", "师大南路", "彭家桥", "谢家村",
        "青山湖大道", "高新大道", "艾溪湖西", "艾溪湖东", "太子殿", "奥体中心", "瑶湖西", "瑶湖东",
        "麻丘",
    ]
    assert len(line["travel_minutes"]) == 33 and line["travel_minutes"][0] == 6.0
    assert line["travel_minutes"][1:] == [3.0] * 32
    city = call("api_load_city", "南昌")
    assert city["city"]["lineCount"] == 4 and city["city"]["stationCount"] == 113
    line2 = doc["lines"][1]
    assert line2["id"] == "nc_m2" and line2["name"] == "南昌地铁2号线"
    assert line2["type"] == "metro" and line2["color"] == "#F2D12A"
    assert line2["headway_rush"] == 5 and line2["headway_normal"] == 9
    assert line2["first_train"] == "06:00" and line2["last_train"] == "23:00"
    assert line2["stations"] == [
        "南路", "南昌中学", "生米", "九龙湖南", "市民中心", "鹰潭街", "国博", "西站南广场", "南昌西站",
        "龙岗", "国体中心", "卧龙山", "岭北", "前湖大道", "学府大道东", "翠苑路", "地铁大厦", "雅苑路",
        "红谷中大道", "阳明公园", "青山路口", "福州路", "八一广场", "永叔路", "丁公路南", "南昌火车站",
        "顺外", "辛家庵", "楞上", "北罗", "李巷", "沈桥", "观田", "罗家集", "枫下", "国展中心", "南昌东站",
    ]
    assert line2["travel_minutes"] == [3.0] * 36
    line3 = doc["lines"][2]
    assert line3["id"] == "nc_m3" and line3["name"] == "南昌地铁3号线"
    assert line3["type"] == "metro" and line3["color"] == "#2D89C4"
    assert line3["headway_rush"] == 5 and line3["headway_normal"] == 9
    assert line3["first_train"] == "06:00" and line3["last_train"] == "23:00"
    assert line3["stations"] == [
        "京东大道", "梁万", "火炬广场", "国威路", "青山湖西", "上沙沟", "青山路口", "墩子塘", "八一馆",
        "六眼井", "绳金塔", "十字街", "京家山", "江铃", "施尧", "八大山人", "邓埠", "复兴大道东",
        "沥山", "柏岗", "斗门", "银三角北",
    ]
    assert line3["travel_minutes"] == [3.0] * 21
    line4 = doc["lines"][3]
    assert line4["id"] == "nc_m4" and line4["name"] == "南昌地铁4号线"
    assert line4["type"] == "metro" and line4["color"] == "#74B541"
    assert line4["headway_rush"] == 5 and line4["headway_normal"] == 9
    assert line4["first_train"] == "06:00" and line4["last_train"] == "23:00"
    assert line4["stations"] == [
        "鱼尾洲", "科技城", "北沥", "火炬", "民园路西", "七里", "起凤路", "上沙沟", "人民公园",
        "丁公路北", "丁公路南", "坛子口", "绳金塔", "桃苑", "南昌大桥东", "灌婴路", "云天路",
        "观洲", "丁家洲", "新洪城大市场", "东新", "安丰", "怀玉山大道", "西站南广场", "礼庄山",
        "中堡", "璜溪", "裕丰街", "白马山",
    ]
    assert line4["travel_minutes"] == [3.0] * 28
    for station, rail_station, line_id in (
        ("昌北机场", "昌北机场", "nc_m1"),
        ("西站南广场", "南昌西", "nc_m2"),
        ("南昌西站", "南昌西", "nc_m2"),
        ("南昌火车站", "南昌", "nc_m2"),
        ("南昌东站", "南昌东", "nc_m2"),
    ):
        systems = call("api_transfer_hints", station, line_id)["stationSystems"]
        assert any(
            item["system"] == "国家铁路系统" and item["station"] == rail_station
            for item in systems
        ), f"{station} 应提示转乘国铁{rail_station}"
    for station, line_id, other_line_id in (
        ("青山路口", "nc_m2", "nc_m3"),
        ("八一馆", "nc_m1", "nc_m3"),
        ("丁公路北", "nc_m1", "nc_m4"),
        ("丁公路南", "nc_m2", "nc_m4"),
        ("上沙沟", "nc_m3", "nc_m4"),
        ("绳金塔", "nc_m3", "nc_m4"),
        ("西站南广场", "nc_m2", "nc_m4"),
    ):
        hints = call("api_transfer_hints", station, line_id)["hints"]
        assert any(item["id"] == other_line_id and not item["transfer"] for item in hints), \
            f"{station} 应可同站换乘 {other_line_id}"
    print("[√] 南昌：地铁1—4号线共113个去重站点，线路参数及换乘正常")


def check_xiamen() -> None:
    """厦门：验证地铁1号线站序、运营参数及厦门北站国铁换乘。"""
    doc = call("api_city_json", "厦门")["city"]
    result = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert result["valid"], f"厦门线路数据应通过校验：{result['errors']}"
    assert doc["systems"] == ["地铁系统", "快速公交系统"]
    line = doc["lines"][0]
    assert line["id"] == "xm_m1" and line["name"] == "厦门地铁1号线"
    assert line["type"] == "metro" and line["color"] == "#EF7102"
    assert line["headway_rush"] == 3 and line["headway_normal"] == 6
    assert line["first_train"] == "06:00" and line["last_train"] == "23:00"
    assert line["stations"] == [
        "岩内", "厦门北站", "天水路", "集美大道", "集美软件园", "诚毅广场", "官任", "杏锦路",
        "杏林村", "园博苑", "集美学村", "高崎", "殿前", "火炬园", "塘边", "乌石浦", "吕厝",
        "莲花路口", "莲坂", "湖滨东路", "文灶", "将军祠", "中山公园", "镇海路",
    ]
    assert line["travel_minutes"] == [3.0] * 23
    city = call("api_load_city", "厦门")
    assert city["city"]["lineCount"] == 13 and city["city"]["stationCount"] == 130
    systems = call("api_transfer_hints", "厦门北站", "xm_m1")["stationSystems"]
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "厦门北"
        for item in systems
    ), "厦门北站应提示转乘国铁厦门北"
    line2 = doc["lines"][1]
    assert line2["id"] == "xm_m2" and line2["name"] == "厦门地铁2号线"
    assert line2["type"] == "metro" and line2["color"] == "#4AAE35"
    assert line2["headway_rush"] == 3 and line2["headway_normal"] == 6
    assert line2["first_train"] == "06:00" and line2["last_train"] == "23:00"
    assert line2["stations"] == [
        "天竺山", "东孚", "东瑶", "鼎美", "马銮中心", "新阳大道", "新垵", "翁角路", "马青路",
        "海沧行政中心", "海沧商务中心", "海沧湾公园", "邮轮中心", "建业路", "湖滨中路", "体育中心",
        "育秀东路", "吕厝", "江头", "后埔", "蔡塘", "古地石", "岭兜", "软件园二期", "何厝", "观音山",
        "东宅", "两岸金融中心", "五通", "湿地公园", "钟宅", "五缘湾",
    ]
    assert line2["travel_minutes"] == [3.0] * 31
    interchange_hints = call("api_transfer_hints", "吕厝", "xm_m1")["hints"]
    assert any(item["id"] == "xm_m2" and not item["transfer"] for item in interchange_hints), \
        "厦门地铁1、2号线应可在吕厝同站换乘"
    line3 = doc["lines"][2]
    assert line3["id"] == "xm_m3" and line3["name"] == "厦门地铁3号线"
    assert line3["type"] == "metro" and line3["color"] == "#4DBDD1"
    assert line3["headway_rush"] == 3 and line3["headway_normal"] == 6
    assert line3["first_train"] == "06:00" and line3["last_train"] == "23:00"
    assert line3["stations"] == [
        "蔡厝", "后村", "浦边", "翔安市民公园", "鼓锣", "林前", "洪坑", "东界", "国际博览中心", "五缘湾",
        "湖里创新园", "坂尚", "安兜", "小东山", "火炬园", "华荣路", "湖里公园", "人才中心", "体育中心",
        "湖滨东路", "厦门火车站",
    ]
    assert line3["travel_minutes"] == [3.0] * 20
    for station, line_id, other_line_id in (
        ("火炬园", "xm_m1", "xm_m3"),
        ("湖滨东路", "xm_m1", "xm_m3"),
        ("五缘湾", "xm_m2", "xm_m3"),
        ("体育中心", "xm_m2", "xm_m3"),
    ):
        hints = call("api_transfer_hints", station, line_id)["hints"]
        assert any(item["id"] == other_line_id and not item["transfer"] for item in hints), \
            f"{station} 应可同站换乘 {other_line_id}"
    rail_hints = call("api_transfer_hints", "厦门火车站", "xm_m3")["stationSystems"]
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "厦门"
        for item in rail_hints
    ), "厦门火车站应提示转乘国铁厦门"
    line4 = doc["lines"][3]
    assert line4["id"] == "xm_m4" and line4["name"] == "厦门地铁4号线"
    assert line4["type"] == "metro" and line4["color"] == "#E50013"
    assert line4["headway_rush"] == 3 and line4["headway_normal"] == 6
    assert line4["first_train"] == "06:00" and line4["last_train"] == "23:00"
    assert line4["stations"] == [
        "集美软件园北", "后溪", "厦门北站", "官浔", "丙洲", "城场", "洪坑", "前浯",
    ]
    assert line4["travel_minutes"] == [3.0] * 7
    for station, line_id, other_line_id in (
        ("厦门北站", "xm_m1", "xm_m4"),
        ("洪坑", "xm_m3", "xm_m4"),
    ):
        hints = call("api_transfer_hints", station, line_id)["hints"]
        assert any(item["id"] == other_line_id and not item["transfer"] for item in hints), \
            f"{station} 应可同站换乘 {other_line_id}"
    north_rail_hints = call("api_transfer_hints", "厦门北站", "xm_m4")["stationSystems"]
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "厦门北"
        for item in north_rail_hints
    ), "厦门北站应提示转乘国铁厦门北"
    line6 = doc["lines"][4]
    assert line6["id"] == "xm_m6" and line6["name"] == "厦门地铁6号线"
    assert line6["type"] == "metro" and line6["color"] == "#93318E"
    assert line6["headway_rush"] == 3 and line6["headway_normal"] == 6
    assert line6["first_train"] == "06:00" and line6["last_train"] == "23:00"
    assert line6["stations"] == [
        "华侨大学", "杏林湾", "官任", "董任", "内茂", "杏滨", "碑头", "西滨", "马銮中心",
        "鼎美", "林埭", "一农", "角美东", "角海路", "文圃路", "角美中心", "角江路",
    ]
    assert line6["travel_minutes"] == [3.0] * 16
    for station, line_id, other_line_id in (
        ("官任", "xm_m1", "xm_m6"),
        ("马銮中心", "xm_m2", "xm_m6"),
        ("鼎美", "xm_m2", "xm_m6"),
    ):
        hints = call("api_transfer_hints", station, line_id)["hints"]
        assert any(item["id"] == other_line_id and not item["transfer"] for item in hints), \
            f"{station} 应可同站换乘 {other_line_id}"
    fast1 = doc["lines"][5]
    assert fast1["id"] == "xm_bus_k1" and fast1["name"] == "厦门公交快1路"
    assert fast1["short_name"] == "快1路" and fast1["type"] == "bus"
    assert fast1["color"] == "#54C0FF" and fast1["system"] == "快速公交系统"
    assert fast1["headway_rush"] == 15 and fast1["headway_normal"] == 15
    assert fast1["first_train"] == "05:30" and fast1["last_train"] == "22:30"
    assert fast1["stations"] == [
        "厦门北站", "田厝", "东宅", "中科院", "产业研究院", "大学城", "华侨大学", "诚毅学院", "嘉庚体育馆",
        "T4候机楼", "高崎机场", "县后", "双十中学", "市政务服务中心", "金山", "蔡塘", "东芳山庄", "卧龙晓城",
        "龙山桥", "莲坂", "火车站", "金榜公园", "文灶", "二市", "斗西路", "思北", "开禾路口", "第一码头",
    ]
    assert len(fast1["travel_minutes"]) == 27
    assert fast1["travel_minutes"] == [3.0] * 8 + [8.0] + [3.0] * 18
    for station, line_id, other_line_id, transfer_station in (
        ("华侨大学", "xm_bus_k1", "xm_m6", "华侨大学"),
        ("双十中学", "xm_bus_k1", "xm_m3", "湖里创新园"),
        ("蔡塘", "xm_bus_k1", "xm_m2", "蔡塘"),
        ("莲坂", "xm_bus_k1", "xm_m1", "莲坂"),
        ("文灶", "xm_bus_k1", "xm_m1", "文灶"),
        ("火车站", "xm_bus_k1", "xm_m3", "厦门火车站"),
    ):
        hints = call("api_transfer_hints", station, line_id)["hints"]
        assert any(
            item["id"] == other_line_id and item["transfer"]
            and item["transferStation"] == transfer_station
            for item in hints
        ), f"{station} 应提示转乘 {other_line_id} 的 {transfer_station}"
    north_hints = call("api_transfer_hints", "厦门北站", "xm_bus_k1")
    assert any(item["id"] == "xm_m1" and item["transfer"] for item in north_hints["hints"])
    assert any(item["id"] == "xm_m4" and item["transfer"] for item in north_hints["hints"])
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "厦门北"
        for item in north_hints["stationSystems"]
    ), "厦门公交快1路厦门北站应提示换乘地铁及国铁"
    fast2 = doc["lines"][6]
    assert fast2["id"] == "xm_bus_k2" and fast2["name"] == "厦门公交快2路"
    assert fast2["short_name"] == "快2路" and fast2["type"] == "bus"
    assert fast2["color"] == "#54C0FF" and fast2["system"] == "快速公交系统"
    assert fast2["headway_rush"] == 15 and fast2["headway_normal"] == 15
    assert fast2["first_train"] == "06:10" and fast2["last_train"] == "22:00"
    assert fast2["stations"] == [
        "同安枢纽站", "城南", "第三医院", "工业集中区", "四口圳", "轻工食品园", "官浔", "滨海新城（西柯）枢纽站",
        "潘涂", "蔡店", "美峰", "东亭", "后田", "东安", "凤林", "T4候机楼", "高崎机场", "县后", "双十中学",
        "市政务服务中心", "金山", "蔡塘", "东芳山庄", "卧龙晓城", "龙山桥", "莲坂", "火车站", "金榜公园",
        "文灶", "二市", "斗西路", "思北", "开禾路口", "第一码头",
    ]
    assert len(fast2["travel_minutes"]) == 33
    assert fast2["travel_minutes"] == [3.0] * 14 + [8.0] + [3.0] * 18
    guanxun_hints = call("api_transfer_hints", "官浔", "xm_bus_k2")["hints"]
    assert any(
        item["id"] == "xm_m4" and item["transfer"]
        and item["transferStation"] == "官浔"
        for item in guanxun_hints
    ), "厦门公交快2路官浔站应提示转乘地铁官浔站"
    fast3 = doc["lines"][7]
    assert fast3["id"] == "xm_bus_k3" and fast3["name"] == "厦门公交快3路"
    assert fast3["short_name"] == "快3路" and fast3["type"] == "bus"
    assert fast3["color"] == "#54C0FF" and fast3["system"] == "快速公交系统"
    assert fast3["headway_rush"] == 15 and fast3["headway_normal"] == 15
    assert fast3["first_train"] == "06:10" and fast3["last_train"] == "23:00"
    assert fast3["stations"] == [
        "前埔枢纽站", "洪文", "东芳山庄", "卧龙晓城", "龙山桥", "莲坂", "火车站", "金榜公园", "文灶", "二市",
        "斗西路", "思北", "开禾路口", "第一码头",
    ]
    assert len(fast3["travel_minutes"]) == 13
    assert fast3["travel_minutes"] == [3.0] * 13
    fast3_hints = call("api_transfer_hints", "火车站", "xm_bus_k3")
    assert any(
        item["id"] == "xm_m3" and item["transfer"]
        and item["transferStation"] == "厦门火车站"
        for item in fast3_hints["hints"]
    ), "厦门公交快3路火车站应提示转乘地铁厦门火车站"
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "厦门"
        for item in fast3_hints["stationSystems"]
    ), "厦门公交快3路火车站应提示转乘国铁厦门"
    fast5 = doc["lines"][8]
    assert fast5["id"] == "xm_bus_k5" and fast5["name"] == "厦门公交快5路"
    assert fast5["short_name"] == "快5路" and fast5["type"] == "bus"
    assert fast5["color"] == "#54C0FF" and fast5["system"] == "快速公交系统"
    assert fast5["headway_rush"] == 15 and fast5["headway_normal"] == 15
    assert fast5["first_train"] == "06:10" and fast5["last_train"] == "21:20"
    assert fast5["stations"] == [
        "同安枢纽站", "城南", "第三医院", "工业集中区", "四口圳", "轻工食品园", "官浔", "滨海新城（西柯）枢纽站",
        "潘涂", "蔡店", "美峰", "东亭", "后田", "东安", "凤林", "T4候机楼", "高崎机场", "县后", "双十中学",
        "市政务服务中心", "金山", "蔡塘", "洪文", "前埔枢纽站",
    ]
    assert len(fast5["travel_minutes"]) == 23
    assert fast5["travel_minutes"] == [3.0] * 14 + [8.0] + [3.0] * 8
    fast5_hints = call("api_transfer_hints", "官浔", "xm_bus_k5")["hints"]
    assert any(
        item["id"] == "xm_m4" and item["transfer"]
        and item["transferStation"] == "官浔"
        for item in fast5_hints
    ), "厦门公交快5路应复用快速公交系统官浔站已登记的地铁换乘"
    fast6 = doc["lines"][9]
    assert fast6["id"] == "xm_bus_k6" and fast6["name"] == "厦门公交快6路"
    assert fast6["short_name"] == "快6路" and fast6["type"] == "bus"
    assert fast6["color"] == "#54C0FF" and fast6["system"] == "快速公交系统"
    assert fast6["headway_rush"] == 15 and fast6["headway_normal"] == 15
    assert fast6["first_train"] == "06:10" and fast6["last_train"] == "21:20"
    assert fast6["stations"] == [
        "厦门北站", "田厝", "东宅", "中科院", "产业研究院", "大学城", "华侨大学", "诚毅学院", "嘉庚体育馆",
        "T4候机楼", "高崎机场", "县后", "双十中学", "市政务服务中心", "金山", "蔡塘", "洪文", "前埔枢纽站",
    ]
    assert len(fast6["travel_minutes"]) == 17
    assert fast6["travel_minutes"] == [3.0] * 8 + [8.0] + [3.0] * 8
    fast6_north_hints = call("api_transfer_hints", "厦门北站", "xm_bus_k6")
    assert any(item["id"] == "xm_m1" and item["transfer"] for item in fast6_north_hints["hints"])
    assert any(item["id"] == "xm_m4" and item["transfer"] for item in fast6_north_hints["hints"])
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "厦门北"
        for item in fast6_north_hints["stationSystems"]
    ), "厦门公交快6路应复用厦门北站已登记的地铁与国铁换乘"
    fast7 = doc["lines"][10]
    assert fast7["id"] == "xm_bus_k7" and fast7["name"] == "厦门公交快7路"
    assert fast7["short_name"] == "快7路" and fast7["type"] == "bus"
    assert fast7["color"] == "#54C0FF" and fast7["system"] == "快速公交系统"
    assert fast7["headway_rush"] == 15 and fast7["headway_normal"] == 15
    assert fast7["first_train"] == "06:10" and fast7["last_train"] == "21:20"
    assert fast7["stations"] == [
        "厦门北站", "田厝", "东宅", "中科院", "产业研究院", "大学城", "华侨大学", "诚毅学院", "嘉庚体育馆",
        "凤林", "东安", "后田", "东亭", "美峰", "蔡店", "潘涂", "滨海新城（西柯）枢纽站", "官浔",
        "轻工食品园", "四口圳", "工业集中区", "第三医院", "城南", "同安枢纽站",
    ]
    assert len(fast7["travel_minutes"]) == 23
    assert fast7["travel_minutes"] == [3.0] * 23
    fast7_north_hints = call("api_transfer_hints", "厦门北站", "xm_bus_k7")
    assert any(item["id"] == "xm_m1" and item["transfer"] for item in fast7_north_hints["hints"])
    assert any(item["id"] == "xm_m4" and item["transfer"] for item in fast7_north_hints["hints"])
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "厦门北"
        for item in fast7_north_hints["stationSystems"]
    ), "厦门公交快7路应复用厦门北站已登记的地铁与国铁换乘"
    fast8 = doc["lines"][11]
    assert fast8["id"] == "xm_bus_k8" and fast8["name"] == "厦门公交快8路"
    assert fast8["short_name"] == "快8路" and fast8["type"] == "bus"
    assert fast8["color"] == "#54C0FF" and fast8["system"] == "快速公交系统"
    assert fast8["headway_rush"] == 15 and fast8["headway_normal"] == 15
    assert fast8["first_train"] == "07:00" and fast8["last_train"] == "19:00"
    assert fast8["stations"] == [
        "高崎机场", "县后", "双十中学", "市政务服务中心", "金山", "蔡塘", "东芳山庄", "卧龙晓城", "龙山桥",
        "莲坂", "火车站", "金榜公园", "文灶", "二市", "斗西路", "思北", "开禾路口", "第一码头",
    ]
    assert len(fast8["travel_minutes"]) == 17
    assert fast8["travel_minutes"] == [3.0] * 17
    fast8_hints = call("api_transfer_hints", "火车站", "xm_bus_k8")
    assert any(
        item["id"] == "xm_m3" and item["transfer"]
        and item["transferStation"] == "厦门火车站"
        for item in fast8_hints["hints"]
    ), "厦门公交快8路火车站应复用已登记的地铁换乘"
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "厦门"
        for item in fast8_hints["stationSystems"]
    ), "厦门公交快8路火车站应复用已登记的国铁换乘"
    fast9 = doc["lines"][12]
    assert fast9["id"] == "xm_bus_k9" and fast9["name"] == "厦门公交快9路"
    assert fast9["short_name"] == "快9路" and fast9["type"] == "bus"
    assert fast9["color"] == "#54C0FF" and fast9["system"] == "快速公交系统"
    assert fast9["headway_rush"] == 15 and fast9["headway_normal"] == 15
    assert fast9["first_train"] == "07:00" and fast9["last_train"] == "19:00"
    assert fast9["stations"] == [
        "高崎机场", "县后", "双十中学", "市政务服务中心", "金山", "蔡塘", "洪文", "前埔枢纽站",
    ]
    assert len(fast9["travel_minutes"]) == 7
    assert fast9["travel_minutes"] == [3.0] * 7
    fast9_hints = call("api_transfer_hints", "双十中学", "xm_bus_k9")["hints"]
    assert any(
        item["id"] == "xm_m3" and item["transfer"]
        and item["transferStation"] == "湖里创新园"
        for item in fast9_hints
    ), "厦门公交快9路应复用双十中学已登记的地铁换乘"
    print("[√] 厦门：地铁1—6号线及快1、快2、快3、快5、快6、快7、快8、快9路共130个去重站点，快速公交换乘正常")


def check_hongkong() -> None:
    """香港：验证港鐵迪士尼線的繁中站名、线路名、班距及首末班车。"""
    doc = call("api_city_json", "香港")["city"]
    result = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert result["valid"], f"香港线路数据应通过校验：{result['errors']}"
    assert doc["systems"] == ["地铁系统", "机场快线系统", "轻铁系统"]
    line = doc["lines"][0]
    assert line["id"] == "hk_m_disney"
    assert line["name"] == "港鐵迪士尼線"
    assert line["short_name"] == "迪士尼線"
    assert line["type"] == "metro" and line["color"] == "#ED6EA4"
    assert line["headway_rush"] == 10 and line["headway_normal"] == 10
    assert line["first_train"] == "06:00" and line["last_train"] == "01:00"
    assert line["stations"] == ["欣澳", "迪士尼"]
    assert line["travel_minutes"] == [3.0]
    east_rail = doc["lines"][1]
    assert east_rail["id"] == "hk_m_eastrail"
    assert east_rail["name"] == "港鐵東鐵線"
    assert east_rail["short_name"] == "東鐵線"
    assert east_rail["type"] == "metro" and east_rail["color"] == "#61B9E8"
    assert east_rail["system"] == "地铁系统"
    assert east_rail["headway_rush"] == 5 and east_rail["headway_normal"] == 5
    assert east_rail["first_train"] == "06:00" and east_rail["last_train"] == "01:00"
    assert east_rail["stations"] == [
        "金鐘", "會展", "紅磡", "旺角東", "九龍塘", "大圍", "沙田", "火炭",
        "大學", "大埔墟", "太和", "粉嶺", "上水", "羅湖",
    ]
    assert east_rail["travel_minutes"] == [3.0] * 13
    branch = doc["lines"][2]
    assert branch["id"] == "hk_m_eastrail_branch"
    assert branch["name"] == "港鐵東鐵線支线" and branch["short_name"] == "東鐵線支线"
    assert branch["type"] == "metro" and branch["color"] == "#61B9E8"
    assert branch["system"] == "地铁系统"
    assert branch["headway_rush"] == 5 and branch["headway_normal"] == 5
    assert branch["first_train"] == "06:00" and branch["last_train"] == "01:00"
    assert branch["stations"] == [
        "金鐘", "會展", "紅磡", "旺角東", "九龍塘", "大圍", "沙田", "火炭",
        "大學", "大埔墟", "太和", "粉嶺", "上水", "落馬洲",
    ]
    assert branch["travel_minutes"] == [3.0] * 13
    city = call("api_load_city", "香港")
    branch_hints = call("api_transfer_hints", "上水", "hk_m_eastrail_branch")["hints"]
    assert any(
        item["id"] == "hk_m_eastrail" and not item["transfer"]
        for item in branch_hints
    ), "港鐵東鐵線主线与支线应可自上水起同站换乘"
    assert city["city"]["lineCount"] == 23 and city["city"]["stationCount"] == 161
    island = doc["lines"][3]
    assert island["id"] == "hk_m_island" and island["name"] == "港鐵港島線"
    assert island["short_name"] == "港島線" and island["type"] == "metro"
    assert island["color"] == "#0573B9" and island["system"] == "地铁系统"
    assert island["headway_rush"] == 5 and island["headway_normal"] == 5
    assert island["first_train"] == "06:00" and island["last_train"] == "01:00"
    assert island["stations"] == [
        "堅尼地城", "香港大學", "西營盤", "上環", "中環", "金鐘", "灣仔", "銅鑼灣", "天後",
        "炮台山", "北角", "鰂魚涌", "太古", "西灣河", "筲箕灣", "杏花邨", "柴灣",
    ]
    assert island["travel_minutes"] == [3.0] * 16
    island_hints = call("api_transfer_hints", "金鐘", "hk_m_island")["hints"]
    assert any(
        item["id"] == "hk_m_eastrail" and not item["transfer"]
        for item in island_hints
    ), "港鐵港島線与東鐵線应可在金鐘同站换乘"
    kwun_tong = doc["lines"][4]
    assert kwun_tong["id"] == "hk_m_kwuntong" and kwun_tong["name"] == "港鐵觀塘線"
    assert kwun_tong["short_name"] == "觀塘線" and kwun_tong["type"] == "metro"
    assert kwun_tong["color"] == "#01A037" and kwun_tong["system"] == "地铁系统"
    assert kwun_tong["headway_rush"] == 5 and kwun_tong["headway_normal"] == 5
    assert kwun_tong["first_train"] == "06:00" and kwun_tong["last_train"] == "01:00"
    assert kwun_tong["stations"] == [
        "黃埔", "何文田", "油麻地", "旺角", "太子", "石硤尾", "九龍塘", "樂富", "黃大仙",
        "鑽石山", "彩虹", "九龍灣", "牛頭角", "觀塘", "藍田", "油塘", "調景嶺",
    ]
    assert kwun_tong["travel_minutes"] == [3.0] * 16
    kwun_tong_hints = call("api_transfer_hints", "九龍塘", "hk_m_kwuntong")["hints"]
    assert any(
        item["id"] == "hk_m_eastrail" and not item["transfer"]
        for item in kwun_tong_hints
    ), "港鐵觀塘線与東鐵線应可在九龍塘同站换乘"
    south_island = doc["lines"][5]
    assert south_island["id"] == "hk_m_southisland" and south_island["name"] == "港鐵南港島線"
    assert south_island["short_name"] == "南港島線" and south_island["type"] == "metro"
    assert south_island["color"] == "#CECE02" and south_island["system"] == "地铁系统"
    assert south_island["headway_rush"] == 5 and south_island["headway_normal"] == 5
    assert south_island["first_train"] == "06:00" and south_island["last_train"] == "01:00"
    assert south_island["stations"] == ["金鐘", "海洋公園", "黃竹坑", "利東", "海怡半島"]
    assert south_island["travel_minutes"] == [3.0] * 4
    south_island_hints = call("api_transfer_hints", "金鐘", "hk_m_southisland")["hints"]
    assert any(
        item["id"] == "hk_m_island" and not item["transfer"]
        for item in south_island_hints
    ), "港鐵南港島線应可在金鐘换乘港島線"
    assert any(
        item["id"] == "hk_m_eastrail" and not item["transfer"]
        for item in south_island_hints
    ), "港鐵南港島線应可在金鐘换乘東鐵線"
    tko = doc["lines"][6]
    assert tko["id"] == "hk_m_tseung_kwan_o" and tko["name"] == "港鐵將軍澳線"
    assert tko["short_name"] == "將軍澳線" and tko["type"] == "metro"
    assert tko["color"] == "#823F91" and tko["system"] == "地铁系统"
    assert tko["headway_rush"] == 5 and tko["headway_normal"] == 5
    assert tko["first_train"] == "06:00" and tko["last_train"] == "01:00"
    assert tko["stations"] == ["北角", "鰂魚涌", "油塘", "調景嶺", "將軍澳", "坑口", "寶琳"]
    assert tko["travel_minutes"] == [3.0] * 6
    tko_branch = doc["lines"][7]
    assert tko_branch["id"] == "hk_m_tseung_kwan_o_branch"
    assert tko_branch["name"] == "港鐵將軍澳線支线"
    assert tko_branch["short_name"] == "將軍澳線支线" and tko_branch["type"] == "metro"
    assert tko_branch["color"] == "#823F91" and tko_branch["system"] == "地铁系统"
    assert tko_branch["headway_rush"] == 5 and tko_branch["headway_normal"] == 5
    assert tko_branch["stations"] == ["北角", "鰂魚涌", "油塘", "調景嶺", "將軍澳", "康城"]
    assert tko_branch["travel_minutes"] == [3.0] * 5
    tko_branch_hints = call("api_transfer_hints", "將軍澳", "hk_m_tseung_kwan_o_branch")["hints"]
    assert any(
        item["id"] == "hk_m_tseung_kwan_o" and not item["transfer"]
        for item in tko_branch_hints
    ), "港鐵將軍澳線主线与支线应可在將軍澳同站换乘"
    tsuen_wan = doc["lines"][8]
    assert tsuen_wan["id"] == "hk_m_tsuen_wan" and tsuen_wan["name"] == "港鐵荃灣線"
    assert tsuen_wan["short_name"] == "荃灣線" and tsuen_wan["type"] == "metro"
    assert tsuen_wan["color"] == "#DF0C13" and tsuen_wan["system"] == "地铁系统"
    assert tsuen_wan["headway_rush"] == 5 and tsuen_wan["headway_normal"] == 5
    assert tsuen_wan["first_train"] == "06:00" and tsuen_wan["last_train"] == "01:00"
    assert tsuen_wan["stations"] == [
        "中環", "金鐘", "尖沙咀", "佐敦", "油麻地", "旺角", "太子", "深水埗",
        "長沙灣", "荔枝角", "美孚", "荔景", "葵芳", "葵興", "大窩口", "荃灣",
    ]
    assert tsuen_wan["travel_minutes"] == [3.0] * 15
    tsuen_wan_hints = call("api_transfer_hints", "油麻地", "hk_m_tsuen_wan")["hints"]
    assert any(
        item["id"] == "hk_m_kwuntong" and not item["transfer"]
        for item in tsuen_wan_hints
    ), "港鐵荃灣線与觀塘線应可在油麻地同站换乘"
    tuen_ma = doc["lines"][9]
    assert tuen_ma["id"] == "hk_m_tuen_ma" and tuen_ma["name"] == "港鐵屯馬線"
    assert tuen_ma["short_name"] == "屯馬線" and tuen_ma["type"] == "metro"
    assert tuen_ma["color"] == "#923206" and tuen_ma["system"] == "地铁系统"
    assert tuen_ma["headway_rush"] == 5 and tuen_ma["headway_normal"] == 5
    assert tuen_ma["first_train"] == "06:00" and tuen_ma["last_train"] == "01:00"
    assert tuen_ma["stations"] == [
        "屯門", "兆康", "天水圍", "朗屏", "元朗", "錦上路", "荃灣西", "美孚", "南昌",
        "柯士甸", "尖東", "紅磡", "何文田", "土瓜灣", "宋皇台", "啓德", "鑽石山", "顯徑",
        "大圍", "車公廟", "沙田圍", "第一城", "石門", "大水坑", "恆安", "馬鞍山", "烏溪沙",
    ]
    assert tuen_ma["travel_minutes"] == [3.0] * 26
    for station, other_line_id in (
        ("美孚", "hk_m_tsuen_wan"),
        ("紅磡", "hk_m_eastrail"),
        ("何文田", "hk_m_kwuntong"),
        ("鑽石山", "hk_m_kwuntong"),
        ("大圍", "hk_m_eastrail"),
    ):
        hints = call("api_transfer_hints", station, "hk_m_tuen_ma")["hints"]
        assert any(item["id"] == other_line_id and not item["transfer"] for item in hints), \
            f"港鐵屯馬線应可在{station}同站换乘{other_line_id}"
    tung_chung = doc["lines"][10]
    assert tung_chung["id"] == "hk_m_tung_chung" and tung_chung["name"] == "港鐵東涌線"
    assert tung_chung["short_name"] == "東涌線" and tung_chung["type"] == "metro"
    assert tung_chung["color"] == "#F39633" and tung_chung["system"] == "地铁系统"
    assert tung_chung["headway_rush"] == 5 and tung_chung["headway_normal"] == 5
    assert tung_chung["first_train"] == "06:00" and tung_chung["last_train"] == "01:00"
    assert tung_chung["stations"] == ["香港", "九龍", "奧運", "南昌", "荔景", "青衣", "欣澳", "東涌"]
    assert tung_chung["travel_minutes"] == [3.0] * 7
    for station, other_line_id in (
        ("南昌", "hk_m_tuen_ma"),
        ("荔景", "hk_m_tsuen_wan"),
        ("欣澳", "hk_m_disney"),
    ):
        hints = call("api_transfer_hints", station, "hk_m_tung_chung")["hints"]
        assert any(item["id"] == other_line_id and not item["transfer"] for item in hints), \
            f"港鐵東涌線应可在{station}同站换乘{other_line_id}"
    assert doc["aliases"] == [["香港", "中環"], ["尖沙咀", "尖東"]], \
        "香港应声明香港↔中環、尖沙咀↔尖東两组同站异名"
    for station, line_id, other_line_id in (
        ("中環", "hk_m_tsuen_wan", "hk_m_tung_chung"),
        ("尖沙咀", "hk_m_tsuen_wan", "hk_m_tuen_ma"),
    ):
        hints = call("api_transfer_hints", station, line_id)["hints"]
        assert any(item["id"] == other_line_id and not item["transfer"] for item in hints), \
            f"{station}应通过同站异名与其他线路同站换乘"
    for station, line_id in (("九龍", "hk_m_tung_chung"), ("柯士甸", "hk_m_tuen_ma")):
        systems = call("api_transfer_hints", station, line_id)["stationSystems"]
        assert any(
            item["system"] == "国家铁路系统" and item["station"] == "香港西九龙"
            for item in systems
        ), f"{station}应提示转乘国铁香港西九龙"
    airport_express = doc["lines"][11]
    assert airport_express["id"] == "hk_airport_express"
    assert airport_express["name"] == "港鐵機場快線"
    assert airport_express["short_name"] == "機場快線" and airport_express["type"] == "metro"
    assert airport_express["color"] == "#0E8A8F"
    assert airport_express["system"] == "机场快线系统"
    assert airport_express["headway_rush"] == 10 and airport_express["headway_normal"] == 10
    assert airport_express["first_train"] == "05:50" and airport_express["last_train"] == "00:50"
    assert airport_express["stations"] == ["香港", "九龍", "青衣", "機場", "博覽館"]
    assert airport_express["travel_minutes"] == [3.0] * 4
    for station in ("香港", "九龍", "青衣"):
        hints = call("api_transfer_hints", station, "hk_airport_express")["hints"]
        assert any(
            item["id"] == "hk_m_tung_chung" and item["transfer"]
            and item["transferStation"] == station
            for item in hints
        ), f"港鐵機場快線{station}应可转乘地铁系统同站"
    lrt = doc["lines"][12]
    assert lrt["id"] == "hk_lrt_505" and lrt["name"] == "香港輕鐵505"
    assert lrt["short_name"] == "輕鐵505" and lrt["type"] == "tram"
    assert lrt["color"] == "#C5242B" and lrt["system"] == "轻铁系统"
    assert "stations" not in lrt and "travel_minutes" not in lrt, \
        "上下行分离的线路只写双方向站表，不写总站表"
    assert lrt["direction_minutes"]["兆康方向"] == [3.0] * 7 + [6.0] + [3.0] * 7
    assert lrt["direction_minutes"]["三聖方向"] == [6.0] + [3.0] * 6 + [9.0] + [3.0] * 5
    assert lrt["direction_stops"]["兆康方向"] == [
        "三聖", "兆麟", "安定", "市中心", "屯門", "建安", "山景（南）", "山景（北）",
        "石排", "新圍", "良景", "田景", "建生", "青松", "麒麟", "兆康",
    ]
    assert lrt["direction_stops"]["三聖方向"] == [
        "兆康", "青松", "建生", "田景", "良景", "新圍", "石排", "鳴琴",
        "建安", "屯門", "市中心", "安定", "兆麟", "三聖",
    ], "香港輕鐵505上下行分离：兆康方向经山景、三聖方向经鳴琴"
    northeast = call("api_reachable", "hk_lrt_505", "兆康方向", "三聖")["stations"]
    assert "山景（南）" in northeast and "鳴琴" not in northeast, \
        "香港輕鐵505兆康方向不应停靠鳴琴"
    southwest = call("api_reachable", "hk_lrt_505", "三聖方向", "兆康")["stations"]
    assert "鳴琴" in southwest and "山景（南）" not in southwest, \
        "香港輕鐵505三聖方向不应停靠山景（南）"
    for station in ("屯門", "兆康"):
        hints = call("api_transfer_hints", station, "hk_lrt_505")["hints"]
        assert any(
            item["id"] == "hk_m_tuen_ma" and item["transfer"]
            and item["transferStation"] == station
            for item in hints
        ), f"香港輕鐵505{station}应可转乘屯馬線同站"
    lrt507 = doc["lines"][13]
    assert lrt507["id"] == "hk_lrt_507" and lrt507["name"] == "香港輕鐵507"
    assert lrt507["short_name"] == "輕鐵507" and lrt507["type"] == "tram"
    assert lrt507["color"] == "#009949" and lrt507["system"] == "轻铁系统"
    assert lrt507["stations"] == [
        "屯門碼頭", "兆禧", "屯門泳池", "豐景園", "兆麟", "安定", "市中心", "屯門",
        "河田", "蔡意橋", "大興（南）", "大興（北）", "新圍", "良景", "田景",
    ]
    assert lrt507["travel_minutes"] == [3.0] * 14
    assert "direction_stops" not in lrt507, "香港輕鐵507上下行停靠站一致"
    lrt507_hints = call("api_transfer_hints", "屯門", "hk_lrt_507")["hints"]
    assert any(
        item["id"] == "hk_m_tuen_ma" and item["transfer"]
        and item["transferStation"] == "屯門"
        for item in lrt507_hints
    ), "香港輕鐵507应可在屯門转乘屯馬線"
    for lrt_line_id in ("hk_lrt_505", "hk_lrt_507", "hk_lrt_610", "hk_lrt_614", "hk_lrt_614p",
                      "hk_lrt_615", "hk_lrt_615p",
                      "hk_lrt_705", "hk_lrt_706", "hk_lrt_751",
                      "hk_lrt_761p"):
        detail = call("api_line", lrt_line_id)["line"]
        assert detail["headwayText"] == "15分钟一班", \
            f"{detail['name']}班距应为15分钟，实际 {detail['headwayText']}"
    lrt610 = doc["lines"][14]
    assert lrt610["id"] == "hk_lrt_610" and lrt610["name"] == "香港輕鐵610"
    assert lrt610["short_name"] == "輕鐵610" and lrt610["type"] == "tram"
    assert lrt610["color"] == "#411D1A" and lrt610["system"] == "轻铁系统"
    assert lrt610["headway_rush"] == 15 and lrt610["headway_normal"] == 15
    assert lrt610["stations"] == [
        "屯門碼頭", "美樂", "蝴蝶", "輕鐵車廠", "龍門", "青山村", "青雲", "鳴琴", "石排",
        "大興（北）", "大興（南）", "銀圍", "澤豐", "屯門醫院", "兆康", "藍地", "泥圍",
        "鐘屋村", "洪水橋", "塘坊村", "屏山", "水邊圍", "豐年路", "康樂路", "大棠路", "元朗",
    ]
    assert lrt610["travel_minutes"] == [3.0] * 25
    lrt610_hints = call("api_transfer_hints", "元朗", "hk_lrt_610")["hints"]
    assert any(
        item["id"] == "hk_m_tuen_ma" and item["transfer"]
        and item["transferStation"] == "元朗"
        for item in lrt610_hints
    ), "香港輕鐵610应可在元朗转乘屯馬線"
    lrt614 = doc["lines"][15]
    assert lrt614["id"] == "hk_lrt_614" and lrt614["name"] == "香港輕鐵614"
    assert lrt614["short_name"] == "輕鐵614" and lrt614["type"] == "tram"
    assert lrt614["color"] == "#00B8E0" and lrt614["system"] == "轻铁系统"
    assert lrt614["headway_rush"] == 15 and lrt614["headway_normal"] == 15
    assert lrt614["stations"] == [
        "屯門碼頭", "兆禧", "屯門泳池", "豐景園", "兆麟", "安定", "市中心", "杯渡",
        "何福堂", "新墟", "景峰", "鳳地", "兆康", "藍地", "泥圍", "鐘屋村",
        "洪水橋", "塘坊村", "屏山", "水邊圍", "豐年路", "康樂路", "大棠路", "元朗",
    ]
    assert lrt614["travel_minutes"] == [3.0] * 23
    lrt614p = doc["lines"][16]
    assert lrt614p["id"] == "hk_lrt_614p" and lrt614p["name"] == "香港輕鐵614P"
    assert lrt614p["short_name"] == "輕鐵614P" and lrt614p["type"] == "tram"
    assert lrt614p["color"] == "#E77D84" and lrt614p["system"] == "轻铁系统"
    assert lrt614p["headway_rush"] == 15 and lrt614p["headway_normal"] == 15
    assert lrt614p["stations"] == [
        "屯門碼頭", "兆禧", "屯門泳池", "豐景園", "兆麟", "安定", "市中心",
        "杯渡", "何福堂", "新墟", "景峰", "鳳地", "兆康",
    ]
    assert lrt614p["travel_minutes"] == [3.0] * 12
    lrt615 = doc["lines"][17]
    assert lrt615["id"] == "hk_lrt_615" and lrt615["name"] == "香港輕鐵615"
    assert lrt615["short_name"] == "輕鐵615" and lrt615["type"] == "tram"
    assert lrt615["color"] == "#FFDA1B" and lrt615["system"] == "轻铁系统"
    assert lrt615["headway_rush"] == 15 and lrt615["headway_normal"] == 15
    assert lrt615["stations"] == [
        "屯門碼頭", "美樂", "蝴蝶", "輕鐵車廠", "龍門", "青山村", "青雲", "鳴琴", "石排",
        "新圍", "良景", "田景", "建生", "青松", "兆康", "藍地", "泥圍", "鐘屋村",
        "洪水橋", "塘坊村", "屏山", "水邊圍", "豐年路", "康樂路", "大棠路", "元朗",
    ]
    assert lrt615["travel_minutes"] == [3.0] * 25
    lrt615p = doc["lines"][18]
    assert lrt615p["id"] == "hk_lrt_615p" and lrt615p["name"] == "香港輕鐵615P"
    assert lrt615p["short_name"] == "輕鐵615P" and lrt615p["type"] == "tram"
    assert lrt615p["color"] == "#005B73" and lrt615p["system"] == "轻铁系统"
    assert lrt615p["headway_rush"] == 15 and lrt615p["headway_normal"] == 15
    assert lrt615p["stations"] == [
        "屯門碼頭", "美樂", "蝴蝶", "輕鐵車廠", "龍門", "青山村", "青雲", "鳴琴",
        "石排", "新圍", "良景", "田景", "建生", "青松", "麒麟", "兆康",
    ]
    assert lrt615p["travel_minutes"] == [3.0] * 15
    lrt705 = doc["lines"][19]
    assert lrt705["id"] == "hk_lrt_705" and lrt705["name"] == "香港輕鐵705"
    assert lrt705["short_name"] == "輕鐵705" and lrt705["type"] == "tram"
    assert lrt705["color"] == "#6CB644" and lrt705["system"] == "轻铁系统"
    assert lrt705["ring"] is True and lrt705["headway_rush"] == 15
    assert lrt705["directions"] == [{"label": "单向环行", "terminal": None, "reverse": False}]
    assert lrt705["stations"] == [
        "天水圍", "天慈", "天湖", "銀座", "天榮", "天悅", "天秀", "濕地公園",
        "天恆", "天逸", "天富", "頌富", "天瑞", "樂湖", "天耀", "天水圍",
    ]
    assert lrt705["travel_minutes"] == [3.0] * 15
    lrt705_reachable = call("api_reachable", "hk_lrt_705", "单向环行", "天水圍")["stations"]
    assert "天慈" in lrt705_reachable and "天耀" in lrt705_reachable
    assert "天水圍" not in lrt705_reachable, "单向环行可达站不应包含起点自身"
    lrt705_hints = call("api_transfer_hints", "天水圍", "hk_lrt_705")["hints"]
    assert any(
        item["id"] == "hk_m_tuen_ma" and item["transfer"]
        and item["transferStation"] == "天水圍"
        for item in lrt705_hints
    ), "香港輕鐵705应可在天水圍转乘屯馬線"
    lrt706 = doc["lines"][20]
    assert lrt706["id"] == "hk_lrt_706" and lrt706["name"] == "香港輕鐵706"
    assert lrt706["short_name"] == "輕鐵706" and lrt706["type"] == "tram"
    assert lrt706["color"] == "#A771A3" and lrt706["system"] == "轻铁系统"
    assert lrt706["ring"] is True and lrt706["headway_rush"] == 15
    assert lrt706["stations"] == list(reversed(lrt705["stations"])), \
        "香港輕鐵706应为705的反向环行线"
    assert lrt706["travel_minutes"] == [3.0] * 15
    lrt706_reachable = call("api_reachable", "hk_lrt_706", "单向环行", "天水圍")["stations"]
    assert lrt706_reachable[0] == "天耀" and lrt706_reachable[-1] == "天慈", \
        "香港輕鐵706应与705方向相反"
    lrt751 = doc["lines"][21]
    assert lrt751["id"] == "hk_lrt_751" and lrt751["name"] == "香港輕鐵751"
    assert lrt751["short_name"] == "輕鐵751" and lrt751["type"] == "tram"
    assert lrt751["color"] == "#E7792B" and lrt751["system"] == "轻铁系统"
    assert lrt751["headway_rush"] == 15 and lrt751["headway_normal"] == 15
    assert lrt751["direction_stops"]["天逸方向"] == [
        "友愛", "安定", "市中心", "屯門", "河田", "蔡意橋", "澤豐", "屯門醫院", "兆康",
        "藍地", "泥圍", "鐘屋村", "洪水橋", "坑尾村", "天水圍", "天慈", "天湖", "銀座",
        "天榮", "翠湖", "頌富", "天富", "天逸",
    ]
    assert "stations" not in lrt751 and "travel_minutes" not in lrt751
    assert lrt751["direction_minutes"]["天逸方向"] == [3.0] * 22
    assert lrt751["direction_stops"]["友愛方向"] == [
        "天逸", "天富", "頌富", "翠湖", "天榮", "銀座", "天湖", "天慈", "天水圍",
        "坑尾村", "洪水橋", "鐘屋村", "泥圍", "藍地", "兆康", "屯門醫院", "澤豐",
        "蔡意橋", "河田", "屯門", "市中心", "友愛",
    ], "香港輕鐵751安定站仅天逸方向停靠"
    towards_tin_yat = call("api_reachable", "hk_lrt_751", "天逸方向", "友愛")["stations"]
    assert "安定" in towards_tin_yat, "天逸方向应停靠安定"
    towards_yau_oi = call("api_reachable", "hk_lrt_751", "友愛方向", "天逸")["stations"]
    assert "安定" not in towards_yau_oi, "友愛方向不应停靠安定"
    lrt761p = doc["lines"][22]
    assert lrt761p["id"] == "hk_lrt_761p" and lrt761p["name"] == "香港輕鐵761P"
    assert lrt761p["short_name"] == "輕鐵761P" and lrt761p["type"] == "tram"
    assert lrt761p["color"] == "#602A7A" and lrt761p["system"] == "轻铁系统"
    assert lrt761p["headway_rush"] == 15 and lrt761p["headway_normal"] == 15
    assert lrt761p["stations"] == [
        "天逸", "天富", "頌富", "天瑞", "樂湖", "天耀", "坑尾村", "塘坊村",
        "屏山", "水邊圍", "豐年路", "康樂路", "大棠路", "元朗",
    ]
    assert lrt761p["travel_minutes"] == [3.0] * 13
    lrt761p_hints = call("api_transfer_hints", "元朗", "hk_lrt_761p")["hints"]
    assert any(
        item["id"] == "hk_m_tuen_ma" and item["transfer"]
        and item["transferStation"] == "元朗"
        for item in lrt761p_hints
    ), "香港輕鐵761P应可在元朗转乘屯馬線"
    print("[√] 香港：地铁11条、机场快线、轻铁11条共161个去重站点，双向环行与换乘正常")


def check_macao() -> None:
    """澳门：验证轻轨三条线路的类型、站序、班距与横琴国铁转乘。"""
    doc = call("api_city_json", "澳门")["city"]
    result = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert result["valid"], f"澳门线路数据应通过校验：{result['errors']}"
    assert doc["systems"] == ["轻轨系统"], "澳门应登记轻轨系统"
    expected = [
        ("mo_lrt_taipa", "澳門輕軌氹仔線", "#93D017", [
            "媽閣", "海洋", "馬會", "運動場", "排角", "路氹西", "蓮花",
            "協和醫院", "東亞運", "路氹東", "科大", "機場", "氹仔碼頭",
        ]),
        ("mo_lrt_seac_pai_van", "澳門輕軌石排灣線", "#8465BE", ["協和醫院", "石排灣"]),
        ("mo_lrt_hengqin", "澳門輕軌橫琴線", "#B22C3B", ["蓮花", "橫琴"]),
    ]
    for index, (line_id, name, color, stations) in enumerate(expected):
        line = doc["lines"][index]
        assert line["id"] == line_id and line["name"] == name
        assert line["type"] == "apm", f"{name} 线路类型应为 APM"
        assert line["color"] == color and line["system"] == "轻轨系统"
        assert line["headway_rush"] == 15 and line["headway_normal"] == 15
        assert line["first_train"] == "06:30" and line["last_train"] == "00:30"
        assert line["stations"] == stations
        assert line["travel_minutes"] == [3.0] * (len(stations) - 1)
    city = call("api_load_city", "澳门")
    assert city["city"]["lineCount"] == 3 and city["city"]["stationCount"] == 15
    hints = call("api_transfer_hints", "協和醫院", "mo_lrt_seac_pai_van")["hints"]
    assert any(item["id"] == "mo_lrt_taipa" and not item["transfer"] for item in hints), \
        "澳門輕軌石排灣線与氹仔線应可在協和醫院同站换乘"
    hengqin = call("api_transfer_hints", "橫琴", "mo_lrt_hengqin")["stationSystems"]
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "横琴"
        for item in hengqin
    ), "澳門輕軌橫琴線橫琴站应提示转乘国铁横琴"
    print("[√] 澳门：氹仔線、石排灣線、橫琴線共3条轻轨线路，15个去重站点，APM 类型与换乘正常")


def check_jinan() -> None:
    """济南：验证地铁、有轨电车、云巴环线及国铁/跨系统转乘。"""
    doc = call("api_city_json", "济南")["city"]
    result = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert result["valid"] and not result["warnings"], f"济南线路数据应无警告：{result['warnings']}"
    assert doc["systems"] == ["地铁系统", "有轨电车系统", "云巴系统", "快速公交系统"]
    assert doc["station_systems"]["国家铁路系统"]["stations"] == [
        "济南", "济南西", "济南东", "大明湖",
    ]
    metro = [
        ("jn_m1", "济南轨道交通1号线", "#B3499B", 11),
        ("jn_m2", "济南轨道交通2号线", "#EFA93D", 19),
        ("jn_m3", "济南轨道交通3号线", "#18469D", 19),
        ("jn_m4", "济南轨道交通4号线", "#2F9248", 33),
        ("jn_m6", "济南轨道交通6号线", "#26BFF0", 17),
        ("jn_m6w", "济南轨道交通6号线西段", "#26BFF0", 12),
        ("jn_m8", "济南轨道交通8号线", "#62449B", 14),
    ]
    for line_id, name, color, station_count in metro:
        line = next(item for item in doc["lines"] if item["id"] == line_id)
        assert line["name"] == name and line["type"] == "metro"
        assert line["color"] == color and line["system"] == "地铁系统"
        assert line["headway_rush"] == 4 and line["headway_normal"] == 8
        assert line["first_train"] == "06:00" and line["last_train"] == "22:30"
        assert len(line["stations"]) == station_count
        assert line["travel_minutes"] == [3.0] * (station_count - 1)
    jiyang = next(item for item in doc["lines"] if item["id"] == "jn_tram_jiyang")
    assert jiyang["type"] == "tram" and jiyang["color"] == "#5AC4BD"
    assert jiyang["system"] == "有轨电车系统"
    assert (jiyang["headway_rush"], jiyang["headway_normal"]) == (15, 15)
    assert (jiyang["first_train"], jiyang["last_train"]) == ("06:30", "21:00")
    assert jiyang["stations"][0] == "济南东站" and jiyang["stations"][-1] == "济阳北"
    assert jiyang["travel_minutes"] == [10.0, 3.0, 3.0, 3.0, 3.0, 10.0, 10.0, 3.0, 3.0, 3.0], \
        "济南东站与回河两端区间应各记 10 分钟"
    yunba = next(item for item in doc["lines"] if item["id"] == "jn_cloudrail_1")
    assert yunba["type"] == "cloudrail" and yunba["color"] == "#277BA2"
    assert yunba["system"] == "云巴系统" and yunba["ring"] is True
    assert (yunba["headway_rush"], yunba["headway_normal"]) == (9, 9)
    assert (yunba["first_train"], yunba["last_train"]) == ("06:00", "22:00")
    assert len(yunba["stations"]) == 33
    assert yunba["travel_minutes"] == [3.0] * 33, "云巴区间运行时长应为 3 分钟"
    assert yunba["stations"][0] == yunba["stations"][-1] == "徐马"
    assert [item["label"] for item in yunba["directions"]] == ["逆时针", "顺时针"]
    city = call("api_load_city", "济南")
    assert city["city"]["lineCount"] == 22 and city["city"]["stationCount"] == 366
    ccw = call("api_reachable", "jn_cloudrail_1", "逆时针", "彭家庄")["stations"]
    assert len(ccw) == 31 and ccw[0] == "历城二中唐冶校区" and ccw[-1] == "唐冶东路", \
        "云巴逆时针应沿站表顺序绕行整圈"
    east = call("api_transfer_hints", "济南东站", "jn_m3")
    assert any(item["id"] == "jn_tram_jiyang" and item["transfer"] for item in east["hints"]), \
        "济南东站应可在3号线与济阳线之间有轨电车系统转乘"
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "济南东"
        for item in east["stationSystems"]
    ), "济南东站应提示转乘国铁济南东"
    for station, line_id, rail in [
        ("济南站北", "jn_m2", "济南"),
        ("济南西站西广场", "jn_m4", "济南西"),
    ]:
        systems = call("api_transfer_hints", station, line_id)["stationSystems"]
        assert any(
            item["system"] == "国家铁路系统" and item["station"] == rail
            for item in systems
        ), f"{station} 应提示转乘国铁{rail}"
    line3 = next(item for item in doc["lines"] if item["id"] == "jn_m3")
    assert line3["stations"][-2:] == ["遥墙机场南", "遥墙机场"], \
        "济南3号线机场南应更名为遥墙机场南并延伸至遥墙机场"
    assert line3["directions"][0]["label"] == "遥墙机场方向"
    line6w = next(item for item in doc["lines"] if item["id"] == "jn_m6w")
    assert line6w["stations"][0] == "北坦"
    assert line6w["stations"][-1] == "第一医科大学西门"
    assert line6w["directions"][0]["label"] == "第一医科大学西门方向"
    line6w_hints = call("api_transfer_hints", "济南站", "jn_m6w")
    assert any(item["system"] == "国家铁路系统" and item["station"] == "济南"
               for item in line6w_hints["stationSystems"]), \
        "6号线西段济南站应提示转乘国铁济南"
    assert any(item["id"] == "jn_brt_5" and item["transfer"]
               for item in line6w_hints["hints"]), \
        "6号线西段济南站应可跨系统转乘BRT5号线济南站"
    pengjiazhuang = call("api_transfer_hints", "彭家庄", "jn_cloudrail_1")["hints"]
    assert {item["id"] for item in pengjiazhuang if item["transfer"]} >= {"jn_m2", "jn_m4"}, \
        "云巴彭家庄应可跨系统转乘地铁2号线与4号线"
    tangye = call("api_transfer_hints", "唐冶", "jn_cloudrail_1")["hints"]
    assert any(item["id"] == "jn_m4" and item["transfer"] for item in tangye), \
        "云巴唐冶应可跨系统转乘地铁4号线"

    brt_lines = [item for item in doc["lines"] if item["system"] == "快速公交系统"]
    assert len(brt_lines) == 13, f"济南应有13条快速公交线路：{len(brt_lines)}"
    assert all(
        item["type"] == "bus" and item["color"] == "#54C0FF"
        and item["headway_rush"] == 8 and item["headway_normal"] == 8
        for item in brt_lines
    ), "BRT 应统一为公交类型、浅蓝标志色与8分钟班距"
    for line_id, name, first, last, station_count, start, end in [
        ("jn_brt_1", "济南公交BRT1号线", "05:10", "00:00", 28, "济南西站公交枢纽", "全福立交桥西"),
        ("jn_brt_5", "济南公交BRT5号线", "06:00", "00:00", 30, "济南站", "龙驰路龙鼎大道"),
        ("jn_brt_11", "济南公交BRT11号线", "05:30", "23:00", 18, "全福立交桥", "济南东站公交西枢纽"),
        ("jn_brt_13", "济南公交BRT13号线", "06:30", "20:00", 22, "黄岗路", "青岛路公交车场"),
    ]:
        line = next(item for item in doc["lines"] if item["id"] == line_id)
        assert line["name"] == name
        assert line["short_name"] == name.replace("济南公交", "")
        assert (line["first_train"], line["last_train"]) == (first, last)
        assert len(line["stations"]) == station_count
        assert line["travel_minutes"] == [3.0] * (station_count - 1)
        assert line["stations"][0] == start and line["stations"][-1] == end

    brt_transfers = [
        group for group in doc["transfers"]
        if any(endpoint["system"] == "快速公交系统" for endpoint in group)
    ]
    assert len(brt_transfers) == 40, f"BRT 应有40组转乘站对：{len(brt_transfers)}"
    west_hub = next(group for group in brt_transfers if any(
        endpoint["station"] == "济南西站公交枢纽" for endpoint in group
    ))
    assert {endpoint["system"] for endpoint in west_hub} == {
        "快速公交系统", "地铁系统", "国家铁路系统",
    }, "济南西站公交枢纽应把 BRT、地铁与国家铁路写在同一转乘组"
    east_hub = next(group for group in brt_transfers if any(
        endpoint["station"] == "济南东站公交西枢纽" for endpoint in group
    ))
    assert len(east_hub) == 4 and {endpoint["system"] for endpoint in east_hub} == {
        "快速公交系统", "地铁系统", "有轨电车系统", "国家铁路系统",
    }, "济南东站公交西枢纽应为四端转乘组"
    assert len([
        group for group in brt_transfers
        if any(endpoint["system"] == "地铁系统" and endpoint["station"] == "张马屯"
               for endpoint in group)
    ]) == 3, "张马屯的多个 BRT 车站应各自成组，不合并成同系统互转"

    jinan_station_hints = call("api_transfer_hints", "济南站", "jn_brt_5")
    assert any(item["id"] == "jn_m2" and item["transfer"]
               for item in jinan_station_hints["hints"]), \
        "BRT5 济南站应可跨系统转乘地铁2号线济南站北"
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "济南"
        for item in jinan_station_hints["stationSystems"]
    ), "BRT5 济南站应提示转乘国铁济南"
    east_brt = call("api_transfer_hints", "济南东站公交西枢纽", "jn_brt_11")
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "济南东"
        for item in east_brt["stationSystems"]
    ), "济南东站公交西枢纽应提示转乘国铁济南东"
    print("[√] 济南：7条地铁、1条有轨电车、1条云巴环线、13条BRT共366个去重站点，"
          "国铁与跨系统转乘正常")


def check_opening_20261225() -> None:
    """2026-12-25 新线：北京22号线与14号线红庙、廊坊视图、广州12号线中段与13号线延伸。"""
    beijing_doc = call("api_city_json", "北京")["city"]
    check = call("api_validate_city", json.dumps(beijing_doc, ensure_ascii=False))
    assert check["valid"], f"北京新线应通过校验：{check['errors']}"
    bj22 = next(line for line in beijing_doc["lines"] if line["id"] == "bj_m22")
    assert bj22["name"] == "北京地铁22号线" and bj22["color"] == "#F5C1C9"
    assert bj22["headway_rush"] == 9 and bj22["headway_normal"] == 9
    assert len(bj22["stations"]) == 20
    assert bj22["stations"][0] == "红庙" and bj22["stations"][-1] == "平谷"
    assert bj22["travel_minutes"] == [3.0] * 19
    assert [item["label"] for item in bj22["directions"]] == ["平谷方向", "红庙方向"]
    bj14 = next(line for line in beijing_doc["lines"] if line["id"] == "bj_m14")
    red_idx = bj14["stations"].index("红庙")
    assert bj14["stations"][red_idx - 1:red_idx + 2] == ["金台路", "红庙", "大望路"]
    assert len(bj14["travel_minutes"]) == len(bj14["stations"]) - 1 == 33
    call("api_load_city", "北京")
    ride22 = call("api_evaluate", json.dumps({
        "city": "北京",
        "steps": [{
            "line_id": "bj_m22", "direction_label": "平谷方向",
            "from_station": "红庙", "to_station": "平谷", "manual": False,
        }],
    }, ensure_ascii=False))["segments"][0]
    assert ride22["run"] == 57 and ride22["headway"] == "9分钟一班"
    hints = call("api_transfer_hints", "红庙", "bj_m14")["hints"]
    assert any(item["id"] == "bj_m22" and not item["transfer"] for item in hints), \
        "红庙应可同站换乘14号线与22号线"
    langfang = call("api_load_city", "廊坊")
    assert langfang["lines"][0]["id"] == "bj_m22", "廊坊复用北京数据时22号线应置顶"
    assert langfang["city"]["lineCount"] == call("api_load_city", "北京")["city"]["lineCount"]
    print("[√] 北京：22号线红庙—平谷20站、14号线新增红庙，廊坊视图置顶22号线")

    gz_doc = call("api_city_json", "广州-佛山")["city"]
    gz_check = call("api_validate_city", json.dumps(gz_doc, ensure_ascii=False))
    assert gz_check["valid"], f"广州新线应通过校验：{gz_check['errors']}"
    assert not any(line["id"] == "gz_m12w" for line in gz_doc["lines"]), \
        "12号线中段开通后不应再保留西段"
    gz12 = next(line for line in gz_doc["lines"] if line["id"] == "gz_m12")
    assert len(gz12["stations"]) == 25
    assert gz12["stations"][0] == "浔峰岗" and gz12["stations"][-1] == "大学城南"
    assert gz12["stations"][13] == "建设六马路"
    assert gz12["travel_minutes"] == [3.0] * 24
    assert ["建设六马路", "淘金"] in gz_doc["aliases"]
    gz13 = next(line for line in gz_doc["lines"] if line["id"] == "gz_m13")
    assert len(gz13["stations"]) == 34
    assert gz13["stations"][:20] == [
        "鸦岗", "庆丰", "凰岗", "西洲", "槎龙", "松洲", "罗冲围", "西场", "彩虹桥",
        "纪念堂", "仓边路", "建设六马路", "执信", "梅东路", "花城广场北", "冼村",
        "石牌南", "暨大", "员村山顶", "天河公园",
    ]
    assert gz13["stations"][-1] == "新沙"
    assert gz13["travel_minutes"][:19] == [3.0] * 19
    assert [item["label"] for item in gz13["directions"]] == ["新沙方向", "鸦岗方向"]
    call("api_load_city", "广州-佛山")
    ride12 = call("api_evaluate", json.dumps({
        "city": "广州-佛山",
        "steps": [{
            "line_id": "gz_m12", "direction_label": "大学城南方向",
            "from_station": "浔峰岗", "to_station": "大学城南", "manual": False,
        }],
    }, ensure_ascii=False))["segments"][0]
    assert ride12["run"] == 72 and ride12["stopCount"] == 24
    hints = call("api_transfer_hints", "建设六马路", "gz_m12")["hints"]
    assert any(item["id"] == "gz_m5" and not item["transfer"]
               and item["boardStation"] == "淘金" for item in hints), \
        "建设六马路应通过同站异名换乘5号线淘金"
    print("[√] 广州：12号线合并为浔峰岗—大学城南25站，13号线延伸至鸦岗，"
          "建设六马路与淘金同站异名换乘")


def check_chengdu() -> None:
    """成都：验证地铁（含支线、7号线环线、S3号线）、有轨电车与 BRT（Q/F 单向停靠）。"""
    doc = call("api_city_json", "成都")["city"]
    result = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert result["valid"] and not result["warnings"], f"成都线路数据应无警告：{result['warnings']}"
    assert doc["systems"] == ["地铁系统", "有轨电车系统", "快速公交系统"]
    assert doc["region"] == "西南"
    stations = {
        name
        for line in doc["lines"]
        for name in (
            line["stations"] if line.get("stations")
            else [station for stops in line["direction_stops"].values() for station in stops]
        )
    }
    assert len(stations) == 762, f"成都应有 762 个去重站点：{len(stations)}"
    assert sum(1 for line in doc["lines"] if line["system"] == "地铁系统") == 18

    metro = [
        ("cd_m1", "成都地铁1号线", "#380096", 33),
        ("cd_m1b", "成都地铁1号线支线", "#380096", 24),
        ("cd_m2", "成都地铁2号线", "#FA633B", 33),
        ("cd_m3", "成都地铁3号线", "#D6026B", 37),
        ("cd_m4", "成都地铁4号线", "#00AF60", 30),
        ("cd_m5", "成都地铁5号线", "#A14794", 41),
        ("cd_m6", "成都地铁6号线", "#BA7530", 56),
        ("cd_m7", "成都地铁7号线", "#72D1DD", 32),
        ("cd_m8", "成都地铁8号线", "#9EC400", 32),
        ("cd_m9", "成都地铁9号线", "#EAAF0F", 13),
        ("cd_m10", "成都地铁10号线", "#0051BA", 19),
        ("cd_m13", "成都地铁13号线", "#B3A432", 21),
        ("cd_m17", "成都地铁17号线", "#84E2A8", 21),
        ("cd_m18", "成都地铁18号线", "#26686D", 12),
        ("cd_m19", "成都地铁19号线", "#9EA1DB", 22),
        ("cd_m27", "成都地铁27号线", "#00A3E0", 22),
        ("cd_m30", "成都地铁30号线", "#E37591", 22),
        ("cd_s3", "成都地铁S3号线", "#878787", 6),
    ]
    for line_id, name, color, station_count in metro:
        line = next(item for item in doc["lines"] if item["id"] == line_id)
        assert line["name"] == name and line["type"] == "metro"
        assert line["color"] == color and line["system"] == "地铁系统"
        assert line["headway_rush"] == 3 and line["headway_normal"] == 5
        assert line["first_train"] == "06:10" and line["last_train"] == "22:50"
        assert len(line["stations"]) == station_count
        assert line["travel_minutes"] == [3.0] * (station_count - 1)

    ring = next(item for item in doc["lines"] if item["id"] == "cd_m7")
    assert ring["ring"] is True
    assert ring["stations"][0] == ring["stations"][-1] == "火车北站"
    assert [item["label"] for item in ring["directions"]] == ["逆时针", "顺时针"]
    assert ring["directions"][1]["reverse"] is True, "7号线列表顺序为逆时针，另一方向应为顺时针"

    branch = next(item for item in doc["lines"] if item["id"] == "cd_m1b")
    assert branch["stations"][-3:] == ["四河", "广都", "五根松"], "1号线支线应在四河之后分岔"
    assert branch["directions"][0]["terminal"] == "五根松"

    tram = next(item for item in doc["lines"] if item["id"] == "cd_tram_2")
    assert tram["type"] == "tram" and tram["system"] == "有轨电车系统"
    assert tram["color"] == "#80BB35" and len(tram["stations"]) == 22
    assert (tram["first_train"], tram["last_train"]) == ("06:10", "22:00")
    tram_branch = next(item for item in doc["lines"] if item["id"] == "cd_tram_2b")
    assert tram_branch["stations"][0] == "新业路" and tram_branch["stations"][-1] == "仁和"

    west = next(group for group in doc["transfers"] if any(
        endpoint["system"] == "有轨电车系统" and endpoint["station"] == "成都西站"
        for endpoint in group
    ))
    assert len(west) == 3 and {endpoint["system"] for endpoint in west} == {
        "地铁系统", "有轨电车系统", "国家铁路系统",
    }, "成都西站应把地铁、有轨电车与国家铁路写在同一转乘组"
    assert any(
        endpoint["system"] == "有轨电车系统" and endpoint["station"] == "交大犀浦校区"
        for group in doc["transfers"] for endpoint in group
        if any(other["station"] == "交大兴业北街" for other in group)
    ), "有轨电车交大犀浦校区应转乘地铁交大兴业北街"
    assert any(
        endpoint["system"] == "国家铁路系统" and endpoint["station"] == "天府机场"
        for endpoint in next(group for group in doc["transfers"] if any(
            item["station"] == "天府机场1号2号航站楼" for item in group
        ))
    ), "18号线天府机场1号2号航站楼应提示转乘国铁天府机场"

    city = call("api_load_city", "成都")
    assert city["city"]["lineCount"] == 43 and city["city"]["stationCount"] == 762
    hints = call("api_transfer_hints", "火车北站", "cd_m1")
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "成都"
        for item in hints["stationSystems"]
    ), "成都地铁火车北站应提示转乘国铁成都"
    ziyang = call("api_load_city", "资阳")
    assert ziyang["lines"][0]["id"] == "cd_s3", "资阳（复用成都数据）应把 S3 号线置顶"
    assert ziyang["city"]["lineCount"] == 43

    brt_lines = [item for item in doc["lines"] if item["system"] == "快速公交系统"]
    assert len(brt_lines) == 23, f"成都应有 23 条快速公交线路：{len(brt_lines)}"
    assert all(
        item["type"] == "bus" and item["color"] == "#54C0FF"
        and item["headway_rush"] == 5 and item["headway_normal"] == 10
        for item in brt_lines
    ), "成都 BRT 应统一为公交类型、浅蓝标志色与高峰5／平峰10分钟班距"
    k1 = next(item for item in brt_lines if item["id"] == "cd_brt_k1")
    assert k1["ring"] is True and len(k1["stations"]) == 30
    assert k1["stations"][0] == k1["stations"][-1] == "金沙公交站"
    assert [item["label"] for item in k1["directions"]] == ["单向环行"]
    assert (k1["first_train"], k1["last_train"]) == ("05:45", "00:30")
    k3 = next(item for item in brt_lines if item["id"] == "cd_brt_k3")
    assert "stations" not in k3 and "travel_minutes" not in k3, "上下行分离线路只写双方向站表"
    assert list(k3["direction_stops"]) == ["新都客运枢纽方向", "荷花池公交站方向"]
    outbound = k3["direction_stops"]["新都客运枢纽方向"]
    inbound = k3["direction_stops"]["荷花池公交站方向"]
    assert len(outbound) == 25 and len(inbound) == 27
    assert outbound[0] == "荷花池公交站" and outbound[-1] == "新都客运枢纽"
    assert inbound[0] == "新都客运枢纽" and inbound[-1] == "荷花池公交站"
    assert "地铁人民北路站" in outbound and "地铁人民北路站" not in inbound, \
        "K3 的地铁人民北路站应仅去程（Q）停靠"
    assert "火车北站东" in inbound and "火车北站东" not in outbound, \
        "K3 的火车北站东应仅返程（F）停靠"
    assert k3["direction_minutes"]["新都客运枢纽方向"] == [3.0] * 24
    assert k3["direction_minutes"]["荷花池公交站方向"] == [3.0] * 26
    assert call("api_pick_direction", "cd_brt_k3", "荷花池公交站", "新都客运枢纽")["direction"] \
        == "新都客运枢纽方向"
    assert call("api_pick_direction", "cd_brt_k3", "新都客运枢纽", "荷花池公交站")["direction"] \
        == "荷花池公交站方向"
    qujian = next(item for item in brt_lines if item["id"] == "cd_brt_k8_qujian")
    assert len(qujian["stations"]) == 5 and qujian["ring"] is False
    assert [item["label"] for item in qujian["directions"]] == ["地铁马超西路站方向"]
    assert (qujian["first_train"], qujian["last_train"]) == ("06:06", "07:54")
    print("[√] 成都：18条地铁（含1号线支线、7号线环线、S3号线）、2条有轨电车与23条BRT共762个去重站点，"
          "Q/F 单向停靠与国铁／跨系统转乘正常")


def check_color2_direction_and_transfer_merge() -> None:
    """双色方向（工坊线路图）与三端及以上转乘组的合并规则。"""
    for city, line_id, expected in [
        ("上海", "sh_maglev", ""),
        ("上海", "sh_rail_jinshan", "h"),
        ("杭州", "hs_intercity", "h"),
        ("绍兴", "hs_intercity", "h"),
        ("贵阳", "gy_ring_rail", "h"),
    ]:
        doc = call("api_city_json", city)["city"]
        line = next(item for item in doc["lines"] if item["id"] == line_id)
        assert str(line.get("color2_dir") or "") == expected, \
            f"{city}{line_id} 的双色方向应为「{expected or '纵向分带'}」"

    shanghai = call("api_city_json", "上海")["city"]
    broken = json.loads(json.dumps(shanghai, ensure_ascii=False))
    broken["lines"][0]["color2_dir"] = "x"
    warned = call("api_validate_city", json.dumps(broken, ensure_ascii=False))
    assert warned["valid"] and any("color2_dir" in item for item in warned["warnings"]), \
        "非法的双色方向应给出提醒而不阻断校验"

    def endpoints(*pairs):
        return [TransferEndpoint(station=station, system=system) for station, system in pairs]

    chain = [
        endpoints(("甲", "地铁系统"), ("甲", "国家铁路系统")),
        endpoints(("甲", "国家铁路系统"), ("甲", "城际系统")),
    ]
    assert transfer_merge_clusters(chain) == [[0, 1]], "A-B、B-C 且三端系统互异时应合并"
    merged = merge_transfer_groups(chain)
    assert len(merged) == 1 and [item.system for item in merged[0]] == [
        "地铁系统", "国家铁路系统", "城际系统",
    ], "合并后的转乘组应在一对方括号内包含三个系统端点"
    fan_same = [
        endpoints(("甲", "地铁系统"), ("乙", "国家铁路系统")),
        endpoints(("甲", "地铁系统"), ("丙", "国家铁路系统")),
    ]
    assert transfer_merge_clusters(fan_same) == [], "A-B、A-C 且 B、C 同系统时不应合并"
    fan_cross = [
        endpoints(("甲", "地铁系统"), ("乙", "国家铁路系统")),
        endpoints(("甲", "地铁系统"), ("丙", "城际系统")),
    ]
    assert transfer_merge_clusters(fan_cross) == [[0, 1]], "A-B、A-C 且 B、C 分属不同系统时应合并"

    unmerged = json.loads(json.dumps(shanghai, ensure_ascii=False))
    unmerged["transfers"] = [
        [{"system": "地铁系统", "station": "上海南站"},
         {"system": "国家铁路系统", "station": "上海南"}],
        [{"system": "国家铁路系统", "station": "上海南"},
         {"system": "金山铁路系统", "station": "上海南"}],
    ]
    result = call("api_validate_city", json.dumps(unmerged, ensure_ascii=False))
    assert result["valid"] and any(
        "transfers 第 1、2 组可合并为一组" in item for item in result["warnings"]
    ), "校验应提示可合并的转乘组"

    for city, station, systems in [
        ("上海", "上海南", ("地铁系统", "金山铁路系统", "国家铁路系统")),
        ("杭州", "杭州南", ("地铁系统", "国家铁路系统", "城际系统")),
        ("绍兴", "绍兴", ("地铁系统", "国家铁路系统", "城际系统")),
        ("香港", "九龍", ("地铁系统", "国家铁路系统", "机场快线系统")),
    ]:
        doc = call("api_city_json", city)["city"]
        group = next((
            item for item in doc["transfers"]
            if any(endpoint["station"] == station and endpoint["system"] in systems for endpoint in item)
        ), None)
        assert group is not None and all(
            any(endpoint["system"] == system for endpoint in group) for system in systems
        ), f"{city}{station} 的三端转乘站对应写在同一组内"

    for path in sorted(Path(web_api.DATA_DIR).glob("*.json")):
        doc = json.loads(path.read_text(encoding="utf-8"))
        groups = [
            [TransferEndpoint(station=str(endpoint["station"]), system=str(endpoint["system"]))
             for endpoint in group if isinstance(endpoint, dict)]
            for group in doc.get("transfers", [])
        ]
        assert transfer_merge_clusters(groups) == [], f"{path.name} 仍有可合并的转乘组"

    call("api_load_city", "绍兴")
    hints = call("api_transfer_hints", "火车站", "sx_m1")["hints"]
    assert any(item["system"] == "城际系统" and item["transfer"] for item in hints), \
        "合并后绍兴火车站应同时提示转乘国铁与城际系统"
    print("[√] 双色方向：磁浮纵向分带、国铁城际横向一段一色；"
          "三端转乘组已按「系统互异才合并」规范化")


def check_shaoxing() -> None:
    """绍兴：验证地铁线路、铁路换乘与杭州同城共站。"""
    doc = call("api_city_json", "绍兴")["city"]
    assert doc["systems"] == ["地铁系统", "城际系统"]
    line = doc["lines"][0]
    assert line["id"] == "sx_m1" and line["name"] == "绍兴地铁1号线"
    assert line["type"] == "metro" and line["color"] == "#C42D3C"
    assert line["headway_rush"] == 4 and line["headway_normal"] == 8
    assert line["first_train"] == "06:00" and line["last_train"] == "22:30"
    assert line["stations"] == [
        "芳泉", "栖湖", "南池", "劳家葑", "凤凰山", "城南大道", "鲁迅故里", "城市广场", "火车站",
        "大滩", "凤林", "梅山广场", "奥体中心", "黄酒小镇", "镜水路", "瓜渚湖", "明珠广场",
        "中国轻纺城", "越州大道", "鉴水路", "临杭大道", "西沙路", "钱清", "前梅", "杨汛桥",
        "衙前", "姑娘桥",
    ]
    assert line["travel_minutes"] == [3.0] * 26
    branch = doc["lines"][1]
    assert branch["id"] == "sx_m1_branch"
    assert branch["name"] == "绍兴地铁1号线支线"
    assert branch["type"] == "metro" and branch["color"] == "#C42D3C"
    assert branch["headway_rush"] == 4 and branch["headway_normal"] == 8
    assert branch["first_train"] == "06:00" and branch["last_train"] == "22:30"
    assert branch["stations"] == [
        "黄酒小镇", "绍兴一中", "湖西", "大庆寺", "绍兴北站", "会展中心",
    ]
    assert branch["travel_minutes"] == [3.0] * 5
    city = call("api_load_city", "绍兴")
    assert city["city"]["lineCount"] == 4 and city["city"]["stationCount"] == 47
    assert city["city"]["throughServiceIds"] == [], "绍兴地铁线路不应配置贯通运营"
    branch_interchange = call(
        "api_transfer_hints", "黄酒小镇", "sx_m1_branch"
    )["hints"]
    assert any(
        item["id"] == "sx_m1" and item["boardStation"] == "黄酒小镇"
        for item in branch_interchange
    ), "绍兴地铁1号线和独立支线应可在黄酒小镇换乘"
    line_2 = doc["lines"][2]
    assert line_2["id"] == "sx_m2" and line_2["name"] == "绍兴地铁2号线"
    assert line_2["type"] == "metro" and line_2["color"] == "#3C77B5"
    assert line_2["headway_rush"] == 4 and line_2["headway_normal"] == 8
    assert line_2["first_train"] == "06:00" and line_2["last_train"] == "22:30"
    assert line_2["stations"] == [
        "人民医院总院", "梅山广场", "后墅路", "袍谷", "袍中路", "洋泾湖", "恂南", "豆姜", "檀渎",
    ]
    assert line_2["travel_minutes"] == [3.0] * 8
    line_2_interchange = call(
        "api_transfer_hints", "梅山广场", "sx_m2"
    )["hints"]
    assert any(
        item["id"] == "sx_m1" and item["boardStation"] == "梅山广场"
        for item in line_2_interchange
    ), "绍兴地铁1、2号线应可在梅山广场换乘"
    intercity = doc["lines"][3]
    assert intercity["id"] == "hs_intercity"
    assert intercity["name"] == intercity["short_name"] == "绍兴轨道交通城际线"
    assert intercity["type"] == "suburban"
    assert intercity["color"] == "#000000" and intercity["color2"] == "#FFFFFF"
    assert intercity["stations"] == [
        "宁波", "余姚", "上虞", "迪荡", "绍兴", "柯桥", "钱清", "杭州南",
    ]
    assert intercity["travel_minutes"] == [3.0] * 7
    hangzhou_doc = call("api_city_json", "杭州")["city"]
    assert intercity == hangzhou_doc["lines"][19], "两份城市文件应复用完全一致的城际线路定义"
    shaoxing_intercity_hints = call(
        "api_transfer_hints", "火车站", "sx_m1"
    )["hints"]
    assert any(
        item["id"] == "hs_intercity" and item["transferStation"] == "绍兴"
        for item in shaoxing_intercity_hints
    ), "绍兴火车站应提示换乘绍兴轨道交通城际线"
    rail_hints = call(
        "api_transfer_hints", "绍兴北站", "sx_m1_branch"
    )["stationSystems"]
    assert any(
        item["system"] == "国家铁路系统" and item["station"] == "绍兴北"
        for item in rail_hints
    ), "绍兴地铁绍兴北站应提示转乘国铁绍兴北站"

    combined = call("api_load_city", "杭州-绍兴")
    assert combined["city"]["combined"] and combined["city"]["parts"] == ["杭州", "绍兴"]
    assert combined["city"]["lineCount"] == 23
    assert sum(line["id"] == "hs_intercity" for line in combined["lines"]) == 1
    hangzhou_intercity_hints = call(
        "api_transfer_hints", "火车南站", "hz_m5"
    )["hints"]
    assert any(
        item["id"] == "hs_intercity" and item["transferStation"] == "杭州南"
        for item in hangzhou_intercity_hints
    ), "杭州-绍兴组合应保留火车南站至城际线杭州南站的换乘"
    assert {line["id"]: line["cityName"] for line in combined["lines"]}["sx_m1"] == "绍兴"
    interchange_hints = call("api_transfer_hints", "姑娘桥", "sx_m1")["hints"]
    assert any(
        item["id"] == "hz_m5" and item["boardStation"] == "姑娘桥"
        for item in interchange_hints
    ), "杭州-绍兴组合应可在姑娘桥换乘杭州地铁"
    print("[√] 绍兴：地铁1、2号线及独立支线、国铁与杭州-绍兴换乘正常")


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


def check_xuzhou() -> None:
    """徐州地铁1／2／3／6号线：验证线路参数、全程行驶、同站换乘及国铁转乘。"""
    doc = call("api_city_json", "徐州")["city"]
    check = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert check["valid"], f"徐州线路数据应通过校验：{check['errors']}"
    assert doc["systems"] == ["徐州地铁系统"], "徐州应登记一个地铁系统"
    city = call("api_load_city", "徐州")
    assert city["city"]["lineCount"] == 4, "徐州应有四条地铁线路"
    lines = {line["id"]: line for line in city["lines"]}
    line1 = lines["xz_m1"]
    line2 = lines["xz_m2"]
    line3 = lines["xz_m3"]
    line6 = lines["xz_m6"]
    assert line1["name"] == "徐州地铁1号线"
    assert line2["name"] == "徐州地铁2号线"
    assert line3["name"] == "徐州地铁3号线"
    assert line6["name"] == "徐州地铁6号线"
    assert all(line["type"] == "metro" and line["system"] == "徐州地铁系统" for line in lines.values())
    assert line1["color"] == "#9E3840" and line1["stationCount"] == 18
    assert line2["color"] == "#F58220" and line2["stationCount"] == 20
    assert line3["color"] == "#0095D9" and line3["stationCount"] == 22
    assert line6["color"] == "#5D3B7A" and line6["stationCount"] == 16
    assert doc["lines"][0]["stations"] == [
        "路窝", "杏山子", "韩山", "工农路", "人民广场", "苏堤路", "徐医附院", "彭城广场",
        "民主北路", "徐州火车站", "子房山", "铜山路", "黄山垅", "庆丰路", "医科大学",
        "乔家湖", "金龙湖", "徐州东站",
    ], "徐州地铁1号线站序应与提供的清单一致"
    assert doc["lines"][1]["stations"] == [
        "客运北站", "李沃", "九里山", "奔腾大道", "九龙湖", "庆云桥", "彭城广场", "户部山",
        "师大云龙校区", "中心医院", "淮塔", "科技城", "七里沟", "百果园", "拖龙山", "大龙湖",
        "市行政中心", "汉源大道", "新元大道", "新城区东",
    ], "徐州地铁2号线站序应与提供的清单一致"
    assert doc["lines"][2]["stations"] == [
        "振兴大道", "蟠桃", "经贸学校", "金山桥", "杨圧", "下淀", "白云山", "徐州火车站",
        "天桥", "和平大桥", "淮塔", "矿大文昌校区", "南三环路", "翟山", "师范大学",
        "玉泉河", "无名山公园", "浦江路", "焦山", "钱江路", "高新区南", "银山",
    ], "徐州地铁3号线站序应与提供的清单一致"
    assert doc["lines"][3]["stations"] == [
        "铜山中医院", "玉泉河", "高家营", "驿城", "检测园", "塘坊", "市中医院", "迎宾大道",
        "丽水路", "市行政中心", "一中南", "奥体中心", "博览中心", "赵武", "大湖", "徐州东站",
    ], "徐州地铁6号线站序应与提供的清单一致"
    for line in (line1, line2, line3, line6):
        assert line["headwayText"] == "高峰4分钟一班 / 平峰9分钟一班"
        assert line["firstTrain"] == "06:00" and line["lastTrain"] == "23:00"
    assert line1["directions"] == ["徐州东站方向", "路窝方向"]
    assert line2["directions"] == ["新城区东方向", "客运北站方向"]
    assert line3["directions"] == ["银山方向", "振兴大道方向"]
    assert line6["directions"] == ["徐州东站方向", "铜山中医院方向"]
    assert len(doc["lines"][0]["travel_minutes"]) == 17
    assert len(doc["lines"][1]["travel_minutes"]) == 19
    assert len(doc["lines"][2]["travel_minutes"]) == 21
    assert len(doc["lines"][3]["travel_minutes"]) == 15
    assert all(minutes == 3.0 for line in doc["lines"] for minutes in line["travel_minutes"])

    for line_id, direction, start, end, stop_count in (
        ("xz_m1", "徐州东站方向", "路窝", "徐州东站", 17),
        ("xz_m2", "新城区东方向", "客运北站", "新城区东", 19),
        ("xz_m3", "银山方向", "振兴大道", "银山", 21),
        ("xz_m6", "徐州东站方向", "铜山中医院", "徐州东站", 15),
    ):
        result = call("api_evaluate", json.dumps({
            "city": "徐州",
            "steps": [{
                "line_id": line_id, "direction_label": direction,
                "from_station": start, "to_station": end, "manual": False,
            }],
        }, ensure_ascii=False))
        assert result["failedStep"] is None, f"{line_id} 全程应可计算：{result.get('error')}"
        assert result["segments"][0]["stopCount"] == stop_count

    hints = {hint["id"]: hint for hint in call("api_transfer_hints", "彭城广场", "xz_m1")["hints"]}
    assert "xz_m2" in hints and hints["xz_m2"]["transfer"] is False, \
        "彭城广场应支持徐州地铁1／2号线同站换乘"
    station_hints = {
        hint["id"]: hint
        for hint in call("api_transfer_hints", "徐州火车站", "xz_m1")["hints"]
    }
    assert "xz_m3" in station_hints and station_hints["xz_m3"]["transfer"] is False, \
        "徐州火车站应支持徐州地铁1／3号线同站换乘"
    station_hints = {
        hint["id"]
        for hint in call("api_transfer_hints", "淮塔", "xz_m2")["hints"]
    }
    assert "xz_m3" in station_hints, "淮塔应支持徐州地铁2／3号线同站换乘"
    for station, source_line in (
        ("玉泉河", "xz_m3"),
        ("市行政中心", "xz_m2"),
        ("徐州东站", "xz_m1"),
    ):
        station_hints = {
            hint["id"]
            for hint in call("api_transfer_hints", station, source_line)["hints"]
        }
        assert "xz_m6" in station_hints, f"{station} 应支持徐州地铁6号线换乘"

    for station, rail_station in (("徐州火车站", "徐州"), ("徐州东站", "徐州东")):
        systems = {
            item["system"]: item for item in call("api_transfer_hints", station, "")["stationSystems"]
        }
        assert systems["国家铁路系统"]["station"] == rail_station, \
            f"{station} 应提示转乘国家铁路 {rail_station}"
    print("[√] 徐州：4 条地铁线路、76 站，6 号线可换乘 1／2／3 号线，2 站可转乘国家铁路")


def check_changzhou() -> None:
    """常州：1／2 号线在文化宫同站换乘，三处轨道车站可转乘国家铁路；
    B1／B10／B11／B12／B13／B15／B18／B22／B23 快速公交可转乘地铁与国铁，
    B2／B10／B11／B12／B13／B15／B18／B22／B23 快速公交上下行分离，
    并包含 H1／H2、H3／H4 两组单向环行公交。"""
    doc = call("api_city_json", "常州")["city"]
    check = call("api_validate_city", json.dumps(doc, ensure_ascii=False))
    assert check["valid"], f"常州线路数据应通过校验：{check['errors']}"
    assert doc["systems"] == ["常州地铁系统", "常州快速公交系统"], "常州应按轨道—公交排列系统"
    city = call("api_load_city", "常州")
    assert city["city"]["lineCount"] == 16, "常州应有两条地铁线路、十条快速公交线路与 H1—H4"
    assert [line["id"] for line in city["lines"]] == [
        "cz_m1", "cz_m2", "cz_bus_b1", "cz_bus_b2", "cz_bus_b10", "cz_bus_b11",
        "cz_bus_b12", "cz_bus_b13", "cz_bus_b15", "cz_bus_b18", "cz_bus_b22", "cz_bus_b23",
        "cz_bus_h1", "cz_bus_h2", "cz_bus_h3", "cz_bus_h4",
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
        ("cz_bus_h1", "#54C0FF", 53, ["单向环行"]),
        ("cz_bus_h2", "#54C0FF", 54, ["单向环行"]),
        ("cz_bus_h3", "#54C0FF", 42, ["单向环行"]),
        ("cz_bus_h4", "#54C0FF", 42, ["单向环行"]),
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
        elif line_id in {"cz_bus_h1", "cz_bus_h2"}:
            assert line["type"] == "bus" and line["headwayText"] == "高峰10分钟一班 / 平峰15分钟一班"
            assert line["firstTrain"] == "05:30" and line["lastTrain"] == "21:20"
            assert line["ring"] is True
        elif line_id in {"cz_bus_h3", "cz_bus_h4"}:
            assert line["type"] == "bus" and line["headwayText"] == "高峰10分钟一班 / 平峰15分钟一班"
            assert line["firstTrain"] == "06:00" and line["lastTrain"] == "19:50"
            assert line["ring"] is True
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
    for line_id, start, end in (
        ("cz_bus_h1", "永宁雅苑", "绿洲家园"),
        ("cz_bus_h2", "永宁路公交枢纽", "永宁雅苑"),
        ("cz_bus_h3", "武进建设局东门", "环府路延政大道"),
        ("cz_bus_h4", "淹城公交枢纽", "武进建设局东门"),
    ):
        assert call("api_pick_direction", line_id, start, end)["direction"] == "单向环行"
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
        ("cz_bus_h1", "单向环行", "永宁雅苑", "绿洲家园", 3),
        ("cz_bus_h2", "单向环行", "永宁路公交枢纽", "永宁雅苑", 1),
        ("cz_bus_h3", "单向环行", "武进建设局东门", "环府路延政大道", 2),
        ("cz_bus_h4", "单向环行", "淹城公交枢纽", "武进建设局东门", 1),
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
    for line_id, station, metro_station in (
        ("cz_bus_h1", "奥体中心北", "奥体中心"),
        ("cz_bus_h1", "长江路勤业路", "勤业"),
        ("cz_bus_h1", "中吴大道和平路", "茶山"),
        ("cz_bus_h1", "五角场新村", "五角场"),
        ("cz_bus_h1", "三角场", "三角场"),
        ("cz_bus_h2", "红梅新村", "三角场"),
        ("cz_bus_h3", "工程学院", "科教城北"),
        ("cz_bus_h3", "花园街广电路", "新天地公园"),
        ("cz_bus_h4", "花园街府东路", "延政大道"),
    ):
        hints = call("api_transfer_hints", station, line_id)
        assert any(
            hint["id"] in {"cz_m1", "cz_m2"}
            and hint["transfer"] and hint["boardStation"] == metro_station
            for hint in hints["hints"]
        ), f"{line_id} 的 {station} 应可转乘地铁 {metro_station}"
    for station, rail_station in (
        ("常州北站", "常州北"), ("常州火车站", "常州"), ("武进沿江城际", "武进"),
    ):
        systems = {
            item["system"]: item for item in call("api_transfer_hints", station, "")["stationSystems"]
        }
        assert systems["国家铁路系统"]["station"] == rail_station, \
            f"{station} 应提示转乘国家铁路 {rail_station}"
    print("[√] 常州：2 条地铁 + B1／B2／B10／B11／B12／B13／B15／B18／B22／B23 快速公交 + H1—H4 环线，"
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
    assert names["广东城际系统"]["station"] == "番禺", f"应提示转乘广东城际系统的番禺站：{names}"
    assert names["国家铁路系统"]["station"] == "广州南", f"应提示转乘国铁广州南：{names}"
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

    gzfs = call("api_city_json", "广州-佛山")["city"]
    call("api_load_city", "广州-佛山")
    kept = [
        group for group in gzfs["transfers"]
        if not any(endpoint["system"] == "广东城际系统" for endpoint in group)
    ]
    assert len(kept) == 13, f"不含广东城际的13组转乘站对应全部保留：实际 {len(kept)}"
    for station, line_id, rail_station in (
        ("广州火车站", "gz_m2", "广州"),
        ("广州东站", "gz_m1", "广州东"),
        ("庆盛", "gz_m4", "南沙北"),
        ("顺德学院站", "fs_m3", "顺德学院"),
        ("佛山站", "fs_m2", "佛山"),
        ("新塘", "gz_m13", "新塘南"),
    ):
        systems = call("api_transfer_hints", station, line_id)["stationSystems"]
        assert any(
            item["system"] == "国家铁路系统" and item["station"] == rail_station
            for item in systems
        ), f"{station} 应提示转乘国铁{rail_station}：{systems}"
        group = next(
            (item for item in gzfs["transfers"]
             if any(endpoint["system"] == "地铁系统" and endpoint["station"] == station
                    for endpoint in item)),
            None,
        )
        assert group is not None and len(group) == 2, f"{station} 应保留两端转乘站对：{group}"
        assert all(endpoint["system"] != "广东城际系统" for endpoint in group), \
            f"{station} 的转乘站对不应包含广东城际系统：{group}"
    declared_rail = set(gzfs["station_systems"]["国家铁路系统"]["stations"])
    used_rail = {
        endpoint["station"] for group in gzfs["transfers"] for endpoint in group
        if endpoint["system"] == "国家铁路系统"
    }
    assert declared_rail == used_rail, \
        f"国铁站表应只保留转乘站对中出现的车站：多余 {declared_rail - used_rail}"
    for station, line_id, expected in (
        ("佛山西站", "fs_f3", (("国家铁路系统", "佛山西"), ("广东城际系统", "佛山西"))),
        ("广州南站", "gz_m2", (("国家铁路系统", "广州南"), ("广东城际系统", "番禺"))),
        ("广州北站", "gz_m9", (("国家铁路系统", "广州北"), ("广东城际系统", "花都"))),
        ("石潭", "gz_m14", (("国家铁路系统", "广州白云"), ("广东城际系统", "广州白云"))),
        ("新塘南", "", (("国家铁路系统", "新塘南"),)),
    ):
        systems = call("api_transfer_hints", station, line_id)["stationSystems"]
        names = {(item["system"], item["station"]) for item in systems}
        for pair in expected:
            assert pair in names, f"{station} 应提示转乘 {pair[0]} {pair[1]}：{names}"
    print("[√] 广州-佛山：21组城际站对按新表重建，13组非城际站对（含6组国铁换乘）保留")


if __name__ == "__main__":
    raise SystemExit(main())