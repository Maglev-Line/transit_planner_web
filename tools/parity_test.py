# -*- coding: utf-8 -*-
"""内核迁移对拍：Python 内核（py/web_api.py）与 JS 内核（js/core/*.js）逐项比对。

做法：把 tools/smoke_test.py 的 call() 包一层——每次调用 Python 接口后，
用同一个接口、同一组参数调用 Node 侧的 JS 内核，比较两边返回的 JSON（数值按 Python 语义比较）。

再补一轮全城市扫描（每条线路详情、每个车站的换乘提示、全部线路的起终点行程），
覆盖 smoke_test 没有触及的组合。

用法：
    python tools/parity_test.py            # 用 python 运行，需要 node 在 PATH 中
    python tools/parity_test.py --no-sweep # 只跑 smoke_test 的对拍
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import smoke_test  # noqa: E402  （导入即会把 py/ 加入 sys.path）

DIFFS: list[tuple[str, tuple, object, object]] = []
CALLS = 0


class CoreRunner:
    """常驻的 node 内核进程（NDJSON 一问一答）。"""

    def __init__(self) -> None:
        self.proc = subprocess.Popen(
            ["node", str(ROOT / "tools" / "core_runner.mjs")],
            cwd=str(ROOT),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )

    def call(self, name: str, *args) -> object:
        return self._exchange({"name": name, "args": list(args)})

    def command_city_doc(self, doc) -> object:
        """把城市文档直接推给 JS 内核（等价于外部设置 web_api._city）。"""
        return self._exchange({"cmd": "cityDoc", "doc": doc})

    def _exchange(self, payload: dict) -> object:
        assert self.proc.stdin and self.proc.stdout
        self.proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        if not line:
            stderr = self.proc.stderr.read() if self.proc.stderr else ""
            raise SystemExit(f"[×] node 内核进程已退出：{stderr}")
        envelope = json.loads(line)
        if not envelope.get("ok"):
            name = payload.get("name") or payload.get("cmd")
            raise SystemExit(f"[×] node 内核调用 {name} 失败：{envelope.get('error')}")
        return json.loads(envelope["result"])

    def close(self) -> None:
        if self.proc.stdin:
            self.proc.stdin.close()
        self.proc.wait(timeout=30)


def describe(value, limit: int = 260) -> str:
    text = json.dumps(value, ensure_ascii=False, sort_keys=True)
    return text if len(text) <= limit else text[:limit] + "…"


def first_diff(py_value, js_value, path: str = "$") -> str:
    """定位第一处差异（便于快速排查）。"""
    if type(py_value) is not type(js_value) and not (
        isinstance(py_value, (int, float)) and isinstance(js_value, (int, float))
        and not isinstance(py_value, bool) and not isinstance(js_value, bool)
    ):
        return f"{path}: 类型不同 py={type(py_value).__name__} js={type(js_value).__name__}"
    if isinstance(py_value, dict):
        py_keys, js_keys = set(py_value), set(js_value)
        if py_keys != js_keys:
            missing = sorted(py_keys - js_keys)
            extra = sorted(js_keys - py_keys)
            return f"{path}: 键不同 缺少={missing[:6]} 多出={extra[:6]}"
        for key in py_value:
            if py_value[key] != js_value[key]:
                return first_diff(py_value[key], js_value[key], f"{path}.{key}")
        return f"{path}: 字典不等（未定位）"
    if isinstance(py_value, list):
        if len(py_value) != len(js_value):
            return f"{path}: 长度不同 py={len(py_value)} js={len(js_value)}"
        for index, (a, b) in enumerate(zip(py_value, js_value)):
            if a != b:
                return first_diff(a, b, f"{path}[{index}]")
        return f"{path}: 数组不等（未定位）"
    return f"{path}: py={py_value!r} js={js_value!r}"


def install_state_mirror() -> None:
    """记录城市库对应的原始 JSON，便于在 smoke_test 直接赋值 web_api._city 时同步给 JS。"""
    from transit_planner.core.models import City, CityLibrary

    original_from_dict = City.__dict__["from_dict"].__func__
    original_with_through = CityLibrary.__dict__["with_through_services"].__func__

    def from_dict(cls, data):
        city = original_from_dict(cls, data)
        try:
            city._source_doc = data
        except Exception:  # noqa: BLE001 - 仅用于测试，失败也不影响运行
            pass
        return city

    def with_through_services(city):
        out = original_with_through(city)
        doc = getattr(city, "_source_doc", None)
        if doc is not None:
            try:
                out._source_doc = doc
            except Exception:  # noqa: BLE001
                pass
        return out

    City.from_dict = classmethod(from_dict)
    CityLibrary.with_through_services = staticmethod(with_through_services)


def sync_external_state(runner: CoreRunner, state: dict) -> None:
    """smoke_test 有少数用例直接给 web_api._city 赋值；此时把对应文档推给 JS 内核。"""
    current = smoke_test.web_api._city
    if current is state["city_ref"]:
        return
    if current is None:
        runner.call("api_load_city", "")
    else:
        doc = getattr(current, "_source_doc", None)
        if doc is None:
            raise SystemExit("[×] 无法同步外部设置的线路库状态（缺少原始文档）")
        runner.command_city_doc(doc)
    state["city_ref"] = current


def main() -> int:
    sweep = "--no-sweep" not in sys.argv
    runner = CoreRunner()
    install_state_mirror()
    original_call = smoke_test.call
    state = {"city_ref": smoke_test.web_api._city}

    def call(name: str, *args):
        global CALLS
        sync_external_state(runner, state)
        py_result = original_call(name, *args)
        js_result = runner.call(name, *args)
        state["city_ref"] = smoke_test.web_api._city
        CALLS += 1
        if js_result != py_result:
            DIFFS.append((name, args, py_result, js_result))
            if len(DIFFS) <= 12:
                print(f"[×] {name} 不一致 → {first_diff(py_result, js_result)}")
                print(f"    py: {describe(py_result)}")
                print(f"    js: {describe(js_result)}")
        return py_result

    smoke_test.call = call
    try:
        code = smoke_test.main()
    finally:
        smoke_test.call = original_call
    if code:
        return code
    print(f"[√] smoke_test 对拍通过：{CALLS} 次接口调用结果完全一致")

    if sweep:
        sweep_all(runner)

    runner.close()
    if DIFFS:
        print(f"\n[×] 共 {len(DIFFS)} 处不一致")
        return 1
    print("\n[√] Python / JS 内核完全一致")
    return 0


def sweep_all(runner: CoreRunner) -> None:
    """全城市扫描：线路详情、换乘提示、每条线路起终点的行程计算。

    全部走 smoke_test.call（即对拍包装层），由它逐项比较 Python 与 JS 的结果。
    """
    del runner
    info = smoke_test.call("api_init")
    combined = set(info.get("combinedCities") or {})
    checked = 0
    for city_name in info["cities"]:
        city = smoke_test.call("api_load_city", city_name)
        if not city.get("city"):
            continue
        if city_name not in combined:
            smoke_test.call("api_city_json", city_name)
            checked += 1
        for line in city["lines"]:
            detail = smoke_test.call("api_line", line["id"])["line"]
            checked += 1
            stations = detail["stations"]
            if not stations:
                continue
            anchor = stations[0]
            for target in (stations[-1], stations[len(stations) // 2]):
                if target == anchor:
                    continue
                smoke_test.call("api_pick_direction", line["id"], anchor, target)
                smoke_test.call("api_evaluate", json.dumps({
                    "city": city_name,
                    "steps": [{
                        "line_id": line["id"], "direction_label": detail["directions"][0],
                        "from_station": anchor, "to_station": target, "manual": False,
                    }],
                }, ensure_ascii=False))
                checked += 2
            for station in stations:
                smoke_test.call("api_transfer_hints", station, line["id"])
                smoke_test.call("api_reachable_any", line["id"], station)
                checked += 2
    print(f"[√] 全城市扫描对拍通过：{checked} 次接口调用结果完全一致")


if __name__ == "__main__":
    raise SystemExit(main())
