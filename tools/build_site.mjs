/**
 * 构建纯静态站点到 dist/（Netlify 的 publish 目录）。
 *
 * 只把浏览器真正需要的文件放进 dist，避免把 node_modules、tools、netlify
 * 函数源码等一起当作静态资源发布。
 *
 * 用法：node tools/build_site.mjs
 */
import { cp, mkdir, rm, access, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(ROOT, "dist");

const FILES = [
  "404.html",
  "index.html",
  "instructions.md",
  "CHANGELOG.md",
  "plan.html",
  "record.html",
  "editor.html",
  "review.html",
  "styles.css",
  "record.css",
  "editor.css",
  "review.css",
];
const DIRS = ["js", "py", "assets"];

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

await rm(DIST, { recursive: true, force: true });
await mkdir(DIST, { recursive: true });

for (const file of FILES) {
  await cp(join(ROOT, file), join(DIST, file));
}

for (const dir of DIRS) {
  const source = join(ROOT, dir);
  if (!(await exists(source))) continue;
  await cp(source, join(DIST, dir), {
    recursive: true,
    // py/ 只保留浏览器需要的城市数据与清单：Python 内核移至仓库内做测试基准，不再随站点发布
    filter: (path) => !path.includes("__pycache__")
      && !path.endsWith(".pyc")
      && !(dir === "py" && path.endsWith(".py")),
  });
}

const manifestPath = join(DIST, "py", "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const dataUpdatedAt = {};
try {
  execFileSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: ROOT, stdio: "ignore" });
  for (const file of manifest.dataFiles || []) {
    const timestamp = execFileSync(
      "git",
      ["log", "-1", "--format=%cI", "--", `py/data/${file}`],
      { cwd: ROOT, encoding: "utf8" },
    ).trim();
    if (timestamp) dataUpdatedAt[String(file).replace(/\.json$/i, "")] = timestamp;
  }
} catch (error) {
  if (error.code !== "ENOENT" && error.status !== 128) throw error;
  console.warn("无法读取 Git 历史，构建产物不包含城市数据更新时间。");
}
manifest.dataUpdatedAt = dataUpdatedAt;
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

console.log(`静态站点已构建到 ${DIST}`);
