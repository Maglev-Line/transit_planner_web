/* 城市选择弹窗（首页「新建」、规划 / 记录界面「切换城市」共用）
 *
 * 城市目录来自 py/manifest.json 的 cities 字段（含地区与同城组合的组成城市），
 * 因此在首页不必启动内核也能列出全部城市。
 * 列表按地区分组，组内按拼音首字母排序。
 */
(() => {
  "use strict";

  const MANIFEST_URL = "py/manifest.json";
  const REGION_ORDER = ["华北", "东北", "华东", "华中", "华南", "西南", "西北", "其他"];
  const MANUAL = { name: "", label: "不使用线路库 · 纯手动" };

  // 常用城市名的拼音（用于按拼音首字母排序）；未登记的城市交给中文排序规则（按拼音比较）
  const PINYIN = {
    上海: "shanghai",
    "上海-苏州": "shanghai suzhou",
    东莞: "dongguan",
    佛山: "foshan",
    北京: "beijing",
    廊坊: "langfang",
    天津: "tianjin",
    呼和浩特: "huhehaote",
    太原: "taiyuan",
    乌鲁木齐: "wulumuqi",
    兰州: "lanzhou",
    广州: "guangzhou",
    "广州-佛山": "guangzhou foshan",
    武汉: "wuhan",
    深圳: "shenzhen",
    珠江三角洲: "zhujiang sanjiaozhou",
    南京: "nanjing",
    马鞍山: "maanshan",
    苏州: "suzhou",
    滁州: "chuzhou",
    重庆: "chongqing",
    成都: "chengdu",
    资阳: "ziyang",
  };

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));

  const collator = new Intl.Collator("zh-Hans-CN", { sensitivity: "base" });

  function compareCities(a, b) {
    const ka = PINYIN[a];
    const kb = PINYIN[b];
    if (ka && kb) return ka.localeCompare(kb);
    // 任一方没有登记拼音时用中文排序（zh-CN 默认按拼音比较），避免两种规则混用导致顺序不一致
    return collator.compare(a, b);
  }

  let catalogPromise = null;

  /** 读取城市目录：[{ name, region, file, parts }]（不含「纯手动」）。 */
  function loadCatalog() {
    if (catalogPromise) return catalogPromise;
    if (window.TP?.manifest?.cities) {
      catalogPromise = Promise.resolve(normalize(window.TP.manifest.cities));
      return catalogPromise;
    }
    catalogPromise = fetch(MANIFEST_URL, { cache: "no-cache" })
      .then((res) => {
        if (!res.ok) throw new Error(`读取城市目录失败（HTTP ${res.status}）`);
        return res.json();
      })
      .then((manifest) => {
        const cities = normalize(manifest?.cities);
        if (cities.length) return cities;
        // 旧清单没有目录字段时，退回按数据文件列出城市
        return normalize((manifest?.dataFiles || []).map((file) => ({
          name: String(file).replace(/\.json$/i, ""),
          file: String(file),
        })));
      })
      .catch((err) => {
        catalogPromise = null;
        throw err;
      });
    return catalogPromise;
  }

  function normalize(list) {
    return (Array.isArray(list) ? list : [])
      .map((item) => ({
        name: String(item?.name || "").trim(),
        region: String(item?.region || "").trim(),
        file: String(item?.file || "").trim(),
        parts: Array.isArray(item?.parts) ? item.parts.map(String) : [],
      }))
      .filter((item) => item.name);
  }

  /** 按地区分组：已知地区按固定顺序，未知地区排在后面。 */
  function groupByRegion(cities) {
    const buckets = new Map();
    cities.forEach((city) => {
      const key = city.region || "其他";
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(city);
    });
    const regions = [...buckets.keys()].sort((a, b) => {
      const ia = REGION_ORDER.indexOf(a);
      const ib = REGION_ORDER.indexOf(b);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return collator.compare(a, b);
    });
    return regions.map((region) => ({
      region,
      cities: buckets.get(region).slice().sort((a, b) => compareCities(a.name, b.name)),
    }));
  }

  let dialog = null;
  let onPickHandler = null;
  let allowManualEntry = true;
  let closeTimer = null;
  let closeEndHandler = null;

  /** 取消正在进行的关闭动画（重新打开时避免弹窗被延迟关闭）。 */
  function cancelPendingClose() {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    if (closeEndHandler) {
      dialog.removeEventListener("animationend", closeEndHandler);
      closeEndHandler = null;
    }
    dialog.classList.remove("is-closing");
  }

  function finishClose() {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    if (closeEndHandler) {
      dialog.removeEventListener("animationend", closeEndHandler);
      closeEndHandler = null;
    }
    if (dialog.open) dialog.close();
    dialog.classList.remove("is-closing");
  }

  /** 关闭弹窗：先播放向上渐出动画，再真正 close()，与站信 / 使用说明一致。 */
  function closeDialog() {
    if (!dialog.open || dialog.classList.contains("is-closing")) return;
    dialog.classList.add("is-closing");
    const onEnd = (event) => {
      if (event.target === dialog && event.animationName === "home-dialog-exit") finishClose();
    };
    closeEndHandler = onEnd;
    dialog.addEventListener("animationend", onEnd);

    const duration = getComputedStyle(dialog).animationDuration.split(",").pop().trim();
    const durationMs = Number.parseFloat(duration) * (duration.endsWith("ms") ? 1 : 1000);
    closeTimer = setTimeout(finishClose, Number.isFinite(durationMs) ? durationMs + 80 : 260);
  }

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = "city-picker-dialog";
    dialog.className = "city-picker-dialog";
    dialog.innerHTML = `
      <div class="modal-head">
        <h3 id="city-picker-title">选择城市</h3>
        <span class="hint" id="city-picker-sub"></span>
        <div class="spacer"></div>
        <button type="button" class="ghost" data-city-close title="关闭">✕</button>
      </div>
      <div class="modal-body">
        <input class="search" id="city-picker-search" type="search" placeholder="搜索城市">
        <div id="city-picker-list" class="city-picker-list"></div>
      </div>
      <div class="modal-foot">
        <div class="spacer"></div>
        <button type="button" class="primary" data-city-apply hidden>应用选择</button>
        <button type="button" data-city-close>取消</button>
      </div>`;
    document.body.appendChild(dialog);

    dialog.querySelectorAll("[data-city-close]").forEach((btn) => {
      btn.addEventListener("click", () => closeDialog());
    });
    dialog.addEventListener("click", (ev) => {
      if (ev.target === dialog) closeDialog();
    });
    dialog.addEventListener("cancel", (ev) => {
      ev.preventDefault();
      closeDialog();
    });
    dialog.addEventListener("close", () => {
      onPickHandler = null;
    });
    dialog.querySelector("#city-picker-list").addEventListener("click", (ev) => {
      const preset = ev.target.closest("[data-city-preset]");
      if (preset) {
        const name = preset.dataset.cityPreset;
        if (multiSelect) {
          const city = currentCatalog.find((item) => item.name === name);
          city?.parts.forEach((part) => selectedCities.add(part));
          renderList();
          updateApplyLabel();
          return;
        }
        const handler = onPickHandler;
        closeDialog();
        if (handler) handler(name);
        return;
      }
      const item = ev.target.closest("[data-city]");
      if (!item) return;
      const name = item.dataset.city;
      if (multiSelect) {
        if (!name) selectedCities.clear();
        else if (selectedCities.has(name)) selectedCities.delete(name);
        else selectedCities.add(name);
        renderList();
        updateApplyLabel();
        return;
      }
      const handler = onPickHandler;
      closeDialog();
      if (handler) handler(name);
    });
    dialog.querySelector("[data-city-apply]").addEventListener("click", () => {
      const handler = onPickHandler;
      const selected = [...selectedCities];
      closeDialog();
      if (handler) handler(selected);
    });
    dialog.querySelector("#city-picker-search").addEventListener("input", (ev) => {
      currentQuery = ev.target.value || "";
      renderList();
    });
    return dialog;
  }

  let currentCity = "";
  let currentQuery = "";
  let multiSelect = false;
  let selectedCities = new Set();
  let currentCatalog = [];

  function updateApplyLabel() {
    if (!multiSelect) return;
    const button = dialog.querySelector("[data-city-apply]");
    button.textContent = selectedCities.size ? `应用选择（${selectedCities.size}）` : "应用选择（纯手动）";
  }

  async function renderList() {
    const box = dialog.querySelector("#city-picker-list");
    box.innerHTML = '<p class="hint">正在读取城市目录…</p>';
    let cities;
    try {
      cities = await loadCatalog();
    } catch (err) {
      box.innerHTML = `<p class="hint">${esc(err.message || err)}</p>`;
      return;
    }
    currentCatalog = cities;
    if (multiSelect) {
      cities.filter((city) => city.parts.length && selectedCities.has(city.name))
        .forEach((city) => {
          selectedCities.delete(city.name);
          city.parts.forEach((part) => selectedCities.add(part));
        });
    }
    const kw = currentQuery.trim().toLowerCase();
    const filtered = cities.filter((city) => !city.parts.length
      && (!kw || city.name.toLowerCase().includes(kw)));
    const presets = cities.filter((city) => city.parts.length
      && (!kw || city.name.toLowerCase().includes(kw)
        || city.parts.some((part) => part.toLowerCase().includes(kw))));
    const groups = groupByRegion(filtered);
    const manualHit = !kw || MANUAL.label.includes(kw) || "手动".includes(kw) || "manual".includes(kw);
    const manualRow = allowManualEntry && manualHit
      ? `<button type="button" class="city-option manual${(multiSelect ? selectedCities.size === 0 : !currentCity) ? " active" : ""}" data-city="">
          <span class="city-name">${esc(MANUAL.label)}</span>
        </button>`
      : "";
    const body = groups.map((group) => `
      <section class="city-region">
        <h4>${esc(group.region)}</h4>
        <div class="city-grid">
          ${group.cities.map((city) => `
            <button type="button" class="city-option${(multiSelect ? selectedCities.has(city.name) : city.name === currentCity) ? " active" : ""}" data-city="${esc(city.name)}" aria-pressed="${multiSelect ? selectedCities.has(city.name) : city.name === currentCity}">
              <span class="city-name">${esc(city.name)}</span>
            </button>`).join("")}
        </div>
      </section>`).join("");
    const presetBody = presets.length ? `
      <section class="city-region city-presets">
        <h4>同城组合预设</h4>
        <div class="city-grid">
          ${presets.map((city) => {
            const active = multiSelect && city.parts.every((part) => selectedCities.has(part));
            return `<button type="button" class="city-option city-preset${active ? " active" : ""}" data-city-preset="${esc(city.name)}" aria-pressed="${active}">
              <span class="city-name">${esc(city.name)}</span>
              <span class="city-preset-parts">${esc(city.parts.join("、"))}</span>
            </button>`;
          }).join("")}
        </div>
      </section>` : "";
    box.innerHTML = manualRow + (body || (!presets.length && kw ? '<p class="hint">没有匹配的城市</p>' : "")) + presetBody;
  }

  async function open({
    title = "选择城市",
    current = "",
    selected = [],
    multiple = false,
    onPick = null,
    allowManual = true,
  } = {}) {
    ensureDialog();
    cancelPendingClose();
    currentCity = current || "";
    multiSelect = multiple === true;
    selectedCities = new Set(multiSelect
      ? (Array.isArray(selected) ? selected.map(String).filter(Boolean) : [])
      : []);
    if (multiSelect && current && !selectedCities.size) selectedCities.add(current);
    currentQuery = "";
    allowManualEntry = allowManual !== false;
    dialog.querySelector("#city-picker-title").textContent = title;
    dialog.querySelector("#city-picker-sub").textContent = multiSelect ? "可多选，合并所选城市的线路库" : "";
    const applyButton = dialog.querySelector("[data-city-apply]");
    applyButton.hidden = !multiSelect;
    updateApplyLabel();
    const search = dialog.querySelector("#city-picker-search");
    search.value = "";
    onPickHandler = onPick;
    if (!dialog.open) dialog.showModal();
    renderList();
    search.focus();
  }

  /** 以 Promise 形式打开：单选返回城市名，多选返回城市名数组，取消返回 null。 */
  function pick(options = {}) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const dlg = ensureDialog();
      const onClose = () => {
        dlg.removeEventListener("close", onClose);
        finish(null);
      };
      dlg.addEventListener("close", onClose);
      open({ ...options, onPick: (name) => finish(name) });
    });
  }

  window.CityPicker = {
    loadCatalog,
    groupByRegion,
    open,
    pick,
  };
})();
