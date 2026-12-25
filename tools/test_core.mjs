/**
 * JS 内核自检：覆盖对拍脚本（tools/parity_test.py）触及不到的分支。
 *
 * 对拍脚本里 Python 侧没有 /py/manifest.json，只能验证清单缺失时的回退逻辑；
 * 浏览器里清单一定存在，因此这里单独验证「有清单」时的城市目录输出。
 *
 * 用法：node tools/test_core.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

await import("../js/core/models.js");
await import("../js/core/engine.js");
await import("../js/core/route-planner.js");
await import("../js/core/api.js");

const TPCore = globalThis.TPCore;
let passed = 0;

function check(condition, message) {
  if (!condition) {
    console.error(`[×] ${message}`);
    process.exitCode = 1;
    throw new Error(message);
  }
  passed += 1;
}

// ---- 数值语义：与 Python round / f"{x:.1f}" 一致 ----
const { pyRound, fmtMinutes } = TPCore;
check(pyRound(2.5, 0) === 2, "round(2.5) 应取偶数为 2");
check(pyRound(3.5, 0) === 4, "round(3.5) 应为 4");
check(pyRound(2.675, 2) === 2.67, "round(2.675, 2) 应为 2.67（二进制真值）");
check(pyRound(0.125, 2) === 0.12, "round(0.125, 2) 应取偶数为 0.12");
check(fmtMinutes(3) === "3分钟", "整数分钟不带小数点");
check(fmtMinutes(3.25) === "3.2分钟", "非整数分钟保留一位小数");

// ---- 城市数据：清单存在时的目录输出（浏览器路径）----
const dataDir = join(ROOT, "py", "data");
for (const file of readdirSync(dataDir)) {
  if (!file.endsWith(".json")) continue;
  TPCore.data.addStem(file.replace(/\.json$/i, ""));
}
TPCore.data.setReader((stem) => {
  try {
    return JSON.parse(readFileSync(join(dataDir, `${stem}.json`), "utf8"));
  } catch {
    return null;
  }
});

const manifest = JSON.parse(readFileSync(join(ROOT, "py", "manifest.json"), "utf8"));
TPCore.data.setManifest(manifest);
const withManifest = JSON.parse(TPCore.api.api_init());
check(withManifest.ok, "api_init 应成功");
check(withManifest.cityCatalog.length === manifest.cities.length, "清单城市目录应完整");
check(withManifest.cities.includes("上海-苏州"), "城市列表应包含同城组合");
check(withManifest.cities.includes("徐州"), "城市列表应包含徐州");
check(withManifest.cities.includes("无锡"), "城市列表应包含无锡");
check(withManifest.cities.includes("温州"), "城市列表应包含温州");
check(withManifest.cities.includes("杭州"), "城市列表应包含杭州");
check(withManifest.cities.includes("嘉兴"), "城市列表应包含嘉兴");
check(withManifest.cities.includes("南昌"), "城市列表应包含南昌");
check(withManifest.cities.includes("厦门"), "城市列表应包含厦门");
check(withManifest.cities.includes("绍兴"), "城市列表应包含绍兴");
check(withManifest.cities.includes("香港"), "城市列表应包含香港");
check(withManifest.cityRegions.香港 === "港澳台", "香港应归入港澳台地区");
check(withManifest.cities.includes("澳门"), "城市列表应包含澳门");
check(withManifest.cityRegions.澳门 === "港澳台", "澳门应归入港澳台地区");
check(withManifest.cities.includes("济南"), "城市列表应包含济南");
check(withManifest.cityRegions.济南 === "华东", "济南应归入华东地区");
check(withManifest.cities.includes("成都"), "城市列表应包含成都");
check(withManifest.cityRegions.成都 === "西南", "成都应归入西南地区");
check(withManifest.cities.includes("资阳"), "城市列表应包含与成都共用数据的资阳");
check(withManifest.cityFiles.成都 === "成都", "成都应映射到独立数据文件");
check(withManifest.cityFiles.资阳 === "成都", "资阳应复用成都的数据文件");
check(withManifest.cities.includes("廊坊"), "城市列表应包含与北京共用数据的廊坊");
check(withManifest.cityRegions.廊坊 === "华北", "廊坊应归入华北地区");
check(withManifest.cityFiles.廊坊 === "北京", "廊坊应复用北京的数据文件");
check(withManifest.cities.includes("杭州-绍兴"), "城市列表应包含杭州-绍兴同城组合");
check(withManifest.cities.includes("深圳-香港"), "城市列表应包含深圳-香港同城组合");
const guangzhouFoshan = manifest.cities.find((city) => city.name === "广州-佛山");
check(guangzhouFoshan?.parts?.join("、") === "广州、佛山", "广州-佛山组合应声明广州、佛山两座组成城市");
check(withManifest.cityFiles.广州 === "广州-佛山", "共用文件城市应映射到同一份数据");
check(withManifest.cityFiles.徐州 === "徐州", "徐州应映射到独立数据文件");
check(withManifest.cityFiles.无锡 === "无锡", "无锡应映射到独立数据文件");
check(withManifest.cityFiles.温州 === "温州", "温州应映射到独立数据文件");
check(withManifest.cityFiles.杭州 === "杭州", "杭州应映射到独立数据文件");
check(withManifest.cityFiles.嘉兴 === "嘉兴", "嘉兴应映射到独立数据文件");
check(withManifest.cityFiles.南昌 === "南昌", "南昌应映射到独立数据文件");
check(withManifest.cityFiles.厦门 === "厦门", "厦门应映射到独立数据文件");
check(withManifest.cityRegions.上海 === "华东", "应带出城市地区");
check(withManifest.cityRegions.徐州 === "华东", "徐州应归入华东地区");
check(withManifest.cityRegions.无锡 === "华东", "无锡应归入华东地区");
check(withManifest.cityRegions.温州 === "华东", "温州应归入华东地区");
check(withManifest.cityRegions.杭州 === "华东", "杭州应归入华东地区");
check(withManifest.cityRegions.嘉兴 === "华东", "嘉兴应归入华东地区");
check(withManifest.cityRegions.南昌 === "华东", "南昌应归入华东地区");
check(withManifest.cityRegions.厦门 === "华东", "厦门应归入华东地区");
check(withManifest.cityFiles.绍兴 === "绍兴", "绍兴应映射到独立数据文件");
check(withManifest.cityRegions.绍兴 === "华东", "绍兴应归入华东地区");
const hangzhouShaoxing = manifest.cities.find((city) => city.name === "杭州-绍兴");
check(hangzhouShaoxing?.parts?.join("、") === "杭州、绍兴",
  "杭州-绍兴组合应声明杭州、绍兴两座组成城市");
check(withManifest.version === manifest.sourceVersion, "版本应与清单 sourceVersion 一致");

const nanchangDoc = JSON.parse(readFileSync(join(dataDir, "南昌.json"), "utf8"));
TPCore.data.setCityDoc("南昌", nanchangDoc);
const nanchang = JSON.parse(TPCore.api.api_load_city("南昌"));
check(nanchang.ok && nanchang.city.lineCount === 4 && nanchang.city.stationCount === 113,
  "南昌应加载4条地铁线路和113个去重站点");
const nanchangLine = nanchangDoc.lines[0];
check(nanchangLine.id === "nc_m1"
  && nanchangLine.name === "南昌地铁1号线"
  && nanchangLine.type === "metro"
  && nanchangLine.color === "#D71C3D"
  && nanchangLine.headway_rush === 5
  && nanchangLine.headway_normal === 9
  && nanchangLine.first_train === "06:00"
  && nanchangLine.last_train === "23:00"
  && nanchangLine.stations.join("、") === [
    "昌北机场", "汇贤大道", "建业大道", "定子山", "冠山", "南齿", "方志敏大道", "蛟桥", "双港",
    "孔目湖", "长江路", "珠江路", "庐山南大道", "绿茵路", "卫东", "地铁大厦", "秋水广场",
    "滕王阁", "万寿宫", "八一馆", "八一广场", "丁公路北", "师大南路", "彭家桥", "谢家村",
    "青山湖大道", "高新大道", "艾溪湖西", "艾溪湖东", "太子殿", "奥体中心", "瑶湖西", "瑶湖东",
    "麻丘",
  ].join("、")
  && nanchangLine.travel_minutes.length === 33
  && nanchangLine.travel_minutes[0] === 6
  && nanchangLine.travel_minutes.slice(1).every((minutes) => minutes === 3),
  "南昌地铁1号线应符合用户提供的站序、运营参数和区间时长");
const nanchangLine2 = nanchangDoc.lines[1];
check(nanchangLine2.id === "nc_m2"
  && nanchangLine2.name === "南昌地铁2号线"
  && nanchangLine2.type === "metro"
  && nanchangLine2.color === "#F2D12A"
  && nanchangLine2.headway_rush === 5
  && nanchangLine2.headway_normal === 9
  && nanchangLine2.first_train === "06:00"
  && nanchangLine2.last_train === "23:00"
  && nanchangLine2.stations.join("、") === [
    "南路", "南昌中学", "生米", "九龙湖南", "市民中心", "鹰潭街", "国博", "西站南广场", "南昌西站",
    "龙岗", "国体中心", "卧龙山", "岭北", "前湖大道", "学府大道东", "翠苑路", "地铁大厦", "雅苑路",
    "红谷中大道", "阳明公园", "青山路口", "福州路", "八一广场", "永叔路", "丁公路南", "南昌火车站",
    "顺外", "辛家庵", "楞上", "北罗", "李巷", "沈桥", "观田", "罗家集", "枫下", "国展中心", "南昌东站",
  ].join("、")
  && nanchangLine2.travel_minutes.length === 36
  && nanchangLine2.travel_minutes.every((minutes) => minutes === 3),
  "南昌地铁2号线应符合用户提供的站序、标志色、班距和区间时长");
for (const [station, railStation, lineId] of [
  ["昌北机场", "昌北机场", "nc_m1"],
  ["西站南广场", "南昌西", "nc_m2"],
  ["南昌西站", "南昌西", "nc_m2"],
  ["南昌火车站", "南昌", "nc_m2"],
  ["南昌东站", "南昌东", "nc_m2"],
]) {
  const railHints = JSON.parse(
    TPCore.api.api_transfer_hints(station, lineId),
  ).stationSystems;
  check(railHints.some((item) => item.system === "国家铁路系统"
    && item.station === railStation),
  `${station} 应提示转乘国铁${railStation}`);
}
const nanchangInterchange3 = JSON.parse(
  TPCore.api.api_transfer_hints("青山路口", "nc_m2"),
).hints;
check(nanchangInterchange3.some((item) => item.id === "nc_m3" && !item.transfer),
  "南昌地铁2、3号线应可在青山路口同站换乘");
const nanchangInterchange1 = JSON.parse(
  TPCore.api.api_transfer_hints("八一馆", "nc_m1"),
).hints;
check(nanchangInterchange1.some((item) => item.id === "nc_m3" && !item.transfer),
  "南昌地铁1、3号线应可在八一馆同站换乘");
for (const [station, lineId, otherLineId] of [
  ["丁公路北", "nc_m1", "nc_m4"],
  ["丁公路南", "nc_m2", "nc_m4"],
  ["上沙沟", "nc_m3", "nc_m4"],
  ["绳金塔", "nc_m3", "nc_m4"],
  ["西站南广场", "nc_m2", "nc_m4"],
]) {
  const interchangeHints = JSON.parse(
    TPCore.api.api_transfer_hints(station, lineId),
  ).hints;
  check(interchangeHints.some((item) => item.id === otherLineId && !item.transfer),
    `南昌地铁应可在${station}同站换乘${otherLineId}`);
}
const nanchangLine3 = nanchangDoc.lines[2];
check(nanchangLine3.id === "nc_m3"
  && nanchangLine3.name === "南昌地铁3号线"
  && nanchangLine3.type === "metro"
  && nanchangLine3.color === "#2D89C4"
  && nanchangLine3.headway_rush === 5
  && nanchangLine3.headway_normal === 9
  && nanchangLine3.first_train === "06:00"
  && nanchangLine3.last_train === "23:00"
  && nanchangLine3.stations.join("、") === [
    "京东大道", "梁万", "火炬广场", "国威路", "青山湖西", "上沙沟", "青山路口", "墩子塘", "八一馆",
    "六眼井", "绳金塔", "十字街", "京家山", "江铃", "施尧", "八大山人", "邓埠", "复兴大道东",
    "沥山", "柏岗", "斗门", "银三角北",
  ].join("、")
  && nanchangLine3.travel_minutes.length === 21
  && nanchangLine3.travel_minutes.every((minutes) => minutes === 3),
  "南昌地铁3号线应符合用户提供的站序、标志色、班距和区间时长");
const nanchangLine4 = nanchangDoc.lines[3];
check(nanchangLine4.id === "nc_m4"
  && nanchangLine4.name === "南昌地铁4号线"
  && nanchangLine4.type === "metro"
  && nanchangLine4.color === "#74B541"
  && nanchangLine4.headway_rush === 5
  && nanchangLine4.headway_normal === 9
  && nanchangLine4.first_train === "06:00"
  && nanchangLine4.last_train === "23:00"
  && nanchangLine4.stations.join("、") === [
    "鱼尾洲", "科技城", "北沥", "火炬", "民园路西", "七里", "起凤路", "上沙沟", "人民公园",
    "丁公路北", "丁公路南", "坛子口", "绳金塔", "桃苑", "南昌大桥东", "灌婴路", "云天路",
    "观洲", "丁家洲", "新洪城大市场", "东新", "安丰", "怀玉山大道", "西站南广场", "礼庄山",
    "中堡", "璜溪", "裕丰街", "白马山",
  ].join("、")
  && nanchangLine4.travel_minutes.length === 28
  && nanchangLine4.travel_minutes.every((minutes) => minutes === 3),
  "南昌地铁4号线应符合用户提供的站序、标志色、班距和区间时长");

const xiamenDoc = JSON.parse(readFileSync(join(dataDir, "厦门.json"), "utf8"));
TPCore.data.setCityDoc("厦门", xiamenDoc);
const xiamen = JSON.parse(TPCore.api.api_load_city("厦门"));
check(xiamen.ok && xiamen.city.lineCount === 13 && xiamen.city.stationCount === 130,
 "厦门应加载5条地铁线路、8条快速公交和130个去重站点");
const xiamenLine = xiamenDoc.lines[0];
check(xiamenLine.id === "xm_m1"
  && xiamenLine.name === "厦门地铁1号线"
  && xiamenLine.type === "metro"
  && xiamenLine.color === "#EF7102"
  && xiamenLine.headway_rush === 3
  && xiamenLine.headway_normal === 6
  && xiamenLine.first_train === "06:00"
  && xiamenLine.last_train === "23:00"
  && xiamenLine.stations.join("、") === [
    "岩内", "厦门北站", "天水路", "集美大道", "集美软件园", "诚毅广场", "官任", "杏锦路",
    "杏林村", "园博苑", "集美学村", "高崎", "殿前", "火炬园", "塘边", "乌石浦", "吕厝",
    "莲花路口", "莲坂", "湖滨东路", "文灶", "将军祠", "中山公园", "镇海路",
  ].join("、")
  && xiamenLine.travel_minutes.length === 23
  && xiamenLine.travel_minutes.every((minutes) => minutes === 3),
  "厦门地铁1号线应符合用户提供的站序、运营参数和区间时长");
const xiamenRailHints = JSON.parse(
  TPCore.api.api_transfer_hints("厦门北站", "xm_m1"),
).stationSystems;
check(xiamenRailHints.some((item) => item.system === "国家铁路系统"
  && item.station === "厦门北"),
  "厦门地铁1号线厦门北站应提示转乘国铁厦门北");
const xiamenLine2 = xiamenDoc.lines[1];
check(xiamenLine2.id === "xm_m2"
  && xiamenLine2.name === "厦门地铁2号线"
  && xiamenLine2.type === "metro"
  && xiamenLine2.color === "#4AAE35"
  && xiamenLine2.headway_rush === 3
  && xiamenLine2.headway_normal === 6
  && xiamenLine2.first_train === "06:00"
  && xiamenLine2.last_train === "23:00"
  && xiamenLine2.stations.join("、") === [
    "天竺山", "东孚", "东瑶", "鼎美", "马銮中心", "新阳大道", "新垵", "翁角路", "马青路",
    "海沧行政中心", "海沧商务中心", "海沧湾公园", "邮轮中心", "建业路", "湖滨中路", "体育中心",
    "育秀东路", "吕厝", "江头", "后埔", "蔡塘", "古地石", "岭兜", "软件园二期", "何厝", "观音山",
    "东宅", "两岸金融中心", "五通", "湿地公园", "钟宅", "五缘湾",
  ].join("、")
  && xiamenLine2.travel_minutes.length === 31
  && xiamenLine2.travel_minutes.every((minutes) => minutes === 3),
  "厦门地铁2号线应符合用户提供的站序、运营参数和区间时长");
const xiamenInterchangeHints = JSON.parse(
  TPCore.api.api_transfer_hints("吕厝", "xm_m1"),
).hints;
check(xiamenInterchangeHints.some((item) => item.id === "xm_m2" && !item.transfer),
  "厦门地铁1、2号线应可在吕厝同站换乘");
const xiamenLine3 = xiamenDoc.lines[2];
check(xiamenLine3.id === "xm_m3"
  && xiamenLine3.name === "厦门地铁3号线"
  && xiamenLine3.type === "metro"
  && xiamenLine3.color === "#4DBDD1"
  && xiamenLine3.headway_rush === 3
  && xiamenLine3.headway_normal === 6
  && xiamenLine3.first_train === "06:00"
  && xiamenLine3.last_train === "23:00"
  && xiamenLine3.stations.join("、") === [
    "蔡厝", "后村", "浦边", "翔安市民公园", "鼓锣", "林前", "洪坑", "东界", "国际博览中心", "五缘湾",
    "湖里创新园", "坂尚", "安兜", "小东山", "火炬园", "华荣路", "湖里公园", "人才中心", "体育中心",
    "湖滨东路", "厦门火车站",
  ].join("、")
  && xiamenLine3.travel_minutes.length === 20
  && xiamenLine3.travel_minutes.every((minutes) => minutes === 3),
  "厦门地铁3号线应符合用户提供的站序、运营参数和区间时长");
for (const [station, lineId, otherLineId] of [
  ["火炬园", "xm_m1", "xm_m3"],
  ["湖滨东路", "xm_m1", "xm_m3"],
  ["五缘湾", "xm_m2", "xm_m3"],
  ["体育中心", "xm_m2", "xm_m3"],
]) {
  const interchangeHints = JSON.parse(
    TPCore.api.api_transfer_hints(station, lineId),
  ).hints;
  check(interchangeHints.some((item) => item.id === otherLineId && !item.transfer),
    `厦门地铁应可在${station}同站换乘${otherLineId}`);
}
const xiamenRailTransferHints = JSON.parse(
  TPCore.api.api_transfer_hints("厦门火车站", "xm_m3"),
).stationSystems;
check(xiamenRailTransferHints.some((item) => item.system === "国家铁路系统"
  && item.station === "厦门"),
  "厦门地铁3号线厦门火车站应提示转乘国铁厦门");
const xiamenLine4 = xiamenDoc.lines[3];
check(xiamenLine4.id === "xm_m4"
  && xiamenLine4.name === "厦门地铁4号线"
  && xiamenLine4.type === "metro"
  && xiamenLine4.color === "#E50013"
  && xiamenLine4.headway_rush === 3
  && xiamenLine4.headway_normal === 6
  && xiamenLine4.first_train === "06:00"
  && xiamenLine4.last_train === "23:00"
  && xiamenLine4.stations.join("、") === [
    "集美软件园北", "后溪", "厦门北站", "官浔", "丙洲", "城场", "洪坑", "前浯",
  ].join("、")
  && xiamenLine4.travel_minutes.length === 7
  && xiamenLine4.travel_minutes.every((minutes) => minutes === 3),
  "厦门地铁4号线应符合用户提供的站序、运营参数和区间时长");
for (const [station, lineId, otherLineId] of [
  ["厦门北站", "xm_m1", "xm_m4"],
  ["洪坑", "xm_m3", "xm_m4"],
]) {
  const interchangeHints = JSON.parse(
    TPCore.api.api_transfer_hints(station, lineId),
  ).hints;
  check(interchangeHints.some((item) => item.id === otherLineId && !item.transfer),
    `厦门地铁应可在${station}同站换乘${otherLineId}`);
}
const xiamenNorthRailHints = JSON.parse(
  TPCore.api.api_transfer_hints("厦门北站", "xm_m4"),
).stationSystems;
check(xiamenNorthRailHints.some((item) => item.system === "国家铁路系统"
  && item.station === "厦门北"),
  "厦门地铁4号线厦门北站应提示转乘国铁厦门北");
const xiamenLine6 = xiamenDoc.lines[4];
check(xiamenLine6.id === "xm_m6"
  && xiamenLine6.name === "厦门地铁6号线"
  && xiamenLine6.type === "metro"
  && xiamenLine6.color === "#93318E"
  && xiamenLine6.headway_rush === 3
  && xiamenLine6.headway_normal === 6
  && xiamenLine6.first_train === "06:00"
  && xiamenLine6.last_train === "23:00"
  && xiamenLine6.stations.join("、") === [
    "华侨大学", "杏林湾", "官任", "董任", "内茂", "杏滨", "碑头", "西滨", "马銮中心",
    "鼎美", "林埭", "一农", "角美东", "角海路", "文圃路", "角美中心", "角江路",
  ].join("、")
  && xiamenLine6.travel_minutes.length === 16
  && xiamenLine6.travel_minutes.every((minutes) => minutes === 3),
  "厦门地铁6号线应符合用户提供的站序、运营参数和区间时长");
for (const [station, lineId, otherLineId] of [
  ["官任", "xm_m1", "xm_m6"],
  ["马銮中心", "xm_m2", "xm_m6"],
  ["鼎美", "xm_m2", "xm_m6"],
]) {
  const interchangeHints = JSON.parse(
    TPCore.api.api_transfer_hints(station, lineId),
  ).hints;
  check(interchangeHints.some((item) => item.id === otherLineId && !item.transfer),
    `厦门地铁应可在${station}同站换乘${otherLineId}`);
}
check(xiamenDoc.systems.join("、") === "地铁系统、快速公交系统",
  "厦门应登记地铁和快速公交系统");
const xiamenFast1 = xiamenDoc.lines[5];
check(xiamenFast1.id === "xm_bus_k1"
  && xiamenFast1.name === "厦门公交快1路"
  && xiamenFast1.short_name === "快1路"
  && xiamenFast1.type === "bus"
  && xiamenFast1.color === "#54C0FF"
  && xiamenFast1.system === "快速公交系统"
  && xiamenFast1.headway_rush === 15
  && xiamenFast1.headway_normal === 15
  && xiamenFast1.first_train === "05:30"
  && xiamenFast1.last_train === "22:30"
  && xiamenFast1.stations.join("、") === [
    "厦门北站", "田厝", "东宅", "中科院", "产业研究院", "大学城", "华侨大学", "诚毅学院", "嘉庚体育馆",
    "T4候机楼", "高崎机场", "县后", "双十中学", "市政务服务中心", "金山", "蔡塘", "东芳山庄", "卧龙晓城",
    "龙山桥", "莲坂", "火车站", "金榜公园", "文灶", "二市", "斗西路", "思北", "开禾路口", "第一码头",
  ].join("、")
  && xiamenFast1.travel_minutes.length === 27
  && xiamenFast1.travel_minutes.every((minutes, index) => minutes === (index === 8 ? 8 : 3)),
  "厦门公交快1路应符合站序、班距及T4前一段8分钟规则");
for (const [station, lineId, otherLineId, transferStation] of [
  ["华侨大学", "xm_bus_k1", "xm_m6", "华侨大学"],
  ["双十中学", "xm_bus_k1", "xm_m3", "湖里创新园"],
  ["蔡塘", "xm_bus_k1", "xm_m2", "蔡塘"],
  ["莲坂", "xm_bus_k1", "xm_m1", "莲坂"],
  ["文灶", "xm_bus_k1", "xm_m1", "文灶"],
  ["火车站", "xm_bus_k1", "xm_m3", "厦门火车站"],
]) {
  const transferHints = JSON.parse(
    TPCore.api.api_transfer_hints(station, lineId),
  ).hints;
  check(transferHints.some((item) => item.id === otherLineId
    && item.transfer && item.transferStation === transferStation),
  `厦门公交快1路${station}应可转乘${otherLineId}的${transferStation}`);
}
const xiamenFast1NorthHints = JSON.parse(
  TPCore.api.api_transfer_hints("厦门北站", "xm_bus_k1"),
);
check(xiamenFast1NorthHints.hints.some((item) => item.id === "xm_m1" && item.transfer)
  && xiamenFast1NorthHints.hints.some((item) => item.id === "xm_m4" && item.transfer)
  && xiamenFast1NorthHints.stationSystems.some((item) => item.system === "国家铁路系统"
    && item.station === "厦门北"),
  "厦门公交快1路厦门北站应提示换乘地铁及国铁");
const xiamenFast2 = xiamenDoc.lines[6];
check(xiamenFast2.id === "xm_bus_k2"
  && xiamenFast2.name === "厦门公交快2路"
  && xiamenFast2.short_name === "快2路"
  && xiamenFast2.type === "bus"
  && xiamenFast2.color === "#54C0FF"
  && xiamenFast2.system === "快速公交系统"
  && xiamenFast2.headway_rush === 15
  && xiamenFast2.headway_normal === 15
  && xiamenFast2.first_train === "06:10"
  && xiamenFast2.last_train === "22:00"
  && xiamenFast2.stations.join("、") === [
    "同安枢纽站", "城南", "第三医院", "工业集中区", "四口圳", "轻工食品园", "官浔", "滨海新城（西柯）枢纽站",
    "潘涂", "蔡店", "美峰", "东亭", "后田", "东安", "凤林", "T4候机楼", "高崎机场", "县后", "双十中学",
    "市政务服务中心", "金山", "蔡塘", "东芳山庄", "卧龙晓城", "龙山桥", "莲坂", "火车站", "金榜公园",
    "文灶", "二市", "斗西路", "思北", "开禾路口", "第一码头",
  ].join("、")
  && xiamenFast2.travel_minutes.length === 33
  && xiamenFast2.travel_minutes.every((minutes, index) => minutes === (index === 14 ? 8 : 3)),
  "厦门公交快2路应符合站序、班距及T4前一段8分钟规则");
const xiamenFast2GuanxunHints = JSON.parse(
  TPCore.api.api_transfer_hints("官浔", "xm_bus_k2"),
).hints;
check(xiamenFast2GuanxunHints.some((item) => item.id === "xm_m4"
  && item.transfer && item.transferStation === "官浔"),
  "厦门公交快2路官浔站应可转乘地铁官浔站");
const xiamenFast3 = xiamenDoc.lines[7];
check(xiamenFast3.id === "xm_bus_k3"
  && xiamenFast3.name === "厦门公交快3路"
  && xiamenFast3.short_name === "快3路"
  && xiamenFast3.type === "bus"
  && xiamenFast3.color === "#54C0FF"
  && xiamenFast3.system === "快速公交系统"
  && xiamenFast3.headway_rush === 15
  && xiamenFast3.headway_normal === 15
  && xiamenFast3.first_train === "06:10"
  && xiamenFast3.last_train === "23:00"
  && xiamenFast3.stations.join("、") === [
    "前埔枢纽站", "洪文", "东芳山庄", "卧龙晓城", "龙山桥", "莲坂", "火车站", "金榜公园", "文灶", "二市",
    "斗西路", "思北", "开禾路口", "第一码头",
  ].join("、")
  && xiamenFast3.travel_minutes.length === 13
  && xiamenFast3.travel_minutes.every((minutes) => minutes === 3),
  "厦门公交快3路应符合站序、班距、运营时间和区间时长");
const xiamenFast3TransferHints = JSON.parse(
  TPCore.api.api_transfer_hints("火车站", "xm_bus_k3"),
);
check(xiamenFast3TransferHints.hints.some((item) => item.id === "xm_m3"
  && item.transfer && item.transferStation === "厦门火车站")
  && xiamenFast3TransferHints.stationSystems.some((item) => item.system === "国家铁路系统"
    && item.station === "厦门"),
  "厦门公交快3路火车站应复用已登记的地铁与国铁换乘");
const xiamenFast5 = xiamenDoc.lines[8];
check(xiamenFast5.id === "xm_bus_k5"
  && xiamenFast5.name === "厦门公交快5路"
  && xiamenFast5.short_name === "快5路"
  && xiamenFast5.type === "bus"
  && xiamenFast5.color === "#54C0FF"
  && xiamenFast5.system === "快速公交系统"
  && xiamenFast5.headway_rush === 15
  && xiamenFast5.headway_normal === 15
  && xiamenFast5.first_train === "06:10"
  && xiamenFast5.last_train === "21:20"
  && xiamenFast5.stations.join("、") === [
    "同安枢纽站", "城南", "第三医院", "工业集中区", "四口圳", "轻工食品园", "官浔", "滨海新城（西柯）枢纽站",
    "潘涂", "蔡店", "美峰", "东亭", "后田", "东安", "凤林", "T4候机楼", "高崎机场", "县后", "双十中学",
    "市政务服务中心", "金山", "蔡塘", "洪文", "前埔枢纽站",
  ].join("、")
  && xiamenFast5.travel_minutes.length === 23
  && xiamenFast5.travel_minutes.every((minutes, index) => minutes === (index === 14 ? 8 : 3)),
  "厦门公交快5路应符合站序、班距及T4前一段8分钟规则");
const xiamenFast5GuanxunHints = JSON.parse(
  TPCore.api.api_transfer_hints("官浔", "xm_bus_k5"),
).hints;
check(xiamenFast5GuanxunHints.some((item) => item.id === "xm_m4"
  && item.transfer && item.transferStation === "官浔"),
  "厦门公交快5路应复用快速公交系统官浔站已登记的地铁换乘");
const xiamenFast6 = xiamenDoc.lines[9];
check(xiamenFast6.id === "xm_bus_k6"
  && xiamenFast6.name === "厦门公交快6路"
  && xiamenFast6.short_name === "快6路"
  && xiamenFast6.type === "bus"
  && xiamenFast6.color === "#54C0FF"
  && xiamenFast6.system === "快速公交系统"
  && xiamenFast6.headway_rush === 15
  && xiamenFast6.headway_normal === 15
  && xiamenFast6.first_train === "06:10"
  && xiamenFast6.last_train === "21:20"
  && xiamenFast6.stations.join("、") === [
    "厦门北站", "田厝", "东宅", "中科院", "产业研究院", "大学城", "华侨大学", "诚毅学院", "嘉庚体育馆",
    "T4候机楼", "高崎机场", "县后", "双十中学", "市政务服务中心", "金山", "蔡塘", "洪文", "前埔枢纽站",
  ].join("、")
  && xiamenFast6.travel_minutes.length === 17
  && xiamenFast6.travel_minutes.every((minutes, index) => minutes === (index === 8 ? 8 : 3)),
  "厦门公交快6路应符合站序、班距及T4前一段8分钟规则");
const xiamenFast6NorthHints = JSON.parse(
  TPCore.api.api_transfer_hints("厦门北站", "xm_bus_k6"),
);
check(xiamenFast6NorthHints.hints.some((item) => item.id === "xm_m1" && item.transfer)
  && xiamenFast6NorthHints.hints.some((item) => item.id === "xm_m4" && item.transfer)
  && xiamenFast6NorthHints.stationSystems.some((item) => item.system === "国家铁路系统"
    && item.station === "厦门北"),
  "厦门公交快6路应复用厦门北站已登记的地铁与国铁换乘");
const xiamenFast7 = xiamenDoc.lines[10];
check(xiamenFast7.id === "xm_bus_k7"
  && xiamenFast7.name === "厦门公交快7路"
  && xiamenFast7.short_name === "快7路"
  && xiamenFast7.type === "bus"
  && xiamenFast7.color === "#54C0FF"
  && xiamenFast7.system === "快速公交系统"
  && xiamenFast7.headway_rush === 15
  && xiamenFast7.headway_normal === 15
  && xiamenFast7.first_train === "06:10"
  && xiamenFast7.last_train === "21:20"
  && xiamenFast7.stations.join("、") === [
    "厦门北站", "田厝", "东宅", "中科院", "产业研究院", "大学城", "华侨大学", "诚毅学院", "嘉庚体育馆",
    "凤林", "东安", "后田", "东亭", "美峰", "蔡店", "潘涂", "滨海新城（西柯）枢纽站", "官浔",
    "轻工食品园", "四口圳", "工业集中区", "第三医院", "城南", "同安枢纽站",
  ].join("、")
  && xiamenFast7.travel_minutes.length === 23
  && xiamenFast7.travel_minutes.every((minutes) => minutes === 3),
  "厦门公交快7路应符合站序、班距、运营时间和区间时长");
const xiamenFast7NorthHints = JSON.parse(
  TPCore.api.api_transfer_hints("厦门北站", "xm_bus_k7"),
);
check(xiamenFast7NorthHints.hints.some((item) => item.id === "xm_m1" && item.transfer)
  && xiamenFast7NorthHints.hints.some((item) => item.id === "xm_m4" && item.transfer)
  && xiamenFast7NorthHints.stationSystems.some((item) => item.system === "国家铁路系统"
    && item.station === "厦门北"),
  "厦门公交快7路应复用厦门北站已登记的地铁与国铁换乘");
const xiamenFast8 = xiamenDoc.lines[11];
check(xiamenFast8.id === "xm_bus_k8"
  && xiamenFast8.name === "厦门公交快8路"
  && xiamenFast8.short_name === "快8路"
  && xiamenFast8.type === "bus"
  && xiamenFast8.color === "#54C0FF"
  && xiamenFast8.system === "快速公交系统"
  && xiamenFast8.headway_rush === 15
  && xiamenFast8.headway_normal === 15
  && xiamenFast8.first_train === "07:00"
  && xiamenFast8.last_train === "19:00"
  && xiamenFast8.stations.join("、") === [
    "高崎机场", "县后", "双十中学", "市政务服务中心", "金山", "蔡塘", "东芳山庄", "卧龙晓城", "龙山桥",
    "莲坂", "火车站", "金榜公园", "文灶", "二市", "斗西路", "思北", "开禾路口", "第一码头",
  ].join("、")
  && xiamenFast8.travel_minutes.length === 17
  && xiamenFast8.travel_minutes.every((minutes) => minutes === 3),
  "厦门公交快8路应符合站序、班距、运营时间和区间时长");
const xiamenFast8TransferHints = JSON.parse(
  TPCore.api.api_transfer_hints("火车站", "xm_bus_k8"),
);
check(xiamenFast8TransferHints.hints.some((item) => item.id === "xm_m3"
  && item.transfer && item.transferStation === "厦门火车站")
  && xiamenFast8TransferHints.stationSystems.some((item) => item.system === "国家铁路系统"
    && item.station === "厦门"),
  "厦门公交快8路应复用火车站已登记的地铁与国铁换乘");
const xiamenFast9 = xiamenDoc.lines[12];
check(xiamenFast9.id === "xm_bus_k9"
  && xiamenFast9.name === "厦门公交快9路"
  && xiamenFast9.short_name === "快9路"
  && xiamenFast9.type === "bus"
  && xiamenFast9.color === "#54C0FF"
  && xiamenFast9.system === "快速公交系统"
  && xiamenFast9.headway_rush === 15
  && xiamenFast9.headway_normal === 15
  && xiamenFast9.first_train === "07:00"
  && xiamenFast9.last_train === "19:00"
  && xiamenFast9.stations.join("、") === [
    "高崎机场", "县后", "双十中学", "市政务服务中心", "金山", "蔡塘", "洪文", "前埔枢纽站",
  ].join("、")
  && xiamenFast9.travel_minutes.length === 7
  && xiamenFast9.travel_minutes.every((minutes) => minutes === 3),
  "厦门公交快9路应符合站序、班距、运营时间和区间时长");
const xiamenFast9TransferHints = JSON.parse(
  TPCore.api.api_transfer_hints("双十中学", "xm_bus_k9"),
).hints;
check(xiamenFast9TransferHints.some((item) => item.id === "xm_m3"
  && item.transfer && item.transferStation === "湖里创新园"),
  "厦门公交快9路应复用双十中学已登记的地铁换乘");

const hongkongDoc = JSON.parse(readFileSync(join(dataDir, "香港.json"), "utf8"));
TPCore.data.setCityDoc("香港", hongkongDoc);
const hongkong = JSON.parse(TPCore.api.api_load_city("香港"));
check(hongkong.ok && hongkong.city.lineCount === 23 && hongkong.city.stationCount === 161,
  "香港应加载地铁11条、机场快线1条与轻铁11条线路，共161个去重站点");
const disneyLine = hongkongDoc.lines[0];
check(disneyLine.id === "hk_m_disney"
  && disneyLine.name === "港鐵迪士尼線"
  && disneyLine.short_name === "迪士尼線"
  && disneyLine.type === "metro"
  && disneyLine.color === "#ED6EA4"
  && disneyLine.system === "地铁系统"
  && disneyLine.headway_rush === 10
  && disneyLine.headway_normal === 10
  && disneyLine.first_train === "06:00"
  && disneyLine.last_train === "01:00"
  && disneyLine.stations.join("、") === "欣澳、迪士尼"
  && disneyLine.travel_minutes.length === 1
  && disneyLine.travel_minutes.every((minutes) => minutes === 3),
  "港鐵迪士尼線应符合繁中线路名、站序、标志色、10分钟班距及首末班车");
const eastRailLine = hongkongDoc.lines[1];
check(eastRailLine.id === "hk_m_eastrail"
  && eastRailLine.name === "港鐵東鐵線"
  && eastRailLine.short_name === "東鐵線"
  && eastRailLine.type === "metro"
  && eastRailLine.color === "#61B9E8"
  && eastRailLine.system === "地铁系统"
  && eastRailLine.headway_rush === 5
  && eastRailLine.headway_normal === 5
  && eastRailLine.first_train === "06:00"
  && eastRailLine.last_train === "01:00"
  && eastRailLine.stations.join("、") === "金鐘、會展、紅磡、旺角東、九龍塘、大圍、沙田、火炭、大學、大埔墟、太和、粉嶺、上水、羅湖"
  && eastRailLine.travel_minutes.length === 13
  && eastRailLine.travel_minutes.every((minutes) => minutes === 3),
  "港鐵東鐵線应符合繁中线路名、站序、标志色、5分钟班距及首末班车");
const eastRailBranch = hongkongDoc.lines[2];
check(eastRailBranch.id === "hk_m_eastrail_branch"
  && eastRailBranch.name === "港鐵東鐵線支线"
  && eastRailBranch.type === "metro"
  && eastRailBranch.color === "#61B9E8"
  && eastRailBranch.system === "地铁系统"
  && eastRailBranch.headway_rush === 5
  && eastRailBranch.headway_normal === 5
  && eastRailBranch.first_train === "06:00"
  && eastRailBranch.last_train === "01:00"
  && eastRailBranch.stations.join("、") === [
    "金鐘", "會展", "紅磡", "旺角東", "九龍塘", "大圍", "沙田", "火炭",
    "大學", "大埔墟", "太和", "粉嶺", "上水", "落馬洲",
  ].join("、")
  && eastRailBranch.travel_minutes.length === 13
  && eastRailBranch.travel_minutes.every((minutes) => minutes === 3),
  "港鐵東鐵線支线应以落馬洲为终点、沿用主线标志色与班距");
const eastRailBranchHints = JSON.parse(
  TPCore.api.api_transfer_hints("上水", "hk_m_eastrail_branch"),
).hints;
check(eastRailBranchHints.some((item) => item.id === "hk_m_eastrail" && !item.transfer),
  "港鐵東鐵線主线与支线应可自上水起同站换乘");
const islandLine = hongkongDoc.lines[3];
check(islandLine.id === "hk_m_island"
  && islandLine.name === "港鐵港島線"
  && islandLine.short_name === "港島線"
  && islandLine.type === "metro"
  && islandLine.color === "#0573B9"
  && islandLine.system === "地铁系统"
  && islandLine.headway_rush === 5
  && islandLine.headway_normal === 5
  && islandLine.first_train === "06:00"
  && islandLine.last_train === "01:00"
  && islandLine.stations.join("、") === [
    "堅尼地城", "香港大學", "西營盤", "上環", "中環", "金鐘", "灣仔", "銅鑼灣", "天後",
    "炮台山", "北角", "鰂魚涌", "太古", "西灣河", "筲箕灣", "杏花邨", "柴灣",
  ].join("、")
  && islandLine.travel_minutes.length === 16
  && islandLine.travel_minutes.every((minutes) => minutes === 3),
  "港鐵港島線应符合繁中线路名、站序、标志色、5分钟班距及首末班车");
const islandJinzhongHints = JSON.parse(
  TPCore.api.api_transfer_hints("金鐘", "hk_m_island"),
).hints;
check(islandJinzhongHints.some((item) => item.id === "hk_m_eastrail" && !item.transfer),
  "港鐵港島線与東鐵線应可在金鐘同站换乘");
const kwunTongLine = hongkongDoc.lines[4];
check(kwunTongLine.id === "hk_m_kwuntong"
  && kwunTongLine.name === "港鐵觀塘線"
  && kwunTongLine.short_name === "觀塘線"
  && kwunTongLine.type === "metro"
  && kwunTongLine.color === "#01A037"
  && kwunTongLine.system === "地铁系统"
  && kwunTongLine.headway_rush === 5
  && kwunTongLine.headway_normal === 5
  && kwunTongLine.first_train === "06:00"
  && kwunTongLine.last_train === "01:00"
  && kwunTongLine.stations.join("、") === [
    "黃埔", "何文田", "油麻地", "旺角", "太子", "石硤尾", "九龍塘", "樂富", "黃大仙",
    "鑽石山", "彩虹", "九龍灣", "牛頭角", "觀塘", "藍田", "油塘", "調景嶺",
  ].join("、")
  && kwunTongLine.travel_minutes.length === 16
  && kwunTongLine.travel_minutes.every((minutes) => minutes === 3),
  "港鐵觀塘線应符合繁中线路名、站序、标志色、5分钟班距及首末班车");
const kwunTongKowloonTongHints = JSON.parse(
  TPCore.api.api_transfer_hints("九龍塘", "hk_m_kwuntong"),
).hints;
check(kwunTongKowloonTongHints.some((item) => item.id === "hk_m_eastrail" && !item.transfer),
  "港鐵觀塘線与東鐵線应可在九龍塘同站换乘");
const southIslandLine = hongkongDoc.lines[5];
check(southIslandLine.id === "hk_m_southisland"
  && southIslandLine.name === "港鐵南港島線"
  && southIslandLine.short_name === "南港島線"
  && southIslandLine.type === "metro"
  && southIslandLine.color === "#CECE02"
  && southIslandLine.system === "地铁系统"
  && southIslandLine.headway_rush === 5
  && southIslandLine.headway_normal === 5
  && southIslandLine.first_train === "06:00"
  && southIslandLine.last_train === "01:00"
  && southIslandLine.stations.join("、") === "金鐘、海洋公園、黃竹坑、利東、海怡半島"
  && southIslandLine.travel_minutes.length === 4
  && southIslandLine.travel_minutes.every((minutes) => minutes === 3),
  "港鐵南港島線应符合繁中线路名、站序、标志色、5分钟班距及首末班车");
const southIslandJinzhongHints = JSON.parse(
  TPCore.api.api_transfer_hints("金鐘", "hk_m_southisland"),
).hints;
check(southIslandJinzhongHints.some((item) => item.id === "hk_m_island" && !item.transfer)
  && southIslandJinzhongHints.some((item) => item.id === "hk_m_eastrail" && !item.transfer),
  "港鐵南港島線应可在金鐘换乘港島線与東鐵線");
const tkoLine = hongkongDoc.lines[6];
check(tkoLine.id === "hk_m_tseung_kwan_o"
  && tkoLine.name === "港鐵將軍澳線"
  && tkoLine.short_name === "將軍澳線"
  && tkoLine.type === "metro"
  && tkoLine.color === "#823F91"
  && tkoLine.system === "地铁系统"
  && tkoLine.headway_rush === 5
  && tkoLine.headway_normal === 5
  && tkoLine.first_train === "06:00"
  && tkoLine.last_train === "01:00"
  && tkoLine.stations.join("、") === "北角、鰂魚涌、油塘、調景嶺、將軍澳、坑口、寶琳"
  && tkoLine.travel_minutes.length === 6
  && tkoLine.travel_minutes.every((minutes) => minutes === 3),
  "港鐵將軍澳線应符合繁中线路名、站序、标志色、5分钟班距及首末班车");
const tkoBranch = hongkongDoc.lines[7];
check(tkoBranch.id === "hk_m_tseung_kwan_o_branch"
  && tkoBranch.name === "港鐵將軍澳線支线"
  && tkoBranch.type === "metro"
  && tkoBranch.color === "#823F91"
  && tkoBranch.system === "地铁系统"
  && tkoBranch.headway_rush === 5
  && tkoBranch.headway_normal === 5
  && tkoBranch.stations.join("、") === "北角、鰂魚涌、油塘、調景嶺、將軍澳、康城"
  && tkoBranch.travel_minutes.length === 5
  && tkoBranch.travel_minutes.every((minutes) => minutes === 3),
  "港鐵將軍澳線支线应以康城为终点并沿用主线标志色");
const tkoBranchHints = JSON.parse(
  TPCore.api.api_transfer_hints("將軍澳", "hk_m_tseung_kwan_o_branch"),
).hints;
check(tkoBranchHints.some((item) => item.id === "hk_m_tseung_kwan_o" && !item.transfer),
  "港鐵將軍澳線主线与支线应可在將軍澳同站换乘");
const tsuenWanLine = hongkongDoc.lines[8];
check(tsuenWanLine.id === "hk_m_tsuen_wan"
  && tsuenWanLine.name === "港鐵荃灣線"
  && tsuenWanLine.short_name === "荃灣線"
  && tsuenWanLine.type === "metro"
  && tsuenWanLine.color === "#DF0C13"
  && tsuenWanLine.system === "地铁系统"
  && tsuenWanLine.headway_rush === 5
  && tsuenWanLine.headway_normal === 5
  && tsuenWanLine.first_train === "06:00"
  && tsuenWanLine.last_train === "01:00"
  && tsuenWanLine.stations.join("、") === [
    "中環", "金鐘", "尖沙咀", "佐敦", "油麻地", "旺角", "太子", "深水埗",
    "長沙灣", "荔枝角", "美孚", "荔景", "葵芳", "葵興", "大窩口", "荃灣",
  ].join("、")
  && tsuenWanLine.travel_minutes.length === 15
  && tsuenWanLine.travel_minutes.every((minutes) => minutes === 3),
  "港鐵荃灣線应符合繁中线路名、站序、标志色、5分钟班距及首末班车");
const tsuenWanYauMaTeiHints = JSON.parse(
  TPCore.api.api_transfer_hints("油麻地", "hk_m_tsuen_wan"),
).hints;
check(tsuenWanYauMaTeiHints.some((item) => item.id === "hk_m_kwuntong" && !item.transfer),
  "港鐵荃灣線与觀塘線应可在油麻地同站换乘");
const tuenMaLing = hongkongDoc.lines[9];
check(tuenMaLing.id === "hk_m_tuen_ma"
  && tuenMaLing.name === "港鐵屯馬線"
  && tuenMaLing.short_name === "屯馬線"
  && tuenMaLing.type === "metro"
  && tuenMaLing.color === "#923206"
  && tuenMaLing.system === "地铁系统"
  && tuenMaLing.headway_rush === 5
  && tuenMaLing.headway_normal === 5
  && tuenMaLing.first_train === "06:00"
  && tuenMaLing.last_train === "01:00"
  && tuenMaLing.stations.join("、") === [
    "屯門", "兆康", "天水圍", "朗屏", "元朗", "錦上路", "荃灣西", "美孚", "南昌",
    "柯士甸", "尖東", "紅磡", "何文田", "土瓜灣", "宋皇台", "啓德", "鑽石山", "顯徑",
    "大圍", "車公廟", "沙田圍", "第一城", "石門", "大水坑", "恆安", "馬鞍山", "烏溪沙",
  ].join("、")
  && tuenMaLing.travel_minutes.length === 26
  && tuenMaLing.travel_minutes.every((minutes) => minutes === 3),
  "港鐵屯馬線应符合繁中线路名、站序、标志色、5分钟班距及首末班车");
for (const [station, otherLineId] of [
  ["美孚", "hk_m_tsuen_wan"],
  ["紅磡", "hk_m_eastrail"],
  ["何文田", "hk_m_kwuntong"],
  ["鑽石山", "hk_m_kwuntong"],
  ["大圍", "hk_m_eastrail"],
]) {
  const hints = JSON.parse(
    TPCore.api.api_transfer_hints(station, "hk_m_tuen_ma"),
  ).hints;
  check(hints.some((item) => item.id === otherLineId && !item.transfer),
    `港鐵屯馬線应可在${station}同站换乘${otherLineId}`);
}
const tungChungLine = hongkongDoc.lines[10];
check(tungChungLine.id === "hk_m_tung_chung"
  && tungChungLine.name === "港鐵東涌線"
  && tungChungLine.short_name === "東涌線"
  && tungChungLine.type === "metro"
  && tungChungLine.color === "#F39633"
  && tungChungLine.system === "地铁系统"
  && tungChungLine.headway_rush === 5
  && tungChungLine.headway_normal === 5
  && tungChungLine.first_train === "06:00"
  && tungChungLine.last_train === "01:00"
  && tungChungLine.stations.join("、") === "香港、九龍、奧運、南昌、荔景、青衣、欣澳、東涌"
  && tungChungLine.travel_minutes.length === 7
  && tungChungLine.travel_minutes.every((minutes) => minutes === 3),
  "港鐵東涌線应符合繁中线路名、站序、标志色、5分钟班距及首末班车");
for (const [station, otherLineId] of [
  ["南昌", "hk_m_tuen_ma"],
  ["荔景", "hk_m_tsuen_wan"],
  ["欣澳", "hk_m_disney"],
]) {
  const hints = JSON.parse(
    TPCore.api.api_transfer_hints(station, "hk_m_tung_chung"),
  ).hints;
  check(hints.some((item) => item.id === otherLineId && !item.transfer),
    `港鐵東涌線应可在${station}同站换乘${otherLineId}`);
}
check(JSON.stringify(hongkongDoc.aliases) === JSON.stringify([["香港", "中環"], ["尖沙咀", "尖東"]]),
  "香港应声明香港↔中環、尖沙咀↔尖東两组同站异名");
for (const [station, lineId, otherLineId] of [
  ["中環", "hk_m_tsuen_wan", "hk_m_tung_chung"],
  ["尖沙咀", "hk_m_tsuen_wan", "hk_m_tuen_ma"],
]) {
  const hints = JSON.parse(
    TPCore.api.api_transfer_hints(station, lineId),
  ).hints;
  check(hints.some((item) => item.id === otherLineId && !item.transfer),
    `${station}应通过同站异名与其他线路同站换乘`);
}
for (const [station, lineId] of [["九龍", "hk_m_tung_chung"], ["柯士甸", "hk_m_tuen_ma"]]) {
  const systems = JSON.parse(
    TPCore.api.api_transfer_hints(station, lineId),
  ).stationSystems;
  check(systems.some((item) => item.system === "国家铁路系统" && item.station === "香港西九龙"),
    `${station}应提示转乘国铁香港西九龙`);
}
check(hongkongDoc.systems.join("、") === "地铁系统、机场快线系统、轻铁系统",
  "香港应登记地铁系统、机场快线系统与轻铁系统");
const airportExpress = hongkongDoc.lines[11];
check(airportExpress.id === "hk_airport_express"
  && airportExpress.name === "港鐵機場快線"
  && airportExpress.short_name === "機場快線"
  && airportExpress.type === "metro"
  && airportExpress.color === "#0E8A8F"
  && airportExpress.system === "机场快线系统"
  && airportExpress.headway_rush === 10
  && airportExpress.headway_normal === 10
  && airportExpress.first_train === "05:50"
  && airportExpress.last_train === "00:50"
  && airportExpress.stations.join("、") === "香港、九龍、青衣、機場、博覽館"
  && airportExpress.travel_minutes.length === 4
  && airportExpress.travel_minutes.every((minutes) => minutes === 3),
  "港鐵機場快線应符合繁中线路名、站序、标志色、10分钟班距及首末班车");
for (const station of ["香港", "九龍", "青衣"]) {
  const hints = JSON.parse(
    TPCore.api.api_transfer_hints(station, "hk_airport_express"),
  ).hints;
  check(hints.some((item) => item.id === "hk_m_tung_chung" && item.transfer
    && item.transferStation === station),
  `港鐵機場快線${station}应可转乘地铁系统同站`);
}
check(hongkongDoc.systems.join("、") === "地铁系统、机场快线系统、轻铁系统",
  "香港应登记地铁系统、机场快线系统与轻铁系统");
const lrt505 = hongkongDoc.lines[12];
check(lrt505.id === "hk_lrt_505"
  && lrt505.name === "香港輕鐵505"
  && lrt505.short_name === "輕鐵505"
  && lrt505.type === "tram"
  && lrt505.color === "#C5242B"
  && lrt505.system === "轻铁系统"
  && lrt505.stations === undefined
  && lrt505.travel_minutes === undefined
  && lrt505.direction_minutes["兆康方向"].length === 15
  && lrt505.direction_minutes["三聖方向"].length === 13
  && lrt505.direction_minutes["兆康方向"].reduce((a, b) => a + b, 0) === 48
  && lrt505.direction_minutes["三聖方向"].reduce((a, b) => a + b, 0) === 48,
  "香港輕鐵505应符合繁中线路名、标志色与分方向区间时长");
check(lrt505.direction_stops["兆康方向"].join("、") === [
  "三聖", "兆麟", "安定", "市中心", "屯門", "建安", "山景（南）", "山景（北）",
  "石排", "新圍", "良景", "田景", "建生", "青松", "麒麟", "兆康",
].join("、")
  && lrt505.direction_stops["三聖方向"].join("、") === [
    "兆康", "青松", "建生", "田景", "良景", "新圍", "石排", "鳴琴",
    "建安", "屯門", "市中心", "安定", "兆麟", "三聖",
  ].join("、"),
  "香港輕鐵505上下行分离：兆康方向经山景、三聖方向经鳴琴");
const lrtNortheast = JSON.parse(
  TPCore.api.api_reachable("hk_lrt_505", "兆康方向", "三聖"),
).stations;
check(lrtNortheast.includes("山景（南）") && !lrtNortheast.includes("鳴琴"),
  "香港輕鐵505兆康方向不应停靠鳴琴");
const lrtSouthwest = JSON.parse(
  TPCore.api.api_reachable("hk_lrt_505", "三聖方向", "兆康"),
).stations;
check(lrtSouthwest.includes("鳴琴") && !lrtSouthwest.includes("山景（南）"),
  "香港輕鐵505三聖方向不应停靠山景（南）");
for (const station of ["屯門", "兆康"]) {
  const hints = JSON.parse(
    TPCore.api.api_transfer_hints(station, "hk_lrt_505"),
  ).hints;
  check(hints.some((item) => item.id === "hk_m_tuen_ma" && item.transfer
    && item.transferStation === station),
  `香港輕鐵505${station}应可转乘屯馬線同站`);
}
const lrt507 = hongkongDoc.lines[13];
check(lrt507.id === "hk_lrt_507"
  && lrt507.name === "香港輕鐵507"
  && lrt507.short_name === "輕鐵507"
  && lrt507.type === "tram"
  && lrt507.color === "#009949"
  && lrt507.system === "轻铁系统"
  && lrt507.direction_stops === undefined
  && lrt507.stations.join("、") === [
    "屯門碼頭", "兆禧", "屯門泳池", "豐景園", "兆麟", "安定", "市中心", "屯門",
    "河田", "蔡意橋", "大興（南）", "大興（北）", "新圍", "良景", "田景",
  ].join("、")
  && lrt507.travel_minutes.length === 14
  && lrt507.travel_minutes.every((minutes) => minutes === 3),
  "香港輕鐵507应符合繁中线路名、站序、标志色及双向停靠");
const lrt507TuenMunHints = JSON.parse(
  TPCore.api.api_transfer_hints("屯門", "hk_lrt_507"),
).hints;
check(lrt507TuenMunHints.some((item) => item.id === "hk_m_tuen_ma" && item.transfer
  && item.transferStation === "屯門"),
  "香港輕鐵507应可在屯門转乘屯馬線");
const lrt610 = hongkongDoc.lines[14];
check(lrt610.id === "hk_lrt_610"
  && lrt610.name === "香港輕鐵610"
  && lrt610.short_name === "輕鐵610"
  && lrt610.type === "tram"
  && lrt610.color === "#411D1A"
  && lrt610.system === "轻铁系统"
  && lrt610.headway_rush === 15
  && lrt610.headway_normal === 15
  && lrt610.stations.join("、") === [
    "屯門碼頭", "美樂", "蝴蝶", "輕鐵車廠", "龍門", "青山村", "青雲", "鳴琴", "石排",
    "大興（北）", "大興（南）", "銀圍", "澤豐", "屯門醫院", "兆康", "藍地", "泥圍",
    "鐘屋村", "洪水橋", "塘坊村", "屏山", "水邊圍", "豐年路", "康樂路", "大棠路", "元朗",
  ].join("、")
  && lrt610.travel_minutes.length === 25
  && lrt610.travel_minutes.every((minutes) => minutes === 3),
  "香港輕鐵610应符合繁中线路名、站序、标志色与15分钟班距");
const lrt610YuenLongHints = JSON.parse(
  TPCore.api.api_transfer_hints("元朗", "hk_lrt_610"),
).hints;
check(lrt610YuenLongHints.some((item) => item.id === "hk_m_tuen_ma" && item.transfer
  && item.transferStation === "元朗"),
  "香港輕鐵610应可在元朗转乘屯馬線");
const lrt614 = hongkongDoc.lines[15];
check(lrt614.id === "hk_lrt_614"
  && lrt614.name === "香港輕鐵614"
  && lrt614.short_name === "輕鐵614"
  && lrt614.type === "tram"
  && lrt614.color === "#00B8E0"
  && lrt614.system === "轻铁系统"
  && lrt614.headway_rush === 15
  && lrt614.headway_normal === 15
  && lrt614.stations.join("、") === [
    "屯門碼頭", "兆禧", "屯門泳池", "豐景園", "兆麟", "安定", "市中心", "杯渡",
    "何福堂", "新墟", "景峰", "鳳地", "兆康", "藍地", "泥圍", "鐘屋村",
    "洪水橋", "塘坊村", "屏山", "水邊圍", "豐年路", "康樂路", "大棠路", "元朗",
  ].join("、")
  && lrt614.travel_minutes.length === 23
  && lrt614.travel_minutes.every((minutes) => minutes === 3),
  "香港輕鐵614应符合繁中线路名、站序、标志色与15分钟班距");
const lrt614p = hongkongDoc.lines[16];
check(lrt614p.id === "hk_lrt_614p"
  && lrt614p.name === "香港輕鐵614P"
  && lrt614p.short_name === "輕鐵614P"
  && lrt614p.type === "tram"
  && lrt614p.color === "#E77D84"
  && lrt614p.system === "轻铁系统"
  && lrt614p.headway_rush === 15
  && lrt614p.headway_normal === 15
  && lrt614p.stations.join("、") === [
    "屯門碼頭", "兆禧", "屯門泳池", "豐景園", "兆麟", "安定", "市中心",
    "杯渡", "何福堂", "新墟", "景峰", "鳳地", "兆康",
  ].join("、")
  && lrt614p.travel_minutes.length === 12
  && lrt614p.travel_minutes.every((minutes) => minutes === 3),
  "香港輕鐵614P应以兆康为终点，标志色与班距符合要求");
const lrt615 = hongkongDoc.lines[17];
check(lrt615.id === "hk_lrt_615"
  && lrt615.name === "香港輕鐵615"
  && lrt615.short_name === "輕鐵615"
  && lrt615.type === "tram"
  && lrt615.color === "#FFDA1B"
  && lrt615.system === "轻铁系统"
  && lrt615.headway_rush === 15
  && lrt615.headway_normal === 15
  && lrt615.stations.join("、") === [
    "屯門碼頭", "美樂", "蝴蝶", "輕鐵車廠", "龍門", "青山村", "青雲", "鳴琴", "石排",
    "新圍", "良景", "田景", "建生", "青松", "兆康", "藍地", "泥圍", "鐘屋村",
    "洪水橋", "塘坊村", "屏山", "水邊圍", "豐年路", "康樂路", "大棠路", "元朗",
  ].join("、")
  && lrt615.travel_minutes.length === 25
  && lrt615.travel_minutes.every((minutes) => minutes === 3),
  "香港輕鐵615应符合繁中线路名、站序、标志色与15分钟班距");
const lrt615p = hongkongDoc.lines[18];
check(lrt615p.id === "hk_lrt_615p"
  && lrt615p.name === "香港輕鐵615P"
  && lrt615p.short_name === "輕鐵615P"
  && lrt615p.type === "tram"
  && lrt615p.color === "#005B73"
  && lrt615p.system === "轻铁系统"
  && lrt615p.headway_rush === 15
  && lrt615p.headway_normal === 15
  && lrt615p.stations.join("、") === [
    "屯門碼頭", "美樂", "蝴蝶", "輕鐵車廠", "龍門", "青山村", "青雲", "鳴琴",
    "石排", "新圍", "良景", "田景", "建生", "青松", "麒麟", "兆康",
  ].join("、")
  && lrt615p.travel_minutes.length === 15
  && lrt615p.travel_minutes.every((minutes) => minutes === 3),
  "香港輕鐵615P应以兆康为终点，标志色与班距符合要求");
const lrt705 = hongkongDoc.lines[19];
check(lrt705.id === "hk_lrt_705"
  && lrt705.name === "香港輕鐵705"
  && lrt705.short_name === "輕鐵705"
  && lrt705.type === "tram"
  && lrt705.color === "#6CB644"
  && lrt705.system === "轻铁系统"
  && lrt705.ring === true
  && lrt705.headway_rush === 15
  && lrt705.headway_normal === 15
  && lrt705.directions.length === 1
  && lrt705.directions[0].label === "单向环行"
  && lrt705.stations.join("、") === [
    "天水圍", "天慈", "天湖", "銀座", "天榮", "天悅", "天秀", "濕地公園",
    "天恆", "天逸", "天富", "頌富", "天瑞", "樂湖", "天耀", "天水圍",
  ].join("、")
  && lrt705.travel_minutes.length === 15
  && lrt705.travel_minutes.every((minutes) => minutes === 3),
  "香港輕鐵705应为单向环行线，标志色与班距符合要求");
const lrt705Reachable = JSON.parse(
  TPCore.api.api_reachable("hk_lrt_705", "单向环行", "天水圍"),
).stations;
check(lrt705Reachable.includes("天慈") && lrt705Reachable.includes("天耀")
  && !lrt705Reachable.includes("天水圍"),
  "香港輕鐵705单向环行应可到达其余全部站点");
const lrt705Hints = JSON.parse(
  TPCore.api.api_transfer_hints("天水圍", "hk_lrt_705"),
).hints;
check(lrt705Hints.some((item) => item.id === "hk_m_tuen_ma" && item.transfer
  && item.transferStation === "天水圍"),
  "香港輕鐵705应可在天水圍转乘屯馬線");
const lrt706 = hongkongDoc.lines[20];
check(lrt706.id === "hk_lrt_706"
  && lrt706.name === "香港輕鐵706"
  && lrt706.short_name === "輕鐵706"
  && lrt706.type === "tram"
  && lrt706.color === "#A771A3"
  && lrt706.system === "轻铁系统"
  && lrt706.ring === true
  && lrt706.headway_rush === 15
  && lrt706.headway_normal === 15
  && lrt706.directions.length === 1
  && lrt706.directions[0].label === "单向环行"
  && lrt706.stations.join("、") === [
    "天水圍", "天耀", "樂湖", "天瑞", "頌富", "天富", "天逸", "天恆",
    "濕地公園", "天秀", "天悅", "天榮", "銀座", "天湖", "天慈", "天水圍",
  ].join("、")
  && lrt706.travel_minutes.length === 15
  && lrt706.travel_minutes.every((minutes) => minutes === 3),
  "香港輕鐵706应为705的反向单向环行线，使用独立标志色");
check([...lrt706.stations].reverse().join("、") === lrt705.stations.join("、"),
  "香港輕鐵705与706应为方向相反的两条独立环线");
const lrt751 = hongkongDoc.lines[21];
check(lrt751.id === "hk_lrt_751"
  && lrt751.name === "香港輕鐵751"
  && lrt751.short_name === "輕鐵751"
  && lrt751.type === "tram"
  && lrt751.color === "#E7792B"
  && lrt751.system === "轻铁系统"
  && lrt751.headway_rush === 15
  && lrt751.headway_normal === 15
  && lrt751.stations === undefined
  && lrt751.direction_stops["天逸方向"].join("、") === [
    "友愛", "安定", "市中心", "屯門", "河田", "蔡意橋", "澤豐", "屯門醫院", "兆康",
    "藍地", "泥圍", "鐘屋村", "洪水橋", "坑尾村", "天水圍", "天慈", "天湖", "銀座",
    "天榮", "翠湖", "頌富", "天富", "天逸",
  ].join("、")
  && lrt751.direction_minutes["天逸方向"].length === 22
  && lrt751.direction_minutes["天逸方向"].every((minutes) => minutes === 3),
  "香港輕鐵751应符合繁中线路名、站序、标志色与15分钟班距");
check(lrt751.direction_stops["天逸方向"].length === 23
  && lrt751.direction_stops["友愛方向"].length === 22
  && !lrt751.direction_stops["友愛方向"].includes("安定")
  && lrt751.direction_stops["友愛方向"][0] === "天逸",
  "香港輕鐵751安定站仅天逸方向停靠");
const lrt751TowardsTinYat = JSON.parse(
  TPCore.api.api_reachable("hk_lrt_751", "天逸方向", "友愛"),
).stations;
check(lrt751TowardsTinYat.includes("安定") && lrt751TowardsTinYat.includes("天逸"),
  "香港輕鐵751天逸方向应停靠安定");
const lrt751TowardsYauOi = JSON.parse(
  TPCore.api.api_reachable("hk_lrt_751", "友愛方向", "天逸"),
).stations;
check(lrt751TowardsYauOi.includes("友愛") && !lrt751TowardsYauOi.includes("安定"),
  "香港輕鐵751友愛方向不应停靠安定");
const lrt761p = hongkongDoc.lines[22];
check(lrt761p.id === "hk_lrt_761p"
  && lrt761p.name === "香港輕鐵761P"
  && lrt761p.short_name === "輕鐵761P"
  && lrt761p.type === "tram"
  && lrt761p.color === "#602A7A"
  && lrt761p.system === "轻铁系统"
  && lrt761p.headway_rush === 15
  && lrt761p.headway_normal === 15
  && lrt761p.stations.join("、") === [
    "天逸", "天富", "頌富", "天瑞", "樂湖", "天耀", "坑尾村", "塘坊村",
    "屏山", "水邊圍", "豐年路", "康樂路", "大棠路", "元朗",
  ].join("、")
  && lrt761p.travel_minutes.length === 13
  && lrt761p.travel_minutes.every((minutes) => minutes === 3),
  "香港輕鐵761P应符合繁中线路名、站序、标志色与15分钟班距");
const lrt761pYuenLongHints = JSON.parse(
  TPCore.api.api_transfer_hints("元朗", "hk_lrt_761p"),
).hints;
check(lrt761pYuenLongHints.some((item) => item.id === "hk_m_tuen_ma" && item.transfer
  && item.transferStation === "元朗"),
  "香港輕鐵761P应可在元朗转乘屯馬線");
const hongkongLrtLines = hongkongDoc.lines.filter((line) => line.system === "轻铁系统");
check(hongkongLrtLines.length === 11
  && hongkongLrtLines.every((line) => line.headway_rush === 15 && line.headway_normal === 15),
  "香港轻铁各线班距应统一为15分钟");

const macauDoc = JSON.parse(readFileSync(join(dataDir, "澳门.json"), "utf8"));
TPCore.data.setCityDoc("澳门", macauDoc);
const macau = JSON.parse(TPCore.api.api_load_city("澳门"));
check(macau.ok && macau.city.lineCount === 3 && macau.city.stationCount === 15,
  "澳门应加载3条轻轨线路和15个去重站点");
check(macauDoc.systems.join("、") === "轻轨系统", "澳门应登记轻轨系统");
const macauLines = [
  {
    id: "mo_lrt_taipa",
    name: "澳門輕軌氹仔線",
    color: "#93D017",
    stations: [
      "媽閣", "海洋", "馬會", "運動場", "排角", "路氹西", "蓮花",
      "協和醫院", "東亞運", "路氹東", "科大", "機場", "氹仔碼頭",
    ],
  },
  {
    id: "mo_lrt_seac_pai_van",
    name: "澳門輕軌石排灣線",
    color: "#8465BE",
    stations: ["協和醫院", "石排灣"],
  },
  {
    id: "mo_lrt_hengqin",
    name: "澳門輕軌橫琴線",
    color: "#B22C3B",
    stations: ["蓮花", "橫琴"],
  },
];
for (const [index, expected] of macauLines.entries()) {
  const line = macauDoc.lines[index];
  check(line.id === expected.id
    && line.name === expected.name
    && line.type === "apm"
    && line.color === expected.color
    && line.system === "轻轨系统"
    && line.headway_rush === 15
    && line.headway_normal === 15
    && line.first_train === "06:30"
    && line.last_train === "00:30"
    && line.stations.join("、") === expected.stations.join("、")
    && line.travel_minutes.length === expected.stations.length - 1
    && line.travel_minutes.every((minutes) => minutes === 3),
  `澳门轻轨${expected.name}应符合 APM 类型、繁中站序、15分钟班距与首末班时间`);
}
const macauHengqinHints = JSON.parse(
  TPCore.api.api_transfer_hints("橫琴", "mo_lrt_hengqin"),
).stationSystems;
check(macauHengqinHints.some((item) => item.system === "国家铁路系统" && item.station === "横琴"),
  "澳門輕軌橫琴線橫琴站应提示转乘国铁横琴");
const macauXieheHints = JSON.parse(
  TPCore.api.api_transfer_hints("協和醫院", "mo_lrt_seac_pai_van"),
).hints;
check(macauXieheHints.some((item) => item.id === "mo_lrt_taipa" && !item.transfer),
  "澳門輕軌石排灣線与氹仔線应可在協和醫院同站换乘");

const jinanDoc = JSON.parse(readFileSync(join(dataDir, "济南.json"), "utf8"));
TPCore.data.setCityDoc("济南", jinanDoc);
const jinan = JSON.parse(TPCore.api.api_load_city("济南"));
check(jinan.ok && jinan.city.lineCount === 22 && jinan.city.stationCount === 366,
  "济南应加载22条线路和366个去重站点");
check(jinanDoc.systems.join("、") === "地铁系统、有轨电车系统、云巴系统、快速公交系统",
  "济南应登记地铁、有轨电车、云巴与快速公交四个系统");
const jinanValidation = JSON.parse(TPCore.api.api_validate_city(JSON.stringify(jinanDoc)));
check(jinanValidation.valid && jinanValidation.warnings.length === 0,
  "济南线路数据应通过校验且无警告");
const jinanMetroExpectations = [
  ["jn_m1", "济南轨道交通1号线", "#B3499B", 11],
  ["jn_m2", "济南轨道交通2号线", "#EFA93D", 19],
  ["jn_m3", "济南轨道交通3号线", "#18469D", 19],
  ["jn_m4", "济南轨道交通4号线", "#2F9248", 33],
  ["jn_m6", "济南轨道交通6号线", "#26BFF0", 17],
  ["jn_m6w", "济南轨道交通6号线西段", "#26BFF0", 12],
  ["jn_m8", "济南轨道交通8号线", "#62449B", 14],
];
for (const [id, name, color, stationCount] of jinanMetroExpectations) {
  const line = jinanDoc.lines.find((item) => item.id === id);
  check(line && line.name === name
    && line.type === "metro"
    && line.color === color
    && line.system === "地铁系统"
    && line.headway_rush === 4
    && line.headway_normal === 8
    && line.first_train === "06:00"
    && line.last_train === "22:30"
    && line.stations.length === stationCount
    && line.travel_minutes.length === stationCount - 1
    && line.travel_minutes.every((minutes) => minutes === 3),
  `济南${name}应符合标志色、4/8分钟班距与6:00-22:30运营时段`);
}
const jinanJiyang = jinanDoc.lines.find((item) => item.id === "jn_tram_jiyang");
check(jinanJiyang && jinanJiyang.type === "tram"
  && jinanJiyang.color === "#5AC4BD"
  && jinanJiyang.system === "有轨电车系统"
  && jinanJiyang.headway_rush === 15
  && jinanJiyang.headway_normal === 15
  && jinanJiyang.first_train === "06:30"
  && jinanJiyang.last_train === "21:00"
  && jinanJiyang.stations[0] === "济南东站"
  && jinanJiyang.stations[jinanJiyang.stations.length - 1] === "济阳北"
  && jinanJiyang.travel_minutes.join("、") === "10、3、3、3、3、10、10、3、3、3",
  "济阳线应为有轨电车，济南东站与回河两端区间各记10分钟");
const jinanYunba = jinanDoc.lines.find((item) => item.id === "jn_cloudrail_1");
check(jinanYunba && jinanYunba.type === "cloudrail"
  && jinanYunba.color === "#277BA2"
  && jinanYunba.system === "云巴系统"
  && jinanYunba.ring === true
  && jinanYunba.headway_rush === 9
  && jinanYunba.headway_normal === 9
  && jinanYunba.first_train === "06:00"
  && jinanYunba.last_train === "22:00"
  && jinanYunba.stations.length === 33
  && jinanYunba.travel_minutes.length === 33
  && jinanYunba.travel_minutes.every((minutes) => minutes === 3)
  && jinanYunba.stations[0] === "徐马"
  && jinanYunba.stations[jinanYunba.stations.length - 1] === "徐马"
  && jinanYunba.directions.map((item) => item.label).join("、") === "逆时针、顺时针",
  "济南云巴1号线应为逆时针列表的环线，9分钟班距、区间3分钟");
const jinanYunbaCcw = JSON.parse(
  TPCore.api.api_reachable("jn_cloudrail_1", "逆时针", "彭家庄"),
).stations;
check(jinanYunbaCcw.length === 31
  && jinanYunbaCcw[0] === "历城二中唐冶校区"
  && jinanYunbaCcw[jinanYunbaCcw.length - 1] === "唐冶东路",
  "云巴逆时针应沿站表顺序绕行整圈");
const jinanEastHints = JSON.parse(TPCore.api.api_transfer_hints("济南东站", "jn_m3"));
check(jinanEastHints.hints.some((item) => item.id === "jn_tram_jiyang" && item.transfer),
  "济南东站应可在3号线与济阳线之间有轨电车系统转乘");
check(jinanEastHints.stationSystems.some((item) => item.system === "国家铁路系统"
  && item.station === "济南东"), "济南东站应提示转乘国铁济南东");
const jinanWestPlazaSystems = JSON.parse(
  TPCore.api.api_transfer_hints("济南西站西广场", "jn_m4"),
).stationSystems;
check(jinanWestPlazaSystems.some((item) => item.station === "济南西"),
  "济南西站西广场应提示转乘国铁济南西");
const jinanRailStationSystems = JSON.parse(
  TPCore.api.api_transfer_hints("济南站北", "jn_m2"),
).stationSystems;
check(jinanRailStationSystems.some((item) => item.station === "济南"),
  "济南站北应提示转乘国铁济南");
const jinanLine3 = jinanDoc.lines.find((item) => item.id === "jn_m3");
check(jinanLine3.stations.slice(-2).join("、") === "遥墙机场南、遥墙机场"
  && jinanLine3.directions[0].label === "遥墙机场方向",
  "济南3号线机场南应更名为遥墙机场南并延伸至遥墙机场");
const jinanLine6West = jinanDoc.lines.find((item) => item.id === "jn_m6w");
check(jinanLine6West.stations[0] === "北坦"
  && jinanLine6West.stations[jinanLine6West.stations.length - 1] === "第一医科大学西门"
  && jinanLine6West.directions.map((item) => item.label).join("/") === "第一医科大学西门方向/北坦方向",
  "济南6号线西段应为北坦至第一医科大学西门的12站线路");
const jinanLine6WestHints = JSON.parse(
  TPCore.api.api_transfer_hints("济南站", "jn_m6w"),
);
check(jinanLine6WestHints.stationSystems.some((item) => item.system === "国家铁路系统"
  && item.station === "济南")
  && jinanLine6WestHints.hints.some((item) => item.id === "jn_brt_5" && item.transfer),
  "6号线西段济南站应提示转乘国铁济南与BRT5号线");
const jinanPengjiazhuangHints = JSON.parse(
  TPCore.api.api_transfer_hints("彭家庄", "jn_cloudrail_1"),
).hints;
check(jinanPengjiazhuangHints.filter((item) => item.transfer
  && (item.id === "jn_m2" || item.id === "jn_m4")).length === 2,
  "云巴彭家庄应可跨系统转乘地铁2号线与4号线");
const jinanTangyeHints = JSON.parse(
  TPCore.api.api_transfer_hints("唐冶", "jn_cloudrail_1"),
).hints;
check(jinanTangyeHints.some((item) => item.id === "jn_m4" && item.transfer),
  "云巴唐冶应可跨系统转乘地铁4号线");

// ---- 济南 BRT：13 条快速公交线路、统一浅蓝标志色与 8 分钟班距 ----
const jinanBrtLines = jinanDoc.lines.filter((line) => line.system === "快速公交系统");
check(jinanBrtLines.length === 13
  && jinanBrtLines.every((line) => line.type === "bus"
    && line.color === "#54C0FF"
    && line.headway_rush === 8
    && line.headway_normal === 8),
  "济南 BRT 应为 13 条公交线，统一浅蓝标志色与 8 分钟班距");
const jinanBrtExpectations = [
  ["jn_brt_1", "济南公交BRT1号线", "05:10", "00:00", 28, "济南西站公交枢纽", "全福立交桥西"],
  ["jn_brt_5", "济南公交BRT5号线", "06:00", "00:00", 30, "济南站", "龙驰路龙鼎大道"],
  ["jn_brt_11", "济南公交BRT11号线", "05:30", "23:00", 18, "全福立交桥", "济南东站公交西枢纽"],
  ["jn_brt_13", "济南公交BRT13号线", "06:30", "20:00", 22, "黄岗路", "青岛路公交车场"],
];
for (const [id, name, first, last, stationCount, from, to] of jinanBrtExpectations) {
  const line = jinanDoc.lines.find((item) => item.id === id);
  check(line && line.name === name
    && line.short_name === name.replace("济南公交", "")
    && line.first_train === first
    && line.last_train === last
    && line.stations.length === stationCount
    && line.travel_minutes.length === stationCount - 1
    && line.travel_minutes.every((minutes) => minutes === 3)
    && line.stations[0] === from
    && line.stations[stationCount - 1] === to,
  `济南${name}应符合站数、首末班与区间 3 分钟`);
}
const jinanBrtTransfers = jinanDoc.transfers.filter(
  (group) => group.some((endpoint) => endpoint.system === "快速公交系统"),
);
check(jinanBrtTransfers.length === 40, "济南 BRT 应有 40 组转乘站对");
const jinanWestHub = jinanBrtTransfers.find((group) => group.some(
  (endpoint) => endpoint.station === "济南西站公交枢纽",
));
check(jinanWestHub && ["快速公交系统", "地铁系统", "国家铁路系统"].every((system) => (
  jinanWestHub.some((endpoint) => endpoint.system === system)
)), "济南西站公交枢纽应把 BRT、地铁与国家铁路写在同一转乘组");
const jinanEastHub = jinanBrtTransfers.find((group) => group.some(
  (endpoint) => endpoint.station === "济南东站公交西枢纽",
));
check(jinanEastHub && jinanEastHub.length === 4
  && ["快速公交系统", "地铁系统", "有轨电车系统", "国家铁路系统"].every((system) => (
    jinanEastHub.some((endpoint) => endpoint.system === system)
  )), "济南东站公交西枢纽应为四端转乘组");
check(jinanBrtTransfers.filter((group) => group.some(
  (endpoint) => endpoint.system === "地铁系统" && endpoint.station === "张马屯",
)).length === 3, "张马屯的多个 BRT 车站应各自成组，不合并成同系统互转");
const jinanBrtHints = JSON.parse(
  TPCore.api.api_transfer_hints("济南站", "jn_brt_5"),
).hints;
check(jinanBrtHints.some((item) => item.id === "jn_m2" && item.transfer),
  "BRT5 济南站应可跨系统转乘地铁2号线济南站北");
const jinanBrtRailSystems = JSON.parse(
  TPCore.api.api_transfer_hints("济南站", "jn_brt_5"),
).stationSystems;
check(jinanBrtRailSystems.some((item) => item.system === "国家铁路系统"
  && item.station === "济南"), "BRT5 济南站应提示转乘国铁济南");
const jinanBrtEastSystems = JSON.parse(
  TPCore.api.api_transfer_hints("济南东站公交西枢纽", "jn_brt_11"),
).stationSystems;
check(jinanBrtEastSystems.some((item) => item.system === "国家铁路系统"
  && item.station === "济南东"), "济南东站公交西枢纽应提示转乘国铁济南东");

const shenzhenHongkong = JSON.parse(TPCore.api.api_load_city("深圳-香港"));
check(shenzhenHongkong.ok && shenzhenHongkong.city.combined
  && shenzhenHongkong.city.lineCount === 42 && shenzhenHongkong.city.stationCount === 541,
  "深圳-香港同城组合应合并两城线路与车站");
for (const [station, lineId, otherLineId, transferStation] of [
  ["落馬洲", "hk_m_eastrail_branch", "szn_m4", "福田口岸"],
  ["罗湖", "szn_m1", "hk_m_eastrail", "羅湖"],
]) {
  const hints = JSON.parse(
    TPCore.api.api_transfer_hints(station, lineId),
  ).hints;
  check(hints.some((item) => item.id === otherLineId
    && item.transfer && item.transferStation === transferStation),
  `深圳-香港组合应可在${station}跨城转乘至${transferStation}`);
}
const shenzhenDoc = JSON.parse(readFileSync(join(dataDir, "深圳.json"), "utf8"));
TPCore.data.setCityDoc("深圳", shenzhenDoc);
TPCore.api.api_load_city("深圳");
for (const [station, lineId, intercityStation] of [
  ["机场", "szn_m11", "深圳机场"],
  ["机场北", "szn_m11", "深圳机场北"],
]) {
  const systems = JSON.parse(
    TPCore.api.api_transfer_hints(station, lineId),
  ).stationSystems;
  check(systems.some((item) => item.system === "广东城际系统" && item.station === intercityStation),
    `深圳${station}应提示转乘广东城际${intercityStation}`);
}

const guangzhouFoshanDoc = JSON.parse(readFileSync(join(dataDir, "广州-佛山.json"), "utf8"));
TPCore.data.setCityDoc("广州-佛山", guangzhouFoshanDoc);
TPCore.api.api_load_city("广州-佛山");
const nonIntercityTransfers = guangzhouFoshanDoc.transfers.filter(
  (group) => !group.some((endpoint) => endpoint.system === "广东城际系统"),
);
check(guangzhouFoshanDoc.transfers.length === 34 && nonIntercityTransfers.length === 13,
  "广州-佛山应有21组城际转乘站对与13组不含城际的转乘站对");
const declaredRail = new Set(guangzhouFoshanDoc.station_systems["国家铁路系统"].stations);
const usedRail = new Set(
  guangzhouFoshanDoc.transfers
    .flat()
    .filter((endpoint) => endpoint.system === "国家铁路系统")
    .map((endpoint) => endpoint.station),
);
check(declaredRail.size === usedRail.size && [...declaredRail].every((station) => usedRail.has(station)),
  `广州-佛山国铁站表应只保留转乘站对中出现的车站，实际 ${[...declaredRail].join("、")}`);
for (const [station, lineId, railStation] of [
  ["广州火车站", "gz_m2", "广州"],
  ["广州东站", "gz_m1", "广州东"],
  ["庆盛", "gz_m4", "南沙北"],
  ["顺德学院站", "fs_m3", "顺德学院"],
  ["佛山站", "fs_m2", "佛山"],
  ["新塘", "gz_m13", "新塘南"],
]) {
  const systems = JSON.parse(
    TPCore.api.api_transfer_hints(station, lineId),
  ).stationSystems;
  const pair = guangzhouFoshanDoc.transfers.find((group) => group.some(
    (endpoint) => endpoint.system === "地铁系统" && endpoint.station === station,
  ));
  check(pair?.length === 2
    && pair.every((endpoint) => endpoint.system !== "广东城际系统")
    && systems.some((item) => item.system === "国家铁路系统" && item.station === railStation),
  `${station}应以国铁${railStation}声明转乘站对，且不含广东城际系统`);
}
for (const [station, lineId, expected] of [
  ["佛山西站", "fs_f3", [["国家铁路系统", "佛山西"], ["广东城际系统", "佛山西"]]],
  ["广州南站", "gz_m2", [["国家铁路系统", "广州南"], ["广东城际系统", "番禺"]]],
  ["广州北站", "gz_m9", [["国家铁路系统", "广州北"], ["广东城际系统", "花都"]]],
  ["石潭", "gz_m14", [["国家铁路系统", "广州白云"], ["广东城际系统", "广州白云"]]],
  ["新塘南", "", [["国家铁路系统", "新塘南"]]],
]) {
  const systems = JSON.parse(
    TPCore.api.api_transfer_hints(station, lineId),
  ).stationSystems;
  for (const [system, name] of expected) {
    check(systems.some((item) => item.system === system && item.station === name),
      `${station}应提示转乘${system}${name}`);
  }
}

const guangzhouFoshanCity = TPCore.City.fromDict(guangzhouFoshanDoc);
const gz12 = guangzhouFoshanCity.line("gz_m12");
check(gz12.stations.length === 25
  && gz12.stations[0] === "浔峰岗" && gz12.stations[24] === "大学城南"
  && gz12.travel_minutes.length === 24
  && gz12.travel_minutes.every((minutes) => minutes === 3)
  && !guangzhouFoshanDoc.lines.some((line) => line.id === "gz_m12w"),
  "广州地铁12号线中段开通后应合并为浔峰岗至大学城南的25站完整线路");
const gz13 = guangzhouFoshanCity.line("gz_m13");
check(gz13.stations.length === 34
  && gz13.stations[0] === "鸦岗" && gz13.stations[19] === "天河公园"
  && gz13.stations[33] === "新沙"
  && gz13.directions.map((item) => item.label).join("/") === "新沙方向/鸦岗方向"
  && gz13.travel_minutes.length === 33,
  "广州地铁13号线应延伸至鸦岗，既有新塘段顺序不变");
const jiansheHints = JSON.parse(
  TPCore.api.api_transfer_hints("建设六马路", "gz_m12"),
).hints;
check(jiansheHints.some((item) => item.id === "gz_m5" && !item.transfer
  && item.boardStation === "淘金"),
  "建设六马路应通过同站异名与5号线淘金换乘");
const gz12Full = JSON.parse(TPCore.api.api_evaluate(JSON.stringify({
  city: "广州-佛山",
  steps: [{
    line_id: "gz_m12", direction_label: "大学城南方向",
    from_station: "浔峰岗", to_station: "大学城南", manual: false,
  }],
})));
check(gz12Full.ok && gz12Full.segments[0].run === 72 && gz12Full.segments[0].stopCount === 24,
  "广州地铁12号线中段贯通后浔峰岗至大学城南应按24段、每段3分钟计算");

const beijingDoc = JSON.parse(readFileSync(join(dataDir, "北京.json"), "utf8"));
TPCore.data.setCityDoc("北京", beijingDoc);
const beijing = JSON.parse(TPCore.api.api_load_city("北京"));
const beijingCity = TPCore.City.fromDict(beijingDoc);
const bj22 = beijingCity.line("bj_m22");
check(bj22.color === "#F5C1C9" && bj22.headway_rush === 9 && bj22.headway_normal === 9
  && bj22.stations.length === 20 && bj22.stations[0] === "红庙" && bj22.stations[19] === "平谷"
  && bj22.travel_minutes.length === 19 && bj22.travel_minutes.every((minutes) => minutes === 3)
  && bj22.directions.map((item) => item.label).join("/") === "平谷方向/红庙方向",
  "北京地铁22号线应为红庙至平谷的20站线路，使用 #F5C1C9 与9分钟班距");
const bj22Ride = JSON.parse(TPCore.api.api_evaluate(JSON.stringify({
  city: "北京",
  steps: [{
    line_id: "bj_m22", direction_label: "平谷方向",
    from_station: "红庙", to_station: "平谷", manual: false,
  }],
})));
check(bj22Ride.ok && bj22Ride.segments[0].run === 57
  && bj22Ride.segments[0].headway === "9分钟一班",
  "北京地铁22号线红庙至平谷应按19段、每段3分钟计算");
const bj14 = beijingCity.line("bj_m14");
const bjRedMiao = bj14.stations.indexOf("红庙");
check(bjRedMiao > 0 && bj14.stations[bjRedMiao - 1] === "金台路"
  && bj14.stations[bjRedMiao + 1] === "大望路"
  && bj14.stations.length === 34 && bj14.travel_minutes.length === 33,
  "北京地铁14号线应在金台路与大望路之间新增红庙站");
const redMiaoHints = JSON.parse(TPCore.api.api_transfer_hints("红庙", "bj_m14")).hints;
check(redMiaoHints.some((item) => item.id === "bj_m22" && !item.transfer
  && item.boardStation === "红庙"),
  "红庙站应可同站换乘北京地铁14号线与22号线");
const langfang = JSON.parse(TPCore.api.api_load_city("廊坊"));
check(langfang.ok && langfang.city.lineCount === beijing.city.lineCount
  && langfang.lines[0].id === "bj_m22"
  && langfang.lines[0].name === "北京地铁22号线",
  "廊坊复用北京数据时22号线应置顶");

const shaoxingDoc = JSON.parse(readFileSync(join(dataDir, "绍兴.json"), "utf8"));
TPCore.data.setCityDoc("绍兴", shaoxingDoc);
const shaoxing = JSON.parse(TPCore.api.api_load_city("绍兴"));
check(shaoxing.ok && shaoxing.city.lineCount === 4 && shaoxing.city.stationCount === 47,
  "绍兴应加载3条地铁线路和城际线");
check(shaoxingDoc.lines[0].name === "绍兴地铁1号线"
  && shaoxingDoc.lines[0].type === "metro"
  && shaoxingDoc.lines[0].color === "#C42D3C"
  && shaoxingDoc.lines[0].headway_rush === 4
  && shaoxingDoc.lines[0].headway_normal === 8
  && shaoxingDoc.lines[0].first_train === "06:00"
  && shaoxingDoc.lines[0].last_train === "22:30"
  && shaoxingDoc.lines[0].stations.join("、") === [
    "芳泉", "栖湖", "南池", "劳家葑", "凤凰山", "城南大道", "鲁迅故里", "城市广场", "火车站",
    "大滩", "凤林", "梅山广场", "奥体中心", "黄酒小镇", "镜水路", "瓜渚湖", "明珠广场",
    "中国轻纺城", "越州大道", "鉴水路", "临杭大道", "西沙路", "钱清", "前梅", "杨汛桥",
    "衙前", "姑娘桥",
  ].join("、"),
  "绍兴地铁1号线应符合用户提供的线路数据");
check(shaoxingDoc.lines[0].travel_minutes.length === 26
  && shaoxingDoc.lines[0].travel_minutes.every((minutes) => minutes === 3),
  "绍兴地铁1号线站间时长应按3分钟估算");
check(shaoxingDoc.lines[1].id === "sx_m1_branch"
  && shaoxingDoc.lines[1].name === "绍兴地铁1号线支线"
  && shaoxingDoc.lines[1].type === "metro"
  && shaoxingDoc.lines[1].color === "#C42D3C"
  && shaoxingDoc.lines[1].stations.join("、")
    === "黄酒小镇、绍兴一中、湖西、大庆寺、绍兴北站、会展中心"
  && shaoxingDoc.lines[1].travel_minutes.length === 5
  && shaoxingDoc.lines[1].travel_minutes.every((minutes) => minutes === 3),
  "绍兴1号线支线应作为独立地铁线路并按3分钟估算区间");
check(shaoxing.city.throughServiceIds.length === 0,
  "绍兴地铁1号线支线不应配置与1号线贯通运营");
const shaoxingBranchInterchange = JSON.parse(
  TPCore.api.api_transfer_hints("黄酒小镇", "sx_m1_branch"),
).hints;
check(shaoxingBranchInterchange.some((item) => item.id === "sx_m1"
  && item.boardStation === "黄酒小镇"),
  "绍兴地铁1号线与独立支线应可在黄酒小镇换乘");
check(shaoxingDoc.lines[2].id === "sx_m2"
  && shaoxingDoc.lines[2].name === "绍兴地铁2号线"
  && shaoxingDoc.lines[2].type === "metro"
  && shaoxingDoc.lines[2].color === "#3C77B5"
  && shaoxingDoc.lines[2].stations.join("、")
    === "人民医院总院、梅山广场、后墅路、袍谷、袍中路、洋泾湖、恂南、豆姜、檀渎"
  && shaoxingDoc.lines[2].travel_minutes.length === 8
  && shaoxingDoc.lines[2].travel_minutes.every((minutes) => minutes === 3),
  "绍兴地铁2号线应按指定颜色、站序及3分钟区间录入");
check(shaoxingDoc.lines[2].first_train === "06:00"
  && shaoxingDoc.lines[2].last_train === "22:30"
  && shaoxingDoc.lines[2].headway_rush === 4
  && shaoxingDoc.lines[2].headway_normal === 8,
  "绍兴地铁2号线应沿用统一运营时间与班距");
const shaoxingM2Interchange = JSON.parse(
  TPCore.api.api_transfer_hints("梅山广场", "sx_m2"),
).hints;
check(shaoxingM2Interchange.some((item) => item.id === "sx_m1"
  && item.boardStation === "梅山广场"),
  "绍兴地铁1、2号线应可在梅山广场换乘");
check(shaoxingDoc.lines[3].id === "hs_intercity"
  && shaoxingDoc.lines[3].name === "绍兴轨道交通城际线"
  && shaoxingDoc.lines[3].short_name === "绍兴轨道交通城际线"
  && shaoxingDoc.lines[3].type === "suburban"
  && shaoxingDoc.lines[3].color === "#000000"
  && shaoxingDoc.lines[3].color2 === "#FFFFFF"
  && shaoxingDoc.lines[3].stations.join("、")
    === "宁波、余姚、上虞、迪荡、绍兴、柯桥、钱清、杭州南"
  && shaoxingDoc.lines[3].travel_minutes.length === 7
  && shaoxingDoc.lines[3].travel_minutes.every((minutes) => minutes === 3),
  "绍兴轨道交通城际线应采用黑白双色及指定站序和区间");
const shaoxingCityIntercityHints = JSON.parse(
  TPCore.api.api_transfer_hints("火车站", "sx_m1"),
).hints;
check(shaoxingCityIntercityHints.some((item) => item.id === "hs_intercity"
  && item.transferStation === "绍兴"),
  "绍兴数据应配置火车站与城际线绍兴站的换乘");
const shaoxingRailHints = JSON.parse(
  TPCore.api.api_transfer_hints("绍兴北站", "sx_m1_branch"),
).stationSystems;
check(shaoxingRailHints.some((item) => item.system === "国家铁路系统"
  && item.station === "绍兴北"),
  "绍兴地铁1号线支线绍兴北站应提示转乘国铁绍兴北站");

const jiaxingDoc = JSON.parse(readFileSync(join(dataDir, "嘉兴.json"), "utf8"));
TPCore.data.setCityDoc("嘉兴", jiaxingDoc);
const jiaxing = JSON.parse(TPCore.api.api_load_city("嘉兴"));
check(jiaxing.ok && jiaxing.city.lineCount === 2 && jiaxing.city.stationCount === 28,
  "嘉兴应加载有轨电车和杭海城际线路");
check(jiaxingDoc.systems.join("、") === "有轨电车系统、杭海城际系统",
  "嘉兴应登记有轨电车和杭海城际两个系统");
check(jiaxingDoc.lines[0].name === "有轨电车1号线"
  && jiaxingDoc.lines[0].type === "tram"
  && jiaxingDoc.lines[0].color === "#F43D2A"
  && jiaxingDoc.lines[0].headway_rush === 10
  && jiaxingDoc.lines[0].headway_normal === 30
  && jiaxingDoc.lines[0].stations.join("、") === [
    "中山东路安乐路", "中山东路禾兴南路", "中山东路建国南路（瓶山）", "人民公园", "嘉兴火车站",
    "纺工路滨河路", "纺工路景湖路", "纺工路南溪西路", "纺工路烟雨路", "嘉兴一中",
    "纺工路由拳路", "由拳路商务大道", "由拳路双溪路", "庆丰路长水路", "有轨电车庆丰路基地",
    "嘉兴南站",
  ].join("、"),
  "嘉兴有轨电车1号线应符合用户提供的线路数据");
for (const [station, railStation, lineId] of [
  ["嘉兴火车站", "嘉兴", "jx_tram_1"],
  ["嘉兴南站", "嘉兴", "jx_tram_1"],
  ["临平南高铁站", "临平南", "hz_hanghaichengji"],
  ["海宁高铁西站", "海宁西", "hz_hanghaichengji"],
]) {
  const transferHints = JSON.parse(
    TPCore.api.api_transfer_hints(station, lineId),
  ).stationSystems;
  check(transferHints.some((item) => item.system === "国家铁路系统"
    && item.station === railStation), `${station} 应提示转乘国铁${railStation}`);
}

const hangzhouDoc = JSON.parse(readFileSync(join(dataDir, "杭州.json"), "utf8"));
TPCore.data.setCityDoc("杭州", hangzhouDoc);
const hangzhou = JSON.parse(TPCore.api.api_load_city("杭州"));
check(hangzhou.ok && hangzhou.city.lineCount === 20 && hangzhou.city.stationCount === 294,
  "杭州应加载地铁、杭海城际和水上巴士线路");
check(JSON.stringify(shaoxingDoc.lines[3]) === JSON.stringify(hangzhouDoc.lines[19]),
  "杭州与绍兴文件中的绍兴轨道交通城际线定义应完全一致");
const hangzhouShaoxingCity = JSON.parse(TPCore.api.api_load_city("杭州-绍兴"));
check(hangzhouShaoxingCity.ok && hangzhouShaoxingCity.city.combined
  && hangzhouShaoxingCity.city.parts.join("、") === "杭州、绍兴",
  "杭州-绍兴应作为同城组合加载");
check(hangzhouShaoxingCity.lines.filter((line) => line.id === "hs_intercity").length === 1,
  "杭州-绍兴同城组合应仅保留一条城际线");
const intercityHangzhouTransfer = JSON.parse(
  TPCore.api.api_transfer_hints("火车南站", "hz_m5"),
).hints;
check(intercityHangzhouTransfer.some((item) => item.id === "hs_intercity"
  && item.transferStation === "杭州南"),
  "杭州数据应配置火车南站与城际线杭州南站的换乘");
const shaoxingInterchange = JSON.parse(
  TPCore.api.api_transfer_hints("姑娘桥", "sx_m1"),
).hints;
check(shaoxingInterchange.some((item) => item.id === "hz_m5"
  && item.boardStation === "姑娘桥"),
  "杭州-绍兴同城组合应可在姑娘桥同站换乘杭州地铁");
const multiSelectHangzhouShaoxing = JSON.parse(
  TPCore.api.api_load_cities(JSON.stringify(["杭州", "绍兴"])),
);
check(multiSelectHangzhouShaoxing.ok
  && multiSelectHangzhouShaoxing.lines.filter((line) => line.id === "hs_intercity").length === 1,
  "多选杭州和绍兴时应只显示一条绍兴轨道交通城际线");
const multiSelectIntercityTransfer = JSON.parse(
  TPCore.api.api_transfer_hints("火车站", "绍兴::sx_m1"),
).hints;
check(multiSelectIntercityTransfer.some((item) => item.id === "hs_intercity"
  && item.transferStation === "绍兴"),
  "多选杭州和绍兴时应保留绍兴火车站至城际线的换乘");
const multiSelectHangzhouJiaxing = JSON.parse(
  TPCore.api.api_load_cities(JSON.stringify(["杭州", "嘉兴"])),
);
check(multiSelectHangzhouJiaxing.ok
  && multiSelectHangzhouJiaxing.lines.filter((line) => line.id === "hz_hanghaichengji").length === 1,
  "多选杭州和嘉兴时应只显示一条杭海城际");
TPCore.api.api_load_city("杭州");
const hangzhouLines = hangzhouDoc.lines;
check(hangzhouLines.length === 20
  && hangzhouLines.slice(12, 13).every((line) => line.stations.length === 0
    && line.travel_minutes.length === 0 && line.directions.length === 0)
  && hangzhouLines[14].stations.length === 12
  && hangzhouLines[14].travel_minutes.length === 11
  && hangzhouLines[14].directions.length === 2,
  "杭州未提供站点的线路应继续保留空站序与空方向，已录入线路应有区间与方向");
check(hangzhouLines[0].stations.join("、") === [
  "湘湖", "滨康路", "西兴", "滨和路", "江陵路", "近江", "婺江路", "城站", "定安路",
  "龙翔桥", "凤起路", "武林广场", "西湖文化广场", "打铁关", "闸弄口", "火车东站", "彭埠",
  "七堡", "九和路", "九堡", "客运中心", "下沙西", "金沙湖", "高沙路", "文泽路", "文海南路",
  "云水", "下沙江滨", "杭州大会展中心", "港城大道", "南阳", "向阳路", "萧山国际机场",
].join("、"), "杭州地铁1号线站序应与用户提供的清单一致");
check(hangzhouLines[0].travel_minutes.length === 32
  && hangzhouLines[0].travel_minutes.every((minutes) => minutes === 3),
  "杭州地铁1号线各站间时长应按3分钟估算");
check(hangzhouLines.slice(0, 14).every((line) => line.headway_rush === 3
  && line.headway_normal === 5 && line.first_train === "06:00" && line.last_train === "23:00"),
  "杭州地铁各线路应统一首末班时间和高峰/平峰班距");
check(hangzhouLines[0].directions.map((direction) => direction.label).join("、")
  === "萧山国际机场方向、湘湖方向", "杭州地铁1号线应按两端站生成方向");
check(hangzhouLines[1].stations.join("、") === [
  "良渚", "杜甫村", "白洋", "金家渡", "墩祥街", "三墩", "虾龙圩", "三坝", "文新", "丰潭路",
  "古翠路", "学院路", "下宁桥", "沈塘桥", "武林门", "凤起路", "中河北路", "建国北路", "庆菱路",
  "庆春广场", "钱江路", "钱江世纪城", "盈丰路", "飞虹路", "振宁路", "建设三路", "建设一路",
  "人民广场", "杭发厂", "人民路", "潘水", "曹家桥", "朝阳",
].join("、"), "杭州地铁2号线站序应与用户提供的清单一致");
check(hangzhouLines[1].travel_minutes.length === 32
  && hangzhouLines[1].travel_minutes.every((minutes) => minutes === 3),
  "杭州地铁2号线各站间时长应按3分钟估算");
check(hangzhouLines[1].directions.map((direction) => direction.label).join("、")
  === "朝阳方向、良渚方向", "杭州地铁2号线应按两端站生成方向");
check(hangzhouLines[2].stations.join("、") === [
  "星桥", "黄鹤山", "华鹤街", "丁桥", "桃花湖公园", "同协路", "华丰路", "汽轮广场", "新天地街",
  "善贤", "大关", "香积寺", "潮王路", "西湖文化广场", "武林广场", "武林门", "黄龙洞",
  "黄龙体育中心", "古荡", "古荡新村", "古墩路", "东岳", "花坞", "西溪湿地南", "洪园", "联胜路",
  "高教路", "全丰", "绿汀路", "文一西路", "龙舟北路", "火车西站", "吴山前村",
].join("、"), "杭州地铁3号线站序应与用户提供的清单一致");
check(hangzhouLines[2].travel_minutes.length === 32
  && hangzhouLines[2].travel_minutes.every((minutes) => minutes === 3),
  "杭州地铁3号线各站间时长应按3分钟估算");
check(hangzhouLines[2].directions.map((direction) => direction.label).join("、")
  === "吴山前村方向、星桥方向", "杭州地铁3号线应按两端站生成方向");
check(hangzhouLines[3].stations.join("、") === [
  "星桥", "黄鹤山", "华鹤街", "丁桥", "桃花湖公园", "同协路", "华丰路", "汽轮广场", "新天地街",
  "善贤", "大关", "香积寺", "潮王路", "西湖文化广场", "武林广场", "武林门", "黄龙洞",
  "黄龙体育中心", "古荡", "古荡新村", "古墩路", "东岳", "花坞", "西溪湿地南", "留下", "屏峰",
  "小和山", "石马",
].join("、"), "杭州地铁3号线支线站序应与用户提供的清单一致");
check(hangzhouLines[3].travel_minutes.length === 27
  && hangzhouLines[3].travel_minutes.every((minutes) => minutes === 3),
  "杭州地铁3号线支线各站间时长应按3分钟估算");
check(hangzhouLines[3].directions.map((direction) => direction.label).join("、")
  === "石马方向、星桥方向", "杭州地铁3号线支线应按两端站生成方向");
check(hangzhouLines[4].stations.join("、") === [
  "池华街", "金家渡", "好运街", "杭行路", "储运路", "平安桥", "独城生态公园", "吴家角港",
  "桃源街", "皋亭坝", "新天地街", "华中南路", "笕桥老街", "黎明", "明石路", "彭埠", "火车东站",
  "新风", "新塘", "景芳", "钱江路", "江锦路", "市民中心", "城星路", "近江", "甬江路", "南星桥",
  "复兴路", "水澄桥", "联庄", "中医药大学", "杨家墩", "浦沿",
].join("、"), "杭州地铁4号线站序应与用户提供的清单一致");
check(hangzhouLines[4].travel_minutes.length === 32
  && hangzhouLines[4].travel_minutes.every((minutes) => minutes === 3),
  "杭州地铁4号线各站间时长应按3分钟估算");
check(hangzhouLines[4].directions.map((direction) => direction.label).join("、")
  === "浦沿方向、池华街方向", "杭州地铁4号线应按两端站生成方向");
check(hangzhouLines[5].stations.join("、") === [
  "南湖东", "金星", "绿汀路", "葛巷", "创景路", "良睦路", "杭师大仓前", "永福", "五常", "蒋村",
  "浙大紫金港", "三坝", "萍水街", "和睦", "大运河", "拱宸桥东", "善贤", "西文街", "东新园", "杭氧",
  "打铁关", "宝善桥", "建国北路", "万安桥", "城站", "江城路", "候潮门", "南星桥", "长河", "聚才路",
  "江晖路", "滨康路", "博奥路", "金鸡路", "人民广场", "育才北路", "通惠中路", "火车南站", "双桥",
  "姑娘桥",
].join("、"), "杭州地铁5号线站序应与用户提供的清单一致");
check(hangzhouLines[5].travel_minutes.length === 39
  && hangzhouLines[5].travel_minutes.every((minutes) => minutes === 3),
  "杭州地铁5号线各站间时长应按3分钟估算");
check(hangzhouLines[5].directions.map((direction) => direction.label).join("、")
  === "姑娘桥方向、南湖东方向", "杭州地铁5号线应按两端站生成方向");
check(hangzhouLines[6].stations.join("、") === [
  "枸桔弄", "火车东站（东广场）", "元宝塘", "昙花庵路", "三堡", "亚运村", "丰北", "钱江世纪城",
  "博览中心", "奥体中心", "星民", "江陵路", "江汉路", "长河", "建业路", "诚业路", "伟业路",
  "中医药大学", "西浦路", "之江文化中心", "枫桦西路", "美院象山", "音乐学院", "中村", "野生动物园东",
  "银湖", "虎啸杏", "受降", "富阳客运中心", "高桥", "阳陂湖", "公望街", "桂花西路",
].join("、"), "杭州地铁6号线站序应与用户提供的清单一致");
check(hangzhouLines[6].travel_minutes.length === 32
  && hangzhouLines[6].travel_minutes.every((minutes) => minutes === 3),
  "杭州地铁6号线各站间时长应按3分钟估算");
check(hangzhouLines[6].directions.map((direction) => direction.label).join("、")
  === "桂花西路方向、枸桔弄方向", "杭州地铁6号线应按两端站生成方向");
check(hangzhouLines[7].stations.join("、") === [
  "枸桔弄", "火车东站（东广场）", "元宝塘", "昙花庵路", "三堡", "亚运村", "丰北", "钱江世纪城",
  "博览中心", "奥体中心", "星民", "江陵路", "江汉路", "长河", "建业路", "诚业路", "伟业路",
  "中医药大学", "西浦路", "之江文化中心", "枫桦西路", "美院象山", "霞鸣街", "科海路", "双浦",
].join("、"), "杭州地铁6号线支线站序应与用户提供的清单一致");
check(hangzhouLines[7].travel_minutes.length === 24
  && hangzhouLines[7].travel_minutes.every((minutes) => minutes === 3),
  "杭州地铁6号线支线各站间时长应按3分钟估算");
check(hangzhouLines[7].directions.map((direction) => direction.label).join("、")
  === "双浦方向、枸桔弄方向", "杭州地铁6号线支线应按两端站生成方向");
check(hangzhouLines[8].stations.join("、") === [
  "吴山广场", "江城路", "莫邪塘", "观音塘", "市民中心", "奥体中心", "兴议", "明星路", "建设三路",
  "新兴路", "新汉路", "新街", "合欢路", "盈中", "坎山", "新港", "萧山国际机场", "永盛路", "新镇路",
  "义蓬", "塘新线", "青六中路", "启成路", "江东二路",
].join("、"), "杭州地铁7号线站序应与用户提供的清单一致");
check(hangzhouLines[8].travel_minutes.length === 23
  && hangzhouLines[8].travel_minutes.every((minutes) => minutes === 3),
  "杭州地铁7号线各站间时长应按3分钟估算");
check(hangzhouLines[8].directions.map((direction) => direction.label).join("、")
  === "江东二路方向、吴山广场方向", "杭州地铁7号线应按两端站生成方向");
check(hangzhouLines[9].stations.join("、") === [
  "文海南路", "工商大学云滨", "桥头堡", "河庄路", "青西三路", "青六中路", "仓北村", "冯娄村", "新湾路",
].join("、"), "杭州地铁8号线站序应与用户提供的清单一致");
check(hangzhouLines[9].travel_minutes.length === 8
  && hangzhouLines[9].travel_minutes.every((minutes) => minutes === 3),
  "杭州地铁8号线各站间时长应按3分钟估算");
check(hangzhouLines[9].directions.map((direction) => direction.label).join("、")
  === "新湾路方向、文海南路方向", "杭州地铁8号线应按两端站生成方向");
check(hangzhouLines[10].stations.join("、") === [
  "观音塘", "新业路", "钱江路", "江河汇", "三堡", "御道", "五堡", "六堡", "红普南路", "九睦路",
  "客运中心", "乔司南", "乔司", "翁梅", "临平南高铁站", "南苑", "临平", "邱山大街", "荷禹路",
  "五洲路", "龙安",
].join("、"), "杭州地铁9号线站序应与用户提供的清单一致");
check(hangzhouLines[10].travel_minutes.length === 20
  && hangzhouLines[10].travel_minutes.every((minutes) => minutes === 3),
  "杭州地铁9号线各站间时长应按3分钟估算");
check(hangzhouLines[10].directions.map((direction) => direction.label).join("、")
  === "龙安方向、观音塘方向", "杭州地铁9号线应按两端站生成方向");
check(hangzhouLines[11].stations.join("、") === [
  "逸盛路", "金德路", "杭行路", "祥园路", "渡驾桥", "花园岗", "和睦", "北大桥", "翠柏路", "学院路",
  "文三路", "黄龙体育中心",
].join("、"), "杭州地铁10号线站序应与用户提供的清单一致");
check(hangzhouLines[11].travel_minutes.length === 11
  && hangzhouLines[11].travel_minutes.every((minutes) => minutes === 3),
  "杭州地铁10号线各站间时长应按3分钟估算");
check(hangzhouLines[11].directions.map((direction) => direction.label).join("、")
  === "黄龙体育中心方向、逸盛路方向", "杭州地铁10号线应按两端站生成方向");
check(hangzhouLines[13].stations.join("、") === [
  "火车西站", "创景路", "海创园", "荆长路", "西溪湿地北", "五联", "文三路", "沈塘桥", "西湖文化广场",
  "驿城路", "火车东站（东广场）", "御道", "平澜路", "耕文路", "知行路", "萧山国际机场", "永盛路",
].join("、"), "杭州地铁19号线站序应与用户提供的清单一致");
check(hangzhouLines[13].travel_minutes.length === 16
  && hangzhouLines[13].travel_minutes.every((minutes) => minutes === 3),
  "杭州地铁19号线各站间时长应按3分钟估算");
check(hangzhouLines[13].directions.map((direction) => direction.label).join("、")
  === "永盛路方向、火车西站方向", "杭州地铁19号线应按两端站生成方向");
check(hangzhouLines[14].stations.join("、") === [
  "临平南高铁站", "许村", "海宁高铁西站", "长安（东方学院）", "长安东", "周王庙",
  "盐官", "桐九公路", "斜桥", "皮革城", "海昌路", "浙大国际校区",
].join("、"), "杭海城际铁路站序应与用户提供的清单一致");
check(hangzhouLines[14].travel_minutes.length === 11
  && hangzhouLines[14].travel_minutes.every((minutes) => minutes === 3),
  "杭海城际铁路各站间时长应按3分钟估算");
check(hangzhouLines[14].headway_rush === 5 && hangzhouLines[14].headway_normal === 10,
  "杭海城际铁路应设置高峰5分钟、平峰10分钟班距");
check(hangzhouLines[14].directions.map((direction) => direction.label).join("、")
  === "浙大国际校区方向、临平南高铁站方向",
  "杭海城际铁路应按两端站生成方向");
check(hangzhouLines.filter((line) => line.system === "地铁系统").length === 14
  && hangzhouLines[14].type === "suburban"
  && hangzhouLines[14].system === "杭海城际系统"
  && hangzhouLines[14].name === "杭海城际铁路"
  && hangzhouLines[14].short_name === "杭海城际"
  && hangzhouLines[14].operator === "浙江杭海城际铁路有限公司",
  "杭海城际铁路应登记全称、简称、独立系统及指定运营商");
check(jiaxingDoc.lines[1].stations.join("、") === hangzhouLines[14].stations.join("、")
  && jiaxingDoc.lines[1].travel_minutes.join("、") === hangzhouLines[14].travel_minutes.join("、")
  && jiaxingDoc.lines[1].headway_rush === hangzhouLines[14].headway_rush
  && jiaxingDoc.lines[1].headway_normal === hangzhouLines[14].headway_normal,
  "嘉兴杭海城际应复用杭州的站序、区间时长与班距");
check(hangzhouLines[15].name === "杭州水上巴士1号线"
  && hangzhouLines[15].type === "ferry"
  && hangzhouLines[15].color === "#54EBFF"
  && hangzhouLines[15].system === "水上巴士系统",
  "杭州水上巴士1号线应使用轮渡类型、指定配色和系统");
check(hangzhouLines[15].stations.join("、")
  === "运河天地、拱宸桥、信义坊、武林门、艮山门、濮家",
  "杭州水上巴士1号线站序应与用户提供的清单一致");
check(hangzhouLines[15].travel_minutes.length === 5
  && hangzhouLines[15].travel_minutes.every((minutes) => minutes === 3),
  "杭州水上巴士1号线各站间时长应按3分钟估算");
check(hangzhouLines[15].first_train === "07:00" && hangzhouLines[15].last_train === "16:00"
  && hangzhouLines[15].headway_rush === 0 && hangzhouLines[15].headway_normal === 0,
  "杭州水上巴士1号线应记录运营时间，未提供班距时标记为不定班");
check(hangzhouLines[16].name === "杭州水上巴士2号线"
  && hangzhouLines[16].type === "ferry"
  && hangzhouLines[16].color === "#54EBFF"
  && hangzhouLines[16].system === "水上巴士系统",
  "杭州水上巴士2号线应使用轮渡类型、指定配色和系统");
check(hangzhouLines[16].stations.join("、")
  === "信义坊、北新关、和睦、古翠、古墩、紫荆花路、浙大（紫金港校区）、杨家桥、蒋村",
  "杭州水上巴士2号线站序应与用户提供的清单一致");
check(hangzhouLines[16].travel_minutes.length === 8
  && hangzhouLines[16].travel_minutes.every((minutes) => minutes === 3),
  "杭州水上巴士2号线各站间时长应按3分钟估算");
check(hangzhouLines[16].first_train === "07:30" && hangzhouLines[16].last_train === "16:10"
  && hangzhouLines[16].headway_rush === 0 && hangzhouLines[16].headway_normal === 0,
  "杭州水上巴士2号线应记录运营时间，未提供班距时标记为不定班");
check(hangzhouLines[17].name === "杭州水上巴士3号线"
  && hangzhouLines[17].type === "ferry"
  && hangzhouLines[17].color === "#54EBFF"
  && hangzhouLines[17].system === "水上巴士系统",
  "杭州水上巴士3号线应使用轮渡类型、指定配色和系统");
check(hangzhouLines[17].stations.join("、")
  === "半山、北景园、杭玻、欢喜永宁桥、皋亭坝、西文、城北体育公园、大关、工大、朝晖、打铁关",
  "杭州水上巴士3号线站序应与用户提供的清单一致");
check(hangzhouLines[17].travel_minutes.length === 10
  && hangzhouLines[17].travel_minutes.every((minutes) => minutes === 3),
  "杭州水上巴士3号线各站间时长应按3分钟估算");
check(hangzhouLines[17].first_train === "08:10" && hangzhouLines[17].last_train === "17:30"
  && hangzhouLines[17].headway_rush === 0 && hangzhouLines[17].headway_normal === 0,
  "杭州水上巴士3号线应记录运营时间，未提供班距时标记为不定班");
check(hangzhouLines[18].name === "杭州水上巴士7号线"
  && hangzhouLines[18].type === "ferry"
  && hangzhouLines[18].color === "#54EBFF"
  && hangzhouLines[18].system === "水上巴士系统",
  "杭州水上巴士7号线应使用轮渡类型、指定配色和系统");
check(hangzhouLines[18].stations.join("、")
  === "坝子桥、宝善桥、广安新桥、潮鸣寺巷、菜市桥、葵巷、浙二医院、城站火车站、梅花碑",
  "杭州水上巴士7号线站序应与用户提供的清单一致");
check(hangzhouLines[18].travel_minutes.length === 8
  && hangzhouLines[18].travel_minutes.every((minutes) => minutes === 3),
  "杭州水上巴士7号线各站间时长应按3分钟估算");
check(hangzhouLines[18].first_train === "07:40" && hangzhouLines[18].last_train === "17:00"
  && hangzhouLines[18].headway_rush === 0 && hangzhouLines[18].headway_normal === 0,
  "杭州水上巴士7号线应记录运营时间，未提供班距时标记为不定班");
check(hangzhouLines.find((line) => line.id === "hz_m1").operator === "杭州杭港地铁有限公司"
  && hangzhouLines.find((line) => line.id === "hz_m5").operator === "杭州杭港地铁有限公司"
  && hangzhouLines.filter((line) => line.system === "地铁系统"
    && line.operator === "杭州市地铁集团有限责任公司").length === 12,
  "杭州地铁线路运营商应按用户提供的范围登记");
const hangzhouTransfers = [
  ["城站", "杭州", "hz_m1"],
  ["火车东站", "杭州东", "hz_m1"],
  ["火车东站", "杭州东", "hz_m4"],
  ["火车西站", "杭州西", "hz_m3"],
  ["火车南站", "杭州南", "hz_m5"],
  ["火车东站（东广场）", "杭州东", "hz_m6"],
  ["火车东站（东广场）", "杭州东", "hz_m19"],
  ["临平南高铁站", "临平南", "hz_m9"],
  ["海宁高铁西站", "海宁西", "hz_hanghaichengji"],
];
for (const [station, railStation, lineId] of hangzhouTransfers) {
  const transferHints = JSON.parse(
    TPCore.api.api_transfer_hints(station, lineId),
  ).stationSystems;
  check(transferHints.some((item) => item.system === "国家铁路系统"
    && item.station === railStation), `${station} 应提示转乘国铁${railStation}`);
}
const linpingSouthHints = JSON.parse(
  TPCore.api.api_transfer_hints("临平南高铁站", "hz_m9"),
).hints;
check(linpingSouthHints.some((item) => item.id === "hz_hanghaichengji"
  && item.transfer && item.transferStation === "临平南高铁站"),
  "临平南高铁站应提示转乘杭海城际");
const waterbusTransferHints = JSON.parse(
  TPCore.api.api_transfer_hints("武林门", "hz_waterbus_1"),
).hints;
check(waterbusTransferHints.some((item) => item.id === "hz_m1"
  && item.transfer && item.transferStation === "武林广场"),
  "杭州水上巴士1号线应可在武林门转乘地铁武林广场站");
const waterbus2TransferHints = JSON.parse(
  TPCore.api.api_transfer_hints("杨家桥", "hz_waterbus_2"),
).hints;
check(waterbus2TransferHints.some((item) => item.id === "hz_m5"
  && item.transfer && item.transferStation === "蒋村"),
  "杭州水上巴士2号线应可在杨家桥转乘地铁蒋村站");
const waterbus7BaoshanqiaoHints = JSON.parse(
  TPCore.api.api_transfer_hints("宝善桥", "hz_waterbus_7"),
).hints;
check(waterbus7BaoshanqiaoHints.some((item) => item.id === "hz_m5"
  && item.transfer && item.transferStation === "宝善桥"),
  "杭州水上巴士7号线应可在宝善桥转乘地铁");
const waterbus7ChaomingHints = JSON.parse(
  TPCore.api.api_transfer_hints("潮鸣寺巷", "hz_waterbus_7"),
).hints;
check(waterbus7ChaomingHints.some((item) => item.id === "hz_m2"
  && item.transfer && item.transferStation === "建国北路"),
  "杭州水上巴士7号线应可在潮鸣寺巷转乘地铁建国北路站");
const waterbus7KuixiangHints = JSON.parse(
  TPCore.api.api_transfer_hints("葵巷", "hz_waterbus_7"),
).hints;
check(waterbus7KuixiangHints.some((item) => item.id === "hz_m5"
  && item.transfer && item.transferStation === "万安桥"),
  "杭州水上巴士7号线应可在葵巷转乘地铁万安桥站");
const waterbus7ChengzhanHints = JSON.parse(
  TPCore.api.api_transfer_hints("城站火车站", "hz_waterbus_7"),
);
check(waterbus7ChengzhanHints.hints.some((item) => item.id === "hz_m1"
  && item.transfer && item.transferStation === "城站")
  && waterbus7ChengzhanHints.stationSystems.some((item) => item.system === "国家铁路系统"
    && item.station === "杭州"),
  "杭州水上巴士7号线城站火车站应提示转乘地铁及国铁杭州站");
const fengqiHints = JSON.parse(TPCore.api.api_transfer_hints("凤起路", "hz_m2")).hints;
check(fengqiHints.some((item) => item.id === "hz_m1" && !item.transfer),
  "杭州地铁1、2号线应可在凤起路同站换乘");
const westLakeHints = JSON.parse(
  TPCore.api.api_transfer_hints("西湖文化广场", "hz_m3"),
).hints;
check(westLakeHints.some((item) => item.id === "hz_m1" && !item.transfer),
  "杭州地铁1、3号线应可在西湖文化广场同站换乘");
const branchInterchangeHints = JSON.parse(
  TPCore.api.api_transfer_hints("西湖文化广场", "hz_m3_branch"),
).hints;
check(branchInterchangeHints.some((item) => item.id === "hz_m3" && !item.transfer),
  "杭州地铁3号线主线和支线应可在西湖文化广场同站换乘");
const wulinmenHints = JSON.parse(TPCore.api.api_transfer_hints("武林门", "hz_m3")).hints;
check(wulinmenHints.some((item) => item.id === "hz_m2" && !item.transfer),
  "杭州地铁2、3号线应可在武林门同站换乘");
const jinjiaDuHints = JSON.parse(TPCore.api.api_transfer_hints("金家渡", "hz_m4")).hints;
check(jinjiaDuHints.some((item) => item.id === "hz_m2" && !item.transfer),
  "杭州地铁2、4号线应可在金家渡同站换乘");
const chengzhanHints = JSON.parse(TPCore.api.api_transfer_hints("城站", "hz_m5")).hints;
check(chengzhanHints.some((item) => item.id === "hz_m1" && !item.transfer),
  "杭州地铁1、5号线应可在城站同站换乘");
const eastStationHints = JSON.parse(
  TPCore.api.api_transfer_hints("火车东站（东广场）", "hz_m6"),
).hints;
check(eastStationHints.some((item) => item.id === "hz_m1" && !item.transfer)
  && eastStationHints.some((item) => item.id === "hz_m4" && !item.transfer),
  "杭州地铁6号线火车东站（东广场）应通过异名关系换乘1、4号线");
const branchInterchange6Hints = JSON.parse(
  TPCore.api.api_transfer_hints("奥体中心", "hz_m6_branch"),
).hints;
check(branchInterchange6Hints.some((item) => item.id === "hz_m6" && !item.transfer),
  "杭州地铁6号线主线和支线应可在奥体中心同站换乘");
const cityCenter7Hints = JSON.parse(
  TPCore.api.api_transfer_hints("市民中心", "hz_m7"),
).hints;
check(cityCenter7Hints.some((item) => item.id === "hz_m4" && !item.transfer),
  "杭州地铁4、7号线应可在市民中心同站换乘");
const qingliuHints = JSON.parse(TPCore.api.api_transfer_hints("青六中路", "hz_m8")).hints;
check(qingliuHints.some((item) => item.id === "hz_m7" && !item.transfer),
  "杭州地铁7、8号线应可在青六中路同站换乘");
const heMuHints = JSON.parse(TPCore.api.api_transfer_hints("和睦", "hz_m10")).hints;
check(heMuHints.some((item) => item.id === "hz_m5" && !item.transfer),
  "杭州地铁5、10号线应可在和睦同站换乘");
const east19Hints = JSON.parse(
  TPCore.api.api_transfer_hints("火车东站（东广场）", "hz_m19"),
).hints;
check(east19Hints.some((item) => item.id === "hz_m1" && !item.transfer)
  && east19Hints.some((item) => item.id === "hz_m4" && !item.transfer),
  "杭州地铁19号线火车东站（东广场）应通过异名关系换乘1、4号线");

// ---- 用户临时多选城市：保留各城市线路并避免线路 ID 冲突 ----
const multiCity = JSON.parse(TPCore.api.api_load_cities(JSON.stringify(["上海", "北京"])));
check(multiCity.ok && multiCity.city.combined, "多选城市应加载为跨城组合库");
check(multiCity.city.parts.join("、") === "上海、北京", "跨城组合应记录所选城市");
const multiLineIds = multiCity.lines.map((line) => line.id);
check(multiLineIds.length === new Set(multiLineIds).size, "跨城组合的线路 ID 应唯一");
check(multiCity.lines.some((line) => line.cityName === "上海")
  && multiCity.lines.some((line) => line.cityName === "北京"), "组合线路应保留所属城市");
check(JSON.parse(TPCore.api.api_line(multiLineIds[0])).ok, "跨城组合中的线路应可正常读取详情");
const sharedCity = JSON.parse(TPCore.api.api_load_cities(JSON.stringify(["上海", "苏州"])));
const sharedStations = JSON.parse(TPCore.api.api_stations()).stations;
check(sharedCity.ok && sharedStations.includes("花桥"), "选择同城组合的组成城市时应保留声明共用站「花桥」");

// ---- 双色方向：磁浮纵向分带、国铁城际横向一段一色 ----
TPCore.data.setManifest(manifest);
for (const [file, lineId, expected] of [
  ["上海", "sh_maglev", ""],
  ["上海", "sh_rail_jinshan", "h"],
  ["杭州", "hs_intercity", "h"],
  ["贵阳", "gy_ring_rail", "h"],
]) {
  const doc = JSON.parse(readFileSync(join(dataDir, `${file}.json`), "utf8"));
  const line = doc.lines.find((item) => item.id === lineId);
  check(line && String(line.color2_dir || "") === expected,
    `${file}${lineId} 的双色方向应为「${expected || "纵向分带"}」`);
}
const color2DirDoc = JSON.parse(readFileSync(join(dataDir, "上海.json"), "utf8"));
const color2DirDraft = JSON.parse(JSON.stringify(color2DirDoc));
color2DirDraft.lines[0].color2_dir = "x";
const color2DirCheck = JSON.parse(TPCore.api.api_validate_city(JSON.stringify(color2DirDraft)));
check(color2DirCheck.valid
  && color2DirCheck.warnings.some((w) => w.includes("color2_dir")),
  "非法的双色方向应给出提醒而不阻断校验");
const railLineDict = TPCore.Line.fromDict(
  color2DirDoc.lines.find((item) => item.id === "sh_rail_jinshan"),
).toDict();
check(railLineDict.color2_dir === "h", "线路序列化应保留双色方向");

// ---- 三端及以上转乘组：系统互异则合并，同系统扇出则保持分组 ----
const endpointOf = (station, system) => new TPCore.TransferEndpoint({ station, system });
const chainGroups = [
  [endpointOf("甲", "地铁系统"), endpointOf("甲", "国家铁路系统")],
  [endpointOf("甲", "国家铁路系统"), endpointOf("甲", "城际系统")],
];
check(JSON.stringify(TPCore.transferMergeClusters(chainGroups)) === "[[0,1]]",
  "A-B、B-C 且三端系统互异时应判定为可合并");
const chainMerged = TPCore.mergeTransferGroups(chainGroups);
check(chainMerged.length === 1 && chainMerged[0].length === 3
  && chainMerged[0].map((endpoint) => endpoint.system).join("、") === "地铁系统、国家铁路系统、城际系统",
  "合并后的转乘组应在一对方括号内包含三个系统端点");
const fanGroups = [
  [endpointOf("甲", "地铁系统"), endpointOf("乙", "国家铁路系统")],
  [endpointOf("甲", "地铁系统"), endpointOf("丙", "国家铁路系统")],
];
check(TPCore.transferMergeClusters(fanGroups).length === 0,
  "A-B、A-C 且 B、C 属同一系统时不应合并");
const fanCrossGroups = [
  [endpointOf("甲", "地铁系统"), endpointOf("乙", "国家铁路系统")],
  [endpointOf("甲", "地铁系统"), endpointOf("丙", "城际系统")],
];
check(JSON.stringify(TPCore.transferMergeClusters(fanCrossGroups)) === "[[0,1]]",
  "A-B、A-C 且 B、C 分属不同系统时应合并为一组");
const mergeWarnDoc = JSON.parse(readFileSync(join(dataDir, "上海.json"), "utf8"));
mergeWarnDoc.transfers = [
  [{ system: "地铁系统", station: "上海南站" }, { system: "国家铁路系统", station: "上海南" }],
  [{ system: "国家铁路系统", station: "上海南" }, { system: "金山铁路系统", station: "上海南" }],
];
const mergeWarn = JSON.parse(TPCore.api.api_validate_city(JSON.stringify(mergeWarnDoc)));
check(mergeWarn.valid
  && mergeWarn.warnings.some((w) => w.includes("transfers 第 1、2 组可合并为一组")),
  "校验应提示可合并的转乘组");

// ---- 数据文件中的转乘组应已按规则合并 ----
const multiTerminalExpectations = [
  ["上海", "上海南", ["地铁系统", "金山铁路系统", "国家铁路系统"]],
  ["杭州", "杭州南", ["地铁系统", "国家铁路系统", "城际系统"]],
  ["绍兴", "绍兴", ["地铁系统", "国家铁路系统", "城际系统"]],
  ["香港", "九龍", ["地铁系统", "国家铁路系统", "机场快线系统"]],
];
for (const [file, station, systems] of multiTerminalExpectations) {
  const doc = JSON.parse(readFileSync(join(dataDir, `${file}.json`), "utf8"));
  const group = doc.transfers.find((item) => item.some((endpoint) => endpoint.station === station
    && systems.includes(endpoint.system)));
  check(group && systems.every((system) => group.some((endpoint) => endpoint.system === system)),
    `${file}${station} 的三端转乘站对应写在同一组内`);
  const clusters = TPCore.transferMergeClusters(doc.transfers.map((item) => item.map(
    (endpoint) => new TPCore.TransferEndpoint({ station: endpoint.station, system: endpoint.system }),
  )));
  check(clusters.length === 0, `${file}的转乘站对不应再有可合并的组`);
}

// ---- 清单缺失时回退到数据目录 ----
TPCore.data.setManifest(null);
const fallback = JSON.parse(TPCore.api.api_init());
check(fallback.cityCatalog.length === 0, "无清单时不应给出城市目录");
check(fallback.cities.length === 42, `无清单时应按数据目录列出全部城市，实际 ${fallback.cities.length}`);
check(fallback.cityFiles.佛山 === "广州-佛山", "回退时共用文件映射仍应正确");

// ---- 网页端真实用法：按需注册城市数据后加载 ----
const changzhouDoc = JSON.parse(readFileSync(join(dataDir, "常州.json"), "utf8"));
TPCore.data.setCityDoc("常州", changzhouDoc);
const city = JSON.parse(TPCore.api.api_load_city("常州"));
check(city.city.lineCount === 16, "常州应有 16 条线路");
check(JSON.parse(TPCore.api.api_line("cz_bus_b2")).line.directionSplit === true, "B2 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b10")).line.directionSplit === true, "B10 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b11")).line.directionSplit === true, "B11 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b12")).line.directionSplit === true, "B12 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b13")).line.directionSplit === true, "B13 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b15")).line.directionSplit === true, "B15 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b18")).line.directionSplit === true, "B18 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b22")).line.directionSplit === true, "B22 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b23")).line.directionSplit === true, "B23 路应识别为上下行分离");
const h1Summary = JSON.parse(TPCore.api.api_line("cz_bus_h1")).line;
const h2Summary = JSON.parse(TPCore.api.api_line("cz_bus_h2")).line;
const h3Summary = JSON.parse(TPCore.api.api_line("cz_bus_h3")).line;
const h4Summary = JSON.parse(TPCore.api.api_line("cz_bus_h4")).line;
check(h1Summary.ring && h2Summary.ring, "H1、H2 应分别按环线加载");
check(h1Summary.directions.join("、") === "单向环行"
  && h2Summary.directions.join("、") === "单向环行", "H1、H2 应各自采用单向环行方向");
check(h3Summary.ring && h4Summary.ring, "H3、H4 应分别按环线加载");
check(h3Summary.directions.join("、") === "单向环行"
  && h4Summary.directions.join("、") === "单向环行", "H3、H4 应各自采用单向环行方向");
check(h1Summary.firstTrain === "05:30" && h1Summary.lastTrain === "21:20"
  && h2Summary.firstTrain === "05:30" && h2Summary.lastTrain === "21:20", "H1、H2 首末班时间应正确");
check(h3Summary.firstTrain === "06:00" && h3Summary.lastTrain === "19:50"
  && h4Summary.firstTrain === "06:00" && h4Summary.lastTrain === "19:50", "H3、H4 首末班时间应正确");
check(h1Summary.stations[1] === "龙锦路永宁路"
  && !h1Summary.stations.includes("永宁路龙锦路")
  && !h1Summary.stations.includes("龙锦路北塘河路"), "H1 应仅收录 H1 方向停靠站");
check(h2Summary.stations[1] === "永宁雅苑"
  && h2Summary.stations.includes("永宁路龙锦路")
  && h2Summary.stations.includes("龙锦路北塘河路")
  && !h2Summary.stations.includes("龙锦路永宁路"), "H2 应按反向站序收录 H2 方向停靠站");
check(h3Summary.stations[1] === "环府路延政大道"
  && h3Summary.stations.includes("科教城小学北")
  && h3Summary.stations.includes("丽华路滆湖路（武进医院南院）")
  && !h3Summary.stations.includes("滆湖路丽华路（武进医院南院）"), "H3 应仅收录 H3 方向站点");
check(h4Summary.stations[1] === "武进建设局东门"
  && h4Summary.stations.includes("滆湖路丽华路（武进医院南院）")
  && h4Summary.stations.includes("花园街府东路")
  && !h4Summary.stations.includes("科教城小学北"), "H4 应按反向站序收录 H4 方向站点");
check(h1Summary.stations.at(-1) === "永宁路公交枢纽"
  && h2Summary.stations.at(-1) === "永宁路公交枢纽", "H1、H2 均应在永宁路公交枢纽闭环");
check(h1Summary.travelMinutes.every((minutes) => minutes === 3)
  && h2Summary.travelMinutes.every((minutes) => minutes === 3), "H1、H2 各区间应按 3 分钟估算");
check(h3Summary.stations.at(-1) === "淹城公交枢纽"
  && h4Summary.stations.at(-1) === "淹城公交枢纽", "H3、H4 均应在淹城公交枢纽闭环");
check(h3Summary.travelMinutes.every((minutes) => minutes === 3)
  && h4Summary.travelMinutes.every((minutes) => minutes === 3), "H3、H4 各区间应按 3 分钟估算");
const changzhou = TPCore.City.fromDict(changzhouDoc);
const h1Line = changzhou.line("cz_bus_h1");
const h2Line = changzhou.line("cz_bus_h2");
const h3Line = changzhou.line("cz_bus_h3");
const h4Line = changzhou.line("cz_bus_h4");
const [h1WrapStops, h1WrapMinutes] = TPCore.engine.computeStep(
  h1Line, h1Line.directions[0], "永宁雅苑", "绿洲家园", "",
);
check(h1WrapStops.join("、") === "永宁雅苑、永宁路公交枢纽、龙锦路永宁路、绿洲家园"
  && h1WrapMinutes === 9, "H1 环线应能从末段跨首尾到达前段");
const [h2StartStops, h2StartMinutes] = TPCore.engine.computeStep(
  h2Line, h2Line.directions[0], "永宁路公交枢纽", "永宁雅苑", "",
);
check(h2StartStops.join("、") === "永宁路公交枢纽、永宁雅苑" && h2StartMinutes === 3,
  "H2 线路应按反向环行站序运行");
const [h3WrapStops, h3WrapMinutes] = TPCore.engine.computeStep(
  h3Line, h3Line.directions[0], "武进建设局东门", "环府路延政大道", "",
);
check(h3WrapStops.join("、") === "武进建设局东门、淹城公交枢纽、环府路延政大道"
  && h3WrapMinutes === 6, "H3 环线应能从末段跨首尾到达前段");
const [h4StartStops, h4StartMinutes] = TPCore.engine.computeStep(
  h4Line, h4Line.directions[0], "淹城公交枢纽", "武进建设局东门", "",
);
check(h4StartStops.join("、") === "淹城公交枢纽、武进建设局东门" && h4StartMinutes === 3,
  "H4 线路应按反向环行站序运行");
const hasTransfer = (busStation, metroStation) => changzhouDoc.transfers.some((group) =>
  group.some((endpoint) => endpoint.station === busStation && endpoint.system === "常州快速公交系统")
  && group.some((endpoint) => endpoint.station === metroStation && endpoint.system === "常州地铁系统"));
check(hasTransfer("中吴大道和平路", "茶山"), "H1 的中吴大道和平路应换乘地铁茶山站");
check(hasTransfer("长江路勤业路", "勤业"), "H1 的长江路勤业路应换乘地铁勤业站");
check(hasTransfer("奥体中心北", "奥体中心"), "H1 的奥体中心北应换乘地铁奥体中心站");
check(hasTransfer("五角场新村", "五角场"), "H1 的五角场新村应换乘地铁五角场站");
check(hasTransfer("三角场", "三角场"), "H1 的三角场应换乘地铁三角场站");
check(hasTransfer("红梅新村", "三角场"), "H2 的红梅新村应换乘地铁三角场站");
check(hasTransfer("工程学院", "科教城北"), "H3 的工程学院应换乘地铁科教城北站");
check(hasTransfer("花园街广电路", "新天地公园"), "H3 的花园街广电路应换乘地铁新天地公园站");
check(hasTransfer("花园街府东路", "延政大道"), "H4 的花园街府东路应换乘地铁延政大道站");
const changzhouValidation = JSON.parse(TPCore.api.api_validate_city(JSON.stringify(changzhouDoc)));
check(changzhouValidation.valid,
  `增加 H1—H4 后常州数据应通过校验：${changzhouValidation.errors.join("；")}`);

const xuzhouDoc = JSON.parse(readFileSync(join(dataDir, "徐州.json"), "utf8"));
TPCore.data.setCityDoc("徐州", xuzhouDoc);
const xuzhou = JSON.parse(TPCore.api.api_load_city("徐州"));
check(xuzhou.city.lineCount === 4 && xuzhou.lines[0].stationCount === 18
  && xuzhou.lines[1].stationCount === 20 && xuzhou.lines[2].stationCount === 22
  && xuzhou.lines[3].stationCount === 16,
  "徐州应加载18站的1号线、20站的2号线、22站的3号线和16站的6号线");
check(xuzhou.lines[0].color === "#9E3840"
  && xuzhou.lines[0].headwayText === "高峰4分钟一班 / 平峰9分钟一班", "徐州1号线颜色与班距应正确");
check(xuzhou.lines[0].firstTrain === "06:00" && xuzhou.lines[0].lastTrain === "23:00",
  "徐州地铁运营时间应为06:00至23:00");
check(xuzhou.lines[1].color === "#F58220"
  && xuzhou.lines[1].headwayText === "高峰4分钟一班 / 平峰9分钟一班", "徐州2号线颜色与班距应正确");
check(xuzhou.lines[1].firstTrain === "06:00" && xuzhou.lines[1].lastTrain === "23:00",
  "徐州2号线运营时间应为06:00至23:00");
check(xuzhou.lines[2].color === "#0095D9"
  && xuzhou.lines[2].headwayText === "高峰4分钟一班 / 平峰9分钟一班", "徐州3号线颜色与班距应正确");
check(xuzhou.lines[2].firstTrain === "06:00" && xuzhou.lines[2].lastTrain === "23:00",
  "徐州3号线运营时间应为06:00至23:00");
check(xuzhou.lines[3].color === "#5D3B7A"
  && xuzhou.lines[3].headwayText === "高峰4分钟一班 / 平峰9分钟一班", "徐州6号线颜色与班距应正确");
check(xuzhou.lines[3].firstTrain === "06:00" && xuzhou.lines[3].lastTrain === "23:00",
  "徐州6号线运营时间应为06:00至23:00");

const wuxiDoc = JSON.parse(readFileSync(join(dataDir, "无锡.json"), "utf8"));
TPCore.data.setCityDoc("无锡", wuxiDoc);
const wuxi = JSON.parse(TPCore.api.api_load_city("无锡"));
check(wuxi.city.lineCount === 4 && wuxi.lines[0].stationCount === 36
  && wuxi.lines[1].stationCount === 21 && wuxi.lines[2].stationCount === 21
  && wuxi.lines[3].stationCount === 24,
  "无锡应加载36站的1/S1号线、21站的2/3号线和24站的4号线");
const wuxiLine = TPCore.City.fromDict(wuxiDoc).line("wx_m1");
check(wuxiLine.color === "#DA0A17"
  && wuxiLine.headway_rush === 4 && wuxiLine.headway_normal === 8
  && wuxiLine.first_train === "06:00" && wuxiLine.last_train === "22:30",
  "无锡地铁1/S1号线颜色、班距与运营时间应正确");
check(wuxiLine.travel_minutes.slice(0, 26).every((minutes) => minutes === 3)
  && wuxiLine.travel_minutes.slice(26).length === 9
  && wuxiLine.travel_minutes.slice(26).every((minutes) => minutes === 6),
  "无锡地铁堰桥前区间应为3分钟，堰桥及之后区间应为6分钟");
const wuxiLine2 = TPCore.City.fromDict(wuxiDoc).line("wx_m2");
check(wuxiLine2.color === "#01A63C"
  && wuxiLine2.headway_rush === 4 && wuxiLine2.headway_normal === 8
  && wuxiLine2.first_train === "06:00" && wuxiLine2.last_train === "22:30",
  "无锡地铁2号线颜色、班距与运营时间应正确");
check(wuxiLine2.stations.length === 21
  && wuxiLine2.travel_minutes.length === 20
  && wuxiLine2.travel_minutes.every((minutes) => minutes === 3),
  "无锡地铁2号线站序和区间时长应正确");
const wuxiLine3 = TPCore.City.fromDict(wuxiDoc).line("wx_m3");
check(wuxiLine3.color === "#11B2CB"
  && wuxiLine3.headway_rush === 4 && wuxiLine3.headway_normal === 8
  && wuxiLine3.first_train === "06:00" && wuxiLine3.last_train === "22:30",
  "无锡地铁3号线颜色、班距与运营时间应正确");
check(wuxiLine3.stations.length === 21
  && wuxiLine3.travel_minutes.length === 20
  && wuxiLine3.travel_minutes.every((minutes) => minutes === 3),
  "无锡地铁3号线站序和区间时长应正确");
const wuxiLine4 = TPCore.City.fromDict(wuxiDoc).line("wx_m4");
check(wuxiLine4.color === "#B14CC1"
  && wuxiLine4.headway_rush === 4 && wuxiLine4.headway_normal === 8
  && wuxiLine4.first_train === "06:00" && wuxiLine4.last_train === "22:30",
  "无锡地铁4号线颜色、班距与运营时间应正确");
check(wuxiLine4.stations.length === 24
  && wuxiLine4.stations.slice(18).join("、") === "瑞景道、华庄、交响音乐厅、新安、无锡新区、锡士路"
  && wuxiLine4.directions[0].label === "锡士路方向"
  && wuxiLine4.travel_minutes.length === 23
  && wuxiLine4.travel_minutes.every((minutes) => minutes === 3),
  "无锡地铁4号线站序、延伸段与区间时长应正确");
check([wuxiLine2, wuxiLine3, wuxiLine4].every(
  (line) => line.headway_rush === 4 && line.headway_normal === 8,
), "无锡地铁各线路班距应统一为高峰4分钟、平峰8分钟");

const chengduDoc = JSON.parse(readFileSync(join(dataDir, "成都.json"), "utf8"));
TPCore.data.setCityDoc("成都", chengduDoc);
const chengdu = JSON.parse(TPCore.api.api_load_city("成都"));
check(chengdu.city.lineCount === 43 && chengdu.city.stationCount === 762,
  "成都应加载18条地铁（含S3号线）、2条有轨电车与23条快速公交共762个去重站点");
const chengduRing = TPCore.City.fromDict(chengduDoc).line("cd_m7");
check(chengduRing.ring && chengduRing.stations.length === 32
  && chengduRing.stations[0] === "火车北站" && chengduRing.stations[31] === "火车北站",
  "成都地铁7号线应为环线，站表首尾均为火车北站");
check(chengduRing.directions.map((item) => item.label).join("/") === "逆时针/顺时针"
  && chengduRing.directions[1].reverse === true,
  "成都地铁7号线应按列表顺序记为逆时针，反向为顺时针");
const chengduBranch = TPCore.City.fromDict(chengduDoc).line("cd_m1b");
check(chengduBranch.stations.length === 24
  && chengduBranch.stations.slice(-2).join("/") === "广都/五根松"
  && chengduBranch.directions[0].terminal === "五根松",
  "1号线支线应在四河之后分岔至广都、五根松");
const chengduTram = TPCore.City.fromDict(chengduDoc).line("cd_tram_2");
check(chengduTram.type === "tram" && chengduTram.system === "有轨电车系统"
  && chengduTram.color === "#80BB35" && chengduTram.stations.length === 22,
  "蓉2号线应为有轨电车系统、#80BB35、22站");
const chengduWest = chengduDoc.transfers.find((group) => group.some(
  (endpoint) => endpoint.system === "有轨电车系统" && endpoint.station === "成都西站"));
check(chengduWest?.length === 3 && new Set(chengduWest.map((endpoint) => endpoint.system)).size === 3,
  "成都西站应把地铁、有轨电车与国家铁路合并为同一转乘组");
const chengduS3 = TPCore.City.fromDict(chengduDoc).line("cd_s3");
check(chengduS3.stations.length === 6 && chengduS3.stations[0] === "福田"
  && chengduS3.stations[5] === "资阳北站",
  "S3号线应为福田至资阳北站的6站线路");
const chengduK1 = TPCore.City.fromDict(chengduDoc).line("cd_brt_k1");
check(chengduK1.type === "bus" && chengduK1.color === "#54C0FF" && chengduK1.ring
  && chengduK1.stations.length === 30 && chengduK1.stations[0] === "金沙公交站"
  && chengduK1.stations[29] === "金沙公交站"
  && chengduK1.directions.map((item) => item.label).join("/") === "单向环行",
  "成都公交K1线应为单向环行的 BRT 环线，站表首尾均为金沙公交站");
const chengduK3 = TPCore.City.fromDict(chengduDoc).line("cd_brt_k3");
check(chengduK3.directionSplit
  && chengduK3.direction_stops["新都客运枢纽方向"].length === 25
  && chengduK3.direction_stops["荷花池公交站方向"].length === 27
  && chengduK3.direction_stops["新都客运枢纽方向"].includes("地铁人民北路站")
  && !chengduK3.direction_stops["荷花池公交站方向"].includes("地铁人民北路站")
  && chengduK3.direction_stops["荷花池公交站方向"].includes("火车北站东")
  && !chengduK3.direction_stops["新都客运枢纽方向"].includes("火车北站东"),
  "K3 的 Q/F 单向停靠应记为上下行分离的双方向站表");
const chengduK8q = TPCore.City.fromDict(chengduDoc).line("cd_brt_k8_qujian");
check(chengduK8q.stations.length === 5 && chengduK8q.directions.length === 1
  && chengduK8q.directions[0].label === "地铁马超西路站方向" && !chengduK8q.ring,
  "K8线区间应为地铁马超西路站方向的单向线路");
const ziyang = JSON.parse(TPCore.api.api_load_city("资阳"));
check(ziyang.city.lineCount === 43 && ziyang.lines[0].id === "cd_s3",
  "资阳复用成都数据时 S3 号线应置顶");

const wenzhouDoc = JSON.parse(readFileSync(join(dataDir, "温州.json"), "utf8"));
TPCore.data.setCityDoc("温州", wenzhouDoc);
const wenzhou = JSON.parse(TPCore.api.api_load_city("温州"));
check(wenzhou.city.lineCount === 7 && wenzhou.lines[0].stationCount === 18
  && wenzhou.lines[1].stationCount === 20 && wenzhou.lines[2].stationCount === 26
  && wenzhou.lines[3].stationCount === 36 && wenzhou.lines[4].stationCount === 48
  && wenzhou.lines[5].stationCount === 51 && wenzhou.lines[6].stationCount === 39,
  "温州应加载S1、S2线及上下行停靠站不同的B1、B3、B5、B6、B8路");
const wenzhouLine = TPCore.City.fromDict(wenzhouDoc).line("wz_s1");
check(wenzhouLine.type === "suburban" && wenzhouLine.color === "#025CA7"
  && wenzhouLine.headway_rush === 5 && wenzhouLine.headway_normal === 8
  && wenzhouLine.first_train === "06:30" && wenzhouLine.last_train === "21:30",
  "温州S1线类型、颜色、班距与运营时间应正确");
check(wenzhouLine.stations.length === 18
  && wenzhouLine.travel_minutes.length === 17
  && wenzhouLine.travel_minutes.every((minutes) => minutes === 3),
  "温州S1线站序和区间时长应正确");
const wenzhouLine2 = TPCore.City.fromDict(wenzhouDoc).line("wz_s2");
check(wenzhouLine2.type === "suburban" && wenzhouLine2.color === "#D0101E"
  && wenzhouLine2.headway_rush === 5 && wenzhouLine2.headway_normal === 8
  && wenzhouLine2.first_train === "06:30" && wenzhouLine2.last_train === "21:30",
  "温州S2线类型、颜色、班距与运营时间应正确");
check(wenzhouLine2.stations.length === 20
  && wenzhouLine2.travel_minutes.length === 19
  && wenzhouLine2.travel_minutes.every((minutes) => minutes === 3),
  "温州S2线站序和区间时长应正确");
const wenzhouBus = TPCore.City.fromDict(wenzhouDoc).line("wz_bus_b1");
check(wenzhouBus.type === "bus" && wenzhouBus.color === "#54C0FF"
  && wenzhouBus.first_train === "06:00" && wenzhouBus.last_train === "23:00",
  "温州B1路类型、快速公交标志色与运营时间应正确");
const wenzhouBusDetail = JSON.parse(TPCore.api.api_line("wz_bus_b1")).line;
check(wenzhouBusDetail.directionSplit
  && wenzhouBusDetail.directionStops.find((row) => row.label === "火车南站公交枢纽方向")?.stops.length === 24
  && wenzhouBusDetail.directionStops.find((row) => row.label === "S1惠民路首末站方向")?.stops.length === 23,
  "温州B1路应按方向区分24站和23站的停靠表");
const wenzhouBus3 = TPCore.City.fromDict(wenzhouDoc).line("wz_bus_b3");
check(wenzhouBus3.type === "bus" && wenzhouBus3.color === "#54C0FF"
  && wenzhouBus3.first_train === "06:00" && wenzhouBus3.last_train === "19:30",
  "温州B3路类型、快速公交标志色与运营时间应正确");
const wenzhouBus3Detail = JSON.parse(TPCore.api.api_line("wz_bus_b3")).line;
check(wenzhouBus3Detail.directionSplit
  && wenzhouBus3Detail.directionStops.find(
    (row) => row.label === "附一医南白象院区公交客运枢纽方向",
  )?.stops.length === 33
  && wenzhouBus3Detail.directionStops.find(
    (row) => row.label === "温州北站公交枢纽方向",
  )?.stops.length === 30,
  "温州B3路应按方向区分33站和30站的停靠表");
const wenzhouBus5 = TPCore.City.fromDict(wenzhouDoc).line("wz_bus_b5");
check(wenzhouBus5.type === "bus" && wenzhouBus5.color === "#54C0FF"
  && wenzhouBus5.first_train === "06:00" && wenzhouBus5.last_train === "21:00",
  "温州B5路类型、快速公交标志色与运营时间应正确");
const wenzhouBus5Detail = JSON.parse(TPCore.api.api_line("wz_bus_b5")).line;
check(wenzhouBus5Detail.directionSplit
  && wenzhouBus5Detail.directionStops.find(
    (row) => row.label === "S1奥体中心首末站方向",
  )?.stops.length === 47
  && wenzhouBus5Detail.directionStops.find(
    (row) => row.label === "火车南站公交枢纽方向",
  )?.stops.length === 45,
  "温州B5路应按方向区分47站和45站的停靠表");
const wenzhouBus6 = TPCore.City.fromDict(wenzhouDoc).line("wz_bus_b6");
check(wenzhouBus6.type === "bus" && wenzhouBus6.color === "#54C0FF"
  && wenzhouBus6.first_train === "06:00" && wenzhouBus6.last_train === "21:30",
  "温州B6路类型、快速公交标志色与运营时间应正确");
const wenzhouBus6Detail = JSON.parse(TPCore.api.api_line("wz_bus_b6")).line;
check(wenzhouBus6Detail.directionSplit
  && wenzhouBus6Detail.directionStops.find(
    (row) => row.label === "七都龙形公园方向",
  )?.stops.length === 46
  && wenzhouBus6Detail.directionStops.find(
    (row) => row.label === "火车南站公交枢纽方向",
  )?.stops.length === 44,
  "温州B6路应按方向区分46站和44站的停靠表");
const wenzhouBus8 = TPCore.City.fromDict(wenzhouDoc).line("wz_bus_b8");
check(wenzhouBus8.type === "bus" && wenzhouBus8.color === "#54C0FF"
  && wenzhouBus8.first_train === "" && wenzhouBus8.last_train === "",
  "温州B8路类型、快速公交标志色与未提供运营时间应正确");
const wenzhouBus8Detail = JSON.parse(TPCore.api.api_line("wz_bus_b8")).line;
check(wenzhouBus8Detail.directionSplit
  && wenzhouBus8Detail.directionStops.find(
    (row) => row.label === "茶山立体车库首末站方向",
  )?.stops.length === 36
  && wenzhouBus8Detail.directionStops.find(
    (row) => row.label === "双屿客运中心东方向",
  )?.stops.length === 37,
  "温州B8路应按方向区分36站和37站的停靠表");

console.log(`[√] JS 内核自检通过：${passed} 项`);
