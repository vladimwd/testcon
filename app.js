"use strict";

const titleEl = document.getElementById("page-title");
const netInfoEl = document.getElementById("net-info");
const summaryEl = document.getElementById("summary");
const resultsEl = document.getElementById("results");
const runBtn = document.getElementById("run-btn");
const copyBtn = document.getElementById("copy-btn");
const builderWrap = document.getElementById("builder-wrap");
const cfgTitleEl = document.getElementById("cfg-title");
const cfgNodesEl = document.getElementById("cfg-nodes");
const buildBtn = document.getElementById("build-btn");
const builtUrlEl = document.getElementById("built-url");

let currentConfig = null;
let lastReport = "";

function uid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function decodeBase64Url(input) {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + pad);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function encodeBase64Url(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function parseConfigFromHash() {
  const raw = window.location.hash.replace(/^#/, "").trim();
  if (!raw) return null;
  try {
    const data = JSON.parse(decodeBase64Url(raw));
    if (!data || !Array.isArray(data.n) || data.n.length === 0) return null;
    const nodes = [];
    for (const item of data.n) {
      if (!item || typeof item.l !== "string" || typeof item.u !== "string") continue;
      if (!/^https?:\/\/[^/\s?#]+$/i.test(item.u.trim())) continue;
      const extra = typeof item.e === "string" && item.e.startsWith("/") ? item.e.trim() : "";
      nodes.push({ l: item.l.trim(), u: item.u.trim().replace(/\/+$/, ""), e: extra });
    }
    if (nodes.length === 0) return null;
    return {
      t: typeof data.t === "string" && data.t.trim() ? data.t.trim() : "Диагностика узлов",
      n: nodes,
    };
  } catch {
    return null;
  }
}

function getNetLabel() {
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (!conn) return "сеть: браузер";
  const parts = [];
  if (conn.type) parts.push(conn.type);
  if (conn.effectiveType) parts.push(conn.effectiveType);
  return parts.length ? `сеть: ${parts.join(" / ")}` : "сеть: браузер";
}

async function fetchProbe(baseUrl, path, expectedBytes, exact, timeoutMs) {
  const url = new URL(path, baseUrl + "/");
  url.searchParams.set("r", uid());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = performance.now();

  try {
    const resp = await fetch(url.toString(), {
      mode: "cors",
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal,
    });
    if (!resp.ok) {
      return { ok: false, kind: "http", status: resp.status, ms: Math.round(performance.now() - started) };
    }
    const buf = await resp.arrayBuffer();
    const elapsed = Math.max(1, Math.round(performance.now() - started));
    if (exact ? buf.byteLength !== expectedBytes : buf.byteLength < expectedBytes) {
      return { ok: false, kind: "size", bytes: buf.byteLength, ms: elapsed };
    }
    return { ok: true, bytes: buf.byteLength, ms: elapsed };
  } catch (err) {
    const elapsed = Math.round(performance.now() - started);
    if (err && err.name === "AbortError") {
      return { ok: false, kind: "timeout", ms: elapsed };
    }
    return { ok: false, kind: "network", ms: elapsed };
  } finally {
    clearTimeout(timer);
  }
}

function formatFailure(res) {
  if (res.kind === "timeout") return `таймаут (${res.ms} мс)`;
  if (res.kind === "http") return `HTTP ${res.status}`;
  if (res.kind === "size") return `неполный ответ (${res.bytes} Б)`;
  return "нет ответа / обрыв TLS";
}

async function probeNode(node, card) {
  const badge = card.querySelector(".badge");
  const details = card.querySelector(".details");
  badge.className = "badge wait";
  badge.textContent = "Проверка…";
  details.textContent = "Запрос 1 Б и 24 КБ…";

  const p1 = await fetchProbe(node.u, "/probe-1b", 1, true, 5000);
  if (!p1.ok) {
    badge.className = "badge fail";
    badge.textContent = p1.kind === "timeout" ? "Таймаут" : "Недоступен";
    details.textContent = `1 Б: ${formatFailure(p1)}`;
    return `${node.l}: FAIL (${details.textContent})`;
  }

  const p24 = await fetchProbe(node.u, "/probe-24k", 24576, true, 8000);
  let extra = null;
  if (p24.ok && node.e) {
    extra = await fetchProbe(node.u, node.e, 1, false, 8000);
  }

  if (!p24.ok) {
    badge.className = "badge warn";
    badge.textContent = "Режется >16 КБ";
    details.textContent = `1 Б: ${p1.ms} мс · 24 КБ: ${formatFailure(p24)} (похоже на ТСПУ)`;
    return `${node.l}: BLOCKED_16KB (1b=${p1.ms}ms; 24k=${formatFailure(p24)})`;
  }

  if (extra && !extra.ok) {
    badge.className = "badge warn";
    badge.textContent = "Сбой файла";
    details.textContent = `1 Б: ${p1.ms} мс · 24 КБ: ${p24.ms} мс · ${node.e}: ${formatFailure(extra)}`;
    return `${node.l}: PARTIAL (1b=${p1.ms}ms; 24k=${p24.ms}ms; ${node.e}=${formatFailure(extra)})`;
  }

  badge.className = "badge ok";
  badge.textContent = "OK";
  details.textContent = extra
    ? `1 Б: ${p1.ms} мс · 24 КБ: ${p24.ms} мс · ${node.e}: ${extra.ms} мс`
    : `1 Б: ${p1.ms} мс · 24 КБ: ${p24.ms} мс`;
  return `${node.l}: OK (${details.textContent})`;
}

function renderCards(config) {
  resultsEl.innerHTML = "";
  return config.n.map((node) => {
    const li = document.createElement("li");
    li.className = "card";
    li.innerHTML = `
      <div class="card-head">
        <span class="node-name"></span>
        <span class="badge wait">Ожидание</span>
      </div>
      <div class="details">—</div>
    `;
    li.querySelector(".node-name").textContent = node.l;
    resultsEl.appendChild(li);
    return { node, card: li };
  });
}

async function runDiagnostics() {
  if (!currentConfig) return;
  runBtn.disabled = true;
  copyBtn.disabled = true;
  summaryEl.textContent = "Идёт проверка доступности узлов с этого устройства…";
  netInfoEl.textContent = getNetLabel();

  const items = renderCards(currentConfig);
  const lines = await Promise.all(items.map(({ node, card }) => probeNode(node, card)));

  const okCount = lines.filter((line) => line.includes(": OK ")).length;
  summaryEl.textContent = `Готово: доступно ${okCount} из ${lines.length}. Если VPN включён, повторите проверку без VPN (и наоборот).`;

  const stamp = new Date().toISOString();
  lastReport = [`Диагностика · ${stamp} · ${getNetLabel()}`, ...lines].join("\n");
  runBtn.disabled = false;
  copyBtn.disabled = false;
}

function initFromHash() {
  currentConfig = parseConfigFromHash();
  netInfoEl.textContent = getNetLabel();
  if (!currentConfig) {
    titleEl.textContent = "Диагностика узлов";
    summaryEl.textContent = "Откройте полную диагностическую ссылку (с #конфигурацией) или соберите её ниже.";
    resultsEl.innerHTML = "";
    runBtn.disabled = true;
    copyBtn.disabled = true;
    builderWrap.open = true;
    return;
  }
  titleEl.textContent = currentConfig.t;
  document.title = currentConfig.t;
  builderWrap.open = false;
  runDiagnostics();
}

runBtn.addEventListener("click", runDiagnostics);

copyBtn.addEventListener("click", async () => {
  if (!lastReport) return;
  try {
    await navigator.clipboard.writeText(lastReport);
    copyBtn.textContent = "Скопировано";
  } catch {
    const ta = document.createElement("textarea");
    ta.value = lastReport;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    copyBtn.textContent = "Скопировано";
  }
  setTimeout(() => {
    copyBtn.textContent = "Скопировать отчёт";
  }, 1800);
});

buildBtn.addEventListener("click", () => {
  const nodes = [];
  for (const rawLine of cfgNodesEl.value.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split("|").map((p) => p.trim());
    if (parts.length < 2 || !/^https?:\/\/[^/\s?#]+$/i.test(parts[1])) continue;
    const item = { l: parts[0], u: parts[1].replace(/\/+$/, "") };
    if (parts[2] && parts[2].startsWith("/")) item.e = parts[2];
    nodes.push(item);
  }
  if (!nodes.length) {
    builtUrlEl.textContent = "Укажите хотя бы один узел вида: Название | https://домен";
    return;
  }
  const payload = {
    t: cfgTitleEl.value.trim() || "Диагностика узлов",
    n: nodes,
  };
  const hash = encodeBase64Url(JSON.stringify(payload));
  const fullUrl = `${window.location.origin}${window.location.pathname}#${hash}`;
  builtUrlEl.textContent = fullUrl;
  window.location.hash = hash;
});

window.addEventListener("hashchange", initFromHash);
initFromHash();
