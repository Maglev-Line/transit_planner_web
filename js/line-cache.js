/* 线路库快照缓存（规划模式 / 记录模式共用）
 *
 * 规划模式加载城市后会写入 sessionStorage；切换到记录模式时可先用这份快照
 * 立即渲染线路库，不必等内核重新启动并 api_load_city 完成后才出现内容。
 * 内核就绪后仍会用最新的 api_load_city 结果覆盖，快照只负责过渡显示。
 */
(() => {
  "use strict";

  const PREFIX = "transit-planner-web.line-snapshot.v1:";

  const key = (city) => `${PREFIX}${city}`;

  /** 读取某城市的线路库快照；没有或格式不对时返回 null。 */
  function read(city) {
    if (!city) return null;
    try {
      const raw = JSON.parse(sessionStorage.getItem(key(city)) || "null");
      if (!raw || !Array.isArray(raw.lines) || !raw.lines.length) return null;
      return raw;
    } catch {
      return null;
    }
  }

  /** 写入快照（保存失败不影响页面，例如隐私模式或容量不足）。 */
  function write(city, { lines, cityInfo } = {}) {
    if (!city || !Array.isArray(lines) || !lines.length) return;
    try {
      sessionStorage.setItem(key(city), JSON.stringify({
        city,
        lines,
        cityInfo: cityInfo || null,
        at: Date.now(),
      }));
    } catch {
      /* 忽略 */
    }
  }

  window.TPLineSnapshot = { read, write };
})();
