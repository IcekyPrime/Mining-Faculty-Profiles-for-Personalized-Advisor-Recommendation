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

function renderExtCards() {
  const grid = el("extensions-grid");
  if (!W.extItems.length) {
    grid.innerHTML = `<p class="ws-muted">暂无扩展模块。</p>`;
    return;
  }
  grid.innerHTML = W.extItems.map(item => {
    const isRunning = item.run_status === "running";
    const isError = item.run_status === "error";
    const cls = isRunning ? "ws-ext-running" : isError ? "ws-ext-error" : "";
    const statusCls = isRunning ? "ws-ext-status-running" : isError ? "ws-ext-status-error" : "ws-ext-status-ready";
    const statusLabel = isRunning ? "运行中" : isError ? "失败" : item.has_data ? "就绪" : "无数据";
    const metricsHtml = (item.metrics || []).slice(0, 4).map(m =>
      `<div class="ws-ext-metric ${m[3] || ""}"><span>${esc(m[0])}</span>` +
      `<strong>${esc(m[1])}</strong>` + (m[2] ? `<em>${esc(m[2])}</em>` : "") + `</div>`
    ).join("");
    return `<div class="ws-card ws-ext-card ${cls}" id="ext-card-${esc(item.id)}">` +
      `<div class="ws-ext-card-body" data-open="${esc(item.id)}">` +
        `<div class="ws-ext-card-title">` +
          `<h2>${esc(item.name_zh)}</h2>` +
          `<p class="ws-ext-card-desc">${esc(item.description)}</p>` +
        `</div>` +
        (metricsHtml ? `<div class="ws-ext-metrics">${metricsHtml}</div>` : "") +
        `<div class="ws-ext-card-foot">` +
          `<span class="ws-ext-status ${statusCls}">${statusLabel}</span>` +
          (item.last_modified ? `<span class="ws-ext-meta">更新于 ${esc(item.last_modified)}</span>` : "") +
          `<span class="ws-ext-view">查看详情 →</span>` +
        `</div>` +
      `</div>` +
      `<div class="ws-ext-card-actions">` +
        `<button class="btn btn-ghost ws-ext-run-btn" data-run="${esc(item.id)}" type="button" ${isRunning ? "disabled" : ""}>` +
          `${isRunning ? "运行中…" : "重新运行"}` +
        `</button>` +
      `</div>` +
    `</div>`;
  }).join("");

  grid.querySelectorAll("[data-run]").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      runExtension(btn.dataset.run);
    });
  });
  grid.querySelectorAll("[data-open]").forEach(body => {
    body.addEventListener("click", () => openExtDetailPage(body.dataset.open));
    body.style.cursor = "pointer";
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
  let html = "";
  const collisions = data.name_collisions || [];
  if (collisions.length) {
    html += `<div class="ws-quality-panel"><h3>重名教师（${collisions.length} 组）</h3><ul class="ws-issue-list">` +
      collisions.slice(0, 10).map(c => `<li><span>${esc(c.name || "")}</span><b>${c.teachers || c.count || ""}</b></li>`).join("") +
      `</ul></div>`;
  }
  const q = data.quality_issues || {};
  const issues = Object.entries(q);
  if (issues.length) {
    html += `<div class="ws-quality-panel"><h3>数据质量问题</h3><ul class="ws-issue-list">` +
      issues.map(([key, v]) => {
        const count = typeof v === "object" && v !== null ? v.count : v;
        return `<li><span>${esc(key)}</span><b>${count}</b></li>`;
      }).join("") + `</ul></div>`;
  }
  const plan = data.repair_plan;
  if (plan && (Array.isArray(plan) ? plan.length : Object.keys(plan).length)) {
    html += `<div class="ws-quality-panel"><h3>修复建议</h3><pre class="ws-ext-pre">${esc(JSON.stringify(plan, null, 2))}</pre></div>`;
  }
  return html || `<p class="ws-muted">无详细数据。</p>`;
}

function renderExtGraphEmbeddings(data) {
  const emb = data.embedding || {};
  const anom = data.anomalies || {};
  let html = `<div class="ws-kv"><div class="k">嵌入方法</div><div class="v">${esc(emb.method || "—")}</div>` +
    `<div class="k">维度</div><div class="v">${emb.dim || "—"}</div>` +
    `<div class="k">节点数</div><div class="v">${emb.n_nodes || "—"}</div></div>`;
  const types = { hub: "枢纽节点", bridge: "桥梁节点", influencer: "高影响力", isolated: "孤立节点" };
  html += `<div class="ws-quality-grid">`;
  for (const [key, label] of Object.entries(types)) {
    const items = anom[key] || [];
    html += `<div class="ws-quality-panel"><h3>${label}（${items.length}）</h3><ul class="ws-issue-list">` +
      items.slice(0, 8).map(item => `<li><span>${esc(typeof item === "object" ? (item.name || item.teacher || JSON.stringify(item)) : String(item))}</span>` +
      (typeof item === "object" ? `<b>${item.score || item.value || ""}</b>` : "") + `</li>`).join("") +
      `</ul></div>`;
  }
  html += `</div>`;
  return html;
}

function renderExtDirectionShift(data) {
  const cp = data.changepoints || {};
  const top = cp.top_shift || [];
  let html = `<div class="ws-kv"><div class="k">符合条件教师</div><div class="v">${cp.total_eligible || 0}</div>` +
    `<div class="k">有变点</div><div class="v">${cp.with_changepoint || 0}</div></div>`;
  if (top.length) {
    html += `<div class="ws-table-wrap"><table class="ws-table" style="min-width:0">` +
      `<thead><tr><th>教师</th><th>学院</th><th>变点位置</th><th>漂移分</th></tr></thead><tbody>` +
      top.slice(0, 20).map(t => `<tr>` +
        `<td>${esc(t.name || t.teacher_name || t.teacher_id || "")}</td>` +
        `<td>${esc(t.college || "")}</td>` +
        `<td>${t.changepoint || t.year || t.position || ""}</td>` +
        `<td>${t.distance || t.score || t.shift_score || ""}</td>` +
      `</tr>`).join("") +
      `</tbody></table></div>`;
  }
  return html;
}

function renderExtColdStart(data) {
  const params = data.params || {};
  const teachers = data.cold_start_teachers || [];
  let html = `<div class="ws-kv"><div class="k">冷启动教师（论文&lt;3篇）</div><div class="v">${params.n_cold_start || 0}</div>` +
    `<div class="k">有合作者</div><div class="v">${params.n_with_collab || 0}</div></div>`;
  if (teachers.length) {
    html += `<div class="ws-table-wrap"><table class="ws-table" style="min-width:0">` +
      `<thead><tr><th>教师</th><th>学院</th><th>原始分</th><th>传播分</th><th>提升</th></tr></thead><tbody>` +
      teachers.slice(0, 20).map(t => `<tr>` +
        `<td>${esc(t.name || "")}</td>` +
        `<td>${esc(t.college || "")}</td>` +
        `<td>${(t.original_score || 0).toFixed(2)}</td>` +
        `<td>${(t.propagated_score || 0).toFixed(2)}</td>` +
        `<td class="ws-ext-accent">+${(t.delta || 0).toFixed(2)}</td>` +
      `</tr>`).join("") +
      `</tbody></table></div>`;
  }
  return html;
}

function renderExtNetworkCentrality(data) {
  const g = data.graph || {};
  let html = `<div class="ws-kv"><div class="k">节点</div><div class="v">${g.nodes || 0}</div>` +
    `<div class="k">边</div><div class="v">${g.edges || 0}</div>` +
    `<div class="k">密度</div><div class="v">${(g.density || 0).toFixed(4)}</div>` +
    `<div class="k">连通分量</div><div class="v">${g.connected_components || 0}</div></div>`;
  const metrics = [
    ["top15_degree", "度中心性"],
    ["top15_betweenness", "介数中心性"],
    ["top15_pagerank", "PageRank"],
    ["top15_closeness", "接近中心性"],
  ];
  html += `<div class="ws-quality-grid">`;
  for (const [key, label] of metrics) {
    const items = data[key] || [];
    html += `<div class="ws-quality-panel"><h3>${label} Top ${items.length}</h3><ul class="ws-issue-list">` +
      items.slice(0, 15).map(item => {
        const name = typeof item === "object" ? (item.name || item.teacher_name || item.id || JSON.stringify(item)) : String(item);
        const score = typeof item === "object" ? (item.score || item.value || item.pagerank || "") : "";
        return `<li><span>${esc(name)}</span><b>${score}</b></li>`;
      }).join("") + `</ul></div>`;
  }
  html += `</div>`;
  return html;
}

function renderExtShap(data) {
  const fi = data.feature_importance || [];
  const local = data.local_explanations || [];
  let html = "";
  if (fi.length) {
    const maxVal = Math.max(...fi.map(f => f.mean_abs_shap || 0), 0.001);
    html += `<div class="ws-quality-panel"><h3>特征重要性（Mean |SHAP|）</h3><div class="ws-bars">` +
      fi.slice(0, 10).map(f =>
        `<div class="ws-bar-row"><label title="${esc(f.feature)}">${esc(f.feature)}</label>` +
        `<div class="ws-bar-track"><i class="ws-bar-fill" style="width:${Math.round((f.mean_abs_shap || 0) / maxVal * 100)}%"></i></div>` +
        `<b>${(f.mean_abs_shap || 0).toFixed(3)}</b></div>`
      ).join("") + `</div></div>`;
  }
  if (local.length) {
    html += `<div class="ws-table-wrap"><table class="ws-table" style="min-width:0">` +
      `<thead><tr><th>查询</th><th>教师</th><th>Top 贡献特征</th></tr></thead><tbody>` +
      local.slice(0, 10).map(item => {
        const contribs = (item.contributions || []).slice(0, 3).map(c => `${c.feature || c.name || ""}(${(c.value || c.shap || 0).toFixed(2)})`).join(" ");
        return `<tr><td>${esc(item.query || "")}</td><td>${esc(item.teacher_name || item.teacher_id || "")}</td><td>${esc(contribs)}</td></tr>`;
      }).join("") +
      `</tbody></table></div>`;
  }
  return html || `<p class="ws-muted">无数据。</p>`;
}

function renderExtPca(data) {
  const evr = data.explained_variance_ratio || [];
  const cum = data.cumulative_variance_ratio || [];
  const featureNames = data.feature_names || [];
  let html = `<div class="ws-kv"><div class="k">样本数</div><div class="v">${data.n_samples || 0}</div>` +
    `<div class="k">特征数</div><div class="v">${data.n_features || 0}</div></div>`;
  if (evr.length) {
    html += `<div class="ws-quality-panel"><h3>方差解释率</h3><div class="ws-bars">` +
      evr.slice(0, 6).map((v, i) =>
        `<div class="ws-bar-row"><label>PC${i + 1}</label>` +
        `<div class="ws-bar-track"><i class="ws-bar-fill" style="width:${Math.round(v * 100)}%"></i></div>` +
        `<b>${(v * 100).toFixed(1)}%</b></div>`
      ).join("") + `</div>` +
      `<p class="ws-muted">累计：${(cum.length ? (cum[cum.length - 1] * 100).toFixed(1) : 0)}%（前 ${evr.length} 个主成分）</p></div>`;
  }
  const comps = data.components || {};
  if (Object.keys(comps).length) {
    html += `<div class="ws-table-wrap"><table class="ws-table" style="min-width:0">` +
      `<thead><tr><th>主成分</th><th>特征</th><th>载荷</th></tr></thead><tbody>` +
      Object.entries(comps).slice(0, 2).map(([pc, comp]) => {
        const loadings = comp.loadings || {};
        return Object.entries(loadings).slice(0, 5).map(([feat, val]) =>
          `<tr><td>${esc(pc)}</td><td>${esc(feat)}</td><td>${Number(val).toFixed(3)}</td></tr>`
        ).join("");
      }).join("") +
      `</tbody></table></div>`;
  }
  return html;
}

function renderExtAnomaly(data) {
  const items = Array.isArray(data) ? data : (data.items || []);
  if (!items.length) return `<p class="ws-muted">无异常记录。</p>`;
  return `<div class="ws-ext-anomaly-list">` +
    items.slice(0, 20).map(item => {
      const feats = item.top_extreme_features || [];
      const reasons = item.reasons || [];
      return `<div class="ws-ext-anomaly-card">` +
        `<div class="ws-anomaly-head">` +
          `<span class="ws-anomaly-name">${esc(item.name || "")} <span class="ws-anomaly-college">${esc(item.college || "")}</span></span>` +
          `<span class="ws-anomaly-score">${(item.score || 0).toFixed(1)}</span>` +
        `</div>` +
        (feats.length ? `<div class="ws-anomaly-tags">` + feats.map(f => `<span class="ws-anomaly-tag">${esc(f)}</span>`).join("") + `</div>` : "") +
        (reasons.length ? `<div class="ws-anomaly-reasons"><b>原因：</b>${esc(reasons.join("；"))}</div>` : "") +
      `</div>`;
    }).join("") +
  `</div>`;
}

function renderExtKgSearch(data) {
  const kg = data.kg || {};
  const queries = data.per_query || [];
  let html = `<div class="ws-kv"><div class="k">节点类型</div><div class="v">${esc((kg.node_types || []).join(", "))}</div>` +
    `<div class="k">边类型</div><div class="v">${esc((kg.edge_types || []).join(", "))}</div>` +
    `<div class="k">最大跳数</div><div class="v">${kg.max_hops || 0}</div>` +
    `<div class="k">权重</div><div class="v">${esc(JSON.stringify(kg.weights || {}))}</div></div>`;
  if (queries.length) {
    html += `<div class="ws-table-wrap"><table class="ws-table" style="min-width:0">` +
      `<thead><tr><th>查询</th><th>BM25 NDCG</th><th>Topic NDCG</th><th>KG NDCG</th><th>融合 NDCG</th></tr></thead><tbody>` +
      queries.slice(0, 20).map(q => `<tr>` +
        `<td>${esc(q.query || "")}</td>` +
        `<td>${(q.bm25 || {}).ndcg10 || 0}</td>` +
        `<td>${(q.topic || {}).ndcg10 || 0}</td>` +
        `<td>${(q.kg || {}).ndcg10 || 0}</td>` +
        `<td class="ws-ext-accent">${((q.hybrid_3 || {}).ndcg10 || 0).toFixed(3)}</td>` +
      `</tr>`).join("") +
      `</tbody></table></div>`;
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

  page.classList.remove("hidden");
  el("extensions-grid").classList.add("hidden");
  page.innerHTML = `<div class="ws-ext-page-loading"><p class="ws-muted">加载数据中…</p></div>`;

  try {
    const data = await api("/api/extensions/" + moduleId);
    W.extData[moduleId] = data.data;
    const detailHtml = W.extData[moduleId] ? renderExtDetail(moduleId) : `<p class="ws-muted">无数据。</p>`;
    page.innerHTML =
      `<div class="ws-ext-page">` +
        `<button class="btn btn-ghost ws-ext-page-back" type="button">← 返回模块列表</button>` +
        `<div class="ws-ext-page-head">` +
          `<h2>${esc(nameZh)}</h2>` +
          (desc ? `<p>${esc(desc)}</p>` : "") +
        `</div>` +
        `<div class="ws-ext-page-body">${detailHtml}</div>` +
      `</div>`;
    page.querySelector(".ws-ext-page-back").addEventListener("click", closeExtDetailPage);
  } catch (err) {
    page.innerHTML = `<div class="ws-ext-page">` +
      `<button class="btn btn-ghost ws-ext-page-back" type="button">← 返回模块列表</button>` +
      `<div class="ws-ext-page-body"><p class="ws-inline-status error">加载失败：${esc(err.message)}</p></div>` +
      `</div>`;
    page.querySelector(".ws-ext-page-back").addEventListener("click", closeExtDetailPage);
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function closeExtDetailPage() {
  const page = el("ext-detail-page");
  if (!page) return;
  page.classList.add("hidden");
  page.innerHTML = "";
  el("extensions-grid").classList.remove("hidden");
}

async function runExtension(moduleId) {
  const card = el("ext-card-" + moduleId);
  if (card) card.classList.add("ws-ext-running");
  try {
    await api("/api/extensions/" + moduleId + "/run", { method: "POST" });
    startExtPolling(moduleId);
  } catch (err) {
    if (card) card.classList.remove("ws-ext-running");
    card && card.classList.add("ws-ext-error");
    const btn = card ? card.querySelector("[data-run]") : null;
    if (btn) { btn.textContent = "运行失败"; setTimeout(() => { if (btn) btn.textContent = "重新运行"; }, 2000); }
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
        if (card) {
          if (status === "done") {
            card.style.borderColor = "var(--accent)";
            setTimeout(() => { if (card) card.style.borderColor = ""; }, 1500);
          }
          if (W.extExpanded[moduleId]) {
            try {
              const detail = await api("/api/extensions/" + moduleId);
              W.extData[moduleId] = detail.data;
            } catch (e) { /* ignore */ }
            const detailEl = el("ext-detail-" + moduleId);
            if (detailEl) detailEl.innerHTML = renderExtDetail(moduleId);
          }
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
