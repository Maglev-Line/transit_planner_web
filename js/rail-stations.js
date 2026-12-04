/* 国铁车站对照表（RailKale: Next /api/v3/stationCode）
 *
 * 电报码查询接口的「站到站车次」是按**城市**返回的：传入「贵阳北」或电报码 KQW
 * 都会把贵阳市所有车站的车次一起返回。要保证「输入哪一站就查哪一站」，
 * 必须先按站名解析出电报码，再用返回车次里的 fromStation / toStation 过滤。
 *
 * 本文件只做纯数据转换与匹配，不发起任何请求，便于在 Node 中直接测试。
 */
(() => {
  "use strict";

  /**
   * 解析车站表：接口返回形如 ["@bjb|北京北|VAP|beijingbei|bjb|0|0357|北京", ...]。
   * 字段含义：代码 | 站名 | 电报码 | 全拼 | 简拼 | 序号 | 城市代码 | 城市。
   * @returns {Array<{code:string,name:string,telecode:string,pinyin:string,cityCode:string,city:string}>}
   */
  function parseStationList(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    raw.forEach((item) => {
      if (typeof item !== "string") return;
      const parts = item.split("|");
      const name = (parts[1] || "").trim();
      if (!name) return;
      out.push({
        code: (parts[0] || "").replace(/^@/, "").trim(),
        name,
        telecode: (parts[2] || "").trim(),
        pinyin: (parts[3] || "").trim(),
        cityCode: (parts[6] || "").trim(),
        city: (parts[7] || "").trim(),
      });
    });
    return out;
  }

  /** 建立站名 / 电报码索引。同名站（极少）保留首个。 */
  function buildIndex(list) {
    const byName = new Map();
    const byTelecode = new Map();
    (list || []).forEach((station) => {
      if (station.name && !byName.has(station.name)) byName.set(station.name, station);
      if (station.telecode && !byTelecode.has(station.telecode.toUpperCase())) {
        byTelecode.set(station.telecode.toUpperCase(), station);
      }
    });
    return { list: list || [], byName, byTelecode };
  }

  /**
   * 用户输入 → 具体车站。支持站名（可带「站」后缀）与电报码。
   * @returns {{code:string,name:string,city:string,telecode:string}|null} 未匹配返回 null
   */
  function resolveStation(index, input) {
    if (!index) return null;
    const value = String(input ?? "").trim();
    if (!value) return null;
    if (/^[A-Za-z]{3}$/.test(value)) {
      const byCode = index.byTelecode.get(value.toUpperCase());
      if (byCode) return byCode;
    }
    if (index.byName.has(value)) return index.byName.get(value);
    // 「贵阳北站」「北京南站」这类写法按去掉「站」再匹配
    const stripped = value.replace(/站$/, "").trim();
    if (stripped && index.byName.has(stripped)) return index.byName.get(stripped);
    return null;
  }

  /** 同城其他车站（用于提示「同城还有哪些站」）。 */
  function sameCityStations(index, station) {
    if (!index || !station || !station.city) return [];
    return index.list
      .filter((item) => item.city === station.city && item.name !== station.name)
      .map((item) => item.name);
  }

  /**
   * 只保留从指定车站出发 / 到达指定车站的车次。
   * 车次里的 fromStation / toStation 是电报码，因此按 telecode 比对。
   * from / to 为 null 表示该端不限制（用户输入未匹配到具体车站）。
   * @returns {{kept: Array<object>, dropped: number}}
   */
  function filterTrains(trains, from, to) {
    const list = Array.isArray(trains) ? trains : [];
    const fromCode = from?.telecode ? String(from.telecode).toUpperCase() : "";
    const toCode = to?.telecode ? String(to.telecode).toUpperCase() : "";
    const kept = list.filter((train) => {
      const start = String(train?.fromStation ?? "").toUpperCase();
      const end = String(train?.toStation ?? "").toUpperCase();
      if (fromCode && start && start !== fromCode) return false;
      if (toCode && end && end !== toCode) return false;
      return true;
    });
    return { kept, dropped: list.length - kept.length };
  }

  window.RailStations = {
    parseStationList,
    buildIndex,
    resolveStation,
    sameCityStations,
    filterTrains,
  };
})();
