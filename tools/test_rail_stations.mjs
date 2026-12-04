/**
 * 国铁车站解析与车次过滤测试（js/rail-stations.js）。
 *
 * 车次接口按城市返回结果（传「贵阳北」或电报码 KQW 都会带出贵阳市其他车站的车次），
 * 这里验证：站名 / 电报码 → 具体车站的解析，以及按电报码过滤车次，
 * 保证「输入哪一站就只显示该站的车次」。
 *
 * 用法：node tools/test_rail_stations.mjs
 */
import assert from "node:assert/strict";

globalThis.window = globalThis;
await import("../js/rail-stations.js");

const { parseStationList, buildIndex, resolveStation, sameCityStations, filterTrains } = globalThis.RailStations;

let passed = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  passed += 1;
}

// 与 /api/v3/stationCode 相同的行格式：代码|站名|电报码|全拼|简拼|序号|城市代码|城市
const raw = [
  "@bjb|北京北|VAP|beijingbei|bjb|0|0357|北京",
  "@bjn|北京南|VNP|beijingnan|bjn|3|0357|北京",
  "@gyi|贵阳|GIW|guiyang|gy|1|0839|贵阳",
  "@gyn|贵阳北|KQW|guiyangbei|gyb|2|0839|贵阳",
  "@gyd|贵阳东|KEW|guiyangdong|gyd|3|0839|贵阳",
  "@shh|上海|SHH|shanghai|sh|2|0076|上海",
  "@aoh|上海虹桥|AOH|shanghaihongqiao|shhq|3|0076|上海",
];
const stations = parseStationList([...raw, "", null, "格式不完整的行"]);
ok(stations.length === raw.length, `车站表应解析出 ${raw.length} 个车站，实际 ${stations.length}`);
ok(stations[3].name === "贵阳北" && stations[3].telecode === "KQW" && stations[3].city === "贵阳",
  "车站表应拆出站名、电报码与城市");

const index = buildIndex(stations);

const guiyangbei = resolveStation(index, "贵阳北");
ok(guiyangbei?.telecode === "KQW" && guiyangbei.name === "贵阳北", "站名应解析为具体车站与电报码");
ok(resolveStation(index, "贵阳北站")?.telecode === "KQW", "带「站」后缀的站名同样应解析");
ok(resolveStation(index, "kqw")?.telecode === "KQW", "电报码（小写）应能解析");
ok(resolveStation(index, " 上海 ")?.telecode === "SHH", "首尾空格应忽略");
ok(resolveStation(index, "贵阳")?.telecode === "GIW", "与城市同名的车站应指向该车站本身，而不是城市");
ok(resolveStation(index, "不存在") === null, "未知站名应返回 null");
ok(resolveStation(index, "") === null, "空输入应返回 null");
ok(resolveStation(null, "贵阳北") === null, "车站表缺失时不应抛错");

const siblings = sameCityStations(index, guiyangbei);
ok(siblings.includes("贵阳") && siblings.includes("贵阳东") && !siblings.includes("贵阳北"),
  `同城车站应排除自身：${siblings.join("、")}`);

// 真实接口返回的样本：请求「贵阳北 → 上海」时混入了贵阳市其他车站的车次
const trains = [
  { trainNo: "G204", fromStation: "KQW", toStation: "AOH" },
  { trainNo: "V280", fromStation: "KMM", toStation: "IMH" },
  { trainNo: "G1", fromStation: "GIW", toStation: "IMH" },
  { trainNo: "G2", fromStation: "KQW", toStation: "SHH" },
];
const shanghai = resolveStation(index, "上海");
const pinned = filterTrains(trains, guiyangbei, shanghai);
ok(pinned.kept.length === 1 && pinned.kept[0].trainNo === "G2",
  `只应保留贵阳北 → 上海的车次，实际 ${pinned.kept.map((t) => t.trainNo).join("、")}`);
ok(pinned.dropped === 3, `应排除 3 趟同城其他车站的车次，实际 ${pinned.dropped}`);

const onlyFrom = filterTrains(trains, guiyangbei, null);
ok(onlyFrom.kept.length === 2 && onlyFrom.kept.every((t) => t.fromStation === "KQW"),
  "只指定起点时应保留该站出发的全部车次");

const unpinned = filterTrains(trains, null, null);
ok(unpinned.kept.length === trains.length && unpinned.dropped === 0, "未解析出车站时不应过滤");
ok(filterTrains(null, guiyangbei, shanghai).kept.length === 0, "空列表不应抛错");

console.log(`\n全部 ${passed} 项国铁车站解析检查通过。`);
