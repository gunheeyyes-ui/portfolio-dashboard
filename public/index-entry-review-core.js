// Markup of the home shortlist (먼저 볼 종목). Selection lives in home-candidates.js.
import { freshnessCounts, freshnessView, rankDetail, rankText } from "./home-candidate-freshness.js";
import { dayText, escapeHtml, finite, fmtInt, momentText, naverStockUrl, price, toneClass } from "./lib/format.js";
import { allRows } from "./lib/market-data.js";
import { marketName, plainWords, reboundState, reboundStep, SIGNAL_NAMES } from "./lib/words.js";

const ABOVE_VWAP = "당일 평균가보다 위";
const ABOVE_VWAP_AND_MA5 = "당일 평균가와 5일선보다 위";
// Short notes only the server's signals.js writes; the shared names come from lib/words.js.
const NOTE_WORDS = [
  [/^VWAP 위$/, ABOVE_VWAP],
  [/^VWAP\/5일선 위$/, ABOVE_VWAP_AND_MA5],
  [/^수급점수 (\d+)점$/, "수급 점수 $1점"],
  [/^수급우호 (\d)\/3$/, "외국인, 기관, 프로그램 가운데 $1곳 순매수"],
  [/^몸집대비 거래 강함$/, "회사 크기에 비해 거래가 많음"],
  [/^큰손 주도율 양호$/, "거래에서 외국인과 기관의 순매수 비중이 높음"],
  [/^R2 여유 부족$/, "위쪽 저항선까지 여유가 적음"],
  [/^RSI 과열$/, "단기 과열"],
  [/^RSI 침체$/, "단기 침체"],
  [/^매수보류 조건$/, "매수를 미룰 조건에 걸림"],
  [/^급락 후 회복 부족이라 .*$/, "급락한 뒤 회복이 부족해 새로 사거나 더 사지 않고 미룸"],
  [/^손실 구간이라 물타기 근거 필요$/, "손실 구간이라 더 사려면 근거가 필요"],
  [/물타기 금지/, "추가 매수 금지"],
  [/추가매수/, "추가 매수"],
  [/^거래강도 (\d+)\+$/, "거래강도 $1점 이상"],
  [/^외\/기 연속 눌림$/, "눌림 구간에서 외국인이나 기관이 연속 순매수"],
  [/^연속수급 관찰$/, "외국인이나 기관의 연속 순매수 관찰"],
  [/강수급 낙주/, SIGNAL_NAMES.H3],
  [/^낙주 ?(?:반등)? ?(?:확인|반등확인)$/, "급락 뒤 반등 확인"],
  [/^낙주 대기$/, "급락 뒤 반등 기다림"]
];
// The 3-day move and the buying streaks have their own lines in the detail view.
const SHOWN_ELSEWHERE = /^(3일 -?[\d.]+%|연속 외\d+·기\d+)$/;

// One decimal everywhere, so the figures of a column line up (pct() drops a final 0).
function move(value) {
  if (!finite(value)) return { text: "-", tone: "flat" };
  const rounded = Math.round(Number(value) * 10) / 10;
  return { text: rounded ? `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)}%` : "0%", tone: toneClass(rounded) };
}

function moveHtml(value) {
  const { text, tone } = move(value);
  return `<span class="${tone}">${text}</span>`;
}

export function noteWords(note) {
  return plainWords(NOTE_WORDS.reduce((text, [pattern, words]) => text.replace(pattern, words), String(note ?? "")));
}

function plainNote(note) {
  return SHOWN_ELSEWHERE.test(note) ? "" : noteWords(note);
}

// 진입판정: what the simulator buys on, under the same name on every page.
function entryVerdict({ simCategory }) {
  const label = plainWords(simCategory?.label ?? "관망");
  if (simCategory?.tone === "danger") return { label, tone: "caution" };
  return simCategory?.actionable ? { label, tone: "strong" } : { label };
}

// The verdict that comes with the 진입 타이밍 score: another rule, which also
// holds back stocks with a high risk.
function timingVerdict({ combined }) {
  if (!combined?.label) return null;
  const label = plainWords(combined.label).replace(/^진입 타이밍 /, "");
  return combined.tone === "danger" ? { label, tone: "caution" } : { label };
}

// What a row and its detail view say beyond the candidate engine, from the same market row.
export function marketFacts(source) {
  return {
    verdict: entryVerdict(source),
    timing: timingVerdict(source),
    rebound: reboundState(source).label,
    reboundStep: reboundStep(source.scout?.status)
  };
}

function verdictHtml(verdict) {
  if (!verdict) return "";
  return verdict.tone
    ? `<span class="chip ${verdict.tone}">${escapeHtml(verdict.label)}</span>`
    : `<span class="muted">${escapeHtml(verdict.label)}</span>`;
}

function strategyText(row) {
  return `전략 ${row.strategyCount}개 통과`;
}

// Only the timing verdict holds this stock back: say it, or the row reads as a go.
function timingWarning(row) {
  if (row.timing?.tone !== "caution" || row.verdict?.tone === "caution") return "";
  return `<span class="chip caution">진입 타이밍 ${escapeHtml(row.timing.label)}</span> `;
}

export function reasonHtml(row, item, meta) {
  const fresh = freshnessView(item, meta);
  const text = [rankText(row, item), strategyText(row), fresh.text].filter(Boolean).join(", ");
  return (row.quoteFailed ? '<span class="chip caution">이전 가격</span> ' : "")
    + timingWarning(row)
    + (fresh.chip ? `<span class="chip">${fresh.chip}</span> ` : "")
    + escapeHtml(text);
}

// data-slot elements are filled in place once freshness and AI answers arrive,
// so late data never re-renders or moves a row.
export function renderShortlistRow(row, index = 0) {
  const change = move(row.changeRate);
  return `
    <li data-code="${escapeHtml(row.code)}">
      <button class="pick" type="button" aria-expanded="false" aria-controls="pickDetail">
        <span class="pick-no">${index + 1}</span>
        <span class="pick-head">
          <b class="pick-name">${escapeHtml(row.name)}</b>
          <span class="pick-verdict"><span class="sr-only">진입판정 </span>${verdictHtml(row.verdict)}</span>
        </span>
        <span class="pick-why" data-slot="why">${reasonHtml(row)}</span>
        <span class="pick-ai" data-slot="ai"></span>
        <span class="pick-price">${price(row.price)}</span>
        <span class="pick-change ${change.tone}"><span class="sr-only">오늘 </span>${change.text}</span>
        <span class="pick-3d"><small>3일</small> ${moveHtml(row.changeRate3d)}</span>
      </button>
    </li>`;
}

// 핵심 always sorts before 강한, so one divider is enough.
export function renderShortlist(rows) {
  const firstStrong = rows.findIndex((row) => !row.coreCandidate);
  return rows.map((row, index) =>
    (index === firstStrong ? '<li class="picks-group">여기부터 강한 후보: 주도 등급 A, 상대강도 80 이상</li>' : "")
    + renderShortlistRow(row, index)).join("");
}

export function messageRow(text) {
  return `<li class="empty">${escapeHtml(text)}</li>`;
}

/* ---------- detail view ---------- */

export function whyHtml(row, item, meta) {
  const axes = (row.axisLabels ?? []).map(plainWords).join(", ");
  return [
    row.coreCandidate
      ? "핵심 후보: 시총 100위 안, 주도 순위 10위 안, 전략 5개 이상 통과"
      : "강한 후보: 주도 등급 A, 상대강도 80 이상",
    rankDetail(row, item),
    `전략 ${row.strategyCount}개, 계열 ${row.axisCount}개 통과${axes ? `: ${axes}` : ""}`,
    freshnessView(item, meta).detail
  ].filter(Boolean).map((line) => `<li>${escapeHtml(line)}</li>`).join("");
}

function meterPair(label, value, hint = "") {
  const known = finite(value);
  const width = known ? Math.min(100, Math.max(0, Number(value))) : 0;
  return `<div><dt>${label}${hint ? ` <small>${hint}</small>` : ""}</dt><dd>`
    + (known ? `<span class="meter" style="--v:${width}"><i></i></span><b>${fmtInt.format(value)}</b>` : "<b>-</b>")
    + "</dd></div>";
}

function timingHint(timing) {
  if (!timing) return "";
  return `<span class="${timing.tone ? "warn-text" : ""}">${escapeHtml(timing.label)}</span>`;
}

function pair(label, value) {
  return `<div><dt>${label}</dt><dd>${value}</dd></div>`;
}

function reboundText(tier, rank) {
  const whole = (value, unit) => (finite(value) && Math.trunc(Number(value)) ? `${Math.trunc(Number(value))}${unit}` : "");
  return [whole(tier, "단계"), whole(rank, "위")].filter(Boolean).join(", ") || "-";
}

function streakText(days) {
  if (!finite(days)) return "-";
  return Number(days) > 0 ? `${fmtInt.format(days)}일 연속 순매수` : "연속 순매수 없음";
}

function stockEasyText(row) {
  return [row.seMomentum && "모멘텀", row.sePeak && "피크", row.seValue && "밸류"].filter(Boolean).join(", ") || "편입 안 됨";
}

function notesHtml(row) {
  const [verdict = "", ...rest] = String(row.judgement ?? "").split(" · ").map(plainNote).filter(Boolean);
  const notes = [...new Set([...rest, ...(row.reasons ?? []).map(plainNote).filter(Boolean)])]
    // The verdict says the same with the 5-day line added.
    .filter((note, _, all) => note !== ABOVE_VWAP || !all.includes(ABOVE_VWAP_AND_MA5));
  if (!row.verdict && !verdict && !notes.length) return "";
  return `<section><h3>진입판정 ${verdictHtml(row.verdict)}</h3>
    ${verdict ? `<p>${escapeHtml(verdict)}</p>` : ""}
    ${notes.length ? `<p class="muted">${escapeHtml(notes.join(", "))}</p>` : ""}</section>`;
}

export function renderDetail(row, { item, meta, aiHtml = "" } = {}) {
  const passed = (value) => (value ? "통과" : "통과 못 함");
  return `
    <header class="detail-head">
      <h2 tabindex="-1">${escapeHtml(row.name)}</h2>
      <p class="muted">${escapeHtml(marketName(row.market))} ${escapeHtml(row.code)}</p>
      <p class="detail-quote"><b>${price(row.price)}</b> <b>${moveHtml(row.changeRate)}</b></p>
      ${row.quoteFailed ? '<p class="warn-text">이번 가격 갱신에 실패해 앞서 받은 가격입니다.</p>' : ""}
    </header>
    <section><h3>왜 올라왔나</h3><ul class="detail-why" data-slot="detail-why">${whyHtml(row, item, meta)}</ul></section>
    ${notesHtml(row)}
    <section><h3>핵심 수치</h3>
      <dl class="detail-meters">
        ${meterPair("주도력", row.leaderScore, row.leaderGrade ? `${escapeHtml(row.leaderGrade)}등급` : "")}
        ${meterPair("상대강도", row.rs20)}
        ${meterPair("진입 타이밍", row.timingScore, timingHint(row.timing))}
        ${meterPair("하락 멈춤", row.scoutStabilizeScore)}
        ${meterPair("위험", row.scoutRiskScore, "낮을수록 좋음")}
      </dl>
      <dl class="detail-facts">
        ${pair("3일 등락", moveHtml(row.changeRate3d))}
        ${pair("2년 고점 대비", move(row.drawdownFromHighPct).text)}
        ${pair("거래강도", finite(row.liquidityScore) ? fmtInt.format(row.liquidityScore) : "-")}
        ${pair("외국인", streakText(row.foreignStreak))}
        ${pair("기관", streakText(row.instStreak))}
        ${pair("반등 우선", reboundText(row.rankingV2Tier, row.rankingV2Rank))}
        ${pair("반등 상태", escapeHtml(row.rebound ?? "-"))}
        ${pair("반등 매수 단계", escapeHtml(row.reboundStep ?? "-"))}
        ${pair("반등 화면 순위", reboundText(null, row.scoutRank))}
        ${pair("눌림목(CAFE)", passed(row.cafePass))}
        ${pair("장기추세(MTT)", passed(row.minerviniPass))}
        ${pair("스탁이지", stockEasyText(row))}
      </dl>
    </section>
    <section data-slot="detail-ai">${aiHtml}</section>
    <a class="btn" href="${naverStockUrl(row.code)}" target="_blank" rel="noopener noreferrer">네이버 증권에서 보기</a>`;
}

/* ---------- line under the page title ---------- */

export function basisText(payload) {
  const asOf = payload.marketDataAsOf ?? payload.cloud?.marketDataAsOf;
  const mode = String(payload.dataMode ?? payload.cloud?.dataMode ?? "");
  const [, pricedDay, time] = /^(\d+월 \d+일) (.+)$/.exec(momentText(payload.asOf)) ?? [];
  const day = dayText(asOf) || pricedDay || "";
  if (mode.startsWith("INTRADAY") && time) {
    return `${day} ${pricedDay === day ? "장중 잠정" : "마감"} 순위에 ${time} 가격`;
  }
  return mode === "EOD_FULL" ? `${day} 마감 기준` : `${day} 기준`;
}

// The list holds only a part of the market, so its 0 must not read as "nothing today".
function passedHtml(rows, payload) {
  const passed = rows.filter((row) => row.verdict?.tone === "strong").length;
  const total = allRows(payload).filter((row) => row.simCategory?.actionable).length;
  const whole = total ? `<a href="#explorer">시장 전체 ${total}종목</a>` : "";
  if (!rows.length) return whole && `<span>진입판정 통과 ${whole}</span>`;
  return `<span>${rows.length}종목 중 진입판정 통과 <b>${passed}</b>${whole ? `, ${whole}` : ""}</span>`;
}

export function summaryHtml(rows, payload, freshness) {
  const basis = `<span>${escapeHtml(basisText(payload))}</span>${passedHtml(rows, payload)}`;
  if (!rows.length) return basis;
  const tones = rows.map((row) => move(row.changeRate).tone);
  const count = (tone) => tones.filter((item) => item === tone).length;
  const fresh = freshnessCounts(freshness);
  const parts = [
    ...(freshness && !fresh ? [] : [["새로 들어옴", fresh?.added ?? "-"], ["돌아옴", fresh?.returned ?? "-"]]),
    ["오름", count("up"), "up"],
    ["내림", count("down"), "down"]
  ];
  return basis
    + parts.map(([label, value, tone = ""]) => `<span>${label} <b class="${tone}">${value}</b></span>`).join("")
    + (freshness && !fresh ? `<span>${freshness.failed ? "지난 기록을 받지 못해" : "비교할 지난 기록이 없어"} 새로 들어온 종목은 알 수 없음</span>` : "");
}
