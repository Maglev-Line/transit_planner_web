/**
 * 内核对拍运行器：从 stdin 逐行读取 {name, args}，调用 js/core/api.js 的对应接口，
 * 把返回的 JSON 字符串原样写到 stdout（每行一条）。
 *
 * 供 tools/parity_test.py 与 Python 内核（py/web_api.py）逐项比对使用。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

await import("../js/core/models.js");
await import("../js/core/engine.js");
await import("../js/core/route-planner.js");
await import("../js/core/api.js");

const TPCore = globalThis.TPCore;
const dataDir = join(ROOT, "py", "data");
for (const file of readdirSync(dataDir)) {
  if (!file.endsWith(".json")) continue;
  TPCore.data.addStem(file.replace(/\.json$/i, ""));
}
// 与 Python 内核一致：每次调用都重新读取数据文件（测试中会临时改写城市数据）
TPCore.data.setReader((stem) => {
  const path = join(dataDir, `${stem}.json`);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
});

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of rl) {
  const text = line.trim();
  if (!text) continue;
  let request;
  try {
    request = JSON.parse(text);
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: `请求解析失败：${error.message}` })}\n`);
    continue;
  }
  if (request.cmd === "cityDoc") {
    try {
      const result = TPCore.api._set_city_doc(request.doc);
      process.stdout.write(`${JSON.stringify({ ok: true, result: String(result) })}\n`);
    } catch (error) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: `${error.name}: ${error.message}` })}\n`);
    }
    continue;
  }
  const fn = TPCore.api[request.name];
  if (typeof fn !== "function") {
    process.stdout.write(`${JSON.stringify({ ok: false, error: `未知接口：${request.name}` })}\n`);
    continue;
  }
  try {
    const result = fn.apply(null, request.args || []);
    process.stdout.write(`${JSON.stringify({ ok: true, result: String(result) })}\n`);
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: `${error.name}: ${error.message}` })}\n`);
  }
}