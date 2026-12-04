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
check(withManifest.cityFiles.广州 === "广州-佛山", "共用文件城市应映射到同一份数据");
check(withManifest.cityRegions.上海 === "华东", "应带出城市地区");
check(withManifest.version === manifest.sourceVersion, "版本应与清单 sourceVersion 一致");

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

// ---- 清单缺失时回退到数据目录 ----
TPCore.data.setManifest(null);
const fallback = JSON.parse(TPCore.api.api_init());
check(fallback.cityCatalog.length === 0, "无清单时不应给出城市目录");
check(fallback.cities.length === 26, `无清单时应按数据目录列出全部城市，实际 ${fallback.cities.length}`);
check(fallback.cityFiles.佛山 === "广州-佛山", "回退时共用文件映射仍应正确");

// ---- 网页端真实用法：按需注册城市数据后加载 ----
TPCore.data.setCityDoc("常州", JSON.parse(readFileSync(join(dataDir, "常州.json"), "utf8")));
const city = JSON.parse(TPCore.api.api_load_city("常州"));
check(city.city.lineCount === 12, "常州应有 12 条线路");
check(JSON.parse(TPCore.api.api_line("cz_bus_b2")).line.directionSplit === true, "B2 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b10")).line.directionSplit === true, "B10 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b11")).line.directionSplit === true, "B11 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b12")).line.directionSplit === true, "B12 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b13")).line.directionSplit === true, "B13 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b15")).line.directionSplit === true, "B15 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b18")).line.directionSplit === true, "B18 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b22")).line.directionSplit === true, "B22 路应识别为上下行分离");
check(JSON.parse(TPCore.api.api_line("cz_bus_b23")).line.directionSplit === true, "B23 路应识别为上下行分离");

console.log(`[√] JS 内核自检通过：${passed} 项`);
