"""规划引擎：终点站方向解析、分段时长、经停站、换乘提示、全程汇总。

设计原则：纯手动串联（交通迷可自由绕路），本引擎只负责『算』与『提示』。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from .models import City, Line, Direction, Step, Trip, TransferEndpoint, LineError, TYPE_METRO


# ---------------- 转乘 / 同站异名 / 付费区 ----------------

def alias_names(city: City | None, station: str, system: str | None = None) -> list[str]:
    """返回与某站同站异名的全部站名（含自身）。"""
    if city is None:
        return [station]
    for grp in city.aliases:
        if station in grp:
            return grp
    return [station]


def _endpoint_matches(endpoint: TransferEndpoint, station: str, system: str | None) -> bool:
    return endpoint.station == station and (
        system is None or not endpoint.system or endpoint.system == system
    )


def transfer_targets(city: City | None, station: str, system: str | None) -> list[TransferEndpoint]:
    """返回明确关联的跨系统站点；空系统端点仅用于读取旧版数据。"""
    if city is None:
        return []
    targets: list[TransferEndpoint] = []
    for group in city.transfers:
        sources = [endpoint for endpoint in group if _endpoint_matches(endpoint, station, system)]
        for source in sources:
            for target in group:
                if target is source or target.station == "" or target.station == station and (
                    not target.system or system is not None and target.system == system
                ):
                    continue
                if source.system and target.system and source.system == target.system:
                    continue
                if target not in targets:
                    targets.append(target)
    return targets


def related_station_names(city: City, station: str, system: str | None = None) -> list[str]:
    """返回同站异名及已声明转乘站中关联的站名。"""
    groups = city.aliases
    names = [station]
    seen = {station}
    pending = [station]
    while pending:
        current = pending.pop()
        for group in groups:
            if current in group:
                for name in group:
                    if name not in seen:
                        seen.add(name)
                        names.append(name)
                        pending.append(name)
    for endpoint in transfer_targets(city, station, system):
        if endpoint.station not in seen:
            names.append(endpoint.station)
    return names


def station_name_on_line(city: City, line: Line, station: str) -> str:
    """返回关联站名中在线路上实际使用的名称（同站异名、已声明的转乘站对都算）。"""
    return next(
        (name for name in related_station_names(city, station) if name in line.stations),
        station,
    )


def stations_same(city: City | None, a: str, b: str,
                  a_system: str | None = None, b_system: str | None = None) -> bool:
    """两站是否为同一车站（同名或同站异名），同付费系统不出闸。"""
    if a_system is not None and b_system is not None and a_system != b_system:
        return False
    if a == b:
        return True
    if city is None:
        return False
    for grp in city.aliases:
        if a in grp and b in grp:
            return True
    return False


def is_known_transfer(city: City | None, a: str, b: str,
                      a_system: str | None = None, b_system: str | None = None) -> bool:
    """判断两个系统限定的车站是否在数据中声明为跨系统转乘站对。"""
    if city is None:
        return False
    for grp in city.transfers:
        sources = [endpoint for endpoint in grp if _endpoint_matches(endpoint, a, a_system)]
        destinations = [endpoint for endpoint in grp if _endpoint_matches(endpoint, b, b_system)]
        for source in sources:
            for destination in destinations:
                if source is destination:
                    continue
                if source.system and destination.system and source.system == destination.system:
                    continue
                if a_system is not None and b_system is not None and a_system == b_system:
                    if source.system and destination.system:
                        continue
                return True
    return False


def step_is_transfer(city: City | None, prev_arrival: str | None, step: Step,
                     prev_system: str | None = None, current_system: str | None = None) -> bool:
    """本段上车前是否跨系统转乘；用户强制指定优先。"""
    if step.transfer is not None:
        return bool(step.transfer)
    if prev_system is not None and current_system is not None and prev_system != current_system:
        return True
    if (
        prev_arrival is not None
        and prev_system is not None
        and current_system is not None
        and is_known_transfer(city, prev_arrival, step.from_station, prev_system, current_system)
    ):
        return True
    return False


def direction_sign(line: Line, direction: Direction) -> int:
    """返回乘车方向沿站表的走向：+1 升序，-1 降序（环线按 reverse 决定）。

    方向自带停靠站表时（上下行分离），第一个有站表的方向视为正向，
    其余方向视为反向；站表按各自的行车顺序记录，不再依赖总站表的终点位置。
    """
    if line.direction_stops:
        own = line.stop_list(direction.label)
        if own:
            first = next(
                (item for item in line.directions if line.stop_list(item.label)),
                None,
            )
            return 1 if first is not None and direction.label == first.label else -1
    if direction.terminal is not None:
        idx = line.station_index(direction.terminal)
        return 1 if idx == len(line.stations) - 1 else -1
    return -1 if direction.reverse else 1


def _ring_unique_count(line: Line) -> int:
    """环线的真实站数。站表按「首尾相连」重复记录了闭合站
    （stations[0] == stations[-1]）时，去重后以 n-1 站走环，避免把闭合站算两次。"""
    n = len(line.stations)
    if n >= 2 and line.stations[0] == line.stations[-1]:
        return n - 1
    return n


def _path_indices(line: Line, sign: int, from_idx: int, to_idx: int):
    """求从 from_idx 沿 sign 到 to_idx 的站序；环线允许绕行。
    返回 (indices, minutes) 其中 indices 含起点终点，minutes 为该段运行分钟。
    """
    n = len(line.stations)
    if line.ring:
        m = _ring_unique_count(line)  # 真实站数（闭合站去重）
        from_idx %= m
        to_idx %= m
        # 顺时针收集
        stops = []
        cur = from_idx
        stops.append(cur)
        minutes = 0.0
        full_loop = from_idx == to_idx
        while cur != to_idx or (full_loop and len(stops) == 1):
            nxt = (cur + sign) % m
            minutes += line.travel_minutes[cur if sign > 0 else nxt]
            cur = nxt
            stops.append(cur)
            if len(stops) > m + 1:
                raise LineError(f"线路 {line.name} 中 {line.stations[from_idx]} 无法到达 {line.stations[to_idx]}")
        return stops, minutes
    # 非环线
    delta = to_idx - from_idx
    if sign > 0 and delta <= 0:
        raise LineError(f"在 {line.name} 当前方向（{direction_label(line, from_idx)}）中，无法从 {line.stations[from_idx]} 到 {line.stations[to_idx]}")
    if sign < 0 and delta >= 0:
        raise LineError(f"在 {line.name} 当前方向中，无法从 {line.stations[from_idx]} 到 {line.stations[to_idx]}")
    indices = list(range(from_idx, to_idx + sign, sign))
    # 上下行都沿同一组区间行驶：取两站之间全部区间的时长（下行不再错开一段）
    minutes = sum(line.travel_minutes[i] for i in range(min(from_idx, to_idx), max(from_idx, to_idx)))
    return indices, minutes


def direction_label(line: Line, station_idx: int) -> str:
    """给定当前站下标，返回驶向的方向标签（沿默认方向）。"""
    if len(line.directions) == 2:
        return line.directions[1].label
    return line.directions[0].label


def section_minutes(line: Line, a: str, b: str) -> float:
    """线路上任意两站之间的基础运行分钟（含沿途全部中间区间）。"""
    i, j = line.station_index(a), line.station_index(b)
    lo, hi = min(i, j), max(i, j)
    return sum(line.travel_minutes[k] for k in range(lo, hi))


def stops_section_minutes(line: Line, direction: Direction, stops: list[str],
                          from_i: int, to_i: int) -> float:
    """方向停靠站表内两站之间的运行分钟：优先用该方向的区间分钟，缺失时退回总站表。"""
    lo, hi = (from_i, to_i) if from_i < to_i else (to_i, from_i)
    minutes = line.minutes_list(direction.label)
    if len(minutes) >= hi:
        return sum(minutes[lo:hi])
    return section_minutes(line, stops[lo], stops[hi])


def express_section_minutes(line: Line, svc, a: str, b: str) -> float:
    """快车从 a 到 b 的运行分钟。

    优先使用服务自带的 section_minutes；否则按基础区间累加，并按跳过的中间站数
    扣减停站时间（每站 skip_minutes，扣减后不少于基础时长的 35%）。
    """
    i = svc.stops.index(a)
    j = svc.stops.index(b)
    if j > i and len(svc.section_minutes) > i:
        return float(svc.section_minutes[i])
    if j < i and len(svc.section_minutes) > j:
        return float(svc.section_minutes[j])
    base = section_minutes(line, a, b)
    skipped = max(0, abs(line.station_index(b) - line.station_index(a)) - 1)
    saving = max(0.0, float(svc.skip_minutes)) * skipped
    return max(base * 0.35, base - saving)


def _service_path(line: Line, svc, from_station: str, to_station: str) -> list[str]:
    """快车停靠站表中，从起点到终点的停靠站序列（环线允许绕行）。"""
    stops = svc.stops
    m = len(stops)
    if m < 2:
        raise LineError(f"线路 {line.name} 的「{svc.name}」停靠站不足 2 个")
    from_i, to_i = stops.index(from_station), stops.index(to_station)
    if line.ring:
        # 环线：按站表方向（升序）绕行，抵达终点即可
        path = [stops[from_i]]
        cur = from_i
        while cur != to_i:
            cur = (cur + 1) % m
            path.append(stops[cur])
            if len(path) > m:
                raise LineError(f"「{svc.name}」无法从 {from_station} 到达 {to_station}")
        return path
    if from_i > to_i:
        return [stops[k] for k in range(from_i, to_i - 1, -1)]
    return [stops[k] for k in range(from_i, to_i + 1)]


def compute_service_step(line: Line, direction: Direction, from_station: str, to_station: str,
                         service_id: str) -> tuple[list[str], float]:
    """按快车（大站车）停靠站表计算一段行程。"""
    svc = line.express_service(service_id)
    plain_stops = set(svc.stops)
    for station in (from_station, to_station):
        if station not in plain_stops:
            raise LineError(f"「{svc.name}」不停靠 {station}")
    sign = direction_sign(line, direction)
    from_idx = line.station_index(from_station)
    to_idx = line.station_index(to_station)
    if sign > 0 and from_idx > to_idx:
        raise LineError(f"{from_station} → {to_station} 与当前方向不符")
    if sign < 0 and from_idx < to_idx:
        raise LineError(f"{from_station} → {to_station} 与当前方向不符")
    path = _service_path(line, svc, from_station, to_station)
    minutes = sum(express_section_minutes(line, svc, path[k], path[k + 1]) for k in range(len(path) - 1))
    return path, minutes


def compute_step(line: Line, direction: Direction, from_station: str, to_station: str,
                 service_id: str = "") -> tuple[list[str], float]:
    """计算一段行程。返回 (经停站列表[含起点终点], 运行分钟)。

    service_id 非空时按该快车服务的停靠站表计算（只停大站、运行更快）。
    方向有自己的停靠站表（上下行不一致）时，只有表内的车站可以上下车。
    """
    own_stops = line.stop_list(direction.label)
    if service_id:
        stops, minutes = compute_service_step(line, direction, from_station, to_station, service_id)
    elif own_stops:
        if from_station not in own_stops or to_station not in own_stops:
            blocked = [s for s in (from_station, to_station) if s not in own_stops]
            raise LineError(f"「{direction.label}」不停靠 {'、'.join(blocked)}")
        from_i = own_stops.index(from_station)
        to_i = own_stops.index(to_station)
        if from_i == to_i:
            raise LineError("起点与终点相同")
        minutes = stops_section_minutes(line, direction, own_stops, from_i, to_i)
        stops = own_stops[from_i:to_i + 1] if from_i < to_i else list(reversed(own_stops[to_i:from_i + 1]))
        return stops, minutes
    else:
        from_idx = line.station_index(from_station)
        to_idx = line.station_index(to_station)
        if from_idx == to_idx and not line.ring:
            raise LineError("起点与终点相同")
        sign = direction_sign(line, direction)
        indices, minutes = _path_indices(line, sign, from_idx, to_idx)
        stops = [line.stations[i] for i in indices]
    if own_stops:
        served = set(own_stops)
        if from_station not in served or to_station not in served:
            blocked = [s for s in (from_station, to_station) if s not in served]
            raise LineError(f"「{direction.label}」不停靠 {'、'.join(blocked)}")
        stops = [s for s in stops if s in served]
    return stops, minutes


@dataclass
class SegmentResult:
    """一段行程的计算结果。"""
    step: Step
    line: Line
    direction: Direction
    stops: list[str] = field(default_factory=list)
    run_minutes: float = 0.0
    walk_minutes: float = 0.0
    stop_count: int = 0
    manual: bool = False
    transfer: bool = False        # 跨系统转乘
    paid_zone_index: int = 0      # 所属付费区编号（从 0 开始）
    service_name: str = ""        # 快车服务名（各站停为空）

    @property
    def segment_minutes(self) -> float:
        return self.walk_minutes + self.run_minutes


@dataclass
class PaidZone:
    """一个付费区：进闸站到出闸站之间的一次完整计费（含多段绕路行程）。"""
    index: int
    entry_station: str
    exit_station: str
    segments: list[SegmentResult] = field(default_factory=list)
    price: float | None = None    # 该付费区票价（取本区第一段进闸行程填写的票价）

    @property
    def run_minutes(self) -> float:
        return sum(s.run_minutes for s in self.segments)


@dataclass
class TripResult:
    """全程计算结果。"""
    segments: list[SegmentResult] = field(default_factory=list)

    @property
    def total_run(self) -> float:
        return sum(s.run_minutes for s in self.segments)

    @property
    def total_walk(self) -> float:
        return sum(s.walk_minutes for s in self.segments)

    @property
    def total_minutes(self) -> float:
        return self.total_run + self.total_walk

    @property
    def transfer_count(self) -> int:
        # 仅统计同一系统内的换线；跨系统单独计为转乘。
        return sum(1 for i in range(1, len(self.segments))
                   if self.segments[i].line.id != self.segments[i - 1].line.id
                   and (
                       self.segments[i].manual
                       or self.segments[i - 1].manual
                       or self.segments[i].line.system == self.segments[i - 1].line.system
                   )
                   and not self.segments[i].transfer)

    @property
    def fare_transfer_count(self) -> int:
        # 「转乘」次数（跨线路系统）
        return sum(1 for s in self.segments if s.transfer)

    @property
    def line_count(self) -> int:
        return len({s.line.id for s in self.segments})

    @property
    def paid_zones(self) -> list[PaidZone]:
        """将行程段按付费区分组。"""
        groups: dict[int, list[SegmentResult]] = {}
        for s in self.segments:
            groups.setdefault(s.paid_zone_index, []).append(s)
        out: list[PaidZone] = []
        for idx in sorted(groups):
            segs = groups[idx]
            price = segs[0].step.price if segs else None  # 进闸段票价即该付费区票价
            out.append(PaidZone(
                index=idx,
                entry_station=segs[0].step.from_station,
                exit_station=segs[-1].step.to_station,
                segments=segs, price=price,
            ))
        return out


def parse_stops(text: str) -> list[str]:
    """解析用户输入的经停站文本（顿号/逗号/箭头/空格分隔）。"""
    if not text:
        return []
    parts = re.split(r"[、，,/→>·\s]+", text)
    return [p.strip() for p in parts if p.strip()]


def _resolve_walk(step: Step, prev_arrival: str | None, default_walk: float,
                  city: City | None = None, prev_system: str | None = None,
                  current_system: str | None = None) -> float:
    if prev_arrival is None:
        return float(step.walk_minutes) if step.walk_minutes is not None else 0.0
    if step.walk_minutes is not None:
        return float(step.walk_minutes)
    if stations_same(city, prev_arrival, step.from_station, prev_system, current_system):
        return 0.0  # 同站换乘（含同站异名），未显式指定则记 0
    return float(default_walk)


def resolve_walk(step: Step, prev_arrival: str | None, default_walk: float,
                 city: City | None = None, prev_system: str | None = None,
                 current_system: str | None = None) -> float:
    """公开版换乘步行解析（供界面显示默认值使用）。"""
    return _resolve_walk(step, prev_arrival, default_walk, city, prev_system, current_system)


def step_system(city: City | None, step: Step | None) -> str | None:
    """返回数据库行程段的系统；手动段或未加载数据库时未知。"""
    if city is None or step is None or step.manual:
        return None
    try:
        return city.line(step.line_id).system
    except LineError:
        return None


def pick_direction(line: Line, from_station: str, to_station: str,
                   service_id: str = "") -> Direction | None:
    """根据起终点自动选择可乘坐的方向（数据库线路用）。

    优先返回走向与行程一致的可行方向（上下行停靠站不同的线路两个方向都可能「可行」，
    但只有走向正确的那一个才是实际乘坐方向）；环线等多解情形退回第一个可行方向。
    无法到达返回 None。service_id 非空时按快车停靠站表判断可达性。
    """
    try:
        from_idx = line.station_index(from_station)
        to_idx = line.station_index(to_station)
    except LineError:
        return None
    if from_idx == to_idx and not line.ring:
        return None
    candidates: list[Direction] = []
    for d in line.directions:
        try:
            compute_step(line, d, from_station, to_station, service_id)
            candidates.append(d)
        except LineError:
            continue
    if not candidates:
        return None
    # 方向自带停靠站表时：该方向站表内的行车顺序就是行进方向，据此判断
    for d in candidates:
        own = line.stop_list(d.label)
        if own and from_station in own and to_station in own:
            if own.index(from_station) < own.index(to_station):
                return d
    ascending = to_idx > from_idx
    for d in candidates:
        try:
            sign = direction_sign(line, d)
        except LineError:
            continue
        if line.ring or (sign > 0) == ascending:
            return d
    return candidates[0]


def evaluate_manual_step(step: Step, prev_arrival: str | None, default_walk: float,
                         city: City | None = None, prev_system: str | None = None) -> SegmentResult:
    """手动自选行程段：不依赖任何线路数据库。"""
    line_name = step.line_name or "手动线路"
    line = Line(
        id=f"manual_{line_name}", name=line_name, short_name=line_name,
        type=step.type or TYPE_METRO,
        color=step.color or "#888888", color2=step.color2 or "",
        stations=[step.from_station, step.to_station],
        headway_rush=1.0, headway_normal=1.0,
    )
    direction = Direction(label=step.direction_label or "手动方向", terminal=None, reverse=False)
    stops = parse_stops(step.stops_text)
    if not stops:
        stops = [step.from_station, step.to_station]
    run = float(step.run_minutes or 0)
    walk = _resolve_walk(step, prev_arrival, default_walk, city, prev_system, None)
    stop_count = max(0, len(stops) - 1) if len(stops) >= 2 else 0
    return SegmentResult(step=step, line=line, direction=direction, stops=stops,
                         run_minutes=run, walk_minutes=walk, stop_count=stop_count, manual=True)


def evaluate_trip(city: City | None, trip: Trip) -> TripResult:
    """评估整个方案，逐段校验并计算时长/经停站/步行，并按付费区划分。

    city 可为 None（纯手动跨城方案时使用），但存在非手动行程段时会报错。
    """
    result = TripResult()
    prev_arrival: str | None = None
    prev_system: str | None = None
    zone = 0
    for i, step in enumerate(trip.steps):
        current_system = step_system(city, step)
        transfer = i > 0 and step_is_transfer(
            city, prev_arrival, step, prev_system, current_system
        )
        if transfer:
            zone += 1  # 跨系统转车 → 进入新的付费区
        if step.manual:
            seg = evaluate_manual_step(
                step, prev_arrival, trip.transfer_walk_default, city, prev_system
            )
        else:
            if city is None:
                raise LineError("未加载线路库：非手动行程段需要城市线路数据，请切换城市或使用手动自选模式。")
            line = city.line(step.line_id)
            service_id = step.service or ""
            if service_id:
                line.express_service(service_id)  # 车种不存在时立即报错
            dir_idx = line.direction_index(step.direction_label)
            direction = line.directions[dir_idx]

            stops, minutes = compute_step(line, direction, step.from_station, step.to_station, service_id)
            walk = _resolve_walk(
                step, prev_arrival, trip.transfer_walk_default, city, prev_system, current_system
            )
            seg = SegmentResult(
                step=step, line=line, direction=direction,
                stops=stops, run_minutes=minutes, walk_minutes=walk,
                stop_count=len(stops) - 1, manual=False,
                service_name=line.express_service(service_id).name if service_id else "",
            )
        seg.transfer = transfer
        seg.paid_zone_index = zone
        result.segments.append(seg)
        prev_arrival = step.to_station
        prev_system = current_system
    return result


def zone_prices(trip: Trip, result: TripResult) -> list[tuple[int, str, str, float]]:
    """付费区票价明细：[(序号, 进闸站, 出闸站, 票价)]（仅统计已填写票价）。"""
    out: list[tuple[int, str, str, float]] = []
    for z in result.paid_zones:
        if z.price is not None:
            out.append((z.index + 1, z.entry_station, z.exit_station, float(z.price)))
    return out


def price_total(trip: Trip, result: TripResult) -> float:
    """全程总票价。

    付费区模式：按『进闸站→出闸站』一次计费（绕路仍为一段付费区的收费），
    只累加每个付费区进闸段填写的票价；否则累加每段票价。
    """
    if trip.paid_zone_mode:
        return sum(p for _, _, _, p in zone_prices(trip, result))
    return sum(s.step.price for s in result.segments if s.step.price is not None)


def transfer_hints(city: City, station: str,
                   exclude_line_id: str | None = None) -> list[tuple[Line, list[Direction]]]:
    """换乘提示：某站关联的可换乘线路及方向，可排除刚乘坐的线路。"""
    source_line = next((line for line in city.lines if line.id == exclude_line_id), None)
    source_system = source_line.system if source_line else None
    seen: set[str] = set()
    out: list[tuple[Line, list[Direction]]] = []
    for s in alias_names(city, station, source_system):
        for ln in city.lines_serving(s):
            if source_system is not None and ln.system != source_system:
                continue
            if ln.id == exclude_line_id or ln.id in seen:
                continue
            seen.add(ln.id)
            out.append((ln, ln.directions))
    for endpoint in transfer_targets(city, station, source_system):
        for ln in city.lines_serving(endpoint.station):
            if endpoint.system and ln.system != endpoint.system:
                continue
            if ln.id == exclude_line_id or ln.id in seen:
                continue
            seen.add(ln.id)
            out.append((ln, ln.directions))
    return out


def reachable_from(city: City, line: Line, direction: Direction, from_station: str,
                   service_id: str = "") -> list[str]:
    """当前站、当前方向下，可以到达的后续站点列表（供界面选择）。

    service_id 非空时只返回该快车服务停靠的后续车站。
    方向有自己的停靠站表时，按该表顺序返回后续车站（表外车站不服务）。
    """
    own_stops = line.stop_list(direction.label)
    if own_stops:
        if from_station not in own_stops:
            raise LineError(f"「{direction.label}」不停靠 {from_station}")
        served = set(own_stops)
        out = own_stops[own_stops.index(from_station) + 1:]
        if service_id:
            stalls = set(line.express_service(service_id).stops)
            out = [s for s in out if s in stalls and s in served]
        return out
    if service_id:
        stops = line.express_service(service_id).stops
        if from_station not in stops:
            raise LineError(f"「{service_id}」不停靠 {from_station}")
        m = len(stops)
        i = stops.index(from_station)
        forward = [stops[(i + k) % m] for k in range(1, m)] if line.ring else stops[i + 1:]
        return list(forward) if direction_sign(line, direction) > 0 else list(reversed(forward))
    sign = direction_sign(line, direction)
    from_idx = line.station_index(from_station)
    if line.ring:
        m = _ring_unique_count(line)
        from_idx %= m
        return [line.stations[(from_idx + sign * k) % m] for k in range(1, m)]
    if sign > 0:
        return line.stations[from_idx + 1:]
    return list(reversed(line.stations[:from_idx]))


def station_system_hints(city: City, station: str,
                         source_system: str | None = None) -> list[tuple[str, list[str], str]]:
    """强互通系统提示：某站可转乘的、只登记车站名的系统。

    返回 [(系统名, 该站在此系统中的站名列表, 交通类型)]；同一系统只出现一次。
    """
    out: list[tuple[str, list[str], str]] = []
    seen: set[str] = set()
    names = alias_names(city, station, source_system)
    for name in names:
        for system in city.station_systems_at(name):
            if system.name in seen:
                continue
            seen.add(system.name)
            out.append((system.name, [name], system.type))
    # 同站异名的其它写法也可能登记了转乘站对（如「汉口站北广场」↔ 国铁「汉口」）
    endpoints: list[TransferEndpoint] = []
    for name in names:
        for endpoint in transfer_targets(city, name, source_system):
            if all(endpoint.station != item.station for item in endpoints):
                endpoints.append(endpoint)
    for endpoint in endpoints:
        for system in city.station_systems_at(endpoint.station):
            if system.name in seen:
                continue
            seen.add(system.name)
            out.append((system.name, [endpoint.station], system.type))
    return out


def all_stations(city: City) -> list[str]:
    """城市内全部站点的去重有序列表。"""
    seen: dict[str, None] = {}
    for ln in city.lines:
        for s in ln.stations:
            seen.setdefault(s)
    return list(seen)
