"use strict";

/* 数据工坊前端：上传 → 预览 → 可选 AI 复核 → 入库 → 数据更新进度。
   只通过新增的 /api/import/* 接口工作，不触碰原有检索与档案逻辑。 */
const W = {
  file: null,
  token: null,
  job: null,
  summary: null,
  rows: [],
  rowTotal: 0,
  filterStatus: "all",
  query: "",
  status: null,
  pollTimer: null,
  extItems: [],
  extData: {},
  extExpanded: {},
  extRunTimers: {},
  activeExtDetail: null,
  extNetworkFocus: [],
  extFocus: {},
  extFocusNameMaps: {},
  extFocusCardRenderers: {},
  extFocusChartRenderers: {},
};

function t(key, vars) {
  return window.MentorI18n ? window.MentorI18n.t(key, vars) : key;
}

function el(id) {
  return document.getElementById(id);
}

function esc(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / 1024 / 1024).toFixed(1) + " MB";
}

function setInline(message, kind) {
  const node = el("preview-status");
  node.textContent = message || "";
  node.className = "ws-inline-status" + (kind ? " " + kind : "");
}

async function api(url, options) {
  const response = await fetch(url, options || {});
  let data = null;
  try {
    data = await response.json();
  } catch (err) {
    data = null;
  }
  if (!response.ok) {
    const message = (data && data.error && data.error.message) || ("HTTP " + response.status);
    throw new Error(message);
  }
  return data || {};
}

function initTheme() {
  const forced = new URLSearchParams(window.location.search).get("theme");
  let theme = "";
  if (forced === "light" || forced === "dark") {
    theme = forced;
  } else {
    try {
      theme = localStorage.getItem("mentor-theme") || "";
    } catch (err) {
      theme = "";
    }
  }
  if (!theme) {
    theme = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark" : "light";
  }
  applyTheme(theme);
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelectorAll("[data-setting='theme']").forEach(row => {
    row.classList.toggle("active", row.dataset.value === theme);
  });
  document.querySelectorAll("[data-check]").forEach(check => {
    check.style.visibility = check.dataset.check === theme ? "visible" : "hidden";
  });
}

function toggleTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(next);
  try {
    localStorage.setItem("mentor-theme", next);
  } catch (err) {
    /* 本地存储不可用时忽略 */
  }
}

function chooseFile(file) {
  if (!file) return;
  W.file = file;
  el("drop-title").textContent = file.name;
  el("file-meta").textContent = formatBytes(file.size) + " · " + (file.type || "未知类型");
  el("preview-btn").disabled = false;
  setInline("", "");
}

async function loadStatus() {
  try {
    const data = await api("/api/import/status");
    W.status = data;
    const ai = data.ai || {};
    if (ai.available) {
      el("ai-status").textContent = t("workspace.aiReady", { model: ai.model || "AI" })
        + (ai.local_endpoint ? " · " + t("workspace.aiLocal", { base: ai.api_base }) : "");
      el("ai-toggle").disabled = false;
    } else {
      el("ai-status").textContent = t("workspace.aiUnavailable");
      el("ai-toggle").disabled = true;
      el("ai-toggle").checked = false;
    }
  } catch (err) {
    el("ai-status").textContent = t("workspace.aiUnavailable");
  }
}

function jobFrom(data) {
  return data.job || data;
}

function syncJobUrl(token) {
  try {
    const url = new URL(window.location.href);
    if (token) url.searchParams.set("job", token);
    else url.searchParams.delete("job");
    window.history.replaceState({}, "", url.toString());
  } catch (err) {
    /* 老浏览器不支持 URL 时忽略 */
  }
}

function initialJobToken() {
  try {
    const token = new URLSearchParams(window.location.search).get("job") || "";
    return /^[a-f0-9]{16}$/.test(token) ? token : "";
  } catch (err) {
    return "";
  }
}

function showReport(job) {
  el("report-card").classList.remove("hidden");
  el("report-file").textContent = (job.filename || "") + " · " + formatBytes(job.file_size || 0);
  el("export-link").href = "/api/import/jobs/" + job.token + "/export";
  const statusNode = el("report-status");
  if (statusNode) {
    statusNode.textContent = statusLabel(job.status || "preview");
    statusNode.className = "ws-report-status " + (job.status || "preview");
  }
  renderSummary(job.summary || W.summary || {});
  renderPipeline(job);
  const locked = ["applied", "applying"].includes(job.status);
  el("apply-btn").disabled = locked;
  el("ai-review-btn").disabled = locked || !(W.status && W.status.ai && W.status.ai.available);
  el("preview-btn").disabled = false;
}

function metricHtml(label, value, note, cls) {
  return `<div class="ws-metric ${cls || ""}"><span>${esc(label)}</span>` +
    `<strong>${esc(value)}</strong><em>${esc(note || "")}</em></div>`;
}

function renderSummary(summary) {
  const counts = summary.entity_counts || {};
  const ready = Number(summary.ready_rows || 0);
  const warnings = Number(summary.warning_rows || 0);
  const metrics = [
    [t("workspace.total"), summary.total_rows || 0,
      t("workspace.metricEntities", { t: counts.teacher || 0, p: counts.paper || 0 }), "accent"],
    [t("workspace.ready"), ready + warnings,
      t("workspace.metricReadyNote", { ready, warning: warnings }), ""],
    [t("workspace.warning"), warnings, t("workspace.metricWarningNote"), "warn"],
    [t("workspace.error"), summary.error_rows || 0, t("workspace.metricErrorNote"), "danger"],
    [t("workspace.duplicate"), summary.duplicate_rows || 0,
      t("workspace.metricDuplicateNote"), ""],
    [t("workspace.quality"), summary.quality_score || 0, "0–100", "accent"],
  ];
  el("metrics").innerHTML = metrics.map(item => metricHtml(...item)).join("");

  const entityRows = [
    ["teacher", t("workspace.mode.teacher"), counts.teacher || 0],
    ["paper", t("workspace.mode.paper"), counts.paper || 0],
    ["course", t("workspace.mode.course"), counts.course || 0],
    ["unknown", "待识别", counts.unknown || 0],
  ];
  const total = Math.max(1, summary.total_rows || 0);
  el("entity-bars").innerHTML = entityRows.map(([key, label, value]) => {
    const pct = Math.round(value / total * 100);
    return `<div class="ws-bar-row"><label title="${esc(label)}">${esc(label)}</label>` +
      `<div class="ws-bar-track"><i class="ws-bar-fill" style="width:${pct}%"></i></div>` +
      `<b>${value}</b></div>`;
  }).join("");

  const missing = (summary.missing_top || []).slice(0, 6);
  el("missing-bars").innerHTML = missing.length ? missing.map(item =>
    `<div class="ws-bar-row"><label title="${esc(item.field)}">${esc(item.field)}</label>` +
    `<div class="ws-bar-track"><i class="ws-bar-fill" style="width:${Math.min(100, item.missing_rate)}%;` +
    `background:var(--gold)"></i></div><b>${item.missing_rate}%</b></div>`
  ).join("") : `<p class="ws-muted">—</p>`;

  const issues = Object.entries(summary.issue_counts || {}).slice(0, 7);
  el("issue-list").innerHTML = issues.length ? issues.map(([message, count]) =>
    `<li><span>${esc(message)}</span><b>${count}</b></li>`
  ).join("") : `<li><span class="ws-muted">没有明显质量问题。</span></li>`;
}

function statusLabel(status) {
  return t("workspace.status." + status) !== "workspace.status." + status
    ? t("workspace.status." + status) : status;
}

function rowStatusLabel(status) {
  const map = {
    ready: "workspace.filterReady",
    warning: "workspace.filterWarning",
    error: "workspace.filterError",
    duplicate: "workspace.filterDuplicate",
  };
  return t(map[status] || "workspace.filterAll");
}

function entityLabel(entity) {
  const map = {
    teacher: "workspace.mode.teacher",
    paper: "workspace.mode.paper",
    course: "workspace.mode.course",
    unknown: null,
  };
  return map[entity] ? t(map[entity]) : "?";
}

function rowMain(row) {
  const clean = row.clean || {};
  if (row.entity_type === "teacher") {
    return {
      title: clean.name || t("workspace.unnamedTeacher"),
      sub: [clean.college, clean.title, clean.research_directions].filter(Boolean).join(" · "),
    };
  }
  if (row.entity_type === "paper") {
    return {
      title: clean.paper_title || t("workspace.unnamedPaper"),
      sub: [clean.teacher_name, clean.venue, clean.year].filter(Boolean).join(" · "),
    };
  }
  if (row.entity_type === "course") {
    return {
      title: clean.course_name || t("workspace.unnamedCourse"),
      sub: [clean.teacher_name, clean.course_code, clean.last_semester].filter(Boolean).join(" · "),
    };
  }
  return { title: t("workspace.unknownRow"), sub: Object.values(row.raw || {}).slice(0, 3).join(" · ") };
}

function issueSummary(row) {
  const issues = row.issues || [];
  const important = issues.find(item => item.level === "error") || issues.find(item => item.level === "warning");
  return important ? important.message : "";
}

function renderRows() {
  const body = el("rows-body");
  const rows = W.rows || [];
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="6" class="ws-muted">${esc(t("workspace.noRows"))}</td></tr>`;
  } else {
    body.innerHTML = rows.map(row => {
      const main = rowMain(row);
      const quality = Number(row.quality || 0);
      return `<tr data-row="${row.row_number}">` +
        `<td class="ws-row-num">${row.row_number}</td>` +
        `<td><span class="ws-type ${esc(row.entity_type)}">${esc(entityLabel(row.entity_type))}</span></td>` +
        `<td><span class="ws-status ${esc(row.status)}">${esc(rowStatusLabel(row.status))}</span></td>` +
        `<td><div class="ws-main">${esc(main.title)}</div><div class="ws-sub">${esc(main.sub)}</div></td>` +
        `<td class="ws-quality-cell"><span>${quality}</span><div class="ws-mini-track">` +
        `<i style="width:${Math.max(0, Math.min(100, quality))}%"></i></div></td>` +
        `<td class="ws-issue-text">${esc(issueSummary(row))}</td></tr>`;
    }).join("");
  }
  const count = el("table-count");
  count.textContent = rows.length
    ? `${rows.length} / ${W.rowTotal || rows.length}`
    : "";
  body.querySelectorAll("tr[data-row]").forEach(tr => {
    tr.addEventListener("click", () => {
      const number = Number(tr.dataset.row);
      const row = (W.rows || []).find(item => Number(item.row_number) === number);
      if (row) openDrawer(row);
    });
  });
}

async function fetchRows() {
  if (!W.token) return;
  const params = new URLSearchParams({
    limit: "300",
    offset: "0",
    status: W.filterStatus,
    entity: "all",
    q: W.query,
  });
  const data = await api("/api/import/jobs/" + W.token + "?" + params.toString());
  W.job = jobFrom(data);
  W.rows = data.rows || [];
  W.rowTotal = data.total || W.rows.length;
  if (W.job.summary) W.summary = W.job.summary;
  renderRows();
  showReport(W.job);
}

async function preview() {
  if (!W.file) {
    setInline("请先选择文件。", "error");
    return;
  }
  const button = el("preview-btn");
  button.disabled = true;
  button.textContent = t("workspace.previewing");
  setInline(t("workspace.previewing"), "");
  const form = new FormData();
  form.append("file", W.file);
  form.append("mode", el("mode-select").value);
  form.append("conflict", el("conflict-select").value);
  form.append("ai", el("ai-toggle").checked ? "1" : "0");
  try {
    const data = await api("/api/import/preview", { method: "POST", body: form });
    W.token = data.token;
    W.job = jobFrom(data);
    W.summary = data.summary || W.job.summary || {};
    W.rows = data.rows || [];
    W.rowTotal = W.summary.total_rows || W.rows.length;
    syncJobUrl(W.token);
    showReport(W.job);
    renderRows();
    if (data.ai_warning) {
      setInline(data.ai_warning, "error");
    } else {
      setInline(t("workspace.previewReady"), "ok");
    }
    await fetchRows();
    await loadHistory();
  } catch (err) {
    setInline(t("workspace.loadFailed", { msg: err.message }), "error");
  } finally {
    button.disabled = false;
    button.textContent = t("workspace.preview");
  }
}

async function aiReview() {
  if (!W.token) return;
  const button = el("ai-review-btn");
  button.disabled = true;
  button.textContent = "AI 复核中…";
  try {
    const data = await api("/api/import/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: W.token, mode: el("mode-select").value }),
    });
    W.job = jobFrom(data);
    W.summary = data.summary || W.job.summary || {};
    W.rows = data.rows || [];
    setInline(t("workspace.aiDone", { n: data.processed || 0 }), "ok");
    showReport(W.job);
    await fetchRows();
  } catch (err) {
    setInline(t("workspace.aiFailed", { msg: err.message }), "error");
  } finally {
    button.disabled = false;
    button.textContent = t("workspace.aiReview");
    showReport(W.job || {});
  }
}

async function applyRows() {
  if (!W.token || !W.job) return;
  const conflict = el("conflict-select").value;
  if (conflict !== "skip" && !window.confirm(t("workspace.confirmUpdate"))) return;
  if (!window.confirm(t("workspace.confirmApply"))) return;
  const button = el("apply-btn");
  button.disabled = true;
  button.textContent = t("workspace.writing");
  setInline(t("workspace.backingUp"), "");
  try {
    const data = await api("/api/import/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: W.token,
        conflict,
        start_pipeline: el("refresh-toggle").checked,
      }),
    });
    const totals = data.totals || {};
    setInline(t("workspace.applyDone", {
      t: (totals.teachers_inserted || 0) + (totals.teachers_updated || 0),
      p: (totals.papers_inserted || 0) + (totals.papers_updated || 0),
      c: (totals.courses_inserted || 0) + (totals.courses_updated || 0),
    }), "ok");
    if (data.failures && data.failures.length) {
      setInline((data.failures[0].message || "") + " · 其它失败行见接口返回。", "error");
    }
    W.job = Object.assign({}, W.job, {
      status: "applied",
      applied_counts: totals,
      pipeline_status: data.pipeline_status || "idle",
    });
    showReport(W.job);
    startPolling();
    await loadHistory();
  } catch (err) {
    setInline(t("workspace.applyFailed", { msg: err.message }), "error");
  } finally {
    button.disabled = false;
    button.textContent = t("workspace.apply");
  }
}

function renderPipeline(job) {
  const box = el("pipeline-box");
  const status = job.pipeline_status || "idle";
  if (status === "idle" && !(job.pipeline_steps || []).length) {
    box.className = "ws-pipeline hidden";
    box.innerHTML = "";
    return;
  }
  box.classList.remove("hidden");
  const steps = job.pipeline_steps || [];
  const headline = status === "done" ? t("workspace.pipelineDone")
    : status === "failed" ? t("workspace.pipelineFailed")
    : status === "running" ? "数据更新中…" : "等待更新…";
  box.innerHTML = `<div class="ws-muted">${esc(t("workspace.pipeline"))} · ${esc(headline)}</div>` +
    (job.error ? `<p class="ws-inline-status error">${esc(job.error)}</p>` : "") +
    steps.map(step => `<div class="ws-pipeline-step ${esc(step.status)}">` +
      `<span>${esc(step.label || step.name)}</span></div>`).join("");
}

function startPolling() {
  stopPolling();
  let ticks = 0;
  W.pollTimer = window.setInterval(async () => {
    ticks += 1;
    if (ticks > 120) {
      stopPolling();
      return;
    }
    try {
      const data = await api("/api/import/jobs/" + W.token + "?limit=1&status=all");
      W.job = jobFrom(data);
      renderPipeline(W.job);
      if (["done", "failed"].includes(W.job.pipeline_status)) {
        stopPolling();
        await loadHistory();
      }
    } catch (err) {
      /* 轮询失败不打扰用户，下一轮再试 */
    }
  }, 3000);
}

function stopPolling() {
  if (W.pollTimer) {
    window.clearInterval(W.pollTimer);
    W.pollTimer = null;
  }
}

function historyStatus(status) {
  const key = "workspace.status." + status;
  return t(key) !== key ? t(key) : status;
}

async function loadHistory() {
  try {
    const data = await api("/api/import/jobs?limit=12");
    const items = data.items || [];
    const box = el("history-list");
    if (!items.length) {
      box.innerHTML = `<p class="ws-muted">${esc(t("workspace.historyEmpty"))}</p>`;
      return;
    }
    box.innerHTML = items.map(item => {
      const totals = item.applied_counts || {};
      const inserted = (totals.teachers_inserted || 0) + (totals.papers_inserted || 0) +
        (totals.courses_inserted || 0);
      return `<div class="ws-history-row" data-token="${esc(item.token)}">` +
        `<div><div class="ws-history-file">${esc(item.filename)}</div>` +
        `<small>${esc(item.mode)} · ${esc(item.ai_enabled ? "AI" : t("workspace.ruleShort"))}</small></div>` +
        `<div><small>${esc(t("workspace.historyStatus"))}</small><br>${esc(historyStatus(item.status))}</div>` +
        `<div><small>${esc(t("workspace.historyRows"))}</small><br>${item.total_rows || 0}</div>` +
        `<div class="history-result"><small>${esc(t("workspace.historyResult"))}</small><br>` +
        `${inserted ? "+" + inserted : (totals.failed ? "失败 " + totals.failed : "—")}</div>` +
        `<div class="history-time"><small>${esc(t("workspace.historyTime"))}</small><br>` +
        `${esc(item.created_at || "")}</div></div>`;
    }).join("");
    box.querySelectorAll(".ws-history-row").forEach(row => {
      row.addEventListener("click", () => openJob(row.dataset.token));
    });
  } catch (err) {
    /* 历史加载失败不影响当前导入 */
  }
}

async function openJob(token) {
  try {
    const data = await api("/api/import/jobs/" + token + "?limit=300&status=all");
    W.token = token;
    W.job = jobFrom(data);
    W.summary = W.job.summary || {};
    W.rows = data.rows || [];
    W.rowTotal = data.total || W.rows.length;
    syncJobUrl(token);
    el("mode-select").value = W.job.mode || "auto";
    el("conflict-select").value = W.job.conflict || "skip";
    showReport(W.job);
    renderRows();
    if (W.job.pipeline_status === "running" || W.job.pipeline_status === "queued") {
      startPolling();
    }
    window.scrollTo({ top: el("report-card").offsetTop - 80, behavior: "smooth" });
  } catch (err) {
    syncJobUrl("");
    setInline(t("workspace.loadFailed", { msg: err.message }), "error");
  }
}

function kvTable(data, entity) {
  const entries = Object.entries(data || {}).filter(([key]) => !String(key).startsWith("_"));
  if (!entries.length) return `<p class="ws-muted">—</p>`;
  return `<div class="ws-kv">` + entries.map(([key, value]) => {
    const shown = value === null || value === undefined || value === "" ? "—" : String(value);
    return `<div class="k">${esc(key)}</div><div class="v ${shown === "—" ? "is-empty" : ""}">${esc(shown)}</div>`;
  }).join("") + `</div>`;
}

function openDrawer(row) {
  const main = rowMain(row);
  const issues = row.issues || [];
  const changes = row.changes || [];
  const duplicate = row.duplicate;
  el("drawer-title").textContent = t("workspace.detailTitle") + " · " + row.row_number;
  el("drawer-content").innerHTML =
    `<div class="ws-drawer-section"><h3>${esc(t("workspace.content"))}</h3>` +
    `<p class="ws-main">${esc(main.title)}</p><p class="ws-sub">${esc(main.sub)}</p>` +
    `<div class="ws-issue-pill ${esc(row.status)}">${esc(rowStatusLabel(row.status))} · ${esc(row.quality || 0)}</div>` +
    (duplicate ? `<div class="ws-issue-pill warning">重复：${esc(duplicate.message || ("ID " + duplicate.id))}</div>` : "") +
    `</div>` +
    `<div class="ws-drawer-section"><h3>${esc(t("workspace.rowIssues"))}</h3>` +
    (issues.length ? issues.map(item =>
      `<div class="ws-issue-pill ${esc(item.level)}">${esc(item.field)} · ${esc(item.message)}</div>`
    ).join("") : `<p class="ws-muted">—</p>`) + `</div>` +
    `<div class="ws-drawer-section"><h3>${esc(t("workspace.clean"))}</h3>` +
    kvTable(row.clean || {}, row.entity_type) + `</div>` +
    `<div class="ws-drawer-section"><h3>${esc(t("workspace.raw"))}</h3>` +
    kvTable(row.raw || {}, row.entity_type) + `</div>` +
    `<div class="ws-drawer-section"><h3>${esc(t("workspace.changes"))}</h3>` +
    (changes.length ? changes.map(change =>
      `<div class="ws-change"><b>${esc(change.field)}</b><span class="before">${esc(change.before)}</span>` +
      `<span class="after">${esc(change.after)}</span></div>`
    ).join("") : `<p class="ws-muted">${esc(t("workspace.noChanges"))}</p>`) + `</div>`;
  el("row-drawer").classList.remove("hidden");
}

function closeDrawer() {
  el("row-drawer").classList.add("hidden");
}

function bind() {
  const input = el("file-input");
  const drop = el("drop-zone");
  drop.addEventListener("click", () => input.click());
  drop.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      input.click();
    }
  });
  input.addEventListener("change", () => chooseFile(input.files[0]));
  ["dragenter", "dragover"].forEach(name => {
    drop.addEventListener(name, event => {
      event.preventDefault();
      drop.classList.add("dragover");
    });
  });
  ["dragleave", "drop"].forEach(name => {
    drop.addEventListener(name, event => {
      event.preventDefault();
      drop.classList.remove("dragover");
    });
  });
  drop.addEventListener("drop", event => {
    const file = event.dataTransfer.files && event.dataTransfer.files[0];
    chooseFile(file);
  });

  el("preview-btn").addEventListener("click", preview);
  el("ai-review-btn").addEventListener("click", aiReview);
  el("apply-btn").addEventListener("click", applyRows);
  el("row-filter").addEventListener("click", event => {
    const button = event.target.closest("[data-status]");
    if (!button) return;
    el("row-filter").querySelectorAll("button").forEach(item => item.classList.remove("active"));
    button.classList.add("active");
    W.filterStatus = button.dataset.status;
    fetchRows();
  });
  let searchTimer = null;
  el("row-search").addEventListener("input", event => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      W.query = event.target.value.trim();
      fetchRows();
    }, 260);
  });
  el("row-drawer").addEventListener("click", event => {
    if (event.target.closest("[data-close-drawer]")) closeDrawer();
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") closeDrawer();
  });
}

/* ── 顶部设置菜单 ────────────────────────────────────────────────────── */

function initTopMenu() {
  const btn = el("topmenu-btn");
  const dropdown = el("topmenu-dropdown");
  if (!btn || !dropdown) return;

  function closeMenu() {
    dropdown.classList.add("hidden");
    btn.setAttribute("aria-expanded", "false");
  }

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpen = !dropdown.classList.contains("hidden");
    dropdown.classList.toggle("hidden", isOpen);
    btn.setAttribute("aria-expanded", String(!isOpen));
    if (!isOpen) syncMenuChecks();
  });

  document.addEventListener("click", (e) => {
    if (!dropdown.contains(e.target) && e.target !== btn) closeMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMenu();
  });

  function syncMenuChecks() {
    const theme = document.documentElement.dataset.theme || "light";
    document.querySelectorAll("[data-setting='theme']").forEach(row => {
      row.classList.toggle("active", row.dataset.value === theme);
      const check = row.querySelector(".ws-check");
      if (check) check.style.visibility = row.dataset.value === theme ? "visible" : "hidden";
    });
    document.querySelectorAll("[data-setting='lang']").forEach(row => {
      const current = (window.MentorI18n && window.MentorI18n.getLang && window.MentorI18n.getLang()) || "zh";
      row.classList.toggle("active", row.dataset.value === current);
      const check = row.querySelector(".ws-check");
      if (check) check.style.visibility = row.dataset.value === current ? "visible" : "hidden";
    });
  }

  dropdown.querySelectorAll("[data-setting='theme']").forEach(row => {
    row.addEventListener("click", () => {
      const next = row.dataset.value;
      if (next !== document.documentElement.dataset.theme) {
        applyTheme(next);
        try { localStorage.setItem("mentor-theme", next); } catch (err) {}
      }
      closeMenu();
    });
  });

  dropdown.querySelectorAll("[data-setting='lang']").forEach(row => {
    row.addEventListener("click", () => {
      const lang = row.dataset.value;
      if (window.MentorI18n && window.MentorI18n.setLang) {
        window.MentorI18n.setLang(lang);
      }
      closeMenu();
    });
  });

  const settingsBtn = el("topmenu-settings");
  if (settingsBtn) {
    settingsBtn.addEventListener("click", () => {
      closeMenu();
      const orig = el("settings-btn");
      if (orig) orig.click();
    });
  }
}

/* ── 数据挖掘扩展页签 ────────────────────────────────────────────────── */

function initTabs() {
  const tabs = document.querySelectorAll(".ws-tab");
  tabs.forEach(tab => {
    tab.addEventListener("click", () => {
      tabs.forEach(t => { t.classList.remove("active"); t.setAttribute("aria-selected", "false"); });
      tab.classList.add("active");
      tab.setAttribute("aria-selected", "true");
      const name = tab.dataset.tab;
      document.querySelectorAll(".ws-tab-panel").forEach(p => p.classList.add("hidden"));
      const panel = document.getElementById("panel-" + name);
      if (panel) panel.classList.remove("hidden");
      if (name === "extensions" && !W.extItems.length) {
        loadExtensions();
      }
    });
  });
}

async function loadExtensions() {
  try {
    const data = await api("/api/extensions");
    W.extItems = data.items || [];
    renderExtCards();
  } catch (err) {
    el("extensions-grid").innerHTML = `<p class="ws-inline-status error">加载失败：${esc(err.message)}</p>`;
  }
}

function formatExtMetric(value) {
  if (typeof value === "string" && /^\d{4,}$/.test(value)) {
    return Number(value).toLocaleString("zh-CN");
  }
  return value;
}

const EXT_METHODS = {
  entity_resolution: {
    title: "先判断“同名”是不是同一个人，再检查字段之间是否自相矛盾",
    why: "导库之后最先要解决的不是“看多少条”，而是“这些记录能不能信”。实体消歧负责把重名候选拆开，数据质量检测负责把自相矛盾的字段找出来，避免后续推荐把两个人或两份错误数据混在一起。",
    how: [
      "用姓名、拼音、学院和研究方向比对，识别重名候选。",
      "规则扫描 H 指数与论文数、引用缺失、年份异常等 7 类字段矛盾。",
      "按影响面和修复难度生成修复计划，而不是只列问题。",
    ],
    read: [
      "重名组数代表消歧工作量，重名涉及人数代表影响范围。",
      "质量问题的 count / ratio 看影响面，高优先级修复项应先处理。",
    ],
    limit: "规则只能发现已定义的矛盾，不能证明全库真实；重名判定仍需要人工确认。",
  },
  graph_embeddings: {
    title: "把合作关系压成一张“相似度地图”，用来找相似导师和网络关键人",
    why: "图嵌入不直接给教师打分。它回答的是：谁在合作网络里连接最多、谁连接不同团队、谁在库内没有合作关系，以及哪些教师的研究网络位置相近、可以作为推荐候选。",
    how: [
      "在合作网络上做随机游走采样，再用 SVD 把每个节点压成 32 维向量。",
      "向量距离越近，说明合作结构和网络位置越相似。",
      "对度、介数、PageRank 做 Z-score，标记枢纽、桥梁、高影响和孤立节点。",
    ],
    read: [
      "枢纽=合作多；桥梁=跨团队；高影响=邻居质量高；孤立=库内没有合作记录，不等于水平低。",
      "“相似教师”是推荐候选，不是结论；还要结合方向、招生名额和人工判断。",
    ],
    limit: "合作网络只来自库内论文，跨校合作、新教师和缺失署名会被低估；嵌入相似不是因果。",
  },
  direction_shift: {
    title: "用变点和文本距离，判断研究方向是不是真的发生了结构性变化",
    why: "一位教师近年论文变少，可能是减产，也可能是转向。这个模块把“发表节奏变化”和“研究文本变化”分开看，帮助判断哪些人值得进一步人工了解。",
    how: [
      "按年份统计论文量，用 PELT / Binary Segmentation 找发表节奏的变点。",
      "把早期和近期论文摘要转成 TF-IDF 向量，计算余弦距离。",
      "同时输出变点年份、变点数量和文本漂移等级。",
    ],
    read: [
      "变点年份是发表节奏发生变化的年份，不等于转向年份。",
      "余弦距离越大，早期与近期文本越不像；显著漂移优先人工复核。",
    ],
    limit: "依赖年份和摘要质量；小样本教师不稳定；方向变化不等于学术转向。",
  },
  cold_start: {
    title: "让论文少的新教师，借合作者网络得到一个更合理的初始分",
    why: "新教师论文少，单靠论文指标容易被埋没。PageRank 传播把合作者的信号沿网络传过来，用来缓解冷启动，而不是替代真实成果。",
    how: [
      "在合作网络上做 2 跳 PageRank 传播，衰减系数 alpha=0.85。",
      "对比原始分与传播分，计算每位教师的提升幅度。",
      "只对论文少于 3 篇的教师启用冷启动补充。",
    ],
    read: [
      "提升大表示合作者网络提供了较强信号。",
      "传播分是补充分，不应覆盖论文、项目等硬证据。",
    ],
    limit: "合作者少或网络孤立的教师提升有限；可能放大名校和大团队优势。",
  },
  network_centrality: {
    title: "从四个角度看合作网络：谁连接多、谁最像桥、谁离所有人最近",
    why: "同一个合作网络，度中心性看“认识多少人”，介数中心性看“多少最短路径经过他”，PageRank 看“被谁连接”，接近中心性看“到所有人有多近”。四个指标合起来，才能区分活跃者和结构关键人。",
    how: [
      "构建教师合作网络，计算度、介数、PageRank 和接近中心性。",
      "报告保存全部 729 位教师的四项指标，可逐个指定对比；散点默认只画 Top 15 并集作参照。",
      "用桥接边检测找出连接不同社区的教师。",
      "统计网络密度、平均度和连通分量，判断整体连通程度。",
    ],
    read: [
      "度高=合作多；介数高=跨团队通道；PageRank 高=被重要节点连接。",
      "桥梁节点通常是跨学院、跨团队合作的关键联系人。",
    ],
    limit: "只反映库内合作，不反映学术质量；大团队天然占优。",
  },
  shap: {
    title: "解释排序模型为什么把某位教师排在前面，而不是只给一个分数",
    why: "推荐结果如果只给排名，用户无法判断模型是否合理。SHAP 把一次排序拆成各个特征的加减分，既看全局最重要的特征，也看单条查询里谁在推高、谁在拉低。",
    how: [
      "对学习排序模型计算 SHAP 值。",
      "用 Mean |SHAP| 排全局特征重要性。",
      "对每条查询列出正负贡献，解释这次排序是怎么形成的。",
    ],
    read: [
      "条形越长，特征对排序影响越大；正贡献推高排名，负贡献拉低排名。",
      "局部解释描述模型行为，不证明因果关系。",
    ],
    limit: "相关特征会分摊贡献；SHAP 不能说明“因为 A 所以这位教师一定更好”。",
  },
  pca: {
    title: "把 5 个画像指标压成一张二维地图，看教师群体和学院差异",
    why: "PCA 不负责给单个教师排名。它回答的是：教师画像主要由哪几股力量拉开？哪些学院的教师更像？二维图用于看群体结构，帮助理解后面的评分和推荐为什么会出现差异。",
    how: [
      "先把论文数、引用量、H 指数、荣誉数、是否博导标准化。",
      "做主成分分解，保留解释方差最多的 PC1 和 PC2。",
      "按学院计算二维质心和组内标准差，画出分布范围。",
    ],
    read: [
      "点越近，画像越相似；学院椭圆重叠说明群体差异不是一刀切。",
      "PC1 高分大致对应科研产出体量，PC2 高分更多由荣誉和博导身份驱动。",
    ],
    limit: "前两主成分只解释一部分方差，二维图会丢失剩余信息；学院质心不是个体标签。",
  },
  anomaly_detection: {
    title: "找出画像明显偏离群体的教师，并说明偏离在哪些字段",
    why: "异常检测用于发现“值得看一眼”的记录：可能是顶尖学者，也可能是数据缺失或录入错误。它的价值是排序排查优先级，不是直接给人下结论。",
    how: [
      "用 IsolationForest 对论文、引用、H 指数、课程、评分等画像特征打分。",
      "分数越低越异常，同时输出最极端的特征。",
      "把极端特征和缺失情况翻译成可读原因。",
    ],
    read: [
      "先看原因，再看人；异常不等于错误，更不等于水平差。",
      "引用极高、荣誉极多导致的异常，通常是真异常值而非脏数据。",
    ],
    limit: "样本量和特征偏态会影响结果；不能直接用于处罚、淘汰或否定教师。",
  },
  kg_search: {
    title: "比较词法检索、主题模型和知识图谱扩展，判断多跳关系是否真的有用",
    why: "导师搜索不能只看关键词命中。知识图谱把教师、论文、主题、课程连起来，多跳扩展可以找到“方向相关但字面不重合”的导师。这个模块用离线 NDCG 判断融合是否比 BM25 更好。",
    how: [
      "BM25F 负责词法召回，主题模型负责语义相近，知识图谱负责多跳关系扩展。",
      "三路结果按权重融合，得到最终排序。",
      "用标注查询计算 NDCG@10，并与 BM25 基线逐条对比。",
    ],
    read: [
      "融合 NDCG 高于 BM25，说明图谱扩展有增益；逐查询看稳定性，不能只看平均。",
      "权重条表示三路信号的相对贡献，不是模型参数的重要性证明。",
    ],
    limit: "查询集和标注规模有限；离线指标不代表线上满意度。",
  },
};

const EXT_CHART_COLORS = {
  accent: "#2f6f68",
  gold: "#b7893b",
  danger: "#a44a3f",
  blue: "#4e6e8e",
  muted: "#8b948e",
  other: "#b6bdb8",
};

function extTakeaway(moduleId, data) {
  if (!data || typeof data !== "object") return "";
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  if (moduleId === "entity_resolution") {
    const collisions = data.name_collisions || [];
    const issues = Object.values(data.quality_issues || {});
    const total = issues.reduce((s, v) => s + num(v && v.count), 0);
    const high = (data.fix_plan || []).filter(p => p.priority === "高").length;
    return `发现 ${collisions.length} 组重名、${total.toLocaleString("zh-CN")} 条字段质量问题；其中 ${high} 项为高优先级修复。`;
  }
  if (moduleId === "graph_embeddings") {
    const emb = data.embedding || {};
    const anom = data.anomalies || {};
    const hubNames = (anom.hub || []).slice(0, 3).map(x => x.name).filter(Boolean).join("、");
    return `${num(emb.n_nodes)} 位教师、${num(anom.n_edges)} 条合作边；${hubNames || "暂无"}位列枢纽榜，孤立节点 ${(anom.isolated || []).length} 个。`;
  }
  if (moduleId === "direction_shift") {
    const cp = data.changepoints || {};
    const drift = data.text_drift || {};
    return `${num(cp.with_changepoint)} / ${num(cp.total_eligible)} 位教师检测到发表节奏变点；${num(drift.significant)} 位出现显著文本漂移。`;
  }
  if (moduleId === "cold_start") {
    const p = data.params || {};
    const s = data.summary || {};
    const rows = data.cold_start_teachers || [];
    const maxDelta = rows.reduce((m, t) => Math.max(m, num(t.delta)), 0);
    return `${num(p.n_cold_start)} 位冷启动教师中 ${num(p.n_with_collab)} 位有合作者；最大提升 +${maxDelta.toFixed(1)}，平均提升 +${num(s.avg_delta).toFixed(1)}。`;
  }
  if (moduleId === "network_centrality") {
    const g = data.graph || {};
    const bridge = (data.bridges || [])[0];
    return `${num(g.nodes)} 个节点、${num(g.edges)} 条边、${num(data.communities)} 个社区；${bridge && bridge.name ? bridge.name + " 的介数最高，是典型桥梁。" : "暂无桥梁节点。"}`;
  }
  if (moduleId === "shap") {
    const fi = data.feature_importance || [];
    const local = data.local_explanations || [];
    const topLocal = local[0] && (local[0].contributions || []).slice().sort((a, b) => Math.abs(num(b.shap)) - Math.abs(num(a.shap)))[0];
    return `${fi[0] ? fi[0].feature + " 是全局最重要特征；" : ""}${topLocal ? "首条查询中 " + topLocal.feature + " 贡献 " + (num(topLocal.shap) >= 0 ? "+" : "") + num(topLocal.shap).toFixed(2) + "。" : ""}`;
  }
  if (moduleId === "pca") {
    const cum = data.cumulative_variance_ratio || [];
    const pc1 = (data.components || {}).PC1 || {};
    const loadings = Object.entries(pc1.loadings || {}).sort((a, b) => Math.abs(num(b[1])) - Math.abs(num(a[1]))).slice(0, 3).map(([k]) => k);
    return `前两主成分解释 ${(num(cum[1]) * 100).toFixed(1)}%；PC1 主要由 ${loadings.join("、") || "画像指标"} 驱动。`;
  }
  if (moduleId === "anomaly_detection") {
    const items = Array.isArray(data) ? data : (data.items || []);
    const top = items[0];
    return `${items.length} 位异常教师${top ? "；" + top.name + " 的极端字段是 " + (top.top_extreme_features || []).slice(0, 2).join("、") : ""}。`;
  }
  if (moduleId === "kg_search") {
    const s = data.summary || {};
    const bm25 = num((s.bm25 || {}).ndcg10);
    const hybrid = num((s.hybrid_3 || {}).ndcg10);
    return `融合 NDCG@10 = ${hybrid.toFixed(3)}，BM25 = ${bm25.toFixed(3)}，增益 ${hybrid - bm25 >= 0 ? "+" : ""}${(hybrid - bm25).toFixed(3)}。`;
  }
  return "";
}

function extMethodBrief(moduleId, data) {
  const m = EXT_METHODS[moduleId];
  if (!m) return "";
  const take = extTakeaway(moduleId, data);
  return `<section class="ws-ext-method">` +
    `<div class="ws-ext-method-lead">` +
      `<span class="ws-ext-kicker">方法说明</span>` +
      `<h3>${esc(m.title)}</h3>` +
      `<p>${esc(m.why)}</p>` +
      (take ? `<div class="ws-ext-insight"><span>本次结果</span>${esc(take)}</div>` : "") +
    `</div>` +
    `<div class="ws-ext-method-grid">` +
      `<div><span>怎么做</span><ul>` + m.how.map(x => `<li>${esc(x)}</li>`).join("") + `</ul></div>` +
      `<div><span>怎么读</span><ul>` + m.read.map(x => `<li>${esc(x)}</li>`).join("") + `</ul></div>` +
      `<div><span>边界</span><p>${esc(m.limit)}</p></div>` +
    `</div>` +
  `</section>`;
}

function extKpis(items) {
  return `<div class="ws-ext-kpis">` + items.map(([label, value, note, cls]) =>
    `<div class="ws-ext-kpi ${cls || ""}"><span>${esc(label)}</span><strong>${esc(String(value ?? "—"))}</strong>` +
    (note ? `<small>${esc(note)}</small>` : "") + `</div>`
  ).join("") + `</div>`;
}

function extChartLegend(items) {
  if (!items || !items.length) return "";
  return `<div class="ws-ext-chart-legend">` + items.map(([label, color, meta]) =>
    `<span><i style="background:${color}"></i>${esc(label)}${meta ? ` <b>${esc(meta)}</b>` : ""}</span>`
  ).join("") + `</div>`;
}

function extChartCard(title, subtitle, body, opts = {}) {
  return `<section class="ws-ext-section ws-ext-chart-card">` +
    `<div class="ws-ext-section-head"><div><h3>${esc(title)}</h3><p>${esc(subtitle)}</p></div>` +
      (opts.meta ? `<span class="ws-ext-section-meta">${esc(opts.meta)}</span>` : "") +
    `</div>` +
    `<div class="ws-ext-chart-wrap">${body}</div>` +
    (opts.legend ? extChartLegend(opts.legend) : "") +
    (opts.note ? `<p class="ws-ext-note">${esc(opts.note)}</p>` : "") +
  `</section>`;
}

/* ── 通用教师聚焦组件（6 个模块共用）───────────────────────────── */
function extFocusInput(moduleId) {
  const id = `ws-ext-focus-input-${moduleId}`;
  const listId = `ws-ext-focus-list-${moduleId}`;
  return `<div class="ws-ext-focus-controls">` +
    `<input id="${id}" list="${listId}" type="text" placeholder="输入或选择教师姓名（1-5 人）" autocomplete="off">` +
    `<datalist id="${listId}"></datalist>` +
    `<button type="button" class="btn btn-primary" data-ext-focus-add="${moduleId}">加入对比</button>` +
    `<button type="button" class="btn btn-ghost" data-ext-focus-clear="${moduleId}">清空</button>` +
    `<span class="ws-ext-focus-msg" id="ws-ext-focus-status-${moduleId}" aria-live="polite"></span>` +
    `</div>`;
}

function extFocusChips(moduleId, items) {
  return `<div class="ws-ext-focus-chips">` +
    (items.length ? items.map((it, i) =>
      `<span class="ws-ext-focus-chip" title="${esc(it.name)}">${esc(it.name)}` +
      (it.college ? ` · ${esc(it.college)}` : "") +
      `<button type="button" data-ext-focus-remove="${moduleId}" data-idx="${i}">×</button></span>`
    ).join("") : `<span class="ws-ext-focus-empty">尚未指定教师，可输入姓名查看任意教师指标</span>`) +
    `</div>`;
}

function extFocusCards(items, renderCard) {
  if (!items.length) return "";
  return `<div class="ws-ext-focus-cards">` +
    items.map(it => renderCard(it)).join("") +
    `</div>`;
}

function extFocusSection(moduleId, items, renderCard, opts = {}) {
  return `<section class="ws-ext-section ws-ext-focus" id="ws-ext-focus-${moduleId}">` +
    `<div class="ws-ext-section-head"><div><h3>${esc(opts.title || "教师聚焦")}</h3>` +
    (opts.subtitle ? `<p>${esc(opts.subtitle)}</p>` : "") +
    `</div>` +
    (opts.meta ? `<span class="ws-ext-section-meta">${esc(opts.meta)}</span>` : "") +
    `</div>` +
    extFocusInput(moduleId) +
    `<div class="ws-ext-focus-chips" id="ws-ext-focus-chips-${moduleId}">${extFocusChips(moduleId, items)}</div>` +
    `<div id="ws-ext-focus-cards-${moduleId}">${extFocusCards(items, renderCard)}</div>` +
    `</section>`;
}

function extFocusCardHtml(label, value, sub, cls) {
  return `<div class="ws-ext-focus-metric ${cls || ""}">` +
    `<span>${esc(label)}</span><strong>${esc(value)}</strong>` +
    (sub ? `<em>${esc(sub)}</em>` : "") + `</div>`;
}

function extFocusEmpty() {
  return `<p class="ws-ext-focus-empty-msg">指定教师后，此处将展示该教师的指标卡片。</p>`;
}

/* 解析输入：支持"姓名"、"姓名（学院）"、"姓名(学院)"、"姓名（学院"（缺右括号）、"姓名·学院"
   返回 {matches: [{id,name,college}], ambiguous: 1|0, name: 原始输入} */
function extFocusParseInput(raw, namesByCollege) {
  const original = String(raw || "").trim();
  if (!original) return { matches: [], ambiguous: 0, name: "" };
  const findByName = (nm) => {
    const out = [];
    for (const [, t] of namesByCollege) { if (t.name === nm) out.push(t); }
    return out;
  };
  // 先尝试整体精确匹配（最常见）
  let all = findByName(original);
  let core = original, collegeHint = "";
  if (all.length === 0) {
    // 兼容全/半角括号、缺省右括号、以及 · 丨 | 分隔
    const s = original.replace(/[）)]\s*$/, "").trim();
    const idx = s.search(/[（(·丨|]/);
    if (idx > 0) {
      core = s.slice(0, idx).trim();
      collegeHint = s.slice(idx + 1).replace(/[）)]/g, "").trim();
    } else {
      core = s.trim();
    }
    all = findByName(core);
  }
  if (all.length === 0) return { matches: [], ambiguous: 0, name: original };
  if (collegeHint) {
    const withHint = all.filter(t => t.college &&
      (t.college === collegeHint || t.college.includes(collegeHint) || collegeHint.includes(t.college)));
    if (withHint.length) return { matches: withHint, ambiguous: withHint.length > 1 ? 1 : 0, name: original };
  }
  return { matches: all, ambiguous: all.length > 1 ? 1 : 0, name: original };
}

/* 构建 namesByCollege map：从各模块数据中收集 {id: {name, college}} */
function extBuildNameMap(data, moduleId) {
  const map = new Map();
  const push = (tid, name, college) => {
    if (!tid || !name) return;
    if (!map.has(tid)) map.set(tid, { id: tid, name, college: college || "" });
  };
  if (moduleId === "graph_embeddings") {
    const emb = (data && data.embedding) || {};
    const allNodes = emb.all_nodes || {};
    const anom = (data && data.anomalies) || {};
    const list = [
      ...(anom.hub || []), ...(anom.bridge || []), ...(anom.influencer || []), ...(anom.isolated || [])
    ];
    list.forEach(t => push(t.id, t.name, t.college));
    for (const [idStr, vec] of Object.entries(allNodes)) {
      if (!map.has(Number(idStr))) map.set(Number(idStr), { id: Number(idStr), name: "#" + idStr, college: "" });
    }
  } else if (moduleId === "pca") {
    ((data && data.all_teachers) || []).forEach(t => push(t.id, t.name, t.college));
  } else if (moduleId === "anomaly_detection") {
    const all = (data && data.all_scores) || (Array.isArray(data) ? data : []);
    all.forEach(t => push(t.teacher_id, t.name, t.college));
  } else if (moduleId === "direction_shift") {
    const cp = ((data && data.changepoints) || {}).all || [];
    const td = ((data && data.text_drift) || {}).all || [];
    cp.forEach(t => push(t.teacher_id, t.name, ""));
    td.forEach(t => push(t.teacher_id, t.name, ""));
  } else if (moduleId === "cold_start") {
    ((data && data.all_teachers) || []).forEach(t => push(t.id, t.name, t.college));
  } else if (moduleId === "shap") {
    ((data && data.all_teachers) || []).forEach(t => push(t.teacher_id, t.name, ""));
  }
  return map;
}

/* 根据 moduleId 取聚焦教师在该模块的数据 */
function extFocusResolve(moduleId, data, focusIds) {
  const out = [];
  const idSet = new Set(focusIds);
  if (moduleId === "graph_embeddings") {
    const emb = (data && data.embedding) || {};
    const allNodes = emb.all_nodes || {};
    const anom = (data && data.anomalies) || {};
    const infoMap = new Map();
    [
      ...((anom.hub || []).map(t => ({ t, cls: "hub" }))),
      ...((anom.bridge || []).map(t => ({ t, cls: "bridge" }))),
      ...((anom.influencer || []).map(t => ({ t, cls: "influencer" }))),
      ...((anom.isolated || []).map(t => ({ t, cls: "isolated" }))),
    ].forEach(({ t, cls }) => {
      if (!infoMap.has(t.id)) infoMap.set(t.id, { id: t.id, name: t.name, college: t.college, cls, ...t });
    });
    focusIds.forEach(tid => {
      const info = infoMap.get(tid) || { id: tid, name: "#" + tid, college: "", cls: "" };
      const vec = allNodes[String(tid)];
      out.push({ ...info, vector: vec || null });
    });
  } else if (moduleId === "pca") {
    const map = new Map(((data && data.all_teachers) || []).map(t => [t.id, t]));
    focusIds.forEach(tid => {
      const t = map.get(tid);
      out.push(t ? { ...t } : { id: tid, name: "#" + tid, pc: null, feat: null });
    });
  } else if (moduleId === "anomaly_detection") {
    const all = (data && data.all_scores) || (Array.isArray(data) ? data : []);
    const map = new Map(all.map(t => [t.teacher_id, t]));
    focusIds.forEach(tid => {
      const t = map.get(tid);
      out.push(t ? { ...t } : { teacher_id: tid, name: "#" + tid, score: null, label: null, z_top: [] });
    });
  } else if (moduleId === "direction_shift") {
    const cp = new Map(((data && data.changepoints) || {}).all.map(t => [t.teacher_id, t]));
    const td = new Map(((data && data.text_drift) || {}).all.map(t => [t.teacher_id, t]));
    focusIds.forEach(tid => {
      const c = cp.get(tid), d = td.get(tid);
      out.push({
        id: tid,
        name: (c || d || {}).name || ("#" + tid),
        changepoint: c || null,
        drift: d && d.drift ? d : null,
      });
    });
  } else if (moduleId === "cold_start") {
    const map = new Map(((data && data.all_teachers) || []).map(t => [t.id, t]));
    focusIds.forEach(tid => {
      const t = map.get(tid);
      out.push(t ? { ...t } : { id: tid, name: "#" + tid, original_score: null, propagated_score: null, delta: null, n_collaborators: 0, is_cold_start: 0 });
    });
  } else if (moduleId === "shap") {
    const map = new Map(((data && data.all_teachers) || []).map(t => [t.teacher_id, t]));
    focusIds.forEach(tid => {
      const t = map.get(tid);
      out.push(t ? { ...t } : { teacher_id: tid, name: "#" + tid, avg_prediction: null, top_contributions: [], contributions: [] });
    });
  }
  return out;
}

/* 更新聚焦 chips + cards（不重绘整页） */
function extSyncFocus(moduleId, data, renderCard) {
  const ids = (W.extFocus[moduleId] || []).map(t => t.id);
  const chipsEl = el("ws-ext-focus-chips-" + moduleId);
  const cardsEl = el("ws-ext-focus-cards-" + moduleId);
  if (!chipsEl || !cardsEl) return;
  const focusItems = extFocusResolve(moduleId, data, ids);
  chipsEl.innerHTML = extFocusChips(moduleId, W.extFocus[moduleId] || []);
  cardsEl.innerHTML = focusItems.length ? extFocusCards(focusItems, renderCard) : extFocusEmpty();
  // 重绘图表（让红点显示）
  const chartEl = el("ws-ext-focus-chart-" + moduleId);
  if (chartEl && W.extData[moduleId]) {
    const renderer = W.extFocusChartRenderers && W.extFocusChartRenderers[moduleId];
    if (renderer) chartEl.innerHTML = renderer(W.extData[moduleId], focusItems);
  }
  // 重绑事件
  bindExtFocusEvents(moduleId);
}

function bindExtFocusEvents(moduleId) {
  const chipsEl = el("ws-ext-focus-chips-" + moduleId);
  if (chipsEl) {
    chipsEl.querySelectorAll("[data-ext-focus-remove]").forEach(btn => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.idx);
        W.extFocus[moduleId] = (W.extFocus[moduleId] || []).filter((_, i) => i !== idx);
        extSyncFocus(moduleId, W.extData[moduleId], W.extFocusCardRenderers && W.extFocusCardRenderers[moduleId]);
      };
    });
  }
  const statusEl = el("ws-ext-focus-status-" + moduleId);
  if (!statusEl) return;
  const input = el("ws-ext-focus-input-" + moduleId);
  const addBtn = document.querySelector(`[data-ext-focus-add="${moduleId}"]`);
  const clearBtn = document.querySelector(`[data-ext-focus-clear="${moduleId}"]`);
  if (input && addBtn) {
    addBtn.onclick = () => {
      const namesByCollege = W.extFocusNameMaps[moduleId] || new Map();
      const parsed = extFocusParseInput(input.value, namesByCollege);
      statusEl.textContent = "";
      if (!parsed.name) return;
      if (parsed.matches.length === 0) { statusEl.textContent = "未找到该教师"; statusEl.className = "ws-ext-focus-msg warn"; return; }
      if (parsed.matches.length > 1) {
        statusEl.textContent = `有 ${parsed.matches.length} 位同名教师，请用"姓名（学院）"精确指定`;
        statusEl.className = "ws-ext-focus-msg warn";
        return;
      }
      if ((W.extFocus[moduleId] || []).length >= 5) {
        statusEl.textContent = "最多 5 位教师"; statusEl.className = "ws-ext-focus-msg warn"; return;
      }
      if ((W.extFocus[moduleId] || []).some(t => t.id === parsed.matches[0].id)) {
        statusEl.textContent = "已加入"; statusEl.className = "ws-ext-focus-msg warn"; return;
      }
      W.extFocus[moduleId] = [...(W.extFocus[moduleId] || []), parsed.matches[0]];
      input.value = "";
      statusEl.textContent = "";
      extSyncFocus(moduleId, W.extData[moduleId], W.extFocusCardRenderers && W.extFocusCardRenderers[moduleId]);
    };
    input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); addBtn.onclick(); } };
  }
  if (clearBtn) {
    clearBtn.onclick = () => {
      W.extFocus[moduleId] = [];
      statusEl.textContent = "";
      extSyncFocus(moduleId, W.extData[moduleId], W.extFocusCardRenderers && W.extFocusCardRenderers[moduleId]);
    };
  }
}

function extBindFocus(moduleId, data) {
  W.extFocus = W.extFocus || {};
  W.extFocusNameMaps = W.extFocusNameMaps || {};
  W.extFocusCardRenderers = W.extFocusCardRenderers || {};
  W.extFocusChartRenderers = W.extFocusChartRenderers || {};
  if (!W.extFocus[moduleId]) W.extFocus[moduleId] = [];
  W.extFocusNameMaps[moduleId] = extBuildNameMap(data, moduleId);
  const listEl = el("ws-ext-focus-list-" + moduleId);
  if (listEl) {
    listEl.innerHTML = [...W.extFocusNameMaps[moduleId].values()]
      .filter(t => t.name && !t.name.startsWith("#"))
      .map(t => `<option value="${esc(t.name + (t.college ? "（" + t.college : ""))}" data-id="${t.id}"></option>`)
      .join("");
  }
  bindExtFocusEvents(moduleId);
}

function extBarList(rows) {
  const max = Math.max(...rows.map(r => Math.abs(Number(r.value) || 0)), 1);
  return `<div class="ws-ext-chart-bars">` + rows.map(r => {
    const pct = Math.round(Math.abs(Number(r.value) || 0) / max * 100);
    return `<div class="ws-ext-chart-bar-row" title="${esc(r.title || r.label)}">` +
      `<span class="ws-ext-chart-bar-label">${esc(r.label)}</span>` +
      `<div class="ws-ext-chart-bar-track"><i style="width:${pct}%;background:${r.color || "var(--accent)"}"></i></div>` +
      `<b>${esc(r.display ?? r.value)}${r.note ? `<em>${esc(r.note)}</em>` : ""}</b>` +
    `</div>`;
  }).join("") + `</div>`;
}

function extFmtTick(v) {
  const abs = Math.abs(v);
  if (abs >= 1000) return Math.round(v).toLocaleString("zh-CN");
  if (abs >= 10) return v.toFixed(1);
  if (abs >= 1) return v.toFixed(2);
  return v.toFixed(3);
}

function extScatterSvg(points, opts = {}) {
  const width = 760, height = opts.height || 340;
  const m = { l: 58, r: 24, t: 22, b: 42 };
  const valid = (points || []).filter(p => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (!valid.length) return "";
  let x0 = Math.min(...valid.map(p => p.x));
  let x1 = Math.max(...valid.map(p => p.x));
  let y0 = Math.min(...valid.map(p => p.y));
  let y1 = Math.max(...valid.map(p => p.y));
  if (opts.xDomain) { x0 = opts.xDomain[0]; x1 = opts.xDomain[1]; }
  if (opts.yDomain) { y0 = opts.yDomain[0]; y1 = opts.yDomain[1]; }
  const xPad = (x1 - x0 || 1) * 0.07, yPad = (y1 - y0 || 1) * 0.1;
  x0 -= xPad; x1 += xPad; y0 -= yPad; y1 += yPad;
  if (opts.xMin != null) x0 = Math.max(opts.xMin, x0);
  if (opts.yMin != null) y0 = Math.max(opts.yMin, y0);
  const plotW = width - m.l - m.r, plotH = height - m.t - m.b;
  const sx = v => m.l + ((v - x0) / (x1 - x0 || 1)) * plotW;
  const sy = v => m.t + plotH - ((v - y0) / (y1 - y0 || 1)) * plotH;
  const parts = [];
  for (let i = 0; i <= 4; i += 1) {
    const xv = x0 + (x1 - x0) * i / 4;
    const yv = y0 + (y1 - y0) * i / 4;
    const px = sx(xv), py = sy(yv);
    parts.push(`<line x1="${px.toFixed(1)}" y1="${m.t}" x2="${px.toFixed(1)}" y2="${height - m.b}" stroke="#e5e8e4" stroke-width="1"/>`);
    parts.push(`<line x1="${m.l}" y1="${py.toFixed(1)}" x2="${width - m.r}" y2="${py.toFixed(1)}" stroke="#e5e8e4" stroke-width="1"/>`);
    parts.push(`<text x="${px.toFixed(1)}" y="${height - m.b + 13}" text-anchor="middle" font-size="9" fill="#7b8580">${esc(extFmtTick(xv))}</text>`);
    parts.push(`<text x="${m.l - 8}" y="${(py + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#7b8580">${esc(extFmtTick(yv))}</text>`);
  }
  parts.push(`<text x="${(m.l + plotW / 2).toFixed(1)}" y="${height - 6}" text-anchor="middle" font-size="9.5" fill="#5f6862">${esc(opts.xLabel || "")}</text>`);
  parts.push(`<text transform="translate(13,${(m.t + plotH / 2).toFixed(1)}) rotate(-90)" text-anchor="middle" font-size="9.5" fill="#5f6862">${esc(opts.yLabel || "")}</text>`);
  (opts.ellipses || []).forEach(e => {
    const ex = sx(e.x), ey = sy(e.y);
    const rx = Math.abs(sx(e.x + e.rx) - sx(e.x));
    const ry = Math.abs(sy(e.y + e.ry) - sy(e.y));
    parts.push(`<ellipse cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" rx="${Math.max(2, rx).toFixed(1)}" ry="${Math.max(2, ry).toFixed(1)}" fill="${e.color}" fill-opacity="0.08" stroke="${e.color}" stroke-opacity="0.4" stroke-width="1.2"><title>${esc(e.title || "")}</title></ellipse>`);
  });
  valid.forEach(p => {
    const cx = sx(p.x), cy = sy(p.y);
    const color = p.color || EXT_CHART_COLORS[p.group] || EXT_CHART_COLORS.other;
    const radius = p.size ? Math.max(3, Math.min(15, p.size)) : 4;
    const tip = p.title || p.label || "";
    parts.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${radius.toFixed(1)}" fill="${color}" fill-opacity="${p.hollow ? 0.18 : 0.82}" stroke="${color}" stroke-width="${p.hollow ? 1.3 : 0.8}" stroke-opacity="0.8"><title>${esc(tip)}</title></circle>`);
    if (p.label && p.annotate !== false) {
      parts.push(`<text x="${(cx + radius + 3).toFixed(1)}" y="${(cy - radius - 2).toFixed(1)}" font-size="8.5" font-weight="600" fill="#4f5a53">${esc(p.label)}</text>`);
    }
  });
  return `<svg class="ws-ext-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(opts.ariaLabel || "散点图")}">${parts.join("")}</svg>`;
}

function extDivergingSvg(rows, opts = {}) {
  const width = 760;
  const rowH = opts.rowH || 26;
  const height = 38 + rows.length * rowH + 22;
  const zero = 474, maxLen = 236, labelW = 198;
  const maxAbs = Math.max(...rows.map(r => Math.abs(Number(r.value) || 0)), 0.001);
  const parts = [];
  parts.push(`<line x1="${zero}" y1="20" x2="${zero}" y2="${height - 22}" stroke="#d7ddd7" stroke-width="1"/>`);
  parts.push(`<text x="${zero}" y="${height - 7}" text-anchor="middle" font-size="9" fill="#7b8580">0</text>`);
  parts.push(`<text x="${zero - maxLen - 8}" y="${height - 7}" text-anchor="middle" font-size="9" fill="#7b8580">${esc(opts.negativeLabel || "负向")}</text>`);
  parts.push(`<text x="${zero + maxLen + 8}" y="${height - 7}" text-anchor="middle" font-size="9" fill="#7b8580">${esc(opts.positiveLabel || "正向")}</text>`);
  rows.forEach((r, i) => {
    const y = 28 + i * rowH;
    const value = Number(r.value) || 0;
    const len = Math.abs(value) / maxAbs * maxLen;
    const x = value >= 0 ? zero : zero - len;
    const color = value >= 0 ? (opts.positiveColor || EXT_CHART_COLORS.accent) : (opts.negativeColor || EXT_CHART_COLORS.danger);
    parts.push(`<text x="0" y="${y + 5}" font-size="9.5" fill="#515a55" font-weight="600">${esc(r.label)}</text>`);
    parts.push(`<rect x="${x.toFixed(1)}" y="${y - 4}" width="${Math.max(1, len).toFixed(1)}" height="9" rx="4" fill="${color}" fill-opacity="0.82"/>`);
    parts.push(`<text x="${(width - 2).toFixed(1)}" y="${y + 5}" text-anchor="end" font-size="9.5" fill="#5f6862" font-weight="600">${esc(r.display ?? value.toFixed(3))}</text>`);
  });
  return `<svg class="ws-ext-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(opts.ariaLabel || "正负贡献图")}">${parts.join("")}</svg>`;
}

function extDumbbellSvg(rows) {
  const width = 760, rowH = 26, height = 30 + rows.length * rowH + 28;
  const labelW = 104, plotL = 116, plotR = 738;
  const maxValue = Math.max(...rows.map(r => Math.max(Number(r.original) || 0, Number(r.propagated) || 0)), 1);
  const sx = v => plotL + (v / maxValue) * (plotR - plotL);
  const parts = [];
  [0, maxValue / 2, maxValue].forEach(v => {
    const x = sx(v);
    parts.push(`<line x1="${x.toFixed(1)}" y1="18" x2="${x.toFixed(1)}" y2="${height - 20}" stroke="#e5e8e4" stroke-width="1"/>`);
    parts.push(`<text x="${x.toFixed(1)}" y="${height - 6}" text-anchor="middle" font-size="9" fill="#7b8580">${esc((Number(v) || 0).toFixed(1))}</text>`);
  });
  rows.forEach((r, i) => {
    const y = 28 + i * rowH;
    const ox = sx(Number(r.original) || 0), px = sx(Number(r.propagated) || 0);
    parts.push(`<text x="0" y="${y + 5}" font-size="9.5" fill="#515a55" font-weight="600">${esc(r.label)}</text>`);
    parts.push(`<line x1="${ox.toFixed(1)}" y1="${y}" x2="${px.toFixed(1)}" y2="${y}" stroke="#aab5ae" stroke-width="1.2"/>`);
    parts.push(`<circle cx="${ox.toFixed(1)}" cy="${y}" r="3.2" fill="${EXT_CHART_COLORS.muted}"><title>${esc(r.label)} 原始分 ${esc((Number(r.original) || 0).toFixed(2))}</title></circle>`);
    parts.push(`<circle cx="${px.toFixed(1)}" cy="${y}" r="4.2" fill="${EXT_CHART_COLORS.accent}"><title>${esc(r.label)} 传播分 ${esc((Number(r.propagated) || 0).toFixed(2))}</title></circle>`);
  });
  return `<svg class="ws-ext-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="原始分与传播分对比">${parts.join("")}</svg>`;
}

function extTimelineSvg(rows) {
  const width = 760, rowH = 28, height = 30 + rows.length * rowH + 34;
  const labelW = 104, plotL = 116, plotR = 736;
  const allYears = rows.flatMap(r => r.years || []).filter(Number.isFinite);
  if (!allYears.length) return "";
  const minYear = Math.min(...allYears), maxYear = Math.max(...allYears);
  const sx = y => plotL + ((y - minYear) / Math.max(1, maxYear - minYear)) * (plotR - plotL);
  const parts = [];
  for (let y = minYear; y <= maxYear; y += 5) {
    const x = sx(y);
    parts.push(`<line x1="${x.toFixed(1)}" y1="16" x2="${x.toFixed(1)}" y2="${height - 24}" stroke="#e5e8e4" stroke-width="1"/>`);
    parts.push(`<text x="${x.toFixed(1)}" y="${height - 8}" text-anchor="middle" font-size="9" fill="#7b8580">${y}</text>`);
  }
  rows.forEach((r, i) => {
    const y = 28 + i * rowH;
    const years = r.years || [];
    const x1 = sx(years[0]), x2 = sx(years[years.length - 1]);
    parts.push(`<text x="0" y="${y + 5}" font-size="9.5" fill="#515a55" font-weight="600">${esc(r.label)}</text>`);
    parts.push(`<line x1="${x1.toFixed(1)}" y1="${y}" x2="${x2.toFixed(1)}" y2="${y}" stroke="#b8c3bb" stroke-width="2"/>`);
    parts.push(`<circle cx="${x1.toFixed(1)}" cy="${y}" r="2.7" fill="${EXT_CHART_COLORS.muted}"><title>${esc(r.label)} 起始年 ${years[0]}</title></circle>`);
    (r.points || []).forEach(cp => {
      const cx = sx(cp);
      parts.push(`<circle cx="${cx.toFixed(1)}" cy="${y}" r="4.1" fill="${EXT_CHART_COLORS.gold}" stroke="#fff" stroke-width="1"><title>${esc(r.label)} 变点 ${cp}</title></circle>`);
    });
    parts.push(`<circle cx="${x2.toFixed(1)}" cy="${y}" r="2.7" fill="${EXT_CHART_COLORS.accent}"><title>${esc(r.label)} 结束年 ${years[years.length - 1]}</title></circle>`);
  });
  return `<svg class="ws-ext-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="教师发表年份与变点时间线">${parts.join("")}</svg>`;
}

function extProject2D(rows) {
  const n = rows.length;
  if (!n || !rows[0].length) return [];
  const d = rows[0].length;
  const means = Array(d).fill(0);
  rows.forEach(row => row.forEach((v, j) => { means[j] += Number(v) || 0; }));
  means.forEach((v, j) => { means[j] = v / n; });
  const centered = rows.map(row => row.map((v, j) => (Number(v) || 0) - means[j]));
  const cov = Array.from({ length: d }, () => new Float64Array(d));
  for (let a = 0; a < d; a += 1) {
    for (let b = a; b < d; b += 1) {
      let sum = 0;
      for (let k = 0; k < n; k += 1) sum += centered[k][a] * centered[k][b];
      cov[a][b] = sum / Math.max(1, n - 1);
      cov[b][a] = cov[a][b];
    }
  }
  const normalize = v => {
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map(x => x / norm);
  };
  const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
  const power = ortho => {
    let v = normalize(Array.from({ length: d }, (_, i) => 1 / (i + 1.5)));
    for (let iter = 0; iter < 60; iter += 1) {
      let w = Array(d).fill(0);
      for (let a = 0; a < d; a += 1) {
        for (let b = 0; b < d; b += 1) w[a] += cov[a][b] * v[b];
      }
      ortho.forEach(o => {
        const proj = dot(w, o);
        w = w.map((x, i) => x - proj * o[i]);
      });
      v = normalize(w);
    }
    return v;
  };
  const pc1 = power([]);
  const pc2 = power([pc1]);
  return centered.map(row => ({ x: dot(row, pc1), y: dot(row, pc2) }));
}

function extCollegeColor(index) {
  return ["#2f6f68", "#b7893b", "#4e6e8e", "#a44a3f", "#7b8580"][index % 5];
}

function extFeatureLabel(name) {
  const map = {
    token_overlap: "查询词重合",
    token_overlap_kw: "关键词重合",
    token_overlap_institute: "机构词重合",
    bm25_score: "BM25 得分",
    bm25_rank_inv: "BM25 排名倒数",
    title_match: "职称匹配",
    name_match: "姓名匹配",
    h_index_norm: "H 指数",
    citation_norm: "引用量",
    paper_count_norm: "论文数",
    is_phd_advisor: "是否博导",
    honor_count: "荣誉数",
    course_count: "课程数",
    avg_rating: "课程评分",
    citation_count: "引用量",
    paper_citations_per_paper: "篇均引用",
    processing_score: "处理层评分",
    processing_score_norm: "处理层评分",
    teaching_score: "教学评分",
    teaching_norm: "教学评分",
    recent_papers_5y: "近五年论文",
    is_advisor: "是否导师",
    is_phd_advisor: "是否博导",
    rating_count: "评教人数",
  };
  return map[name] || name;
}

function renderExtCards() {
  const grid = el("extensions-grid");
  if (!W.extItems.length) {
    grid.innerHTML = `<p class="ws-muted">暂无扩展模块。</p>`;
    return;
  }
  const countEl = el("extensions-count");
  if (countEl) countEl.textContent = `${W.extItems.length} 个模块`;
  grid.innerHTML = W.extItems.map(item => {
    const isRunning = item.run_status === "running";
    const isError = item.run_status === "error";
    const cls = isRunning ? "ws-ext-running" : isError ? "ws-ext-error" : "";
    const statusCls = isRunning ? "ws-ext-status-running" : isError ? "ws-ext-status-error" : "ws-ext-status-ready";
    const statusLabel = isRunning ? "运行中" : isError ? "失败" : item.has_data ? "就绪" : "无数据";
    const metrics = (item.metrics || []).slice(0, 4);
    const metricsCls = metrics.length === 4 ? "ws-ext-metrics-4" : metrics.length === 2 ? "ws-ext-metrics-2" : "";
    const metricsHtml = metrics.map(m =>
      `<div class="ws-ext-metric ${m[3] || ""}"><span>${esc(m[0])}</span>` +
      `<strong>${esc(formatExtMetric(m[1]))}</strong>` + (m[2] ? `<em>${esc(m[2])}</em>` : "") + `</div>`
    ).join("");
    const updateText = item.last_modified ? `更新于 ${esc(item.last_modified)}` : "暂无更新";
    return `<article class="ws-card ws-ext-card ${cls}" id="ext-card-${esc(item.id)}">` +
      `<div class="ws-ext-card-body" data-open="${esc(item.id)}">` +
        `<div class="ws-ext-card-head">` +
          `<div class="ws-ext-card-title">` +
            `<h2>${esc(item.name_zh)}</h2>` +
            `<p class="ws-ext-card-desc">${esc(item.description)}</p>` +
          `</div>` +
          `<span class="ws-ext-status ${statusCls}">${statusLabel}</span>` +
        `</div>` +
        (metricsHtml ? `<div class="ws-ext-metrics ${metricsCls}">${metricsHtml}</div>` : "") +
      `</div>` +
      `<footer class="ws-ext-card-foot">` +
        `<span class="ws-ext-meta">${updateText}</span>` +
        `<div class="ws-ext-card-actions">` +
          `<button class="ws-ext-link" data-open="${esc(item.id)}" type="button">查看详情 <span aria-hidden="true">→</span></button>` +
          `<button class="btn btn-ghost ws-ext-run-btn" data-run="${esc(item.id)}" type="button" ${isRunning ? "disabled" : ""}>` +
            `${isRunning ? "运行中…" : "重新运行"}` +
          `</button>` +
        `</div>` +
      `</footer>` +
    `</article>`;
  }).join("");

  grid.querySelectorAll("[data-run]").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      runExtension(btn.dataset.run, btn);
    });
  });
  grid.querySelectorAll("[data-open]").forEach(node => {
    node.addEventListener("click", (e) => {
      e.preventDefault();
      openExtDetailPage(node.dataset.open);
    });
  });
}

function renderExtDetail(moduleId) {
  const data = W.extData[moduleId];
  if (!data) return `<p class="ws-muted">加载数据中…</p>`;
  if (!data || Object.keys(data).length === 0) return `<p class="ws-muted">无数据。</p>`;
  switch (moduleId) {
    case "entity_resolution": return renderExtEntityResolution(data);
    case "graph_embeddings": return renderExtGraphEmbeddings(data);
    case "direction_shift": return renderExtDirectionShift(data);
    case "cold_start": return renderExtColdStart(data);
    case "network_centrality": return renderExtNetworkCentrality(data);
    case "shap": return renderExtShap(data);
    case "pca": return renderExtPca(data);
    case "anomaly_detection": return renderExtAnomaly(data);
    case "kg_search": return renderExtKgSearch(data);
    default: return renderExtGeneric(data);
  }
}

function renderExtEntityResolution(data) {
  const collisions = data.name_collisions || [];
  const q = data.quality_issues || {};
  const issues = Object.entries(q);
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const totalIssues = issues.reduce((sum, [, v]) => sum + num(v && v.count), 0);
  const involved = collisions.reduce((sum, c) => sum + num(c.count || (c.members || []).length), 0);
  const plans = Array.isArray(data.fix_plan) ? data.fix_plan : (Array.isArray(data.repair_plan) ? data.repair_plan : []);
  const highPriority = plans.filter(p => p.priority === "高").length;
  const issueLabels = {
    h_index_gt_paper_count: "H 指数 > 论文数",
    h_index_no_citation: "有 H 指数但引用为空",
    paper_count_zero_but_has_papers: "论文数为 0 但库中有论文",
    paper_count_gt0_no_papers: "论文数 > 0 但无论文",
    year_abnormal: "年份异常",
    discipline_all_null: "学科字段全空",
    paper_citation_null: "论文引用为空",
  };
  let html = extKpis([
    ["重名组", String(collisions.length), `涉及 ${involved} 位教师`, collisions.length ? "warn" : ""],
    ["质量问题", totalIssues.toLocaleString("zh-CN"), `${issues.length} 类规则`, totalIssues ? "danger" : ""],
    ["高优先级修复", String(highPriority), "按影响面排序"],
    ["修复计划", String(plans.length), "可执行建议"],
  ]);

  if (issues.length) {
    const rows = issues
      .slice()
      .sort((a, b) => num(b[1] && b[1].count) - num(a[1] && a[1].count))
      .map(([key, v]) => {
        const count = num(v && v.count);
        const ratio = num(v && v.ratio);
        return {
          label: issueLabels[key] || key,
          value: count,
          display: count.toLocaleString("zh-CN"),
          note: ratio ? `${(ratio * 100).toFixed(1)}%` : "",
          color: count > 100 ? EXT_CHART_COLORS.danger : EXT_CHART_COLORS.gold,
          title: `${issueLabels[key] || key}：${count} 条${ratio ? `，占比 ${(ratio * 100).toFixed(1)}%` : ""}`,
        };
      });
    html += extChartCard(
      "质量问题分布",
      "条形长度表示命中记录数，按影响面从大到小排列",
      extBarList(rows),
      { meta: `${totalIssues.toLocaleString("zh-CN")} 条`, note: "ratio 为命中记录占全部教师或全部论文的比例；不同规则的检查对象不同，不能直接横向相加成一个“错误率”。" }
    );
  }

  if (collisions.length) {
    const suggestions = Object.fromEntries((data.disambiguation_suggestions || []).map(s => [s.name, s]));
    html += `<section class="ws-ext-section">` +
      `<div class="ws-ext-section-head"><div><h3>重名候选</h3><p>同名不一定是同一人，先看学院、方向和职称是否一致</p></div>` +
      `<span class="ws-ext-section-meta">${collisions.length} 组</span></div>` +
      `<div class="ws-table-wrap ws-ext-table-wrap"><table class="ws-table ws-ext-table">` +
      `<thead><tr><th>姓名</th><th class="ws-ext-num">重名人数</th><th>风险</th><th>涉及学院</th><th>建议</th></tr></thead><tbody>` +
      collisions.map(c => {
        const count = num(c.count || (c.members || []).length);
        const colleges = [...new Set((c.members || []).map(m => m.college).filter(Boolean))].join(" / ");
        const suggestion = (suggestions[c.name] || {}).suggestion || "人工复核姓名、学院与研究方向";
        return `<tr><td class="ws-ext-query-cell">${esc(c.name || "")}</td>` +
          `<td class="ws-ext-num">${count}</td>` +
          `<td>${esc(c.risk || "")}</td>` +
          `<td>${esc(colleges || "—")}</td>` +
          `<td>${esc(suggestion)}</td></tr>`;
      }).join("") +
      `</tbody></table></div></section>`;
  }

  if (plans.length) {
    html += `<section class="ws-ext-section">` +
      `<div class="ws-ext-section-head"><div><h3>修复计划</h3><p>按优先级处理；先修影响排序和评分的字段，再做人工核验</p></div>` +
      `<span class="ws-ext-section-meta">${plans.length} 项</span></div>` +
      `<div class="ws-table-wrap ws-ext-table-wrap"><table class="ws-table ws-ext-table">` +
      `<thead><tr><th>问题</th><th>优先级</th><th class="ws-ext-num">数量</th><th>原因</th><th>修复建议</th></tr></thead><tbody>` +
      plans.map(p => `<tr>` +
        `<td class="ws-ext-query-cell">${esc(issueLabels[p.issue] || p.issue || "")}</td>` +
        `<td>${esc(p.priority || "")}</td>` +
        `<td class="ws-ext-num">${num(p.count).toLocaleString("zh-CN")}</td>` +
        `<td>${esc(p.reason || "")}</td>` +
        `<td>${esc(p.fix_suggestion || "")}</td></tr>`).join("") +
      `</tbody></table></div></section>`;
  }
  return html || `<p class="ws-muted">无详细数据。</p>`;
}

function renderExtGraphEmbeddings(data) {
  const emb = data.embedding || {};
  const anom = data.anomalies || {};
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const nAnom = ["hub", "bridge", "influencer", "isolated"].reduce((sum, key) => sum + (anom[key] || []).length, 0);
  let html = extKpis([
    ["教师节点", String(emb.n_nodes || 0), "合作网络中的教师", "accent"],
    ["关系边", String(anom.n_edges || 0), "库内合作记录"],
    ["嵌入维度", String(emb.dim || 0), emb.method || ""],
    ["异常教师", String(nAnom), `Z-score > ${anom.threshold || "—"}`, nAnom ? "warn" : ""],
  ]);

  const typeMeta = {
    hub: ["枢纽节点", EXT_CHART_COLORS.accent],
    bridge: ["桥梁节点", EXT_CHART_COLORS.gold],
    influencer: ["高影响力", EXT_CHART_COLORS.blue],
    isolated: ["孤立节点", EXT_CHART_COLORS.danger],
    other: ["其他采样点", EXT_CHART_COLORS.other],
  };
  const infoById = new Map();
  const topIds = new Set();
  Object.keys(typeMeta).filter(k => k !== "other").forEach(key => {
    (anom[key] || []).forEach((item, index) => {
      const id = String(item.id);
      if (!infoById.has(id)) infoById.set(id, { name: item.name || `教师 #${id}`, group: key });
      if (index < 3) topIds.add(id);
    });
  });
  const sampleEntries = Object.entries(emb.sample_embeddings || {})
    .filter(([, vec]) => Array.isArray(vec) && vec.length >= 2);
  const projected = extProject2D(sampleEntries.map(([, vec]) => vec.map(x => Number(x) || 0)));
  const samples = sampleEntries.map(([id], index) => {
    const info = infoById.get(String(id));
    const color = typeMeta[info ? info.group : "other"][1];
    const point = projected[index] || { x: 0, y: 0 };
    return {
      x: point.x,
      y: point.y,
      color,
      group: info ? info.group : "other",
      label: info ? info.name : "",
      annotate: Boolean(info),
      title: `${info ? info.name : `教师 #${id}`}（${info ? typeMeta[info.group][0] : "其他"}）`,
      size: info ? 5.5 : 3.5,
    };
  });
  if (samples.length) {
    const legend = Object.keys(typeMeta).filter(k => samples.some(p => p.group === k)).map(k => [typeMeta[k][0], typeMeta[k][1]]);
    html += extChartCard(
      "嵌入空间采样投影",
      "对 32 维向量做二维 PCA 投影；点越近，合作网络位置越相似",
      extScatterSvg(samples, {
        xLabel: "嵌入主成分 1",
        yLabel: "嵌入主成分 2",
        ariaLabel: "图嵌入采样投影散点图",
      }),
      {
        meta: `${samples.length} 位采样教师`,
        legend,
        note: "仅展示报告导出的 50 位采样教师；投影用于观察相对位置，完整相似度仍以 32 维向量计算。",
      }
    );
  }

  const types = { hub: "枢纽节点", bridge: "桥梁节点", influencer: "高影响力", isolated: "孤立节点" };
  html += `<section class="ws-ext-section">` +
    `<div class="ws-ext-section-head"><div><h3>网络角色</h3><p>同一个教师可能同时是枢纽、桥梁和高影响节点</p></div>` +
    `<span class="ws-ext-section-meta">按 Z-score 识别</span></div>` +
    `<div class="ws-quality-grid">`;
  for (const [key, label] of Object.entries(types)) {
    const items = anom[key] || [];
    html += `<div class="ws-quality-panel"><h3>${label}（${items.length}）</h3>` +
      (items.length ? `<ul class="ws-issue-list">` + items.slice(0, 8).map(item => {
        const score = item.degree ?? item.betweenness ?? item.pagerank ?? item.score ?? item.value ?? "";
        return `<li><span>${esc(item.name || item.teacher || "")}<small>${esc([item.college, item.title].filter(Boolean).join(" · "))}</small></span>` +
          `<b>${score === "" ? "" : Number(score).toFixed(score >= 1 ? 1 : 3)}</b></li>`;
      }).join("") + `</ul>` : `<p class="ws-ext-empty">本次没有命中的教师。</p>`) +
      `</div>`;
  }
  html += `</div></section>`;

  const similar = Object.entries(data.similar_teachers || {});
  if (similar.length) {
    html += `<section class="ws-ext-section">` +
      `<div class="ws-ext-section-head"><div><h3>相似教师</h3><p>图嵌入最直接的应用：按网络位置和研究关系找邻居</p></div>` +
      `<span class="ws-ext-section-meta">余弦相似度 Top 3</span></div>` +
      `<div class="ws-ext-similar-grid">` + similar.slice(0, 5).map(([name, list]) => {
        return `<div class="ws-ext-similar-card"><h4>${esc(name)}</h4>` +
          (list || []).slice(0, 3).map(t => {
            const sim = num(t.similarity);
            return `<div class="ws-ext-similar-row"><span>${esc(t.name || "")}<small>${esc(t.college || "")}</small></span>` +
              `<div class="ws-ext-similar-track"><i style="width:${Math.round(sim * 100)}%"></i></div>` +
              `<b>${sim.toFixed(2)}</b></div>`;
          }).join("") + `</div>`;
      }).join("") + `</div>` +
      `<p class="ws-ext-note">相似度只表示在网络中的相对位置接近；推荐前仍需核对研究方向、招生资格和最新成果。</p>` +
    `</section>`;
  }

  // 教师聚焦（全量 729 位教师）
  const allNodes = emb.all_nodes || {};
  const focusSubtitle = Object.keys(allNodes).length
    ? `可从 ${Object.keys(allNodes).length} 位有向量的教师中指定 1–5 人，红点加入上图，并展示向量范数与中心性指标。`
    : "报告未包含全量向量数据，请重新运行“图嵌入”后再使用教师聚焦。";
  const focusItems = (W.extFocus && W.extFocus.graph_embeddings) || [];
  const renderCard = it => {
    const vec = it.vector;
    const norm = vec ? Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) : null;
    const clsLabel = { hub: "枢纽型", bridge: "桥梁型", influencer: "高影响力", isolated: "孤立型" }[it.cls] || "";
    return `<div class="ws-ext-focus-card" data-focus-id="${it.id}">` +
      `<div class="ws-ext-focus-card-head"><strong>${esc(it.name)}</strong>` +
      `<span>${esc(it.college || "")}</span></div>` +
      (clsLabel ? `<p class="ws-ext-focus-tag ${it.cls}">${clsLabel}</p>` : "") +
      `<div class="ws-ext-focus-metrics">` +
        extFocusCardHtml("向量范数", norm != null ? norm.toFixed(3) : "—", vec ? (emb.dim || 32) + " 维" : "无向量") +
        (it.degree != null ? extFocusCardHtml("度中心性", num(it.degree).toFixed(2), it.z_degree != null ? "Z=" + num(it.z_degree).toFixed(1) : "") : extFocusCardHtml("度中心性", "—", "未命中异常")) +
        (it.betweenness != null ? extFocusCardHtml("介数中心性", num(it.betweenness).toFixed(4), it.z_betweenness != null ? "Z=" + num(it.z_betweenness).toFixed(1) : "") : extFocusCardHtml("介数中心性", "—", "")) +
        (it.pagerank != null ? extFocusCardHtml("PageRank", num(it.pagerank).toFixed(6), it.z_pagerank != null ? "Z=" + num(it.z_pagerank).toFixed(1) : "") : extFocusCardHtml("PageRank", "—", "")) +
      `</div></div>`;
  };
  const chartId = "ws-ext-focus-chart-graph_embeddings";
  html += extChartCard(
    "嵌入空间全量投影",
    "对全部 " + Object.keys(allNodes).length + " 位教师的 32 维向量在前 8 维上做 SVD 二维投影；红点为指定教师",
    `<div id="${chartId}">${(function () {
      return renderExtGraphEmbeddingsFocusChart(data, focusItems);
    })()}</div>`,
    {
      meta: Object.keys(allNodes).length + " 位教师",
      legend: [["枢纽", EXT_CHART_COLORS.accent], ["桥梁", EXT_CHART_COLORS.gold], ["高影响", EXT_CHART_COLORS.blue], ["孤立", EXT_CHART_COLORS.danger], ["正常", EXT_CHART_COLORS.other]],
      note: "投影仅用于观察相对位置；相似度仍以 32 维向量计算。指定教师后红点加入图中。",
    }
  );
  W.extFocusCardRenderers.graph_embeddings = renderCard;
  W.extFocusChartRenderers.graph_embeddings = (d, items) => renderExtGraphEmbeddingsFocusChart(d, items);
  html += extFocusSection("graph_embeddings", focusItems, renderCard, {
    title: "教师聚焦",
    subtitle: focusSubtitle,
    meta: "可指定 1–5 人",
  });
  return html;
}

function renderExtGraphEmbeddingsFocusChart(data, focusItems) {
  const emb = (data && data.embedding) || {};
  const anom = (data && data.anomalies) || {};
  const allNodes = emb.all_nodes || {};
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const ids = Object.keys(allNodes).map(Number);
  if (!ids.length) return `<p class="ws-ext-empty">报告未包含全量向量数据。</p>`;
  const vecs = ids.map(id => (allNodes[String(id)] || []).map(x => num(x)).slice(0, 8));
  const projected = extProject2D(vecs);
  const clsMap = new Map();
  (anom.hub || []).forEach(t => clsMap.set(t.id, "hub"));
  (anom.bridge || []).forEach(t => { if (!clsMap.has(t.id)) clsMap.set(t.id, "bridge"); });
  (anom.influencer || []).forEach(t => { if (!clsMap.has(t.id)) clsMap.set(t.id, "influencer"); });
  (anom.isolated || []).forEach(t => { if (!clsMap.has(t.id)) clsMap.set(t.id, "isolated"); });
  const focusIds = new Set((focusItems || []).map(t => t.id));
  const nameMap = new Map((focusItems || []).map(t => [t.id, t.name]));
  const points = ids.map((id, i) => {
    const p = projected[i] || { x: 0, y: 0 };
    const group = clsMap.get(id) || "normal";
    const selected = focusIds.has(id);
    const colorMap = { hub: EXT_CHART_COLORS.accent, bridge: EXT_CHART_COLORS.gold, influencer: EXT_CHART_COLORS.blue, isolated: EXT_CHART_COLORS.danger, normal: EXT_CHART_COLORS.other };
    return {
      x: p.x, y: p.y,
      group,
      color: selected ? EXT_CHART_COLORS.danger : colorMap[group],
      size: selected ? 9 : 2.6,
      label: selected ? (nameMap.get(id) || "#" + id) : "",
      annotate: selected,
      title: `${selected ? (nameMap.get(id) || "#") + " · 指定教师" : "教师 #" + id}（${group}）`,
    };
  });
  const legend = [["枢纽", EXT_CHART_COLORS.accent], ["桥梁", EXT_CHART_COLORS.gold], ["高影响", EXT_CHART_COLORS.blue], ["孤立", EXT_CHART_COLORS.danger], ["正常", EXT_CHART_COLORS.other]];
  if (focusItems && focusItems.length) legend.push([`指定教师 ${focusItems.length} 人`, EXT_CHART_COLORS.danger]);
  return extScatterSvg(points, { xLabel: "PC1", yLabel: "PC2", legend, height: 360, ariaLabel: "嵌入空间全量投影" });
}

function renderExtDirectionShift(data) {
  const cp = data.changepoints || {};
  const top = cp.top_shift || [];
  const drift = data.text_drift || {};
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  let html = extKpis([
    ["符合条件教师", String(cp.total_eligible || 0), "论文与年份达到门槛"],
    ["有变点", String(cp.with_changepoint || 0), "发表节奏发生变化", cp.with_changepoint ? "warn" : ""],
    ["文本分析", String(drift.total_analyzed || 0), "有足够摘要的教师"],
    ["显著漂移", String(drift.significant || 0), "余弦距离显著", drift.significant ? "accent" : ""],
  ]);

  if (top.length) {
    const chartRows = top.slice(0, 10).map(t => ({
      label: t.name || "",
      years: t.year_range || [],
      points: t.changepoints || [],
    }));
    html += extChartCard(
      "变点时间线",
      "每位教师一行；线长表示有发表记录的年份跨度",
      extTimelineSvg(chartRows),
      {
        meta: `展示 Top ${chartRows.length}`,
        legend: [["起始年", EXT_CHART_COLORS.muted], ["变点", EXT_CHART_COLORS.gold], ["结束年", EXT_CHART_COLORS.accent]],
        note: "圆点是检测到的变点年份；变点表示发表节奏发生结构变化，不等同于研究方向转向。",
      }
    );
    html += `<section class="ws-ext-section">` +
      `<div class="ws-ext-section-head"><div><h3>变点明细</h3><p>按变点数量和论文量排序，便于人工复核</p></div>` +
      `<span class="ws-ext-section-meta">${top.length} 位</span></div>` +
      `<div class="ws-table-wrap ws-ext-table-wrap"><table class="ws-table ws-ext-table">` +
      `<thead><tr><th>教师</th><th class="ws-ext-num">论文数</th><th>年份跨度</th>` +
        `<th>变点年份</th><th class="ws-ext-num">变点数</th></tr></thead><tbody>` +
      top.slice(0, 20).map(t => {
        const range = Array.isArray(t.year_range) ? t.year_range.join("–") : "";
        const points = Array.isArray(t.changepoints) ? t.changepoints.join("、") : "";
        return `<tr>` +
          `<td class="ws-ext-query-cell">${esc(t.name || "")}</td>` +
          `<td class="ws-ext-num">${num(t.n_papers).toLocaleString("zh-CN")}</td>` +
          `<td>${esc(range)}</td>` +
          `<td>${esc(points)}</td>` +
          `<td class="ws-ext-num">${num(t.n_changepoints)}</td>` +
        `</tr>`;
      }).join("") +
      `</tbody></table></div></section>`;
  }

  const topDrift = drift.top_drift || [];
  if (topDrift.length) {
    const rows = topDrift.slice(0, 10).map(t => {
      const distance = num(t.cosine_distance);
      return {
        label: t.name || "",
        value: distance,
        display: distance.toFixed(3),
        note: t.drift || "",
        color: t.drift === "显著" ? EXT_CHART_COLORS.danger : EXT_CHART_COLORS.gold,
        title: `${t.name || ""}：余弦距离 ${distance.toFixed(3)}，${t.drift || ""}`,
      };
    });
    html += `<section class="ws-ext-section">` +
      `<div class="ws-ext-section-head"><div><h3>文本漂移</h3><p>早期与近期摘要的 TF-IDF 余弦距离，越大越不像</p></div>` +
      `<span class="ws-ext-section-meta">${drift.total_analyzed || 0} 位已分析</span></div>` +
      extBarList(rows) +
      `<div class="ws-table-wrap ws-ext-table-wrap" style="margin-top:14px"><table class="ws-table ws-ext-table">` +
        `<thead><tr><th>教师</th><th>早期 → 近期</th><th class="ws-ext-num">余弦距离</th><th>判定</th></tr></thead><tbody>` +
        topDrift.slice(0, 10).map(t => {
          const early = Array.isArray(t.early_years) ? t.early_years.join("–") : "";
          const recent = Array.isArray(t.recent_years) ? t.recent_years.join("–") : "";
          return `<tr><td class="ws-ext-query-cell">${esc(t.name || "")}</td>` +
            `<td>${esc(early)} → ${esc(recent)}</td>` +
            `<td class="ws-ext-num">${num(t.cosine_distance).toFixed(3)}</td>` +
            `<td>${esc(t.drift || "")}</td></tr>`;
        }).join("") +
      `</tbody></table></div>` +
      `<p class="ws-ext-note">余弦距离为 0 表示文本几乎一致，接近 1 表示用词差异很大；“显著”是规则判定，不代表学术转向，需结合论文标题和项目人工判断。</p>` +
    `</section>`;
  }

  // 教师聚焦（全量变点 + 全量文本漂移）
  const cpAll = (data.changepoints || {}).all || [];
  const tdAll = (data.text_drift || {}).all || [];
  if (cpAll.length || tdAll.length) {
    const focusItems = (W.extFocus && W.extFocus.direction_shift) || [];
    const renderCard = it => {
      const c = it.changepoint;
      const d = it.drift;
      const range = c && Array.isArray(c.year_range) ? c.year_range.join("–") : "—";
      const cps = c && Array.isArray(c.changepoints) ? c.changepoints.join("、") : "—";
      const early = d && Array.isArray(d.early_years) ? d.early_years.join("–") : "—";
      const recent = d && Array.isArray(d.recent_years) ? d.recent_years.join("–") : "—";
      return `<div class="ws-ext-focus-card" data-focus-id="${it.id}">` +
        `<div class="ws-ext-focus-card-head"><strong>${esc(it.name)}</strong></div>` +
        `<div class="ws-ext-focus-metrics">` +
          extFocusCardHtml("论文数", c ? num(c.n_papers).toLocaleString("zh-CN") : "—", "全量") +
          extFocusCardHtml("年份跨度", range, "起始–结束") +
          extFocusCardHtml("变点年份", cps, c ? num(c.n_changepoints) + " 个" : "") +
          extFocusCardHtml("余弦距离", d ? num(d.cosine_distance).toFixed(3) : "—", d ? `早期 ${early} → 近期 ${recent}` : "无摘要") +
          extFocusCardHtml("漂移判定", d ? (d.drift || "无") : "—", d ? "" : "") +
        `</div></div>`;
    };
    W.extFocusCardRenderers.direction_shift = renderCard;
    const subtitle = `可从 ${cpAll.length || tdAll.length} 位符合条件的教师中指定 1–5 人，展示变点年份与文本漂移判定。`;
    html += extFocusSection("direction_shift", focusItems, renderCard, {
      title: "教师聚焦",
      subtitle,
      meta: "可指定 1–5 人",
    });
  }
  return html;
}

function renderExtColdStart(data) {
  const params = data.params || {};
  const teachers = data.cold_start_teachers || [];
  const summary = data.summary || {};
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const sorted = teachers.slice().sort((a, b) => num(b.delta) - num(a.delta));
  let html = extKpis([
    ["冷启动教师", String(params.n_cold_start || 0), `论文 < ${params.cold_start_threshold_papers || 3} 篇`, "warn"],
    ["有合作者", String(params.n_with_collab || 0), `占比 ${(num(params.n_with_collab) / Math.max(1, num(params.n_cold_start)) * 100).toFixed(0)}%`],
    ["最大提升", `+${num(summary.max_delta).toFixed(1)}`, "传播分 - 原始分", "accent"],
    ["平均提升", `+${num(summary.avg_delta).toFixed(1)}`, `${num(summary.n_improved)} 位提升`],
  ]);

  if (sorted.length) {
    const chartRows = sorted.slice(0, 10).map(t => ({
      label: t.name || "",
      original: t.original_score || 0,
      propagated: t.propagated_score || 0,
    }));
    html += extChartCard(
      "原始分 → 传播分",
      "合作网络把高分邻居的信号传给冷启动教师",
      extDumbbellSvg(chartRows),
      {
        meta: `展示 Top ${chartRows.length}`,
        legend: [["原始分", EXT_CHART_COLORS.muted], ["传播分", EXT_CHART_COLORS.accent]],
        note: "灰点为原始评分，绿点为传播后的评分；分数可能上升或下降，反映合作网络邻居信号。传播分只是补充证据，不是论文成果的替代。",
      }
    );
    html += `<section class="ws-ext-section">` +
      `<div class="ws-ext-section-head"><div><h3>冷启动明细</h3><p>按提升幅度排序，先看提升最大的教师是否合理</p></div>` +
      `<span class="ws-ext-section-meta">${teachers.length} 位</span></div>` +
      `<div class="ws-table-wrap ws-ext-table-wrap"><table class="ws-table ws-ext-table">` +
      `<thead><tr><th>教师</th><th>学院</th><th class="ws-ext-num">论文</th><th class="ws-ext-num">原始分</th><th class="ws-ext-num">传播分</th><th class="ws-ext-num">提升</th></tr></thead><tbody>` +
      sorted.slice(0, 20).map(t => `<tr>` +
        `<td class="ws-ext-query-cell">${esc(t.name || "")}</td>` +
        `<td>${esc(t.college || "")}</td>` +
        `<td class="ws-ext-num">${num(t.paper_count)}</td>` +
        `<td class="ws-ext-num">${num(t.original_score).toFixed(2)}</td>` +
        `<td class="ws-ext-num">${num(t.propagated_score).toFixed(2)}</td>` +
        `<td class="ws-ext-num ws-ext-accent">+${num(t.delta).toFixed(2)}</td>` +
      `</tr>`).join("") +
      `</tbody></table></div></section>`;
  }

  // 教师聚焦（全量教师原始分/传播分）
  const allTeachers = data.all_teachers || [];
  if (allTeachers.length) {
    const focusItems = (W.extFocus && W.extFocus.cold_start) || [];
    const renderCard = it => {
      const isCold = it.is_cold_start === 1;
      return `<div class="ws-ext-focus-card" data-focus-id="${it.id}">` +
        `<div class="ws-ext-focus-card-head"><strong>${esc(it.name)}</strong><span>${esc(it.college || "")}</span></div>` +
        (isCold ? `<p class="ws-ext-focus-tag warn">冷启动教师</p>` : "") +
        `<div class="ws-ext-focus-metrics">` +
          extFocusCardHtml("原始分", it.original_score != null ? num(it.original_score).toFixed(3) : "—") +
          extFocusCardHtml("传播分", it.propagated_score != null ? num(it.propagated_score).toFixed(3) : "—", isCold ? "冷启动 · 含邻居信号" : "非冷启动 · 含邻居信号") +
          extFocusCardHtml("提升", it.delta != null ? (num(it.delta) >= 0 ? "+" : "") + num(it.delta).toFixed(3) : "—", "传播 - 原始", num(it.delta || 0) > 0 ? "ok" : "") +
          extFocusCardHtml("论文数", num(it.paper_count).toLocaleString("zh-CN"), "全量") +
          extFocusCardHtml("H 指数", it.h_index != null ? num(it.h_index) : "—", "全量") +
          extFocusCardHtml("合作者", num(it.n_collaborators), "合作网络度") +
        `</div></div>`;
    };
    W.extFocusCardRenderers.cold_start = renderCard;
    const subtitle = `可从 ${allTeachers.length} 位教师中指定 1–5 人，展示原始分、传播分与提升幅度（无论是否为冷启动教师）。`;
    html += extFocusSection("cold_start", focusItems, renderCard, {
      title: "教师聚焦",
      subtitle,
      meta: "可指定 1–5 人",
    });
  }
  return html;
}

function extNetworkNodes(data) {
  const rows = data && Array.isArray(data.nodes_detail) ? data.nodes_detail : [];
  return rows.filter(n => n && Number.isFinite(Number(n.id)));
}

function extNetworkPickLabels(nodes) {
  const counts = new Map();
  nodes.forEach(n => counts.set(String(n.name || ""), (counts.get(String(n.name || "")) || 0) + 1));
  const labels = new Map();
  nodes.forEach(n => {
    const name = String(n.name || `#${n.id}`);
    const college = String(n.college || "未知学院");
    labels.set(String(n.id), counts.get(name) > 1 ? `${name}（${college}）` : name);
  });
  return labels;
}

function extNetworkFocusNodes(data) {
  const nodes = extNetworkNodes(data);
  const byId = new Map(nodes.map(n => [String(n.id), n]));
  return W.extNetworkFocus.map(id => byId.get(String(id))).filter(Boolean);
}

function extNetworkRankMaps(nodes) {
  const keys = ["degree", "betweenness", "pagerank", "closeness"];
  const maps = {};
  keys.forEach(key => {
    const sorted = nodes.slice().sort((a, b) => Number(b[key] || 0) - Number(a[key] || 0));
    const map = new Map();
    sorted.forEach((n, index) => map.set(String(n.id), index + 1));
    maps[key] = map;
  });
  return maps;
}

function extNetworkFocusChips(data) {
  const selected = extNetworkFocusNodes(data);
  if (!selected.length) return "";
  return selected.map(n => `<span class="ws-ext-focus-chip">` +
      `${esc(n.name || "")}<small>${esc(n.college || "未知学院")}</small>` +
      `<button type="button" data-focus-remove="${esc(n.id)}" title="移除 ${esc(n.name || "")}">×</button>` +
    `</span>`).join("");
}

function extNetworkFocusCards(data) {
  const selected = extNetworkFocusNodes(data);
  if (!selected.length) {
    return `<p class="ws-ext-focus-empty">尚未指定教师。加入后，这里会列出其四项中心性指标和在 ${extNetworkNodes(data).length} 位网络教师中的排名。</p>`;
  }
  const ranks = extNetworkRankMaps(extNetworkNodes(data));
  const total = Math.max(extNetworkNodes(data).length, 1);
  const metrics = [
    ["degree", "度中心性", "合作广度"],
    ["betweenness", "介数中心性", "跨团队通道"],
    ["pagerank", "PageRank", "被重要节点连接"],
    ["closeness", "接近中心性", "到网络整体距离"],
  ];
  return `<div class="ws-ext-focus-cards">` + selected.map(n => {
    const cells = metrics.map(([key, label, hint]) => {
      const value = Number(n[key] || 0);
      const rank = ranks[key].get(String(n.id)) || 0;
      return `<div class="ws-ext-focus-metric"><span>${label}<em>${hint}</em></span>` +
        `<b>${value.toFixed(4)}</b><small>#${rank} / ${total}</small></div>`;
    }).join("");
    const bridge = Number(n.bridge_communities || 0);
    return `<article class="ws-ext-focus-card">` +
      `<div class="ws-ext-focus-card-head"><strong>${esc(n.name || "")}</strong>` +
        `<span>${esc(n.college || "未知学院")}</span></div>` +
      `<div class="ws-ext-focus-metrics">${cells}</div>` +
      `<p>Louvain 社区 ${esc(n.community ?? "—")}${bridge ? ` · 桥梁节点，连接 ${esc(bridge)} 个社区` : ""}</p>` +
    `</article>`;
  }).join("") + `</div>`;
}

function extNetworkChartCard(data) {
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const degree = data.top15_degree || [];
  const betweenness = data.top15_betweenness || [];
  const pagerank = data.top15_pagerank || [];
  const bridges = data.bridges || [];
  const nodes = extNetworkNodes(data);
  const nodeMap = new Map(nodes.map(n => [String(n.id), n]));
  const focusNodes = extNetworkFocusNodes(data);
  const focusIds = new Set(focusNodes.map(n => String(n.id)));
  const bridgeIds = new Set(bridges.map(x => String(x.id)));
  const labelIds = new Set(pagerank.slice(0, 3).map(x => String(x.id)));
  const maxBtw = Math.max(...betweenness.map(x => num(x.score)), 0.001);
  const topIds = [...new Set([...degree, ...pagerank].map(x => String(x.id)))];
  const pointIds = [...new Set([...topIds, ...focusIds])];
  const points = pointIds.map(id => {
    const n = nodeMap.get(id);
    if (!n) return null;
    const selected = focusIds.has(id);
    return {
      x: num(n.degree),
      y: num(n.pagerank),
      label: selected || labelIds.has(id) ? n.name : "",
      annotate: selected || labelIds.has(id),
      title: `${n.name} · 度 ${num(n.degree).toFixed(4)} · PageRank ${num(n.pagerank).toFixed(4)} · 介数 ${num(n.betweenness).toFixed(4)}${selected ? " · 指定教师" : ""}`,
      size: selected ? 8.5 : 3.5 + (num(n.betweenness) / maxBtw) * 8,
      color: selected ? EXT_CHART_COLORS.danger : bridgeIds.has(id) ? EXT_CHART_COLORS.gold : EXT_CHART_COLORS.accent,
      group: bridgeIds.has(id) ? "bridge" : "other",
    };
  }).filter(Boolean);
  if (!points.length) return "";
  const legend = [["桥梁节点", EXT_CHART_COLORS.gold], ["其他节点", EXT_CHART_COLORS.accent]];
  if (focusNodes.length) legend.push([`指定教师 ${focusNodes.length} 人`, EXT_CHART_COLORS.danger]);
  return extChartCard(
    "度中心性 × PageRank",
    "横轴看合作广度，纵轴看被重要节点连接的程度；红点是指定教师，气泡大小表示介数中心性",
    extScatterSvg(points, {
      xLabel: "度中心性",
      yLabel: "PageRank",
      xMin: 0,
      yMin: 0,
      ariaLabel: "网络中心性关系散点图",
    }),
    {
      meta: `Top 15 并集${focusNodes.length ? ` + 指定 ${focusNodes.length} 人` : ""}`,
      legend,
      note: "坐标取全量 729 位教师的真实指标值；默认图只画 Top 15 并集，指定教师后以红点加入。未出现的教师不代表指标为 0。",
    }
  );
}

function extNetworkFocusSection(data) {
  const nodes = extNetworkNodes(data);
  if (!nodes.length) {
    return `<section class="ws-ext-section"><p class="ws-ext-empty">当前报告没有全量教师指标，请重新运行“网络中心性”后再使用教师聚焦。</p></section>`;
  }
  const labels = extNetworkPickLabels(nodes);
  const options = nodes.map(n => `<option value="${esc(labels.get(String(n.id)))}" label="${esc(n.college || "未知学院")} · #${esc(n.id)}"></option>`).join("");
  return `<section class="ws-ext-section ws-ext-focus" id="ws-ext-network-focus">` +
    `<div class="ws-ext-section-head"><div><h3>教师聚焦</h3>` +
      `<p>默认图只画 Top 15 并集。这里可从 ${nodes.length} 位有合作关系的教师中指定 1–5 人，红点加入上图，并列出四项中心性指标。</p></div>` +
      `<span class="ws-ext-section-meta">可指定 1–5 人</span></div>` +
    `<div class="ws-ext-focus-controls">` +
      `<input id="ws-ext-network-name" list="ws-ext-network-options" autocomplete="off" placeholder="输入或选择教师姓名">` +
      `<datalist id="ws-ext-network-options">${options}</datalist>` +
      `<button class="btn btn-primary" type="button" id="ws-ext-network-add">加入对比</button>` +
      `<button class="btn btn-ghost" type="button" id="ws-ext-network-clear">清空</button>` +
      `<span class="ws-ext-focus-msg" id="ws-ext-network-msg" aria-live="polite"></span>` +
    `</div>` +
    `<div class="ws-ext-focus-chips" id="ws-ext-network-chips">${extNetworkFocusChips(data)}</div>` +
    `<div id="ws-ext-network-focus-result">${extNetworkFocusCards(data)}</div>` +
  `</section>`;
}

function syncExtNetworkFocus() {
  const data = W.extData.network_centrality;
  if (!data) return;
  const chart = document.getElementById("ws-ext-network-chart");
  if (chart) chart.innerHTML = extNetworkChartCard(data);
  const result = document.getElementById("ws-ext-network-focus-result");
  if (result) result.innerHTML = extNetworkFocusCards(data);
  const chips = document.getElementById("ws-ext-network-chips");
  if (chips) chips.innerHTML = extNetworkFocusChips(data);
}

function bindExtNetworkFocus() {
  const data = W.extData.network_centrality;
  const section = document.getElementById("ws-ext-network-focus");
  if (!data || !section) return;
  const nodes = extNetworkNodes(data);
  const labels = extNetworkPickLabels(nodes);
  const input = document.getElementById("ws-ext-network-name");
  const msg = document.getElementById("ws-ext-network-msg");
  const show = (text, cls = "") => {
    if (!msg) return;
    msg.textContent = text || "";
    msg.className = "ws-ext-focus-msg" + (cls ? ` ${cls}` : "");
  };
  const add = () => {
    const raw = String(input && input.value || "").trim();
    if (!raw) {
      show("先输入教师姓名。", "warn");
      return;
    }
    let node = nodes.find(n => labels.get(String(n.id)) === raw);
    if (!node) {
      const sameName = nodes.filter(n => String(n.name || "") === raw);
      if (sameName.length > 1) {
        show(`有 ${sameName.length} 位同名教师，请从下拉列表选择带学院的一项。`, "warn");
        return;
      }
      node = sameName[0];
    }
    if (!node) {
      show("没有找到这位教师。请从下拉列表选择带学院的一项。", "warn");
      return;
    }
    if (W.extNetworkFocus.includes(String(node.id))) {
      show(`${node.name} 已在对比中。`, "warn");
      return;
    }
    if (W.extNetworkFocus.length >= 5) {
      show("最多同时指定 5 位教师。", "warn");
      return;
    }
    W.extNetworkFocus.push(String(node.id));
    if (input) input.value = "";
    syncExtNetworkFocus();
    show(`已加入 ${node.name}。`, "ok");
  };
  const addBtn = document.getElementById("ws-ext-network-add");
  if (addBtn) addBtn.addEventListener("click", add);
  if (input) {
    input.addEventListener("keydown", event => {
      if (event.key === "Enter") {
        event.preventDefault();
        add();
      }
    });
  }
  const clearBtn = document.getElementById("ws-ext-network-clear");
  if (clearBtn) clearBtn.addEventListener("click", () => {
    W.extNetworkFocus = [];
    syncExtNetworkFocus();
    show("已清空指定教师。");
  });
  section.addEventListener("click", event => {
    const btn = event.target.closest("[data-focus-remove]");
    if (!btn) return;
    W.extNetworkFocus = W.extNetworkFocus.filter(id => id !== String(btn.dataset.focusRemove));
    syncExtNetworkFocus();
    show("已移除一位教师。");
  });
}

function renderExtNetworkCentrality(data) {
  const g = data.graph || {};
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const bridges = data.bridges || [];
  let html = extKpis([
    ["节点", String(g.nodes || 0), "合作网络教师", "accent"],
    ["关系边", String(g.edges || 0), `平均度 ${num(g.average_degree).toFixed(1)}`],
    ["网络密度", num(g.density).toFixed(4), `${num(g.connected_components)} 个连通分量`],
    ["社区", String(data.communities || 0), "桥接检测结果"],
  ]);

  html += extNetworkFocusSection(data);
  html += `<div id="ws-ext-network-chart">${extNetworkChartCard(data)}</div>`;

  if (bridges.length) {
    const rows = bridges.slice(0, 10).map(b => ({
      label: b.name || "",
      value: num(b.betweenness),
      display: num(b.betweenness).toFixed(4),
      note: `${b.n_communities || 0} 个社区`,
      color: EXT_CHART_COLORS.gold,
      title: `${b.name}：介数 ${num(b.betweenness).toFixed(4)}，连接 ${b.n_communities || 0} 个社区`,
    }));
    html += `<section class="ws-ext-section">` +
      `<div class="ws-ext-section-head"><div><h3>桥梁节点</h3><p>介数高，表示很多最短路径经过他，通常是跨团队联系人</p></div>` +
      `<span class="ws-ext-section-meta">Top ${rows.length}</span></div>` +
      extBarList(rows) +
      `<p class="ws-ext-note">桥梁节点适合用来发现跨学院合作机会，但不代表其个人成果一定更强。</p>` +
    `</section>`;
  }

  const metrics = [
    ["top15_degree", "度中心性", "合作人数多"],
    ["top15_betweenness", "介数中心性", "跨团队通道"],
    ["top15_pagerank", "PageRank", "被重要节点连接"],
    ["top15_closeness", "接近中心性", "到网络整体更近"],
  ];
  html += `<section class="ws-ext-section">` +
    `<div class="ws-ext-section-head"><div><h3>四类中心性 Top 15</h3><p>同一个教师可能只在一两个指标里突出，需要并列看</p></div></div>` +
    `<div class="ws-quality-grid">`;
  for (const [key, label, hint] of metrics) {
    const items = data[key] || [];
    html += `<div class="ws-quality-panel"><h3>${label}<em>${hint}</em></h3>` +
      (items.length ? `<ul class="ws-issue-list">` + items.slice(0, 15).map(item => {
        const score = num(item.score);
        return `<li><span>${esc(item.name || "")}<small>${esc(item.college || "")}</small></span>` +
          `<b>${score >= 1 ? score.toFixed(1) : score.toFixed(4)}</b></li>`;
      }).join("") + `</ul>` : `<p class="ws-ext-empty">暂无数据。</p>`) + `</div>`;
  }
  html += `</div></section>`;
  return html;
}

function renderExtShap(data) {
  const fi = data.feature_importance || [];
  const local = data.local_explanations || [];
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const first = local[0];
  let html = extKpis([
    ["特征数", String(fi.length), "LTR 模型输入"],
    ["样本", String(data.n_samples || 0), "条训练/解释样本"],
    ["局部解释", String(local.length), "条查询"],
    ["基准分", num(data.expected_value).toFixed(2), "SHAP base value"],
  ]);

  if (fi.length) {
    const rows = fi.slice(0, 10).map(f => ({
      label: extFeatureLabel(f.feature),
      value: num(f.mean_abs_shap),
      display: num(f.mean_abs_shap).toFixed(3),
      color: EXT_CHART_COLORS.accent,
      title: `${extFeatureLabel(f.feature)}：Mean |SHAP| ${num(f.mean_abs_shap).toFixed(3)}`,
    }));
    html += extChartCard(
      "全局特征重要性",
      "Mean |SHAP|：特征在所有样本中的平均绝对贡献",
      extBarList(rows),
      { meta: "Top 10", note: "这是模型层面的重要性，不代表该特征在每一位教师身上都同样重要；局部解释看下一次排序。" }
    );
  }

  if (first) {
    const contributions = (first.contributions || [])
      .slice()
      .sort((a, b) => Math.abs(num(b.shap ?? b.value)) - Math.abs(num(a.shap ?? a.value)))
      .slice(0, 8);
    const rows = contributions.map(c => {
      const value = num(c.shap ?? c.value);
      return {
        label: extFeatureLabel(c.feature || c.name || ""),
        value,
        display: `${value >= 0 ? "+" : ""}${value.toFixed(2)}`,
      };
    });
    html += extChartCard(
      "单条查询的排序解释",
      `查询「${first.query || ""}」：基准分 ${num(first.base_value).toFixed(2)} → 预测分 ${num(first.prediction).toFixed(2)}`,
      extDivergingSvg(rows, {
        positiveLabel: "推高排名",
        negativeLabel: "拉低排名",
        ariaLabel: "SHAP 局部贡献图",
      }),
      {
        meta: `教师 #${first.teacher_id || ""}`,
        legend: [["正贡献", EXT_CHART_COLORS.accent], ["负贡献", EXT_CHART_COLORS.danger]],
        note: "向右表示该特征把这位教师往前排，向左表示往后拉；贡献是模型解释，不是因果关系。",
      }
    );
  }

  if (local.length) {
    html += `<section class="ws-ext-section">` +
      `<div class="ws-ext-section-head"><div><h3>局部解释明细</h3><p>每条查询列出贡献最大的三个特征</p></div>` +
      `<span class="ws-ext-section-meta">${local.length} 条</span></div>` +
      `<div class="ws-table-wrap ws-ext-table-wrap"><table class="ws-table ws-ext-table">` +
      `<thead><tr><th>查询</th><th>教师</th><th>预测分</th><th>Top 贡献特征</th></tr></thead><tbody>` +
      local.slice(0, 10).map(item => {
        const contribs = (item.contributions || [])
          .slice()
          .sort((a, b) => Math.abs(num(b.shap ?? b.value)) - Math.abs(num(a.shap ?? a.value)))
          .slice(0, 3)
          .map(c => `${extFeatureLabel(c.feature || c.name || "")}(${num(c.shap ?? c.value) >= 0 ? "+" : ""}${num(c.shap ?? c.value).toFixed(2)})`)
          .join(" · ");
        return `<tr><td class="ws-ext-query-cell">${esc(item.query || "")}</td>` +
          `<td>${esc(item.teacher_name || `#${item.teacher_id || ""}`)}</td>` +
          `<td class="ws-ext-num">${num(item.prediction).toFixed(2)}</td>` +
          `<td>${esc(contribs)}</td></tr>`;
      }).join("") +
      `</tbody></table></div></section>`;
  }

  // 教师聚焦（全量 SHAP 按 teacher_id 索引）
  const allTeachers = data.all_teachers || [];
  if (allTeachers.length) {
    const focusItems = (W.extFocus && W.extFocus.shap) || [];
    const renderCard = it => {
      const contribs = (it.contributions || [])
        .slice()
        .sort((a, b) => Math.abs(num(b.shap)) - Math.abs(num(a.shap)))
        .slice(0, 5);
      const contribHtml = contribs.map(c =>
        extFocusCardHtml(
          extFeatureLabel(c.feature),
          (num(c.shap) >= 0 ? "+" : "") + num(c.shap).toFixed(2),
          "",
          num(c.shap) >= 0 ? "ok" : "warn"
        )
      ).join("");
      return `<div class="ws-ext-focus-card" data-focus-id="${it.teacher_id}">` +
        `<div class="ws-ext-focus-card-head"><strong>${esc(it.name)}</strong></div>` +
        `<div class="ws-ext-focus-metrics">` +
          extFocusCardHtml("平均预测分", it.avg_prediction != null ? num(it.avg_prediction).toFixed(3) : "—", "SHAP base + 平均贡献") +
          extFocusCardHtml("基准分", it.base_value != null ? num(it.base_value).toFixed(3) : "—", "SHAP base value") +
          extFocusCardHtml("解释查询数", num(it.n_queries), "参与平均") +
        `</div>` +
        (contribHtml ? `<div class="ws-ext-focus-metrics" style="margin-top:7px">${contribHtml}</div>` : "") +
        `</div>`;
    };
    W.extFocusCardRenderers.shap = renderCard;
    const subtitle = `可从 ${allTeachers.length} 位教师中指定 1–5 人，展示其平均预测分与贡献最大的特征。`;
    html += extFocusSection("shap", focusItems, renderCard, {
      title: "教师聚焦",
      subtitle,
      meta: "可指定 1–5 人",
    });
  }
  return html || `<p class="ws-muted">无数据。</p>`;
}

function renderExtPca(data) {
  const evr = data.explained_variance_ratio || [];
  const cum = data.cumulative_variance_ratio || [];
  const featureNames = data.feature_names || [];
  const comps = data.components || {};
  const colleges = Object.entries(data.by_college || {});
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  let html = extKpis([
    ["样本", String(data.n_samples || 0), "教师画像记录", "accent"],
    ["特征", String(data.n_features || 0), featureNames.slice(0, 2).join("、")],
    ["PC1 方差", `${(num(evr[0]) * 100).toFixed(1)}%`, "单个主成分"],
    ["前两主成分", `${(num(cum[1]) * 100).toFixed(1)}%`, "二维图可解释比例", "accent"],
  ]);

  if (colleges.length) {
    const maxCount = Math.max(...colleges.map(([, c]) => num(c.count)), 1);
    const colors = colleges.map((_, i) => extCollegeColor(i));
    const points = colleges.map(([name, c], i) => {
      const mean = c.pca_mean || [0, 0];
      const std = c.pca_std || [0, 0];
      return {
        x: num(mean[0]),
        y: num(mean[1]),
        label: String(i + 1),
        color: colors[i],
        size: 4 + Math.sqrt(num(c.count) / maxCount) * 8,
        title: `${name} · ${num(c.count)} 位 · 质心 (${num(mean[0]).toFixed(2)}, ${num(mean[1]).toFixed(2)}) · 组内 1σ (${num(std[0]).toFixed(2)}, ${num(std[1]).toFixed(2)})`,
      };
    });
    const ellipses = colleges.map(([name, c], i) => {
      const mean = c.pca_mean || [0, 0];
      const std = c.pca_std || [0, 0];
      return {
        x: num(mean[0]),
        y: num(mean[1]),
        rx: Math.max(0.05, num(std[0])),
        ry: Math.max(0.05, num(std[1])),
        color: colors[i],
        title: `${name} 组内 1σ 范围`,
      };
    });
    const xs = colleges.flatMap(([, c]) => {
      const mean = c.pca_mean || [0, 0], std = c.pca_std || [0, 0];
      return [num(mean[0]) - num(std[0]), num(mean[0]) + num(std[0])];
    });
    const ys = colleges.flatMap(([, c]) => {
      const mean = c.pca_mean || [0, 0], std = c.pca_std || [0, 0];
      return [num(mean[1]) - num(std[1]), num(mean[1]) + num(std[1])];
    });
    const legend = colleges.map(([name, c], i) => [`${i + 1}. ${name}`, colors[i], `${num(c.count)} 位`]);
    // 全量教师散点（如可用）
    const allTeachers = data.all_teachers || [];
    const focusItems = (W.extFocus && W.extFocus.pca) || [];
    const chartId = "ws-ext-focus-chart-pca";
    const focusChart = `<div id="${chartId}">${renderExtPcaFocusChart(data, focusItems, { xs, ys, ellipses, legend, colors, colleges })}</div>`;
    html += extChartCard(
      "教师画像二维投影",
      allTeachers.length
        ? `${data.n_samples || 0} 位教师逐人 PC1/PC2 坐标；红点为指定教师，编号圆圈为学院质心`
        : "学院质心与组内 1σ 分布范围；点大小表示教师人数",
      allTeachers.length ? focusChart : extScatterSvg(points, {
        xLabel: "PC1（第一主成分）",
        yLabel: "PC2（第二主成分）",
        xDomain: [Math.min(...xs), Math.max(...xs)],
        yDomain: [Math.min(...ys), Math.max(...ys)],
        ellipses,
        ariaLabel: "PCA 学院质心与分布范围",
      }),
      {
        meta: `${data.n_samples || 0} 位教师`,
        legend,
        note: allTeachers.length
          ? "全量教师以学院色小点呈现；指定教师后红点高亮。编号对应图例，二维图会丢失部分信息，不能据此判断单个教师。"
          : "报告未包含逐教师坐标，请重新运行“PCA”后再使用教师聚焦。编号对应图例，二维图会丢失部分信息，不能据此判断单个教师。",
      }
    );
  }

  if (evr.length) {
    const rows = evr.map((v, i) => ({
      label: `PC${i + 1}`,
      value: num(v),
      display: `${(num(v) * 100).toFixed(1)}%`,
      note: cum[i] ? `累计 ${(num(cum[i]) * 100).toFixed(1)}%` : "",
      color: i < 2 ? EXT_CHART_COLORS.accent : EXT_CHART_COLORS.muted,
    }));
    html += extChartCard(
      "方差解释率",
      "每个主成分保留了多少原始画像信息",
      extBarList(rows),
      { meta: `前 ${evr.length} 个累计 ${(num(cum[cum.length - 1]) * 100).toFixed(1)}%`, note: "前两个主成分用于二维图；后面的主成分仍包含信息，但不再画进这张平面图。" }
    );
  }

  if (Object.keys(comps).length) {
    const pcs = Object.keys(comps).sort((a, b) => num(a.replace("PC", "")) - num(b.replace("PC", "")));
    const feats = featureNames.length ? featureNames : Object.keys((comps[pcs[0]] || {}).loadings || {});
    html += `<section class="ws-ext-section">` +
      `<div class="ws-ext-section-head"><div><h3>主成分载荷</h3><p>哪个画像指标在哪个主成分上权重更大</p></div>` +
      `<span class="ws-ext-section-meta">载荷矩阵</span></div>` +
      `<div class="ws-table-wrap ws-ext-table-wrap"><table class="ws-table ws-ext-table ws-ext-table-loading">` +
      `<thead><tr><th>特征</th>${pcs.map(pc => `<th class="ws-ext-num">${esc(pc)}</th>`).join("")}</tr></thead><tbody>` +
      feats.map(feat => `<tr><td class="ws-ext-query-cell">${esc(feat)}</td>` +
        pcs.map(pc => {
          const val = num(((comps[pc] || {}).loadings || {})[feat]);
          return `<td class="ws-ext-num ${val >= 0 ? "ws-ext-loading-pos" : "ws-ext-loading-neg"}">${val.toFixed(3)}</td>`;
        }).join("") + `</tr>`).join("") +
      `</tbody></table></div>` +
      `<p class="ws-ext-note">正值和负值表示方向，绝对值表示强度。PC1 主要区分科研产出体量，PC2 更多由荣誉和博导身份拉开；不能把载荷直接当成因果权重。</p>` +
    `</section>`;
  }

  // 教师聚焦
  const allTeachers = data.all_teachers || [];
  if (allTeachers.length) {
    const focusItems = (W.extFocus && W.extFocus.pca) || [];
    const featNames = data.feature_names || [];
    const renderCard = it => {
      const pc = it.pc || [];
      const feat = it.feat || [];
      const featsHtml = featNames.length ? featNames.map((fn, i) =>
        extFocusCardHtml(fn, num(feat[i]).toFixed(2), "标准化后")
      ).join("") : "";
      return `<div class="ws-ext-focus-card" data-focus-id="${it.id}">` +
        `<div class="ws-ext-focus-card-head"><strong>${esc(it.name)}</strong><span>${esc(it.college || "")}</span></div>` +
        `<div class="ws-ext-focus-metrics">` +
          extFocusCardHtml("PC1", pc[0] != null ? num(pc[0]).toFixed(2) : "—") +
          extFocusCardHtml("PC2", pc[1] != null ? num(pc[1]).toFixed(2) : "—") +
          (pc[2] != null ? extFocusCardHtml("PC3", num(pc[2]).toFixed(2)) : "") +
          (pc[3] != null ? extFocusCardHtml("PC4", num(pc[3]).toFixed(2)) : "") +
          (pc[4] != null ? extFocusCardHtml("PC5", num(pc[4]).toFixed(2)) : "") +
        `</div>` +
        (featsHtml ? `<div class="ws-ext-focus-metrics" style="margin-top:7px">${featsHtml}</div>` : "") +
        `</div>`;
    };
    W.extFocusCardRenderers.pca = renderCard;
    W.extFocusChartRenderers.pca = (d, items) => renderExtPcaFocusChart(d, items, {
      xs: (d.by_college ? Object.values(d.by_college).flatMap(c => {
        const mean = c.pca_mean || [0, 0], std = c.pca_std || [0, 0];
        return [num(mean[0]) - num(std[0]), num(mean[0]) + num(std[0])];
      }) : undefined),
      ys: (d.by_college ? Object.values(d.by_college).flatMap(c => {
        const mean = c.pca_mean || [0, 0], std = c.pca_std || [0, 0];
        return [num(mean[1]) - num(std[1]), num(mean[1]) + num(std[1])];
      }) : undefined),
    });
    const subtitle = `可从 ${allTeachers.length} 位教师中指定 1–5 人，红点加入上图，并展示 PC 坐标与标准化特征。`;
    html += extFocusSection("pca", focusItems, renderCard, {
      title: "教师聚焦",
      subtitle,
      meta: "可指定 1–5 人",
    });
  }
  return html;
}

function renderExtPcaFocusChart(data, focusItems, opts) {
  const all = data.all_teachers || [];
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  if (!all.length) return `<p class="ws-ext-empty">报告未包含逐教师坐标。</p>`;
  const colleges = Object.keys(data.by_college || {});
  const colors = colleges.map((_, i) => extCollegeColor(i));
  const focusIds = new Set((focusItems || []).map(t => t.id));
  const nameMap = new Map((focusItems || []).map(t => [t.id, t.name]));
  const points = all.map(t => {
    const pc = t.pc || [0, 0];
    const ci = colleges.indexOf(t.college);
    const color = ci >= 0 ? colors[ci] : EXT_CHART_COLORS.other;
    const selected = focusIds.has(t.id);
    return {
      x: num(pc[0]), y: num(pc[1]),
      color: selected ? EXT_CHART_COLORS.danger : color,
      size: selected ? 9 : 2.4,
      label: selected ? (nameMap.get(t.id) || t.name) : "",
      annotate: selected,
      title: `${t.name}${selected ? " · 指定教师" : ""}（${t.college || "未知"}）· PC1=${num(pc[0]).toFixed(2)} PC2=${num(pc[1]).toFixed(2)}`,
    };
  });
  const ellipses = (opts && opts.ellipses) || colleges.map((name, i) => {
    const c = (data.by_college || {})[name] || {};
    const mean = c.pca_mean || [0, 0], std = c.pca_std || [0, 0];
    return { x: num(mean[0]), y: num(mean[1]), rx: Math.max(0.05, num(std[0])), ry: Math.max(0.05, num(std[1])), color: colors[i], title: name + " 1σ" };
  });
  const legend = colleges.map((name, i) => [name, colors[i]]);
  if (focusItems && focusItems.length) legend.push([`指定教师 ${focusItems.length} 人`, EXT_CHART_COLORS.danger]);
  const domain = {
    xDomain: opts && opts.xs ? [Math.min(...opts.xs), Math.max(...opts.xs)] : undefined,
    yDomain: opts && opts.ys ? [Math.min(...opts.ys), Math.max(...opts.ys)] : undefined,
  };
  return extScatterSvg(points, {
    xLabel: "PC1（第一主成分）", yLabel: "PC2（第二主成分）",
    ellipses, legend, height: 380, ariaLabel: "PCA 全量教师投影",
    ...domain,
  });
}

function renderExtAnomaly(data) {
  // 兼容旧格式（数组）和新格式（{top20, all_scores, n_total}）
  const items = Array.isArray(data) ? data : (data.top20 || data.items || []);
  const allScores = Array.isArray(data) ? null : (data.all_scores || null);
  if (!items.length && !allScores) return `<p class="ws-muted">无异常记录。</p>`;
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const colleges = [...new Set(items.map(item => item.college).filter(Boolean))];
  const scores = items.map(item => num(item.score));
  const avgScore = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  const lowest = scores.length ? Math.min(...scores) : 0;
  const labelIds = new Set(items.slice().sort((a, b) => num(a.score) - num(b.score)).slice(0, 5).map(item => item.teacher_id));
  let html = extKpis([
    ["异常教师", String(items.length), "IsolationForest 命中", "danger"],
    ["涉及学院", String(colleges.length), "按学院去重"],
    ["平均异常分", avgScore.toFixed(2), "越低越异常"],
    ["最低分", lowest.toFixed(2), "优先复核", "warn"],
  ]);

  const focusItems = (W.extFocus && W.extFocus.anomaly_detection) || [];
  const chartId = "ws-ext-focus-chart-anomaly_detection";
  const focusChart = `<div id="${chartId}">${renderExtAnomalyFocusChart(data, focusItems)}</div>`;
  html += extChartCard(
    "异常分数 × 论文数",
    allScores ? "全量教师异常分数（分数越低越异常）；红点为指定教师" : "分数越低越异常；标注为风险最高的前 5 位教师",
    allScores ? focusChart : extScatterSvg(items.map(item => {
      const features = item.features || {};
      const score = num(item.score);
      return {
        x: num(features.paper_count),
        y: score,
        label: labelIds.has(item.teacher_id) ? item.name : "",
        annotate: labelIds.has(item.teacher_id),
        title: `${item.name || ""} · 论文 ${num(features.paper_count)} · 异常分 ${score.toFixed(2)}`,
        size: 4 + Math.min(8, Math.abs(score) * 8),
        color: labelIds.has(item.teacher_id) ? EXT_CHART_COLORS.danger : EXT_CHART_COLORS.gold,
      };
    }), {
      xLabel: "论文数", yLabel: "异常分数（越低越异常）", xMin: 0, ariaLabel: "异常检测散点图",
    }),
    {
      meta: allScores ? `${allScores.length} 位（全量）` : `${items.length} 位（Top 20）`,
      legend: allScores
        ? [["正常", EXT_CHART_COLORS.accent], ["异常", EXT_CHART_COLORS.gold]]
        : [["前 5 位", EXT_CHART_COLORS.danger], ["其他异常", EXT_CHART_COLORS.gold]],
      note: allScores
        ? "全量 729 位教师分数已导出；指定教师后红点高亮。论文数少本身不是错误，异常可能来自引用、荣誉、评分等极端值。"
        : "论文数少本身不是错误；异常可能来自引用、荣誉、评分等极端值，必须看右侧原因和原始字段。",
    }
  );

  html += `<section class="ws-ext-section">` +
    `<div class="ws-ext-section-head"><div><h3>异常教师与原因</h3><p>先看极端特征，再判断是数据问题还是真实异常值</p></div>` +
    `<span class="ws-ext-section-meta">${items.length} 位</span></div>` +
    `<div class="ws-ext-anomaly-list">` +
    items.slice(0, 20).map(item => {
      const feats = item.top_extreme_features || [];
      const reasons = item.reasons || [];
      return `<div class="ws-ext-anomaly-card">` +
        `<div class="ws-anomaly-head">` +
          `<span class="ws-anomaly-name">${esc(item.name || "")} <span class="ws-anomaly-college">${esc(item.college || "")}</span></span>` +
          `<span class="ws-anomaly-score">${num(item.score).toFixed(2)}</span>` +
        `</div>` +
        (feats.length ? `<div class="ws-anomaly-tags">` + feats.map(f => `<span class="ws-anomaly-tag">${esc(extFeatureLabel(f))}</span>`).join("") + `</div>` : "") +
        (reasons.length ? `<div class="ws-anomaly-reasons"><b>原因：</b>${esc(reasons.join("；"))}</div>` : "") +
      `</div>`;
    }).join("") +
    `</div></section>`;

  // 教师聚焦
  if (allScores) {
    const renderCard = it => {
      const zList = it.z_top || [];
      const zHtml = zList.length ? zList.map(z =>
        extFocusCardHtml(extFeatureLabel(z.feature), (z.z >= 0 ? "+" : "") + num(z.z).toFixed(1), "Z-score")
      ).join("") : "";
      return `<div class="ws-ext-focus-card" data-focus-id="${it.teacher_id}">` +
        `<div class="ws-ext-focus-card-head"><strong>${esc(it.name)}</strong><span>${esc(it.college || "")}</span></div>` +
        `<div class="ws-ext-focus-metrics">` +
          extFocusCardHtml("异常分", num(it.score).toFixed(3), it.label === -1 ? "异常" : "正常", it.label === -1 ? "warn" : "") +
          extFocusCardHtml("标签", it.label === -1 ? "异常" : "正常", "IsolationForest") +
          (zHtml ? `<div style="grid-column:1/-1"></div>${zHtml}` : "") +
        `</div></div>`;
    };
    W.extFocusCardRenderers.anomaly_detection = renderCard;
    W.extFocusChartRenderers.anomaly_detection = (d, items) => renderExtAnomalyFocusChart(d, items);
    const subtitle = `可从 ${allScores.length} 位教师中指定 1–5 人，红点加入上图，并展示异常分、标签与极端特征。`;
    html += extFocusSection("anomaly_detection", focusItems, renderCard, {
      title: "教师聚焦",
      subtitle,
      meta: "可指定 1–5 人",
    });
  }
  return html;
}

function renderExtAnomalyFocusChart(data, focusItems) {
  const all = Array.isArray(data) ? data : (data.all_scores || []);
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  if (!all.length) return `<p class="ws-ext-empty">报告未包含全量分数。</p>`;
  const focusIds = new Set((focusItems || []).map(t => t.teacher_id));
  const nameMap = new Map((focusItems || []).map(t => [t.teacher_id, t.name]));
  const points = all.map(t => {
    const score = num(t.score);
    const selected = focusIds.has(t.teacher_id);
    const isAnom = t.label === -1;
    return {
      x: num(t.paper_count != null ? t.paper_count : (t.features || {}).paper_count),
      y: score,
      color: selected ? EXT_CHART_COLORS.danger : (isAnom ? EXT_CHART_COLORS.gold : EXT_CHART_COLORS.accent),
      size: selected ? 9 : 3,
      label: selected ? (nameMap.get(t.teacher_id) || t.name) : "",
      annotate: selected,
      title: `${t.name}${selected ? " · 指定教师" : ""} · 异常分 ${score.toFixed(3)} · ${isAnom ? "异常" : "正常"}`,
    };
  });
  const legend = [["正常", EXT_CHART_COLORS.accent], ["异常", EXT_CHART_COLORS.gold]];
  if (focusItems && focusItems.length) legend.push([`指定教师 ${focusItems.length} 人`, EXT_CHART_COLORS.danger]);
  return extScatterSvg(points, {
    xLabel: "论文数", yLabel: "异常分数（越低越异常）",
    xMin: 0, legend, height: 380, ariaLabel: "异常检测全量散点图",
  });
}

function renderExtKgSearch(data) {
  const kg = data.kg || {};
  const summary = data.summary || {};
  const queries = data.per_query || [];
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const fmt = (v) => num(v).toFixed(3);
  const bm25 = num((summary.bm25 || {}).ndcg10);
  const hybrid = num((summary.hybrid_3 || {}).ndcg10);
  const delta = hybrid - bm25;
  const totalRelevant = queries.reduce((sum, q) => sum + num(q.relevant), 0);

  const nodeMap = { teacher: "教师", topic: "主题", paper: "论文", course: "课程" };
  const edgeMap = { collab: "合作", research: "研究", publish: "发表", teach: "教学" };
  const chips = (values, labels) => (values || [])
    .map(v => `<span class="ws-ext-chip">${esc(labels[v] || v)}</span>`).join("");

  const weightEntries = [
    ["bm25", "BM25", "ws-ext-weight-bm25"],
    ["topic", "主题", "ws-ext-weight-topic"],
    ["kg", "知识图谱", "ws-ext-weight-kg"],
  ];
  const weights = kg.weights || {};
  const weightTotal = weightEntries.reduce((sum, [key]) => sum + num(weights[key]), 0) || 1;
  const weightBar = `<div class="ws-ext-weight-bar" aria-label="三路融合权重">` +
    weightEntries.map(([key, label, cls]) => {
      const value = num(weights[key]);
      return `<span class="${cls}" style="flex:${value}" title="${esc(label)} ${(value * 100).toFixed(0)}%"></span>`;
    }).join("") + `</div>` +
    `<div class="ws-ext-weight-legend">` +
      weightEntries.map(([key, label, cls]) => {
        const value = num(weights[key]);
        return `<span><i class="${cls}"></i>${esc(label)} <b>${(value / weightTotal * 100).toFixed(0)}%</b></span>`;
      }).join("") +
    `</div>`;

  const configCard = (label, body, note) =>
    `<div class="ws-ext-config-item"><span class="ws-ext-config-label">${esc(label)}</span>` +
    `<div class="ws-ext-config-value">${body}</div>` +
    (note ? `<small>${esc(note)}</small>` : "") + `</div>`;

  const kpi = (label, value, note, cls) =>
    `<div class="ws-ext-kpi ${cls || ""}"><span>${esc(label)}</span><strong>${esc(value)}</strong>` +
    (note ? `<small>${esc(note)}</small>` : "") + `</div>`;

  let html = `<div class="ws-ext-kpis">` +
    kpi("查询集", String(queries.length), "条标注查询", "accent") +
    kpi("融合 NDCG@10", fmt(hybrid), `较 BM25 ${delta >= 0 ? "+" : ""}${delta.toFixed(3)}`, delta >= 0 ? "accent" : "warn") +
    kpi("BM25 基线", fmt(bm25), "词法检索") +
    kpi("标注规模", String(totalRelevant), "条相关标注") +
  `</div>`;

  if (queries.length) {
    const deltaRows = queries.map(q => {
      const value = num((q.hybrid_3 || {}).ndcg10) - num((q.bm25 || {}).ndcg10);
      return {
        label: q.query || "",
        value,
        display: `${value >= 0 ? "+" : ""}${value.toFixed(3)}`,
      };
    });
    html += extChartCard(
      "逐查询增量",
      "融合排序相对 BM25 的 NDCG@10 变化；向右表示融合更好",
      extDivergingSvg(deltaRows, {
        positiveLabel: "融合更高",
        negativeLabel: "融合更低",
        ariaLabel: "知识图谱逐查询 NDCG 增量图",
      }),
      {
        meta: `平均 ${delta >= 0 ? "+" : ""}${delta.toFixed(3)}`,
        legend: [["融合更高", EXT_CHART_COLORS.accent], ["融合更低", EXT_CHART_COLORS.danger]],
        note: "平均增益不代表每条查询都提升；如果某些查询明显为负，应优先检查图谱扩展是否引入了无关教师。",
      }
    );
  }

  html += `<section class="ws-ext-section">` +
    `<div class="ws-ext-section-head"><div><h3>实验配置</h3><p>图谱扩展与三路融合的当前参数</p></div></div>` +
    `<div class="ws-ext-config-grid">` +
      configCard("图谱节点", chips(kg.node_types, nodeMap), "参与扩展的实体类型") +
      configCard("关系边", chips(kg.edge_types, edgeMap), "参与扩展的关系类型") +
      configCard("扩展范围", `<span class="ws-ext-config-number">${num(kg.max_hops)}</span><span class="ws-ext-config-unit">跳</span>`, `衰减系数 ${num(kg.decay)}`) +
      configCard("融合权重", weightBar, "BM25 / 主题 / 知识图谱") +
    `</div>` +
  `</section>`;

  if (queries.length) {
    html += `<section class="ws-ext-section">` +
      `<div class="ws-ext-section-head"><div><h3>逐查询评估</h3><p>NDCG@10 越高表示相关教师排得越靠前</p></div>` +
        `<span class="ws-ext-section-meta">${queries.length} 条查询</span></div>` +
      `<div class="ws-table-wrap ws-ext-table-wrap"><table class="ws-table ws-ext-table ws-ext-table-kg" aria-label="知识图谱检索逐查询结果">` +
        `<thead><tr><th class="ws-ext-query-col">查询</th><th class="ws-ext-num">标注</th>` +
          `<th class="ws-ext-num">BM25</th><th class="ws-ext-num">主题</th><th class="ws-ext-num">知识图谱</th><th class="ws-ext-num">融合</th></tr></thead><tbody>` +
        queries.slice(0, 20).map(q => {
          const hybridRow = num((q.hybrid_3 || {}).ndcg10);
          const bm25Row = num((q.bm25 || {}).ndcg10);
          const best = hybridRow >= bm25Row;
          return `<tr>` +
            `<td class="ws-ext-query-cell">${esc(q.query || "")}</td>` +
            `<td class="ws-ext-num">${num(q.relevant)}</td>` +
            `<td class="ws-ext-num">${fmt(bm25Row)}</td>` +
            `<td class="ws-ext-num">${fmt((q.topic || {}).ndcg10)}</td>` +
            `<td class="ws-ext-num">${fmt((q.kg || {}).ndcg10)}</td>` +
            `<td class="ws-ext-num ${best ? "ws-ext-num-best" : ""}">${fmt(hybridRow)}</td>` +
          `</tr>`;
        }).join("") +
      `</tbody></table></div>` +
      `<p class="ws-ext-note">离线评估：${queries.length} 条查询，数值为 NDCG@10。结果用于方法对比，不代表线上效果。</p>` +
    `</section>`;
  }
  return html;
}

function renderExtGeneric(data) {
  return `<pre class="ws-ext-pre">${esc(JSON.stringify(data, null, 2))}</pre>`;
}

async function openExtDetailPage(moduleId) {
  const page = el("ext-detail-page");
  if (!page) return;
  const item = W.extItems.find(i => i.id === moduleId);
  const nameZh = item ? item.name_zh : moduleId;
  const desc = item ? item.description : "";
  const isRunning = item ? item.run_status === "running" : false;
  const statusCls = isRunning ? "ws-ext-status-running" : item && item.run_status === "error" ? "ws-ext-status-error" : "ws-ext-status-ready";
  const statusLabel = isRunning ? "运行中" : item && item.run_status === "error" ? "失败" : item && item.has_data ? "就绪" : "无数据";
  const updated = item && item.last_modified ? `报告更新于 ${esc(item.last_modified)}` : "暂无报告";

  W.activeExtDetail = moduleId;
  if (moduleId === "network_centrality") W.extNetworkFocus = [];
  if (W.extFocus && W.extFocus[moduleId]) W.extFocus[moduleId] = [];
  const intro = document.querySelector(".ws-ext-intro");
  if (intro) intro.classList.add("hidden");
  page.classList.remove("hidden");
  el("extensions-grid").classList.add("hidden");
  page.innerHTML = `<div class="ws-ext-page-loading"><p class="ws-muted">加载数据中…</p></div>`;

  try {
    const data = await api("/api/extensions/" + moduleId);
    W.extData[moduleId] = data.data;
    const detailHtml = W.extData[moduleId] ? renderExtDetail(moduleId) : `<p class="ws-muted">无数据。</p>`;
    page.innerHTML =
      `<div class="ws-ext-page">` +
        `<div class="ws-ext-page-top">` +
          `<button class="ws-ext-back" type="button">← 返回分析中心</button>` +
          `<button class="btn btn-ghost ws-ext-page-run" type="button" ${isRunning ? "disabled" : ""}>` +
            `${isRunning ? "运行中…" : "重新运行"}` +
          `</button>` +
        `</div>` +
        `<div class="ws-ext-page-head">` +
          `<div class="ws-ext-page-head-main">` +
            `<div class="ws-ext-page-title-row"><h2>${esc(nameZh)}</h2>` +
              `<span class="ws-ext-status ${statusCls}">${statusLabel}</span></div>` +
            (desc ? `<p>${esc(desc)}</p>` : "") +
          `</div>` +
          `<div class="ws-ext-page-meta">${updated}</div>` +
        `</div>` +
        `<div class="ws-ext-page-body">` +
          (W.extData[moduleId] ? extMethodBrief(moduleId, W.extData[moduleId]) : "") +
          detailHtml +
        `</div>` +
      `</div>`;
    page.querySelector(".ws-ext-back").addEventListener("click", closeExtDetailPage);
    const runBtn = page.querySelector(".ws-ext-page-run");
    if (runBtn && !isRunning) runBtn.addEventListener("click", () => runExtension(moduleId, runBtn));
    if (moduleId === "network_centrality") bindExtNetworkFocus();
    const focusModules = ["graph_embeddings", "pca", "anomaly_detection", "direction_shift", "cold_start", "shap"];
    if (focusModules.includes(moduleId) && W.extData[moduleId]) {
      extBindFocus(moduleId, W.extData[moduleId]);
    }
  } catch (err) {
    page.innerHTML = `<div class="ws-ext-page">` +
      `<div class="ws-ext-page-top"><button class="ws-ext-back" type="button">← 返回分析中心</button></div>` +
      `<div class="ws-ext-page-body"><p class="ws-inline-status error">加载失败：${esc(err.message)}</p></div>` +
      `</div>`;
    page.querySelector(".ws-ext-back").addEventListener("click", closeExtDetailPage);
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function closeExtDetailPage() {
  const page = el("ext-detail-page");
  if (!page) return;
  W.activeExtDetail = null;
  page.classList.add("hidden");
  page.innerHTML = "";
  el("extensions-grid").classList.remove("hidden");
  const intro = document.querySelector(".ws-ext-intro");
  if (intro) intro.classList.remove("hidden");
}

async function runExtension(moduleId, trigger) {
  const card = el("ext-card-" + moduleId);
  const buttons = [trigger, card ? card.querySelector("[data-run]") : null].filter(Boolean);
  if (card) card.classList.add("ws-ext-running");
  buttons.forEach(btn => {
    btn.disabled = true;
    btn.textContent = "运行中…";
  });
  try {
    await api("/api/extensions/" + moduleId + "/run", { method: "POST" });
    startExtPolling(moduleId);
  } catch (err) {
    if (card) {
      card.classList.remove("ws-ext-running");
      card.classList.add("ws-ext-error");
    }
    if (trigger) trigger.textContent = "运行失败";
    setTimeout(() => {
      buttons.forEach(btn => {
        btn.disabled = false;
        btn.textContent = "重新运行";
      });
    }, 2000);
  }
}

function startExtPolling(moduleId) {
  if (W.extRunTimers[moduleId]) return;
  let ticks = 0;
  W.extRunTimers[moduleId] = window.setInterval(async () => {
    ticks += 1;
    if (ticks > 100) {
      stopExtPolling(moduleId);
      loadExtensions();
      return;
    }
    try {
      const data = await api("/api/extensions/" + moduleId + "/status");
      const status = data.status;
      if (status === "done" || status === "error" || status === "idle") {
        stopExtPolling(moduleId);
        delete W.extData[moduleId];
        await loadExtensions();
        const card = el("ext-card-" + moduleId);
        if (card && status === "done") {
          card.style.borderColor = "var(--accent)";
          setTimeout(() => { if (card) card.style.borderColor = ""; }, 1500);
        }
        if (W.activeExtDetail === moduleId) {
          await openExtDetailPage(moduleId);
        }
      }
    } catch (err) {
      /* 轮询失败继续下一轮 */
    }
  }, 3000);
}

function stopExtPolling(moduleId) {
  if (W.extRunTimers[moduleId]) {
    window.clearInterval(W.extRunTimers[moduleId]);
    delete W.extRunTimers[moduleId];
  }
}

document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  bind();
  loadStatus();
  loadHistory();
  initTabs();
  initTopMenu();
  const token = initialJobToken();
  if (token) openJob(token);
});
