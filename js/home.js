/* 首页：选择「新建 / 最近 / 导入」，进入规划或记录编辑器。 */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const D = window.TPDrafts;

  const KIND_TITLE = { plan: "规划运转", record: "记录运转" };
  const KIND_LABEL = { plan: "规划", record: "记录" };

  let kind = "plan";

  const MESSAGE_READ_KEY = "transit-planner-web.announcements-read.v1";
  const messageState = { items: [], offline: false, read: loadReadIds() };
  const closingDialogs = new WeakMap();
  let messageRefreshTimer = 0;

  D.migrateLegacy();

  // ---------------- 站信 ----------------

  function loadReadIds() {
    try {
      const raw = JSON.parse(localStorage.getItem(MESSAGE_READ_KEY) || "[]");
      return new Set(Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : []);
    } catch {
      return new Set();
    }
  }

  function saveReadIds() {
    try {
      localStorage.setItem(MESSAGE_READ_KEY, JSON.stringify([...messageState.read].slice(-200)));
    } catch { /* 隐私模式下忽略 */ }
  }

  async function loadMessages() {
    if (!window.DataApi) return;
    const res = await DataApi.messages();
    if (!res.ok) {
      scheduleMessageRefresh("");
      messageState.items = [];
      messageState.offline = Boolean(res.offline);
      renderMessageBadge();
      return;
    }
    scheduleMessageRefresh(res.nextPublicationAt);
    messageState.items = Array.isArray(res.messages) ? res.messages : [];
    messageState.offline = false;
    renderMessageBadge();
  }

  function scheduleMessageRefresh(nextPublicationAt) {
    if (messageRefreshTimer) window.clearTimeout(messageRefreshTimer);
    messageRefreshTimer = 0;
    const publishTime = Date.parse(nextPublicationAt || "");
    if (!Number.isFinite(publishTime)) return;
    const delay = Math.max(0, publishTime - Date.now() + 100);
    messageRefreshTimer = window.setTimeout(() => {
      messageRefreshTimer = 0;
      loadMessages();
      window.addEventListener("focus", loadMessages);
    }, Math.min(delay, 2147483647));
  }

  function renderMessageBadge() {
    const unread = messageState.items.filter((item) => !messageState.read.has(item.id)).length;
    const badge = $("message-badge");
    badge.textContent = String(unread);
    badge.hidden = unread === 0;
    $("btn-messages").title = unread
      ? `${unread} 条未读站信`
      : (messageState.items.length ? "查看站信" : "暂无站信");
  }

  function formatMessageTime(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? String(iso || "") : date.toLocaleString("zh-CN", { hour12: false });
  }

  function renderMessageList() {
    const list = $("messages-list");
    if (!messageState.items.length) {
      $("messages-sub").textContent = "";
      list.innerHTML = messageState.offline
        ? '<p class="empty-hint">站信服务未启用。</p>'
        : '<p class="empty-hint">暂无站信。</p>';
      return;
    }
    $("messages-sub").textContent = `共 ${messageState.items.length} 条`;
    list.innerHTML = messageState.items.map((item) => {
      const level = ["info", "important", "warning"].includes(item.level) ? item.level : "info";
      const label = item.scope === "private"
        ? "审核通知"
        : { info: "全站站信", important: "重要站信", warning: "提醒站信" }[level];
      return `<article class="ann-item ${level}">
        <div class="ann-item-head">
          <span class="ann-level">${label}</span>
          <b>${esc(item.title)}</b>
          <span class="ann-time">${esc(formatMessageTime(item.publishedAt))}</span>
        </div>
        <div class="ann-body">${esc(item.body)}</div>
      </article>`;
    }).join("");
  }

  function markMessagesRead() {
    if (!messageState.items.length) return;
    for (const item of messageState.items) messageState.read.add(item.id);
    saveReadIds();
    renderMessageBadge();
  }

  function showAnimatedDialog(dialog) {
    const pending = closingDialogs.get(dialog);
    if (pending) {
      clearTimeout(pending.timer);
      dialog.removeEventListener("animationend", pending.onEnd);
      closingDialogs.delete(dialog);
    }
    dialog.classList.remove("is-closing");
    if (!dialog.open) dialog.showModal();
  }

  function closeAnimatedDialog(dialog) {
    if (!dialog.open || dialog.classList.contains("is-closing")) return;
    dialog.classList.add("is-closing");

    const finish = () => {
      const pending = closingDialogs.get(dialog);
      if (pending) clearTimeout(pending.timer);
      dialog.removeEventListener("animationend", onEnd);
      closingDialogs.delete(dialog);
      if (dialog.open) dialog.close();
      dialog.classList.remove("is-closing");
    };
    const onEnd = (event) => {
      if (event.target === dialog && event.animationName === "home-dialog-exit") finish();
    };
    dialog.addEventListener("animationend", onEnd);

    const duration = getComputedStyle(dialog).animationDuration.split(",").pop().trim();
    const durationMs = Number.parseFloat(duration) * (duration.endsWith("ms") ? 1 : 1000);
    const timer = setTimeout(finish, Number.isFinite(durationMs) ? durationMs + 80 : 260);
    closingDialogs.set(dialog, { timer, onEnd });
  }

  async function openMessages() {
    renderMessageList();
    showAnimatedDialog($("messages-dialog"));
    await loadMessages();
    if (!$("messages-dialog").open || $("messages-dialog").classList.contains("is-closing")) return;
    renderMessageList();
    markMessagesRead();
  }

  $("btn-messages").addEventListener("click", openMessages);
  $("btn-messages-close").addEventListener("click", () => closeAnimatedDialog($("messages-dialog")));
  $("btn-messages-ok").addEventListener("click", () => closeAnimatedDialog($("messages-dialog")));
  $("messages-dialog").addEventListener("click", (ev) => {
    if (ev.target === $("messages-dialog")) closeAnimatedDialog($("messages-dialog"));
  });
  $("messages-dialog").addEventListener("cancel", (ev) => {
    ev.preventDefault();
    closeAnimatedDialog($("messages-dialog"));
  });

  let guideLoaded = false;
  let guideLoading = false;

  const guideScroller = $("readme-preview").closest(".readme-scroll");

  function guideTocLinks() {
    return [...$("readme-toc").querySelectorAll("[data-toc-target]")];
  }

  /** 高亮当前视口所在的章节（标题在滚动区顶部之上或刚进入顶部区域即算当前）。 */
  function updateGuideToc() {
    const links = guideTocLinks();
    if (!links.length || !guideScroller) return;
    const top = guideScroller.getBoundingClientRect().top;
    let active = links[0];
    for (const link of links) {
      const heading = document.getElementById(link.dataset.tocTarget);
      if (!heading) continue;
      if (heading.getBoundingClientRect().top - top <= 16) active = link;
      else break;
    }
    for (const link of links) link.classList.toggle("is-active", link === active);
    // 目录过长时让高亮项保持在可视范围内（只滚动目录自身，不影响正文）
    const nav = $("readme-toc");
    if (nav.scrollHeight > nav.clientHeight + 2) {
      const navBox = nav.getBoundingClientRect();
      const linkBox = active.getBoundingClientRect();
      if (linkBox.top < navBox.top) nav.scrollTop -= navBox.top - linkBox.top + 6;
      else if (linkBox.bottom > navBox.bottom) nav.scrollTop += linkBox.bottom - navBox.bottom + 6;
    }
  }

  function setGuideTocOpen(open) {
    $("readme-layout").classList.toggle("is-toc-open", open);
    $("btn-guide-toc").setAttribute("aria-expanded", open ? "true" : "false");
  }

  /** 由渲染后的二级、三级标题生成侧边目录；标题太少时不显示目录。 */
  function buildGuideToc() {
    const nav = $("readme-toc");
    const layout = $("readme-layout");
    const headings = [...$("readme-preview").querySelectorAll("h2[id], h3[id]")];
    nav.innerHTML = "";
    if (headings.length < 2) {
      layout.classList.add("no-toc");
      setGuideTocOpen(false);
      return;
    }
    layout.classList.remove("no-toc");
    const title = document.createElement("p");
    title.className = "toc-title";
    title.textContent = "目录";
    const list = document.createElement("ol");
    list.className = "toc-list";
    for (const heading of headings) {
      const item = document.createElement("li");
      item.className = `toc-item level-${heading.tagName.slice(1)}`;
      const link = document.createElement("a");
      link.href = `#${encodeURIComponent(heading.id)}`;
      link.dataset.tocTarget = heading.id;
      link.textContent = (heading.textContent || "").trim();
      item.appendChild(link);
      list.appendChild(item);
    }
    nav.appendChild(title);
    nav.appendChild(list);
    updateGuideToc();
  }

  $("readme-toc").addEventListener("click", (ev) => {
    const link = ev.target.closest("[data-toc-target]");
    if (!link || !guideScroller) return;
    const heading = document.getElementById(link.dataset.tocTarget);
    if (!heading) return;
    ev.preventDefault();
    const offset = heading.getBoundingClientRect().top - guideScroller.getBoundingClientRect().top + guideScroller.scrollTop;
    guideScroller.scrollTo({ top: Math.max(0, offset - 12), behavior: "smooth" });
    if (window.matchMedia("(max-width: 820px)").matches) setGuideTocOpen(false);
    updateGuideToc();
  });

  if (guideScroller) {
    let tocFrame = 0;
    guideScroller.addEventListener("scroll", () => {
      if (tocFrame) return;
      tocFrame = requestAnimationFrame(() => {
        tocFrame = 0;
        updateGuideToc();
      });
    }, { passive: true });
  }

  async function loadGuide() {
    if (guideLoaded || guideLoading) return;
    guideLoading = true;
    const preview = $("readme-preview");
    preview.innerHTML = '<p class="hint">正在加载说明…</p>';
    $("readme-toc").innerHTML = "";
    try {
      if (!window.MarkdownPreview) throw new Error("Markdown 渲染器未加载");
      const response = await fetch(new URL("instructions.md", document.baseURI), { cache: "no-cache" });
      if (!response.ok) throw new Error(`读取使用说明失败（HTTP ${response.status}）`);
      preview.innerHTML = window.MarkdownPreview.render(await response.text());
      buildGuideToc();
      guideLoaded = true;
    } catch (error) {
      preview.innerHTML = `<p>说明暂时无法加载：${esc(error.message || error)}</p>
        <button type="button" class="ghost" data-guide-retry>重新加载</button>`;
      $("readme-layout").classList.add("no-toc");
    } finally {
      guideLoading = false;
    }
  }

  $("btn-guide").addEventListener("click", () => {
    showAnimatedDialog($("readme-dialog"));
    loadGuide();
  });
  $("btn-guide-close").addEventListener("click", () => {
    setGuideTocOpen(false);
    closeAnimatedDialog($("readme-dialog"));
  });
  $("btn-guide-download").addEventListener("click", downloadGuide);
  $("btn-guide-toc").addEventListener("click", () => {
    setGuideTocOpen(!$("readme-layout").classList.contains("is-toc-open"));
  });
  $("readme-dialog").addEventListener("click", (ev) => {
    if (ev.target === $("readme-dialog")) closeAnimatedDialog($("readme-dialog"));
  });
  $("readme-dialog").addEventListener("cancel", (ev) => {
    ev.preventDefault();
    closeAnimatedDialog($("readme-dialog"));
  });
  $("readme-preview").addEventListener("click", (ev) => {
    if (ev.target.closest("[data-guide-retry]")) loadGuide();
  });

  const pad2 = (n) => String(n).padStart(2, "0");

  /** 说明文件的更新日期：优先用服务器上的 Last-Modified（即上传 / 部署该文件的日期）。 */
  function guideUpdateDate(response) {
    const candidates = [
      response?.headers?.get("last-modified"),
      document.lastModified,
    ];
    for (const value of candidates) {
      const time = Date.parse(value || "");
      if (Number.isFinite(time)) {
        const d = new Date(time);
        return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      }
    }
    const now = new Date();
    return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  }

  /** 下载使用说明：文件名带上更新日期，方便与旧版本区分。 */
  async function downloadGuide() {
    const button = $("btn-guide-download");
    if (button.disabled) return;
    button.disabled = true;
    try {
      const response = await fetch(new URL("instructions.md", document.baseURI), { cache: "no-cache" });
      if (!response.ok) throw new Error(`读取使用说明失败（HTTP ${response.status}）`);
      const text = await response.text();
      const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `运转计划助手使用说明${guideUpdateDate(response)}.md`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast("已下载使用说明");
    } catch (error) {
      toast(`下载失败：${error.message || error}`);
    } finally {
      button.disabled = false;
    }
  }

  loadMessages();

  // ---------------- 更新日志 ----------------

  const CHANGELOG_SEEN_KEY = "transit-planner-web.changelog-seen.v1";
  const changelogState = { loaded: false, loading: false, latest: "" };

  /** 最近一次查看过的版本标题：新版本上线后与它不同，点击图标前显示红点。 */
  function readChangelogSeen() {
    try { return localStorage.getItem(CHANGELOG_SEEN_KEY) || ""; } catch { return ""; }
  }

  function saveChangelogSeen(title) {
    try { localStorage.setItem(CHANGELOG_SEEN_KEY, title); } catch { /* 隐私模式下忽略 */ }
  }

  function renderChangelogDot() {
    const dot = $("changelog-dot");
    const button = $("btn-changelog");
    if (!dot || !button) return;
    const hasUpdate = Boolean(changelogState.latest) && changelogState.latest !== readChangelogSeen();
    dot.hidden = !hasUpdate;
    button.title = hasUpdate ? "更新日志（有新内容）" : "更新日志";
  }

  /** 读取 CHANGELOG.md：新版本条目写在文件最上方，弹窗按原顺序呈现。 */
  async function loadChangelog() {
    if (changelogState.loaded || changelogState.loading) return;
    const body = $("changelog-body");
    if (!body) return;
    changelogState.loading = true;
    try {
      if (!window.MarkdownPreview) throw new Error("Markdown 渲染器未加载");
      const response = await fetch(new URL("CHANGELOG.md", document.baseURI), { cache: "no-cache" });
      if (!response.ok) throw new Error(`读取更新日志失败（HTTP ${response.status}）`);
      body.innerHTML = window.MarkdownPreview.render(await response.text());
      changelogState.latest = body.querySelector("h2")?.textContent.trim() || "";
      changelogState.loaded = true;
      renderChangelogDot();
    } catch (error) {
      body.innerHTML = `<p class="hint">更新日志暂时无法加载：${esc(error.message || error)}</p>`;
    } finally {
      changelogState.loading = false;
    }
  }

  async function openChangelog() {
    showAnimatedDialog($("changelog-dialog"));
    await loadChangelog();
    if (!$("changelog-dialog").open || $("changelog-dialog").classList.contains("is-closing")) return;
    if (changelogState.latest) {
      saveChangelogSeen(changelogState.latest);
      renderChangelogDot();
    }
  }

  $("btn-changelog").addEventListener("click", openChangelog);
  $("btn-changelog-close").addEventListener("click", () => closeAnimatedDialog($("changelog-dialog")));
  $("btn-changelog-ok").addEventListener("click", () => closeAnimatedDialog($("changelog-dialog")));
  $("changelog-dialog").addEventListener("click", (ev) => {
    if (ev.target === $("changelog-dialog")) closeAnimatedDialog($("changelog-dialog"));
  });
  $("changelog-dialog").addEventListener("cancel", (ev) => {
    ev.preventDefault();
    closeAnimatedDialog($("changelog-dialog"));
  });

  loadChangelog();

  // ---------------- 线路数据工坊（先选城市） ----------------

  /** 进入数据工坊前先选城市：只加载所选城市的数据，避免误改其他城市。 */
  function pickCityThenGo(link, { title = "选择城市" } = {}) {
    link.addEventListener("click", async (ev) => {
      ev.preventDefault();
      const city = await window.CityPicker.pick({ title, allowManual: false });
      if (!city) return;
      const url = new URL(link.getAttribute("href") || "editor.html", location.href);
      url.searchParams.set("city", city);
      location.href = `${url.pathname.split("/").pop()}${url.search}${url.hash}`;
    });
  }

  const editorLink = $("home-editor-link");
  if (editorLink) pickCityThenGo(editorLink);

  // ---------------- 弹窗 ----------------

  document.querySelectorAll(".mode-card").forEach((btn) => {
    btn.addEventListener("click", () => openStartDialog(btn.dataset.kind));
  });

  function openStartDialog(nextKind) {
    kind = nextKind === "record" ? "record" : "plan";
    $("start-title").textContent = KIND_TITLE[kind];
    $("start-sub").textContent = kind === "plan" ? "链条式手动规划" : "按时间记录真实运转";
    $("start-new-desc").textContent = `从零开始编辑一份新的${KIND_LABEL[kind]}`;
    $("start-foot-hint").textContent = kind === "plan"
      ? "规划草稿只保存在本地，不会上传"
      : "记录草稿只保存在本地，不会上传";
    setRecentPanelOpen(false);
    showAnimatedDialog($("start-dialog"));
  }

  function closeStartDialog() {
    closeAnimatedDialog($("start-dialog"));
  }

  $("btn-start-close").addEventListener("click", closeStartDialog);
  $("btn-start-cancel").addEventListener("click", closeStartDialog);
  $("start-dialog").addEventListener("click", (ev) => {
    if (ev.target === $("start-dialog")) closeStartDialog();
  });
  $("start-dialog").addEventListener("cancel", (ev) => {
    ev.preventDefault();
    closeStartDialog();
  });

  // ---------------- 新建（先选城市，再进入） ----------------

  $("start-new").addEventListener("click", async () => {
    const cities = await window.CityPicker.pick({
      title: "选择城市",
      multiple: true,
      selected: [],
    });
    if (cities === null) return;
    closeStartDialog();
    const data = D.empty(kind);
    data.cities = Array.isArray(cities) ? cities : (cities ? [cities] : []);
    data.city = data.cities.join("、");
    const draft = D.create(kind, {
      title: data.name,
      city: data.city,
      summary: D.summarize(kind, data),
      data,
    });
    goToDraft(draft);
  });

  // ---------------- 最近 ----------------

  function setRecentPanelOpen(open) {
    $("recent-panel").classList.toggle("is-open", open);
    $("start-recent").setAttribute("aria-expanded", String(open));
  }

  $("start-recent").addEventListener("click", () => {
    setRecentPanelOpen(true);
    renderRecent();
  });

  $("btn-recent-back").addEventListener("click", () => {
    setRecentPanelOpen(false);
  });

  $("btn-recent-clear").addEventListener("click", () => {
    const total = D.list("plan").length + D.list("record").length;
    if (!total) {
      toast("浏览器中没有保存的草稿");
      return;
    }
    if (!confirm(`确定清空浏览器中保存的全部 ${total} 份草稿（规划与记录）吗？\n此操作不可撤销。`)) return;
    const cleared = D.clear();
    if (cleared < 0) {
      toast("清空失败：浏览器阻止了本地存储访问");
      return;
    }
    renderRecent();
    toast(`已清空 ${cleared} 份草稿`);
  });

  function renderRecent() {
    const items = D.list(kind);
    const box = $("recent-list");
    if (!items.length) {
      box.innerHTML = `<p class="empty-hint">还没有${KIND_LABEL[kind]}草稿。新建或导入一份后，会自动出现在这里。</p>`;
      return;
    }
    box.innerHTML = items.map((d) => {
      const summary = d.summary || D.summarize(kind, d.data);
      return `
        <div class="recent-item" data-id="${esc(d.id)}" role="button" tabindex="0"
             title="打开草稿「${esc(d.title || "未命名")}」">
          <span class="r-main">
            <span class="r-title">${esc(d.title || "未命名")}</span>
            <span class="r-sub">${esc(summary)}${summary ? " · " : ""}${esc(D.formatWhen(d.updatedAt))}</span>
          </span>
          <button type="button" class="ghost r-del" data-del="${esc(d.id)}" title="删除这份草稿">删除</button>
        </div>`;
    }).join("");
  }

  $("recent-list").addEventListener("click", (ev) => {
    const del = ev.target.closest("[data-del]");
    if (del) {
      ev.stopPropagation();
      deleteDraft(del.dataset.del);
      return;
    }
    const item = ev.target.closest("[data-id]");
    if (!item) return;
    const draft = D.get(kind, item.dataset.id);
    if (draft) goToDraft(draft);
  });

  $("recent-list").addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" || ev.target.closest("[data-del]")) return;
    const item = ev.target.closest("[data-id]");
    if (!item) return;
    ev.preventDefault();
    const draft = D.get(kind, item.dataset.id);
    if (draft) goToDraft(draft);
  });

  function deleteDraft(id) {
    const draft = D.get(kind, id);
    if (!draft) return;
    if (!confirm(`确定删除草稿「${draft.title || "未命名"}」吗？\n此操作不可撤销。`)) return;
    D.remove(kind, id);
    renderRecent();
    toast("已删除草稿");
  }

  // ---------------- 导入 ----------------

  $("start-import").addEventListener("click", () => $("home-file").click());

  $("home-file").addEventListener("change", async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    try {
      const raw = await D.readJSONFile(file);
      const detected = detectKind(raw);
      if (!detected) {
        throw new Error("无法识别文件类型：方案与记录都需要包含 steps（或旧版 segments）数组");
      }
      const payload = extractPayload(detected, raw);
      if (!payload) throw new Error("文件中没有找到有效的方案或记录数据");
      // 规划与记录结构互通：用户点了哪个入口就用哪个编辑器打开，除非文件类型不兼容
      const target = (kind === "plan" || kind === "record") ? kind : detected;
      const title = importTitle(target, payload, file.name);
      const draft = D.create(target, {
        title,
        city: payload.city || "",
        summary: D.summarize(target, payload),
        data: payload,
      });
      goToDraft(draft);
    } catch (err) {
      toast(`导入失败：${err.message}`);
    } finally {
      ev.target.value = "";
    }
  });

  /**
   * 识别 JSON 类型。规划与记录共用 steps 结构：
   * 有 kind 时以 kind 为准；否则任一段带起止时间（start_time / start）即视为记录。
   * 仍然兼容旧版记录的 segments 写法与 { trip: {...} } 包装。
   */
  function detectKind(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (raw.kind === "record" || raw.kind === "plan") return raw.kind;
    const steps = Array.isArray(raw.steps) ? raw.steps : (Array.isArray(raw.segments) ? raw.segments : null);
    if (steps) {
      const looksLikeRecord = steps.some((s) => s && (s.start_time || s.end_time || s.start || s.end));
      return looksLikeRecord ? "record" : "plan";
    }
    if (raw.trip && Array.isArray(raw.trip.steps)) return "plan";
    if (raw.data && typeof raw.data === "object") return detectKind(raw.data);
    return null;
  }

  function extractPayload(kindName, raw) {
    if (Array.isArray(raw.steps) || Array.isArray(raw.segments)) return raw;
    if (kindName === "plan" && raw.trip && Array.isArray(raw.trip.steps)) return raw.trip;
    if (raw.data && typeof raw.data === "object" && detectKind(raw.data) === kindName) return raw.data;
    return null;
  }

  function importTitle(kindName, payload, fileName) {
    const fromFile = String(fileName || "").replace(/\.json$/i, "").trim();
    const own = payload.name || payload.title;
    if (kindName === "plan") return own || fromFile || "我的运转方案";
    return own || fromFile || "我的运转记录";
  }

  function goToDraft(draft) {
    const page = draft.kind === "plan" ? "plan.html" : "record.html";
    location.href = `${page}?id=${encodeURIComponent(draft.id)}`;
  }

  // ---------------- 轻提示 ----------------

  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => { el.hidden = true; }, 2600);
  }

})();
