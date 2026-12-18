"use strict";
// pamon dashboard: /api/v1/overview for the fleet, /api/v1/series for one API (drawer),
// /api/v1/incidents for the timeline. State lives in the URL hash (#range=24h&t=id).

const C = { ok: "#73bf69", deg: "#fade2a", warn: "#ff9830", out: "#f2495c", blue: "#5794f2", purple: "#b877d9",
  none: "#2b2e36", grid: "#22252b", axis: "#8b8f98", panel: "#16171c" };
const LOC_COLORS = [C.blue, C.purple, "#ff7383", "#5ab1ef", "#8ab8ff", "#ffb357"];
const LABEL = { ok: "정상", slow: "느림", stale: "데이터 이상", error: "오류", down: "장애", client: "확인 불가", maint: "점검 중", unknown: "측정 전" };
const RANGES = ["1h", "6h", "24h", "7d", "30d"];
const RANGE_LABEL = { "1h": "1시간", "6h": "6시간", "24h": "24시간", "7d": "7일", "30d": "30일" };

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const pct = (v, d = 3) => (v == null || v < 0 ? "–" : v >= 1 ? "100%" : (v * 100).toFixed(d) + "%");
const ms = (v) => (v ? (v >= 1000 ? (v / 1000).toFixed(2) + "s" : v + "ms") : "–");
// error budget left: overspent shows how far ("−22%")
const budgetText = (v) => (v == null ? "–" : v < 0 ? (v < -9 ? "소진" : "−" + Math.round(-v * 100) + "%") : Math.round(v * 100) + "%");
const sev = (s) => (s === "down" || s === "error" ? 2 : s === "slow" || s === "stale" ? 1 : s === "ok" ? 0 : -1);
const kst = (d, o) => new Date(d).toLocaleString("ko-KR", Object.assign({ timeZone: "Asia/Seoul", hour12: false }, o));
const dpr = () => window.devicePixelRatio || 1;

const state = { range: "24h", target: null, cat: "전체", q: "", sort: null, data: null, incidents: [], schema: [], loadedAt: 0 };

function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (RANGES.includes(h.get("range"))) state.range = h.get("range");
  state.target = h.get("t") || null;
}
function writeHash() {
  const h = new URLSearchParams();
  h.set("range", state.range);
  if (state.target) h.set("t", state.target);
  history.replaceState(null, "", "#" + h.toString());
}

// ── canvas helpers ────────────────────────────────────────────────────────────
function sizeCanvas(cv, w, h) {
  cv.width = Math.round(w * dpr()); cv.height = Math.round(h * dpr());
  cv.style.width = w + "px"; cv.style.height = h + "px";
  const g = cv.getContext("2d"); g.setTransform(dpr(), 0, 0, dpr(), 0, 0); return g;
}
const stateColor = (s) => (s === 2 ? C.out : s === 1 ? C.deg : s === 0 ? C.ok : C.none);

function spark(values, color) {
  const cv = el("canvas", "spark"); const W = 120, H = 24; const g = sizeCanvas(cv, W, H);
  const max = Math.max(1, ...values.filter((x) => x != null));
  const step = W / Math.max(1, values.length - 1);
  g.strokeStyle = color; g.lineWidth = 1.2;
  let started = false; g.beginPath();
  values.forEach((x, i) => { if (x == null) return; const X = i * step, Y = H - 2 - (x / max) * (H - 4); if (started) g.lineTo(X, Y); else { g.moveTo(X, Y); started = true; } });
  g.stroke();
  return cv;
}

function strip(states, w = 180, h = 14) {
  const cv = el("canvas", "strip"); const g = sizeCanvas(cv, w, h);
  const bw = w / states.length;
  states.forEach((s, i) => { g.fillStyle = stateColor(s); g.fillRect(i * bw + 0.5, 0, Math.max(1, bw - 1), h); });
  return cv;
}

// ── stat panels ───────────────────────────────────────────────────────────────
function statPanel(k, v, sub, cls, barPct, barColor) {
  const p = el("div", "stat");
  p.append(el("div", "k", k), el("div", "v " + (cls || ""), v));
  if (sub) p.append(el("div", "s", sub));
  if (barPct != null) { const b = el("div", "bar"); b.style.width = Math.max(0, Math.min(100, barPct)) + "%"; b.style.background = barColor || C.ok; p.append(b); }
  return p;
}

function renderStats(d) {
  const f = d.fleet, c = d.counts, box = $("stats"); box.replaceChildren();
  const avCls = f.availability < 0 ? "" : f.availability >= f.slo ? "c-ok-t" : f.availability >= f.slo - 0.01 ? "c-deg-t" : "c-out-t";
  const budget = f.budgetLeft;
  const bCls = budget >= 0.5 ? "c-ok-t" : budget >= 0 ? "c-deg-t" : "c-out-t";
  box.append(
    statPanel("가용률 · " + RANGE_LABEL[d.range], pct(f.availability), "SLO " + pct(f.slo, 1) + " · 판정 가능 " + pct(f.coverage, 1) + ` (확인 불가 ${f.clientChecks || 0}회 제외)`, avCls),
    statPanel("에러 버짓 잔여", f.availability < 0 ? "–" : budgetText(budget), budget < 0 ? "목표를 넘겨 실패함 (버짓 초과)" : "목표 대비 남은 실패 허용치", bCls, Math.max(0, budget) * 100, budget >= 0.5 ? C.ok : budget >= 0 ? C.deg : C.out),
    clickable(statPanel("지금 실패 중", String(c.down || 0), `열린 장애 ${f.openIncidents}건 (장애는 연속 2회 실패부터)`, c.down ? "c-out-t" : "c-ok-t"), c.down, 2),
    clickable(statPanel("지금 저하", String(c.degraded || 0), "느림·데이터 이상(오래됨·값 틀림)", c.degraded ? "c-deg-t" : "c-ok-t"), c.degraded, 1),
    statPanel("응답 시간 p95", ms(f.p95), "p50 " + ms(f.p50) + " · p99 " + ms(f.p99), "c-blue-t"),
    statPanel("확인 / 분", f.checksPerMin.toFixed(1), `정상 ${c.up || 0}${c.maint ? " · 점검 " + c.maint : ""} · 확인 불가 ${c.unknown || 0} / ${d.targets.length}개 API`, ""),
  );
  const pill = $("fleet-pill");
  pill.className = "pill " + (c.down ? "out" : c.degraded || c.unknown ? "deg" : "ok");
  pill.textContent = c.down ? `● ${c.down}개 장애` : c.degraded ? `● ${c.degraded}개 저하` : c.unknown ? `● ${c.unknown}개 확인 불가` : "● 모두 정상";
  pill.classList.toggle("click", !!(c.down || c.degraded));
  pill.title = c.down || c.degraded ? "무엇이 왜 문제인지 보기" : "";
  pill.onclick = (e) => { e.stopPropagation(); if (c.down || c.degraded) openProblems(pill, 0); };
  if (!$("problems").hidden) openProblems(null, state.probMin); // keep an open list current
}

// ── what is wrong right now ───────────────────────────────────────────────────
// The pill and the two "now" panels open this list: each failing or degraded API, the
// checker's reason in plain words and how long it has lasted; a row opens its drawer.
function clickable(panel, n, min) {
  if (!n) return panel;
  panel.classList.add("click");
  panel.title = "무엇이 왜 문제인지 보기";
  panel.onclick = (e) => { e.stopPropagation(); openProblems(panel, min); };
  return panel;
}

function why(r) {
  if (!r) return "";
  r = r.replace(/ \(usually .*\)$/, "");
  const dur = (x) => x.replace(/(\d+)h/, "$1시간 ").replace(/(\d+)m(?!s)/, "$1분 ").replace(/(\d+(?:\.\d+)?)s/, "$1초").replace(/ 0초$/, "").trim();
  let m;
  if ((m = r.match(/^slow: (.+)$/))) return `응답이 ${dur(m[1])} 걸림`;
  if ((m = r.match(/^stale: newest data (.+) old$/))) return `최신 데이터가 ${dur(m[1])} 전 것 (갱신 멈춤)`;
  if ((m = r.match(/^bad value: (.+)$/))) return `값 이상: ${m[1].replace(/ missing \(.*\)$/, " 항목이 응답에 없음")}`;
  if (r === "artifact: SHA256 mismatch") return "다운로드한 파일의 SHA-256이 고정 버전과 다름";
  if (r === "artifact: incomplete or undersized download") return "패키지 파일이 비어 있거나 일부만 내려옴";
  if (r === "artifact: download exceeds byte limit") return "패키지 파일이 고정 버전의 예상 크기를 초과함";
  if ((m = r.match(/^timeout: (.+)$/))) return `응답 없음 (시간 초과) — ${m[1]}`;
  if ((m = r.match(/^http (\d+)/))) return `HTTP ${m[1]} 응답` + (r.includes(":") ? " — " + r.split(":").slice(1).join(":").trim() : "");
  if ((m = r.match(/^code (\S+): (.+)$/))) return `오류 코드 ${m[1]} — ${m[2]}`;
  return r;
}

function openProblems(anchor, min) {
  const box = $("problems");
  state.probMin = min;
  const open = {};
  for (const i of state.incidents || []) if (i.ended.startsWith("0001")) open[i.target] = i;
  const list = (state.data ? state.data.targets : []).filter((t) => sev(t.status) >= Math.max(1, min))
    .sort((a, b) => sev(b.status) - sev(a.status) || a.name.localeCompare(b.name, "ko"));
  box.replaceChildren(el("div", "ph", min >= 2 ? `지금 실패 중 ${list.length}개` : `지금 문제 있는 API ${list.length}개`));
  if (!list.length) box.append(el("div", "pe", "지금은 문제 있는 API가 없습니다."));
  for (const t of list) {
    const r = el("button", "pr"), i = open[t.id];
    const mins = i ? Math.max(1, Math.round((Date.now() - Date.parse(i.started)) / 60000)) : 0;
    const head = el("div", "prh");
    head.append(el("span", "lab " + (sev(t.status) >= 2 ? "c-out-t" : "c-deg-t"), LABEL[t.status] || t.status), el("b", "", t.name), el("span", "pv", t.provider),
      el("span", "pd", i ? (mins >= 60 ? `${Math.floor(mins / 60)}시간 ${mins % 60}분째` : `${mins}분째`) : "방금"));
    r.append(head, el("div", "pw", why(t.reason) || "이유 기록 없음"));
    r.onclick = () => { box.hidden = true; openDrawer(t.id); };
    box.append(r);
  }
  if (anchor) {
    const a = anchor.getBoundingClientRect();
    box.style.top = Math.round(a.bottom + window.scrollY + 6) + "px";
    box.style.left = Math.round(Math.max(8, Math.min(a.left, innerWidth - 480))) + "px";
  }
  box.hidden = false;
}
document.addEventListener("click", (e) => { const b = $("problems"); if (!b.hidden && !b.contains(e.target)) b.hidden = true; });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("problems").hidden = true; });

// ── service table ─────────────────────────────────────────────────────────────
function budgetCell(t) {
  const w = el("div", "budget"); const tr = el("div", "track"); const f = el("div", "fill");
  const v = t.availability < 0 ? null : t.budgetLeft;
  // overspent: a full red bar, so the worst rows don't read as an empty track
  f.style.width = (v == null ? 0 : v < 0 ? 100 : Math.min(1, v) * 100) + "%";
  f.style.background = v == null ? C.none : v >= 0.5 ? C.ok : v >= 0 ? C.deg : C.out;
  tr.append(f); w.append(tr, el("span", "n", budgetText(v)));
  w.title = `SLO ${pct(t.slo, 1)} 기준 남은 에러 버짓`;
  return w;
}

// ── correlated failures ───────────────────────────────────────────────────────
// Several APIs of one agency failing together is one agency-side problem, not N separate
// ones; many agencies at once points at the shared data.go.kr gateway (or our network).
function correlate(targets) {
  const by = {};
  for (const t of targets) if (sev(t.status) >= 0) (by[t.provider] = by[t.provider] || []).push(t);
  const groups = [];
  for (const [provider, ts] of Object.entries(by)) {
    const bad = ts.filter((t) => sev(t.status) >= 1);
    if (bad.length >= 2 && bad.length * 2 >= ts.length) groups.push({ provider, bad, total: ts.length });
  }
  groups.sort((a, b) => b.bad.length - a.bad.length);
  const badProviders = Object.values(by).filter((ts) => ts.some((t) => sev(t.status) >= 1)).length;
  return { groups, wide: badProviders >= 4 && badProviders * 2 >= Object.keys(by).length };
}

// Prefer the body's code over the HTTP status: a 403 can carry quota code 22.
function clientAdvice(reason = "") {
  if (reason.startsWith("prerequisite:")) return ["선행 인증 검사 실패", "Docker Hub 인증 대상의 상태를 먼저 확인하세요. 토큰을 받지 못해 manifest는 검사하지 않았으며 가용률에서 제외합니다."];
  const code = (reason.match(/\bcode ([A-Z_]+:-?[\w]+|[\w-]+)/) || [])[1];
  if (reason.startsWith("credential not set") || reason.startsWith("invalid credential header")) return ["인증 설정 필요", "실행 환경의 해당 환경변수를 설정하세요. 키가 없는 대상은 가용률과 장애 판정에서 제외됩니다."];
  if (["KAKAO:-10", "KAKAO:-11", "NAVER:400"].includes(code)) return ["쿼터·이용 한도 확인", "공급자 콘솔에서 쿼터·금액 한도와 사용 API 활성화 상태를 확인하세요."];
  if (["NAVER:410", "NAVER:420"].includes(code)) return ["호출 속도 제한", "동시 호출과 재시도 간격을 늘리고 공급자별 호출 제한을 확인하세요."];
  if (code && /^(KAKAO|NAVER):/.test(code)) return ["인증·요청 설정 확인", "해당 공급자 콘솔의 키·앱 권한과 API 명세의 요청값을 확인하세요."];
  if (["22", "BUS-8"].includes(code)) return ["일일 호출 한도", "마이페이지 → Open API → 활용신청 현황 → 해당 API → 운영계정 신청으로 트래픽 증설. 이미 운영계정이면 제공기관에 추가 증설 문의."];
  if (code === "23") return ["초당 호출 제한", "동시 호출·재시도 간격을 늘리세요. 일일 한도 증설과는 별개입니다."];
  if (["30", "INFO-100", "BUS-5", "BUS-6", "BUS-7"].includes(code)) return ["인증 정보 미등록", "등록된 인증키에 이 API의 이용 승인이 없습니다. 활용신청이 승인되면 측정이 자동으로 재개됩니다."];
  if (code === "12") return ["폐기된 API 주소", "data.go.kr에서 이 API의 새 주소(예: …Service_V2/…_V2)를 찾아 targets.yaml을 고치세요. 새 서비스는 활용신청을 다시 해야 할 수 있습니다. 고칠 때까지 가용률·SLO·장애·알림에서 자동으로 빠집니다."];
  if (code === "31") return ["키 사용기간 만료", "활용신청 현황에서 해당 API 이용기간을 연장하세요."];
  if (code === "20") return ["이용 권한 확인", "요청에 키가 포함됐는지, 승인·중지 상태와 승인받은 API 주소가 일치하는지 확인하세요."];
  if (code === "32") return ["허용 IP 확인", "실제 호출 서버의 출발 IP와 등록된 허용 IP를 확인하세요."];
  if (["10", "11", "BUS-2", "BUS-3", "ERROR-300", "ERROR-301"].includes(code)) return ["요청값 확인", "API 명세의 필수 파라미터와 값 형식을 확인하세요."];
  if (/^http 429\b/.test(reason)) return ["호출 제한 확인", "응답 본문과 Retry-After를 확인해 일일 한도와 초당 제한을 구분하세요."];
  return ["접근·요청 원인 확인", "응답 코드만으로 원인을 확정할 수 없습니다. API 버전·주소, 키, 승인 상태와 응답 본문을 확인하세요."];
}

function renderCorrel() {
  const { groups, wide } = correlate(state.data.targets), box = $("correl");
  const maint = state.data.maintenance || [], names = Object.fromEntries(state.data.targets.map((t) => [t.id, t.name]));
  box.replaceChildren(); box.hidden = !groups.length && !wide && !maint.length;
  const hm = (t) => kst(t, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  for (const m of maint.filter((m) => m.active || Date.parse(m.start) > Date.now())) {
    const r = el("div", "cg maint");
    r.append(el("span", "dot maint"), el("b", "", (m.active ? "점검 중 · " : "점검 예정 · ") + (m.note || "계획 점검")),
      el("span", "cg-n", ` ${hm(m.start)} ~ ${hm(m.end)}`),
      el("span", "cg-why", "이 시간의 판정은 가용률·SLO에서 빠지고 장애·알림을 만들지 않음"));
    const chips = el("span", "cg-chips");
    for (const id of m.targets) { const c = el("button", "chip", names[id] || id); c.onclick = () => openDrawer(id); chips.append(c); }
    r.append(chips); box.append(r);
  }
  const openBy = {};
  for (const i of state.incidents) if (isOpen(i)) openBy[i.target] = i;
  if (wide) box.append(el("div", "cg wide-out", "⚠ 여러 공급자 API가 동시에 이상 — 공통 의존성 또는 이 모니터 쪽 네트워크 문제 확인"));
  // our side: the key, approval or quota, not the provider; a to-do list for the operator
  const ours = state.data.targets.filter((t) => t.status === "client");
  if (ours.length) {
    box.hidden = false;
    const r = el("div", "cg ours");
    r.append(el("span", "dot client"), el("b", "", `측정 제외 · 인증·설정 확인 필요 ${ours.length}건`),
      el("span", "cg-why", "모니터의 인증 정보 또는 호출 설정 문제로 제공기관 상태를 판정할 수 없어 가용률·SLO 산정에서 제외합니다."));
    for (const t of ours) {
      const [cause, action] = clientAdvice(t.reason), detail = el("div", "cg-detail");
      const c = el("button", "chip", t.name); c.title = t.reason || ""; c.onclick = () => openDrawer(t.id);
      detail.append(c, el("b", "", " · " + cause), el("span", "", " — " + action));
      if (t.docs) {
        try {
          const url = new URL(t.docs);
          if (url.protocol === "https:") {
            const link = el("a", "chip", "API 안내·활용신청"); link.href = url.href; link.target = "_blank"; link.rel = "noopener noreferrer"; detail.append(" ", link);
          }
        } catch (_) {}
      }
      r.append(detail);
    }
    box.append(r);
  }
  for (const g of groups) {
    const r = el("div", "cg"), worst = Math.max(...g.bad.map((t) => sev(t.status)));
    r.append(el("span", "dot " + (worst >= 2 ? "down" : "slow")),
      el("b", "", g.provider), el("span", "cg-n", ` API ${g.bad.length}/${g.total}개 동시 이상`),
      el("span", "cg-why", "개별 API가 아니라 기관 쪽 문제일 가능성 — 하나의 원인으로 보세요"));
    const chips = el("span", "cg-chips");
    for (const t of g.bad) {
      const c = el("button", "chip " + (sev(t.status) >= 2 ? "out" : "deg"), t.name + (openBy[t.id] ? ` #${openBy[t.id].id}` : ""));
      c.title = `${LABEL[t.status]} — ${t.reason || ""}`; c.onclick = () => openDrawer(t.id); chips.append(c);
    }
    const only = el("button", "chip", "이 기관만 보기");
    only.onclick = () => { $("q").value = state.q = g.provider; renderTable(); renderHeat(); };
    r.append(chips, only); box.append(r);
  }
}

// burn rate: how many times faster than the SLO allows the error budget is going.
// Thresholds are the alert rules': 14.4x over 1 h pages, 6x over 6 h opens a ticket.
const burnText = (x) => (x < 0 ? "–" : x === 0 ? "0" : x < 10 ? x.toFixed(1) + "×" : Math.round(x) + "×");
function burnCell(t) {
  const w = el("span", "burn");
  const one = el("b", "", burnText(t.burn1h)), six = el("span", "b6", burnText(t.burn6h));
  // as the alert rules: long and short window both over (the short one ends it on recovery)
  const page = t.burn1h >= 14.4 && t.burn5m >= 14.4, ticket = !page && t.burn6h >= 6 && t.burn30m >= 6;
  one.style.color = page ? C.out : t.burn1h > 1 ? C.deg : t.burn1h < 0 ? C.axis : C.ok;
  six.style.color = ticket ? C.warn : t.burn6h > 1 ? C.deg : C.axis;
  w.append(one, el("span", "sep b6", " · "), six);
  if (page || ticket) w.append(el("span", "burn-tag " + (page ? "page" : "ticket"), page ? "호출" : "티켓"));
  w.title = `최근 1시간 ${burnText(t.burn1h)}, 6시간 ${burnText(t.burn6h)} — 1×는 SLO ${pct(t.slo, 1)}를 딱 지키는 속도` +
    (page ? "\n1시간 14.4× 이상: 이 속도면 30일 버짓이 약 2일 만에 바닥 (호출 기준)" : ticket ? "\n6시간 6× 이상: 이 속도면 30일 버짓이 5일 만에 바닥 (티켓 기준)" : "");
  return w;
}

function visibleRows() {
  const rows = state.data.targets.filter((t) =>
    (state.cat === "전체" || t.category === state.cat) &&
    (!state.q || (t.name + t.provider + t.id).toLowerCase().includes(state.q.toLowerCase())));
  const key = state.sort;
  const av = (x) => (x < 0 ? 9 : x);
  return rows.slice().sort((a, b) => {
    if (key === "p50" || key === "p95" || key === "burn1h") return (b[key] || 0) - (a[key] || 0);
    if (key === "availability" || key === "budgetLeft") return av(a[key]) - av(b[key]);
    // default: worst first, then lowest availability
    return sev(b.status) - sev(a.status) || av(a.availability) - av(b.availability) || a.name.localeCompare(b.name);
  });
}

function renderTable() {
  const body = $("rows"); body.replaceChildren();
  for (const t of visibleRows()) {
    const tr = el("tr"); tr.dataset.id = t.id; tr.onclick = () => openDrawer(t.id);
    const td = (child, cls) => { const c = el("td", cls); if (child instanceof Node) c.append(child); else if (child != null) c.textContent = child; tr.append(c); return c; };
    td(el("span", "dot " + t.status)).title = LABEL[t.status] || t.status;
    const nm = el("div"); const prov = el("div", "prov", t.provider);
    if (t.reason) { prov.append(" · "); const r = el("span", "reason", t.reason); r.title = t.reason; prov.append(r); }
    const nameEl = el("div", "name", t.name);
    const sil = (state.data.silences || []).find((x) => x.target === t.id);
    if (sil) { const b = el("span", "muted-tag", "🔕"); b.title = `알림 꺼짐 ~${kst(sil.until, { hour: "2-digit", minute: "2-digit" })} (${sil.author}${sil.reason ? ": " + sil.reason : ""})`; nameEl.append(" ", b); }
    nm.append(nameEl, prov);
    td(nm);
    const av = td(pct(t.availability), "num");
    av.append(el("div", "prov", "판정 가능 " + pct(t.coverage, 1)));
    av.title = `수집된 판정 중 기관 상태를 판단할 수 있는 비율. 확인 불가 ${t.clientChecks || 0}회 제외; 계획 점검 제외. 수집 중단 시간은 포함하지 않습니다.`;
    av.style.color = t.availability < 0 ? C.axis : t.availability >= t.slo ? C.ok : t.availability >= t.slo - 0.01 ? C.deg : C.out;
    td(budgetCell(t));
    td(burnCell(t), "num");
    td(ms(t.p50), "num"); td(ms(t.p95), "num");
    td(spark(t.spark, t.status === "ok" ? C.blue : stateColor(sev(t.status))));
    td(strip(t.states));
    const lc = el("div", "locs");
    for (const l of t.locations) { const d = el("span", "dot " + l.status); d.title = `${l.location}: ${LABEL[l.status] || l.status} ${ms(l.latencyMs)}`; lc.append(d); }
    td(lc);
    body.append(tr);
  }
  if (!body.children.length) { const tr = el("tr"); const c = el("td", "empty", "조건에 맞는 API가 없습니다"); c.colSpan = 10; tr.append(c); body.append(tr); }
  document.querySelectorAll(".svc th[data-sort]").forEach((th) => th.classList.toggle("sorted", th.dataset.sort === state.sort));
}

function renderCats() {
  const cats = ["전체", ...new Set(state.data.targets.map((t) => t.category).filter(Boolean))];
  const box = $("cats"); box.replaceChildren();
  for (const c of cats) {
    const b = el("button", c === state.cat ? "on" : "", c);
    b.onclick = () => { state.cat = c; renderCats(); renderTable(); renderHeat(); };
    box.append(b);
  }
}

// ── heatmap ───────────────────────────────────────────────────────────────────
// cut a label to a pixel width (Korean is wider than a character count suggests)
function fitText(g, s, w) {
  if (g.measureText(s).width <= w) return s;
  while (s.length > 1 && g.measureText(s + "…").width > w) s = s.slice(0, -1);
  return s + "…";
}

function renderHeat() {
  const cv = $("heat"), rows = visibleRows(), n = (state.data.targets[0] && state.data.targets[0].states.length) || 1;
  const labelW = 150, rowH = 14, W = Math.max(300, cv.parentElement.clientWidth - 24), H = rows.length * rowH + 18;
  const g = sizeCanvas(cv, W, H);
  const cw = (W - labelW) / n;
  g.font = "11px Inter, 'Malgun Gothic', sans-serif"; g.textBaseline = "middle";
  rows.forEach((t, r) => {
    g.fillStyle = C.axis; g.fillText(fitText(g, t.name, labelW - 8), 0, r * rowH + rowH / 2);
    t.states.forEach((s, i) => { g.fillStyle = stateColor(s); g.fillRect(labelW + i * cw + 0.5, r * rowH + 1, Math.max(1, cw - 1), rowH - 2); });
  });
  g.fillStyle = "#5d616b"; g.textBaseline = "top";
  const from = state.data.from * 1000, to = state.data.to * 1000;
  const long = state.range === "7d" || state.range === "30d";
  for (let k = 0; k <= 4; k++) {
    const t = from + (to - from) * k / 4, x = labelW + (W - labelW) * k / 4;
    g.textAlign = k === 0 ? "left" : k === 4 ? "right" : "center";
    g.fillText(kst(t, long ? { month: "numeric", day: "numeric" } : { hour: "2-digit", minute: "2-digit" }), x, H - 14);
  }
  g.textAlign = "left";
  $("heat-hint").textContent = `${RANGE_LABEL[state.range]} · 칸당 ${Math.round(state.data.stepSec / 60)}분`;
  cv.onmousemove = (e) => {
    const r = Math.floor(e.offsetY / rowH), i = Math.floor((e.offsetX - labelW) / cw);
    const t = rows[r]; if (!t || i < 0 || i >= n) { cv.title = ""; return; }
    const at = from + i * state.data.stepSec * 1000;
    cv.title = `${t.name} · ${kst(at, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} · ${["기록 없음", "정상", "저하", "장애"][t.states[i] + 1]}`;
  };
  cv.onclick = (e) => { const t = rows[Math.floor(e.offsetY / rowH)]; if (t) openDrawer(t.id); };
}

// ── incidents ─────────────────────────────────────────────────────────────────
const isOpen = (i) => !i.ended || i.ended.startsWith("0001");
const short = (d) => kst(d, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const dur = (a, b) => { const m = Math.round((Date.parse(b) - Date.parse(a)) / 60000); return m < 60 ? m + "분" : Math.floor(m / 60) + "시간 " + (m % 60) + "분"; };

function incRow(i, title) {
  const r = el("div", "inc"); r.append(el("span", "dot " + (isOpen(i) ? "down" : "ok")));
  const m = el("div"), h = el("div", "", title);
  if (i.flaps) { const f = el("span", "flap", "불안정 ×" + i.flaps); f.title = `복구된 것처럼 보였다가 다시 실패 ${i.flaps}회 — 한 장애로 묶음`; h.append(" ", f); }
  if (i.ackBy) { const a = el("span", "ack-tag", "담당 " + i.ackBy); a.title = `${i.ackBy}이(가) 맡음`; h.append(" ", a); }
  if (i.notes) { const n = el("span", "note-tag", "메모 " + i.notes); h.append(" ", n); }
  m.append(h, el("div", "t", short(i.started) + (isOpen(i) ? " ~ 진행 중" : " ~ " + kst(i.ended, { hour: "2-digit", minute: "2-digit" }))));
  r.append(m, el("span", "t", isOpen(i) ? "진행 중" : dur(i.started, i.ended)));
  return r;
}

function renderIncidents() {
  const from = state.data.from * 1000, to = state.data.to * 1000;
  const names = Object.fromEntries(state.data.targets.map((t) => [t.id, t.name]));
  const inRange = state.incidents.filter((i) => (isOpen(i) ? to : Date.parse(i.ended)) >= from);
  $("inc-count").textContent = `${RANGE_LABEL[state.range]} 동안 ${inRange.length}건`;
  const gantt = $("gantt"); gantt.replaceChildren();
  const byT = {};
  inRange.forEach((i) => (byT[i.target] = byT[i.target] || []).push(i));
  const ids = Object.keys(byT).slice(0, 12);
  if (!ids.length) gantt.append(el("div", "empty", "이 기간에는 장애가 없습니다"));
  for (const id of ids) {
    const row = el("div", "g-row"); const nm = el("div", "g-name", names[id] || id); nm.title = names[id] || id; row.append(nm);
    const track = el("div", "g-track");
    for (const i of byT[id]) {
      const s = Math.max(from, Date.parse(i.started)), e = isOpen(i) ? to : Math.min(to, Date.parse(i.ended));
      const b = el("div", "g-bar");
      b.style.left = ((s - from) / (to - from) * 100) + "%"; b.style.width = Math.max(0.3, (e - s) / (to - from) * 100) + "%";
      b.style.background = i.severity >= 2 ? C.out : C.deg;
      if (i.flaps) b.classList.add("flapping");
      b.title = `${names[id] || id}: ${i.reason}${i.flaps ? ` · 불안정 ×${i.flaps}` : ""} (${short(i.started)}${isOpen(i) ? " ~ 진행 중" : ""}) — 눌러서 상세`;
      b.onclick = (ev) => { ev.stopPropagation(); openIncident(i.id); };
      track.append(b);
    }
    row.append(track); row.style.cursor = "pointer"; row.onclick = () => openDrawer(id); gantt.append(row);
  }
  if (ids.length) {
    const ax = el("div", "g-axis"); ax.append(el("div"));
    const t = el("div"); [0, 1, 2].forEach((k) => t.append(el("span", "", short(from + (to - from) * k / 2))));
    ax.append(t); gantt.append(ax);
  }
  const list = $("inc-list"); list.replaceChildren();
  for (const i of inRange.slice(0, 8)) {
    const r = incRow(i, (names[i.target] || i.target) + " — " + i.reason);
    r.style.cursor = "pointer"; r.title = "장애 상세 보기"; r.onclick = () => openIncident(i.id); list.append(r);
  }
}

// ── reliability by API: which ones cost the most, and how fast they come back ─────
// Over the selected range: incidents, time affected (overlap with the range), MTTR (mean
// time to recover, closed incidents) and MTBF (time up per failure). Sorted by time
// affected: the list to start from when deciding what to chase or silence.
const mins = (m) => (m < 1 ? "<1분" : m < 60 ? Math.round(m) + "분" : m < 1440 ? (m / 60).toFixed(1) + "시간" : (m / 1440).toFixed(1) + "일");
function renderReliability() {
  const from = state.data.from * 1000, to = state.data.to * 1000, span = (to - from) / 60000, now = Date.now();
  const names = Object.fromEntries(state.data.targets.map((t) => [t.id, t]));
  const by = {};
  for (const i of state.incidents) {
    const s = Date.parse(i.started), e = isOpen(i) ? now : Date.parse(i.ended);
    if (e < from || s > to) continue;
    const r = (by[i.target] = by[i.target] || { n: 0, out: 0, impact: 0, closed: [], flaps: 0, last: 0, open: false });
    r.n++; r.out += i.severity >= 2 ? 1 : 0; r.flaps += i.flaps || 0; r.last = Math.max(r.last, s); r.open = r.open || isOpen(i);
    r.impact += (Math.min(e, to) - Math.max(s, from)) / 60000;
    if (!isOpen(i)) r.closed.push((e - s) / 60000);
  }
  const rows = Object.entries(by).sort((a, b) => b[1].impact - a[1].impact);
  const tbl = $("rel"); tbl.replaceChildren();
  const all = rows.flatMap(([, r]) => r.closed).sort((a, b) => a - b);
  $("rel-hint").textContent = rows.length
    ? `${RANGE_LABEL[state.range]} · API ${rows.length}개에서 ${rows.reduce((a, [, r]) => a + r.n, 0)}건 · 영향 시간 합 ${mins(rows.reduce((a, [, r]) => a + r.impact, 0))} · 복구 시간 중앙값 ${all.length ? mins(all[Math.floor(all.length / 2)]) : "–"}`
    : "";
  if (!rows.length) { const tr = el("tr"); tr.append(el("td", "empty", "이 기간에는 장애가 없습니다")); tbl.append(tr); return; }
  const hr = el("tr");
  [["API", ""], ["장애", "이 기간에 열린(또는 걸친) 장애 수 · 괄호는 그중 완전 장애"], ["영향 시간", "장애가 열려 있던 시간의 합 (기간 안만)"],
   ["MTTR", "평균 복구 시간 (닫힌 장애)"], ["MTBF", "장애 사이 평균 정상 시간 = (기간 − 영향 시간) ÷ 장애 수"], ["불안정", "복구된 듯하다 다시 실패한 횟수"], ["마지막", ""]]
    .forEach(([h, tip]) => { const th = el("th", h === "API" ? "" : "num", h); if (tip) th.title = tip; hr.append(th); });
  tbl.append(hr);
  const maxImpact = rows[0][1].impact;
  for (const [id, r] of rows.slice(0, 12)) {
    const t = names[id] || { name: id, provider: "" };
    const tr = el("tr"); tr.onclick = () => openDrawer(id); tr.style.cursor = "pointer";
    const nm = el("td"); nm.append(el("div", "name", t.name), el("div", "prov", t.provider)); tr.append(nm);
    tr.append(el("td", "num", r.n + (r.out ? ` (${r.out})` : "")));
    const imp = el("td", "num"), bar = el("div", "rel-bar"), fill = el("i");
    fill.style.width = (r.impact / maxImpact * 100) + "%"; fill.style.background = r.out ? C.out : C.deg; bar.append(fill);
    imp.append(el("span", "", mins(r.impact) + ` · ${(r.impact / span * 100).toFixed(1)}%`), bar); tr.append(imp);
    tr.append(el("td", "num", r.closed.length ? mins(r.closed.reduce((a, b) => a + b, 0) / r.closed.length) : "–"));
    tr.append(el("td", "num", mins(Math.max(0, span - r.impact) / r.n)));
    tr.append(el("td", "num", r.flaps ? "×" + r.flaps : "–"));
    tr.append(el("td", "num", r.open ? "진행 중" : kst(r.last, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })));
    tbl.append(tr);
  }
}

// ── schema changes ────────────────────────────────────────────────────────────
function schemaRow(e, withName) {
  const names = Object.fromEntries(state.data.targets.map((t) => [t.id, t.name]));
  const r = el("div", "schema");
  r.append(el("span", "kind " + e.kind, ({ added: "필드 추가", removed: "필드 사라짐", type_changed: "값 형식 바뀜" })[e.kind] || e.kind));
  const body = el("div");
  if (withName) { const n = el("div", "", names[e.target] || e.target); n.style.marginBottom = "3px"; body.append(n); }
  for (const p of e.paths.slice(0, 12)) body.append(el("code", "", p));
  if (e.paths.length > 12) body.append(el("span", "t", `외 ${e.paths.length - 12}개`));
  r.append(body, el("span", "t", short(e.at)));
  if (withName) { r.style.cursor = "pointer"; r.onclick = () => openDrawer(e.target); }
  return r;
}

function renderSchema() {
  const box = $("schema-list"); box.replaceChildren();
  if (!state.schema.length) { box.append(el("div", "empty", "최근 90일 동안 응답 형식이 바뀐 API가 없습니다 (처음 응답이 기준)")); return; }
  for (const e of state.schema.slice(0, 15)) box.append(schemaRow(e, true));
}

// ── drawer ────────────────────────────────────────────────────────────────────
let plots = [];
function closeDrawer() { $("drawer").hidden = true; $("scrim").hidden = true; state.target = null; writeHash(); plots.forEach((p) => p.destroy()); plots = []; }

function axes() {
  const base = { stroke: C.axis, grid: { stroke: C.grid, width: 1 }, ticks: { stroke: C.grid, width: 1 }, font: "11px Consolas, monospace" };
  return [Object.assign({}, base), Object.assign({}, base, { size: 56, values: (u, v) => v.map((x) => (x == null ? "" : x >= 1000 ? (x / 1000).toFixed(1) + "s" : x + "ms")) })];
}

// shades the chart where verdicts were degraded/outage, and draws the state band under it
function statesPlugin(states, stepSec) {
  return { hooks: { drawClear: [(u) => {
    const g = u.ctx, top = u.bbox.top, height = u.bbox.height, xs = u.data[0];
    states.forEach((s, i) => {
      const x0 = u.valToPos(xs[i], "x", true), x1 = u.valToPos(xs[i] + stepSec, "x", true);
      if (s >= 1) { g.fillStyle = s === 2 ? "rgba(242,73,92,.13)" : "rgba(250,222,42,.07)"; g.fillRect(x0, top, Math.max(1, x1 - x0), height); }
      g.fillStyle = stateColor(s); g.fillRect(x0, top + height + 2 * dpr(), Math.max(1, x1 - x0 - dpr()), 3 * dpr());
    });
  }] } };
}

// vertical dashed lines at the given unix times (schema changes)
// horizontal lines at the latencies "slow" is judged against, labelled at the right
function thresholdsPlugin(lines) {
  return { hooks: { draw: [(u) => {
    const g = u.ctx; g.save(); g.lineWidth = dpr(); g.font = `${10 * dpr()}px ui-monospace, monospace`; g.textBaseline = "bottom"; g.textAlign = "left";
    for (const l of lines) {
      const y = u.valToPos(l.v, "y", true);
      if (y < u.bbox.top || y > u.bbox.top + u.bbox.height) continue;
      g.strokeStyle = l.color; g.fillStyle = l.color; g.setLineDash([6 * dpr(), 4 * dpr()]);
      g.beginPath(); g.moveTo(u.bbox.left, y); g.lineTo(u.bbox.left + u.bbox.width, y); g.stroke();
      // label at the left (the newest data, at the right, stays clear) on a dark chip
      const x = u.bbox.left + 6 * dpr(), w = g.measureText(l.label).width, p = 3 * dpr();
      g.fillStyle = "rgba(22,23,28,.85)"; g.fillRect(x - p, y - 14 * dpr(), w + 2 * p, 13 * dpr());
      g.fillStyle = l.color; g.fillText(l.label, x, y - 2 * dpr());
    }
    g.restore();
  }] } };
}

function markersPlugin(times) {
  return { hooks: { draw: [(u) => {
    const g = u.ctx; g.save(); g.strokeStyle = C.blue; g.setLineDash([4 * dpr(), 3 * dpr()]); g.lineWidth = dpr();
    for (const t of times) {
      const x = u.valToPos(t, "x", true);
      if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) continue;
      g.beginPath(); g.moveTo(x, u.bbox.top); g.lineTo(x, u.bbox.top + u.bbox.height); g.stroke();
    }
    g.restore();
  }] } };
}

async function openDrawer(id) {
  state.target = id; writeHash();
  const t = state.data.targets.find((x) => x.id === id); if (!t) return;
  $("drawer").hidden = false; $("scrim").hidden = false;
  renderSilence(id);
  $("d-title").replaceChildren(el("span", "dot " + t.status), document.createTextNode(t.name));
  $("d-sub").textContent = `${t.provider} · ${t.category || ""} · ${LABEL[t.status] || t.status}${t.reason ? " — " + t.reason : ""}`;
  $("d-stats").replaceChildren(
    statPanel("가용률 · " + RANGE_LABEL[state.range], pct(t.availability), "SLO " + pct(t.slo, 1), t.availability < 0 ? "" : t.availability >= t.slo ? "c-ok-t" : "c-out-t"),
    statPanel("에러 버짓 잔여", t.availability < 0 ? "–" : budgetText(t.budgetLeft), "", t.budgetLeft >= 0.5 ? "c-ok-t" : t.budgetLeft >= 0 ? "c-deg-t" : "c-out-t"),
    statPanel("p50", ms(t.p50), "", "c-blue-t"), statPanel("p95", ms(t.p95), "", "c-blue-t"),
    statPanel("판정 수", String(t.checks), "지역 " + t.locations.length + "곳", ""));
  // the same window a day (or, for 7 days, a week) earlier, laid over today's
  const shift = { "1h": "1d", "6h": "1d", "24h": "1d", "7d": "7d" }[state.range];
  const [s, prev] = await Promise.all([
    fetch(`/api/v1/series?target=${encodeURIComponent(id)}&range=${state.range}`).then((r) => r.json()),
    shift ? fetch(`/api/v1/series?target=${encodeURIComponent(id)}&range=${state.range}&shift=${shift}`).then((r) => r.json()).catch(() => null) : null,
  ]);
  const shiftSec = shift === "7d" ? 7 * 86400 : 86400;
  const byT = prev ? Object.fromEntries(prev.t.map((t, i) => [t + shiftSec, prev.p95[i]])) : {};
  const prevP95 = s.t.map((t) => byT[t] ?? null);
  const hasPrev = prevP95.some((x) => x != null);
  // the last timeout's follow-up: slow (answered later) or hung (nothing even after a minute)
  const fw = s.followUp, fu = fw && fw.last, fb = $("d-fu");
  fb.hidden = !fu;
  if (fu) {
    const when = kst(fu.at, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    // three answers: a retry came back at once (that one request got stuck: retrying helps),
    // it came back after a while (the server is slow: a longer timeout would have worked),
    // or nothing even after a minute (the server is stuck: neither helps)
    const quick = fu.answered && fu.afterMs < fu.timeoutMs / 2;
    fb.className = "fu " + (quick ? "stuck" : fu.answered ? "late" : "hung");
    fb.textContent = quick
      ? `🔁 ${when} 타임아웃 직후 다시 보낸 요청은 ${ms(fu.afterMs)} 만에 응답 (기준 ${ms(fu.timeoutMs)}): 서버가 느린 게 아니라 일부 요청이 걸리는 것 — 재시도하면 됨`
      : fu.answered
        ? `⏱ ${when} 타임아웃 뒤 다시 기다려 보니 ${ms(fu.afterMs)} 만에 응답 (기준 ${ms(fu.timeoutMs)}): 서버가 느린 것 — 타임아웃을 늘리면 받을 수 있음`
        : `⛔ ${when} 타임아웃 뒤 ${ms(fu.waitMs)}을 더 기다려도 응답 없음 (${fu.stalled || "응답 없음"}): 서버가 멈춘 것 — 타임아웃을 늘려도 소용없음`;
    const wk = fw.week || {}, n = (wk.retried || 0) + (wk.late || 0) + (wk.hung || 0);
    if (n > 1) fb.textContent += ` · 7일간 타임아웃 재확인 ${n}회: 재시도로 바로 됨 ${wk.retried || 0} · 늦게 응답 ${wk.late || 0} · 응답 없음 ${wk.hung || 0}`;
  }
  // today vs the same buckets yesterday: the median of the ratios, where both exist
  const ratios = s.p95.map((v, i) => (v && prevP95[i] ? v / prevP95[i] : null)).filter((x) => x != null).sort((a, b) => a - b);
  const cmp = $("d-lat-cmp");
  if (ratios.length >= 3) {
    const r = ratios[Math.floor(ratios.length / 2)], pctTxt = Math.round((r - 1) * 100);
    cmp.textContent = `p95 ${shift === "7d" ? "지난주" : "어제"} 대비 ${pctTxt >= 0 ? "+" : ""}${pctTxt}%`;
    cmp.className = "cmp " + (r >= 1.5 ? "worse" : r <= 0.67 ? "better" : "");
  } else cmp.textContent = hasPrev ? "" : `${shift === "7d" ? "지난주" : "어제"} 같은 시각 기록 없음`;
  if (state.target !== id) return;
  // where the time goes, from the recent checks' phases: the network (DNS, connect, TLS)
  // or the provider's server (wait for the first byte); timeouts say where they stalled
  {
    const withP = s.recent.filter((c) => c.phases && c.latencyMs && sev(c.status) >= 0 && c.http);
    const med = (a) => { a = a.slice().sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : 0; };
    const fresh = withP.filter((c) => !c.phases.reused);
    const net = med(fresh.map((c) => (c.phases.dnsMs || 0) + (c.phases.connectMs || 0) + (c.phases.tlsMs || 0)));
    const wait = med(withP.map((c) => c.phases.waitMs || 0));
    const share = withP.length ? withP.reduce((a, c) => a + (c.phases.waitMs || 0), 0) / withP.reduce((a, c) => a + c.latencyMs, 0) : 0;
    const touts = s.recent.filter((c) => (c.reason || "").startsWith("timeout: "));
    const where = [...new Set(touts.map((c) => c.reason.slice(9)))];
    const panels = $("d-stats").children;
    if (withP.length && panels.length) panels[panels.length - 1].replaceWith(statPanel("시간이 쓰인 곳",
      share >= 0.6 ? `서버 ${Math.round(share * 100)}%` : `네트워크 ${Math.round((1 - share) * 100)}%`,
      `서버 대기 p50 ${ms(wait)} · 연결 p50 ${fresh.length ? ms(net) : "재사용"}` + (touts.length ? ` · 타임아웃 ${touts.length}회: ${where.join(", ")}` : ""),
      share >= 0.6 ? "c-warn-t" : "c-blue-t"));
  }
  plots.forEach((p) => p.destroy()); plots = [];
  $("d-lat").replaceChildren(); $("d-loc").replaceChildren();
  const W = Math.min(880, $("drawer").clientWidth - 54);
  const tz = (ts) => uPlot.tzDate(new Date(ts * 1000), "Asia/Seoul");
  const lines = [];
  if (s.slowLimitMs && s.slowLimitMs < s.slowAfterMs) lines.push({ v: s.slowLimitMs, color: C.deg, label: `느림 기준 ${ms(s.slowLimitMs)} (평소 ${ms(s.usualMs)}에서 학습)` });
  if (s.slowAfterMs) lines.push({ v: s.slowAfterMs, color: "rgba(242,73,92,.8)", label: `slow_after ${ms(s.slowAfterMs)}` });
  // keep the learned limit in view even when every answer is far below it
  const yTop = Math.max(...s.max.filter((x) => x != null), lines.length ? lines[0].v * 1.15 : 0, 1);
  plots.push(new uPlot({
    width: W, height: 220, axes: axes(), scales: { x: { time: true }, y: { range: (u, lo, hi) => [0, Math.max(hi, yTop)] } }, tzDate: tz, padding: [8, 8, 10, 0],
    series: [{}, { label: "p50", stroke: C.ok, width: 1.5 }, { label: "p95", stroke: C.blue, width: 1.5, fill: "rgba(87,148,242,.08)" },
      { label: "max", stroke: "rgba(255,152,48,.7)", width: 1, dash: [4, 3] },
      { label: shift === "7d" ? "지난주 p95" : "어제 p95", stroke: "rgba(200,200,210,.45)", width: 1.5, dash: [2, 3], show: hasPrev }],
    plugins: [statesPlugin(s.states, s.stepSec), markersPlugin(state.schema.filter((e) => e.target === id).map((e) => Date.parse(e.at) / 1000)), thresholdsPlugin(lines)],
  }, [s.t, s.p50, s.p95, s.max, prevP95], $("d-lat")));
  // error budget burn-down: what is left of the range's allowance (1 - SLO) x checks,
  // bucket by bucket; below zero the API is over its budget for this range
  const total = s.counted.reduce((a, b) => a + b, 0), allowed = (1 - s.slo) * total;
  let spent = 0;
  const remaining = s.counted.map((c, i) => { spent += s.bad[i]; return c || spent ? Math.round((allowed ? 1 - spent / allowed : 1) * 1000) / 10 : null; });
  $("d-budget").replaceChildren();
  // when it ran out, or when it will at the last hour's pace
  const hhmm = (sec) => kst(sec * 1000, { hour: "2-digit", minute: "2-digit" });
  const idx = remaining.map((x, i) => (x == null ? -1 : i)).filter((i) => i >= 0);
  const outAt = idx.find((i) => remaining[i] < 0);
  let when = "";
  if (outAt != null) when = ` · ${hhmm(s.t[outAt])}에 버짓 소진`;
  else if (idx.length >= 2) {
    const k = idx[idx.length - 1], j = idx.find((i) => s.t[k] - s.t[i] <= 3600) ?? idx[idx.length - 2];
    const drop = (remaining[j] - remaining[k]) / Math.max(1, s.t[k] - s.t[j]); // % per second
    if (drop > 0 && k > j) {
      const eta = s.t[k] + remaining[k] / drop;
      when = eta - s.t[k] < 30 * 86400 ? ` · 최근 1시간 속도면 ${kst(eta * 1000, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 소진 예상` : "";
    }
  }
  $("d-budget-hint").textContent = `SLO ${pct(s.slo, 1)} · 허용 실패 ${allowed.toFixed(1)}회 중 ${spent}회 사용 (${RANGE_LABEL[state.range]})${when}${s.estimated ? " · 응답 시간은 히스토그램 추정치" : ""}`;
  // past -100% the line only says "far over"; clip it so the start of the fall stays readable
  const shown = remaining.map((x) => (x == null ? null : Math.max(-100, x)));
  const exhaustMark = { hooks: { draw: [(u) => {
    if (outAt == null) return;
    const g = u.ctx, x = u.valToPos(s.t[outAt], "x", true);
    g.save(); g.strokeStyle = C.out; g.lineWidth = dpr(); g.setLineDash([3 * dpr(), 3 * dpr()]);
    g.beginPath(); g.moveTo(x, u.bbox.top); g.lineTo(x, u.bbox.top + u.bbox.height); g.stroke();
    g.font = `${10 * dpr()}px ui-monospace, monospace`; g.fillStyle = C.out; g.textBaseline = "top";
    const label = "소진 " + hhmm(s.t[outAt]), w = g.measureText(label).width;
    g.textAlign = x + w + 8 * dpr() > u.bbox.left + u.bbox.width ? "right" : "left";
    g.fillText(label, x + (g.textAlign === "left" ? 4 : -4) * dpr(), u.bbox.top + 2 * dpr());
    g.restore();
  }] } };
  plots.push(new uPlot({
    width: W, height: 140, scales: { x: { time: true }, y: { range: (u, mn, mx) => [Math.min(-10, mn), 100] } }, tzDate: tz, padding: [8, 8, 0, 0],
    axes: [axes()[0], Object.assign({}, axes()[1], { values: (u, v) => v.map((x) => x + "%") })],
    series: [{}, { label: "버짓 남음", stroke: remaining.filter((x) => x != null).slice(-1)[0] < 0 ? C.out : C.ok, width: 2, fill: "rgba(115,191,105,.07)", spanGaps: true,
      value: (u, v, si, i) => (i == null || remaining[i] == null ? "--" : remaining[i] + "%") }],
    plugins: [{ hooks: { drawClear: [(u) => { const y = u.valToPos(0, "y", true); u.ctx.fillStyle = "rgba(242,73,92,.08)"; u.ctx.fillRect(u.bbox.left, y, u.bbox.width, u.bbox.top + u.bbox.height - y); }] } }, exhaustMark],
  }, [s.t, shown], $("d-budget")));
  const locNames = Object.keys(s.byLocation).sort();
  if (locNames.length) {
    plots.push(new uPlot({
      width: W, height: 170, axes: axes(), scales: { x: { time: true } }, tzDate: tz, padding: [8, 8, 0, 0],
      series: [{}, ...locNames.map((n, i) => ({ label: n, stroke: LOC_COLORS[i % LOC_COLORS.length], width: 1.5 }))],
    }, [s.t, ...locNames.map((n) => s.byLocation[n])], $("d-loc")));
  } else $("d-loc").append(el("div", "empty", "기록이 없습니다"));
  // per-location state strips (gray = our side: key or quota)
  const cv = $("d-strips"), names = Object.keys(s.locationStates).sort(), rowH = 16, labelW = 110;
  const g = sizeCanvas(cv, W, Math.max(1, names.length) * rowH + 4);
  g.font = "11px Consolas, monospace"; g.textBaseline = "middle";
  names.forEach((n, r) => {
    g.fillStyle = C.axis; g.fillText(n, 0, r * rowH + rowH / 2);
    const arr = s.locationStates[n], bw = (W - labelW) / arr.length;
    arr.forEach((v, i) => { g.fillStyle = v === -2 ? "#4a4e57" : stateColor(v); g.fillRect(labelW + i * bw + 0.5, r * rowH + 2, Math.max(1, bw - 1), rowH - 4); });
  });
  const di = $("d-inc"); di.replaceChildren();
  const inc = state.incidents.filter((i) => i.target === id);
  if (!inc.length) di.append(el("div", "empty", "최근 90일 장애가 없습니다"));
  for (const i of inc.slice(0, 10)) {
    const r = incRow(i, i.reason + (i.lastReason && i.lastReason !== i.reason ? " · 마지막: " + i.lastReason : ""));
    r.style.cursor = "pointer"; r.title = "장애 상세 보기"; r.onclick = () => openIncident(i.id); di.append(r);
  }
  const dsch = $("d-schema"); dsch.replaceChildren();
  const sch = state.schema.filter((e) => e.target === id);
  if (!sch.length) dsch.append(el("div", "empty", "응답 필드 변경 기록이 없습니다"));
  for (const e of sch.slice(0, 10)) dsch.append(schemaRow(e, false));
  phaseLegend($("d-phase-legend"));
  // the newest 40 come with the series; 더 보기 loads the last day (and stays open while
  // the drawer refreshes)
  renderLog(s.recent);
  const more = $("d-log-more");
  if (state.logMore === id) loadMoreChecks(id);
  else { more.hidden = false; more.disabled = false; more.textContent = "더 보기 (최근 24시간)"; more.onclick = () => loadMoreChecks(id); }
}

function renderLog(list) {
  const log = $("d-log"); log.replaceChildren();
  const target = (state.data.targets || []).find((x) => x.id === state.target);
  const hr = el("tr"); ["시각", "지역", "판정", "응답", "구간", "HTTP", "코드", "사유"].forEach((h) => { const th = el("th", "", h); if (h === "구간") th.title = PHASE_HELP; hr.append(th); }); log.append(hr);
  for (const c of list) {
    const tr = el("tr");
    const st = el("td"); st.append(el("span", "dot " + c.status), document.createTextNode(" " + (LABEL[c.status] || c.status)));
    const rs = el("td", "r", c.reason || ""); rs.title = c.reason || "";
    tr.append(el("td", "mono", kst(c.at, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })), el("td", "", c.location), st,
      el("td", "num", ms(c.latencyMs)), phaseCell(c), el("td", "num", c.http || "–"), el("td", "mono", c.code || ""), rs);
    log.append(tr);
    tr.onmouseenter = () => markTime(c.at); tr.onmouseleave = () => markTime(null);
    // trace.js: hover replays the request. Extra, never a reason to lose the table.
    if (typeof attachTrace === "function") { try { attachTrace(tr, c, target); } catch (e) { console.error("trace", e); } }
  }
}

// the response-time chart's cursor on a check's time, so a row of 최근 확인 is seen where
// it falls on the chart (null: off)
function markTime(at) {
  const u = plots[0]; if (!u) return;
  if (at == null) { u.setCursor({ left: -10, top: -10 }); return; }
  // the chart's points are bucket starts: a check belongs to the last one at or before it
  const x = Date.parse(at) / 1000, ts = u.data[0];
  let i = ts.length - 1;
  while (i >= 0 && ts[i] > x) i--;
  if (i < 0 || x - ts[i] > 2 * (ts[1] - ts[0] || 3600)) return; // before the chart, or past its end
  u.setCursor({ left: u.valToPos(ts[i], "x"), top: u.bbox.height / devicePixelRatio / 2 });
}

async function loadMoreChecks(id) {
  const more = $("d-log-more");
  more.disabled = true; more.textContent = "불러오는 중…";
  try {
    const r = await fetch("/api/v1/checks?target=" + encodeURIComponent(id));
    if (!r.ok) throw new Error(r.status);
    const list = await r.json();
    if (state.target !== id) return; // the drawer moved on
    state.logMore = id;
    renderLog(list);
    more.hidden = true;
  } catch {
    more.disabled = false; more.textContent = "불러오지 못했습니다. 다시 시도";
  }
}

// where one request's time went: DNS, connect, TLS, server wait, then the body, as shares
// of that request (its total is in the column before)
// [field, name, color, what it is]; the last row is what is left of the total
const PHASES = [["redirectMs", "리다이렉트", "#e05c8a", "서버가 다른 주소로 보내서 다시 요청하기까지"], ["dnsMs", "DNS", "#b877d9", "도메인 주소를 IP로 찾기"], ["connectMs", "TCP 연결", "#5794f2", "서버에 접속"],
  ["tlsMs", "TLS", "#38b2ac", "보안 연결(HTTPS) 맺기"], ["waitMs", "서버 대기", "#ff9830", "요청을 보내고 첫 바이트까지: 서버의 처리 시간"]];
const PHASE_REST = ["", "본문 받기", "#5d616b", "응답 본문을 다 받기까지 (그 밖의 시간 포함)"];
// a timeout reason ("timeout: <where>") -> the step it was stuck in, as a PHASES row
const TIMEOUT_STEP = { "DNS 조회 중": PHASES[1], "TCP 연결 중": PHASES[2], "TLS 연결 중": PHASES[3], "서버 응답 대기 중 (연결은 됨)": PHASES[4],
  "본문 받는 중": PHASE_REST, "연결 대기 중": ["", "연결 대기", "#5794f2"], "요청 보내는 중": ["", "요청 보내기", "#5794f2"] };
const PHASE_HELP = [...PHASES, PHASE_REST].map(([, n, , what]) => `${n}: ${what}`).join("\n") +
  "\n막대 전체가 응답 시간입니다. 조각에 마우스를 올리면 시간이 나옵니다.";

// the colors above the table, from PHASES so they never drift from the bars
function phaseLegend(box) {
  if (!box || box.childElementCount) return;
  for (const [, name, color, what] of [...PHASES, PHASE_REST]) {
    const item = el("span", "", name), chip = el("i");
    chip.style.background = color; item.prepend(chip); item.title = what; box.append(item);
  }
  box.append(el("span", "tc-cap", "· 막대 = 응답 시간 전체, 조각에 마우스를 올리면 단계별 시간"));
}

function phaseCell(c) {
  const td = el("td", "ph"), bar = el("div", "phase"); // .ph: trace.js opens the trace card from here
  const p = c.phases, total = c.latencyMs || 0;
  if (!p || !total) { td.textContent = "–"; return td; }
  let used = 0;
  const parts = [];
  const seg = (v, name, color) => {
    const s = el("span"); s.style.width = (v / total * 100) + "%"; s.style.background = color;
    s.title = `${name} ${ms(v)} (${Math.round(v / total * 100)}%)`; bar.append(s);
  };
  for (const [k, name, color] of PHASES) {
    const v = p[k] || 0; if (!v) continue;
    used += v; parts.push(`${name} ${ms(v)}`); seg(v, name, color);
  }
  // a timeout's unmeasured rest is the step it was stuck in (striped), not a body
  const rest = Math.max(0, total - used);
  const stuck = TIMEOUT_STEP[(c.reason || "").replace(/^timeout: /, "")];
  if (rest && stuck) {
    const [, name, color] = stuck;
    seg(rest, name + " (시간 초과)", color); bar.lastChild.classList.add("stalled"); parts.push(`${name}에서 멈춤 ${ms(rest)}`);
  } else if (rest) { seg(rest, PHASE_REST[1], PHASE_REST[2]); parts.push(`${PHASE_REST[1]} ${ms(rest)}`); }
  td.title = parts.join(" · ") + (p.reused ? " (이전 연결을 다시 써서 DNS·TCP·TLS 없음)" : "");
  td.append(bar);
  return td;
}

// which build is running and since when: the first thing to check after a deploy
async function showBuild() {
  try {
    const v = await fetch("/version").then((r) => r.json());
    const up = v.uptimeSec < 3600 ? Math.round(v.uptimeSec / 60) + "분" : v.uptimeSec < 86400 ? (v.uptimeSec / 3600).toFixed(1) + "시간" : (v.uptimeSec / 86400).toFixed(1) + "일";
    const b = $("build"), sha = v.version.length > 12 ? v.version.slice(0, 7) : v.version;
    b.replaceChildren(document.createTextNode(" · 빌드 "));
    if (/^[0-9a-f]{7,40}$/.test(v.version)) { const a = el("a", "mono", sha); a.href = `https://github.com/hyunsuhahaha/public-api-monitor/commit/${v.version}`; b.append(a); }
    else b.append(el("span", "mono", sha));
    b.append(` · ${up} 가동 중 · ${v.go}`);
    b.title = `시작 ${kst(v.startedAt, {})}`;
  } catch (e) { /* older server */ }
}
showBuild();

// silence: mute this API's pages for a while (the incident and SLO are unaffected)
function renderSilence(id) {
  const sil = (state.data.silences || []).find((x) => x.target === id);
  $("d-silence-state").textContent = sil
    ? `🔕 알림 꺼짐 · ${kst(sil.until, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}까지 · ${sil.author}${sil.reason ? " — " + sil.reason : ""}`
    : "알림 켜짐";
  $("d-silence").classList.toggle("on", !!sil);
  $("d-silence-on").hidden = !!sil; $("d-silence-len").hidden = !!sil; $("d-silence-off").hidden = !sil;
  $("d-silence-off").onclick = async () => { if (await adminFetch("DELETE", `/api/v1/silences/${sil.id}`)) { await load(); renderSilence(id); } };
}
$("d-silence-on").onclick = async () => {
  const id = state.target; if (!id) return;
  const reason = window.prompt("왜 끄나요? (예: 기관 공지된 장애, 원인 확인 중)") ?? null;
  if (reason === null) return;
  let author = "";
  try { author = localStorage.getItem("pamon_author") || ""; } catch (e) {}
  if (await adminFetch("POST", "/api/v1/silences", { target: id, minutes: +$("d-silence-len").value, reason, author })) { await load(); renderSilence(id); }
};

// ── load ──────────────────────────────────────────────────────────────────────
// A monitoring page must never show old data as if it were current: when a refresh fails
// the age turns into a red "연결 끊김" and it retries every 5 s until the server is back.
let retryTimer = null;
async function load() {
  let d, inc, sch;
  try {
    const get = (u) => fetch(u).then((r) => { if (!r.ok) throw new Error(u + " " + r.status); return r.json(); });
    [d, inc, sch] = await Promise.all([get("/api/v1/overview?range=" + state.range), get("/api/v1/incidents"), get("/api/v1/schema-events")]);
  } catch (e) {
    state.loadError = String(e.message || e);
    showAge();
    clearTimeout(retryTimer); retryTimer = setTimeout(load, 5000);
    return;
  }
  state.loadError = null; clearTimeout(retryTimer);
  state.data = d; state.incidents = inc; state.schema = sch; state.loadedAt = Date.now();
  showAge();
  renderStats(d); renderCorrel(); renderCats(); renderTable(); renderHeat(); renderIncidents(); renderReliability(); renderSchema();
}

function renderRanges() {
  const box = $("ranges"); box.replaceChildren();
  for (const r of RANGES) {
    const b = el("button", r === state.range ? "on" : "", r);
    b.onclick = async () => { state.range = r; writeHash(); renderRanges(); await load(); if (state.target) openDrawer(state.target); };
    box.append(b);
  }
}

readHash(); renderRanges();
$("q").oninput = (e) => { state.q = e.target.value; renderTable(); renderHeat(); };
document.querySelectorAll(".svc th[data-sort]").forEach((th) => { th.onclick = () => { state.sort = state.sort === th.dataset.sort ? null : th.dataset.sort; renderTable(); }; });
$("d-close").onclick = closeDrawer; $("scrim").onclick = closeDrawer;
$("refresh").onclick = () => load();
window.addEventListener("resize", () => { if (state.data) renderHeat(); });
function showAge() {
  // age of the data itself (generatedAt), not of the fetch: a snapshot can be minutes old
  const at = state.data && state.data.generatedAt ? Date.parse(state.data.generatedAt) : state.loadedAt;
  const age = at ? Math.max(0, Math.round((Date.now() - at) / 1000)) : null;
  const txt = age == null ? "–" : age < 120 ? age + "초 전" : Math.round(age / 60) + "분 전";
  const btn = $("refresh");
  btn.classList.toggle("stale", !!state.loadError || age > 600); // two missed check intervals
  $("age").textContent = state.loadError ? `연결 끊김 · ${txt} 데이터` : age > 600 ? `갱신 중단 의심 · ${txt} 데이터` : txt;
  btn.title = state.loadError ? `서버에 연결하지 못함 (${state.loadError}). 5초마다 다시 시도 중` : age > 600 ? "API 장애와 별개로 모니터의 수집·공개 갱신 상태를 확인하세요." : "새로고침 (r)";
}
setInterval(showAge, 1000);
setInterval(() => { if (document.visibilityState === "visible") load(); }, 30000);
load().then(() => { if (state.target) openDrawer(state.target); }).catch((e) => { $("fleet-pill").textContent = "불러오기 실패"; console.error(e); });
