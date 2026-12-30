import test from "node:test";
import assert from "node:assert/strict";
import { buildHomeCandidates } from "./public/home-candidates.js";
import { buildRadarDigest, DIGEST_MAX_CHARS } from "./server/alerts/radar-digest.mjs";
import { collectRadarDigest } from "./server/alerts/collect-digest.mjs";

const SIGNAL = "2026-12-23";
const CLOSE_NOW = new Date("2026-12-23T07:10:00Z");
const MORNING_NOW = new Date("2026-12-24T00:30:00Z");

function code(index) {
  return String(100000 + index);
}

function row(index, market, leaderRank, overrides = {}) {
  return {
    code: code(index), market, name: `종목${index}`, price: 10_000 + index, live: true, changeRate: 1.5,
    quote: { price: 10_000 + index, changeRate: 1.5 },
    indicators: { dayChangePct: 1.5 },
    supply: { liquidityScore: 40, foreignStreak: 3, instStreak: 3 },
    scout: { rs20: 95, riskScore: 15, stabilizeScore: 85, status: "반등 확인", reboundRank: index, drawdownFromHighPct: -12 },
    combined: { score: 80, rank: index, tier: 1, label: "관심 관찰" },
    leader: { rank: leaderRank, score: 90, grade: "A" },
    confirmation: { cafePass: true, minerviniPass: true, leaderReboundPass: false, deepRecoveryPass: false },
    strategy: { flags: { R: true, F: true, F2: false, B: false, H2: false, H3: false } },
    ...overrides
  };
}

function screener({ kospi = 10, kosdaq = 10, cloud = {}, edit = () => {} } = {}) {
  const fill = (market, listed, base) => [
    ...Array.from({ length: listed }, (_, i) => row(base + i, market, i + 1)),
    ...Array.from({ length: 30 }, (_, i) => row(base + 50 + i, market, 20 + i, {
      leader: { rank: 20 + i, score: 40, grade: "C" }, changeRate: 2, indicators: { dayChangePct: 2 }
    }))
  ];
  const payload = {
    asOf: "2026-12-23T07:00:36.061Z", marketDataAsOf: SIGNAL, errors: [],
    rows: { KOSPI: fill("KOSPI", kospi, 1), KOSDAQ: fill("KOSDAQ", kosdaq, 101) },
    cloud: {
      dataMode: "EOD_FULL", generatedAt: "2026-12-23T07:01:23.046Z", marketDataAsOf: SIGNAL,
      refreshStatus: "idle", lastSuccessAt: "2026-12-23T07:01:23.046Z", lastError: null, ...cloud
    }
  };
  edit(payload);
  return payload;
}

function morningScreener(options = {}) {
  const payload = screener({
    ...options,
    cloud: { dataMode: "INTRADAY_PARTIAL", generatedAt: "2026-12-24T00:21:40.000Z", ...options.cloud }
  });
  if (!options.keepQuotes) {
    for (const market of ["KOSPI", "KOSDAQ"]) for (const item of payload.rows[market]) item.changeRate = -0.7;
  }
  options.after?.(payload);
  return payload;
}

function freshnessFor(payload, edit = {}) {
  return {
    signalDate: payload.marketDataAsOf, previousSignalDate: "2026-12-22",
    rows: buildHomeCandidates(payload).map((item) => ({
      code: item.code, market: item.market, status: "MAINTAIN", streakTradingDays: 4, gapTradingDays: 0,
      lastSeenBefore: "2026-12-22", currentLeaderRank: item.leaderRank, previousLeaderRank: item.leaderRank,
      ...edit[item.code]
    }))
  };
}

// The list of the day before; `gone` are stocks that are not on it any more.
function previousFor(payload, gone = []) {
  return {
    signalDate: payload.marketDataAsOf, previousSignalDate: "2026-12-22",
    rows: [
      ...buildHomeCandidates(payload).map((item) => ({ code: item.code, market: item.market, name: item.name, previousLeaderRank: item.leaderRank })),
      ...gone
    ]
  };
}

function statusRow(index, market, flags = {}, extra = {}) {
  return {
    signalDate: SIGNAL, checkedAt: "2026-12-23T07:03:00Z", market, code: code(index),
    flags: { temporaryHalt: false, marketWarning: false, ...flags }, raw: { mrkt_warn_cls_code: "00" }, ...extra
  };
}

function statusesFor(payload, special = []) {
  const known = new Set(special.map((item) => item.code));
  return [...special, ...buildHomeCandidates(payload).filter((item) => !known.has(item.code))
    .map((item) => statusRow(Number(item.code) - 100000, item.market))];
}

function digest(options) {
  const payload = options.screener;
  return buildRadarDigest({
    slot: "close", now: options.slot === "morning" ? MORNING_NOW : CLOSE_NOW,
    freshness: payload && freshnessFor(payload), previousCandidates: payload && previousFor(payload), marketStatuses: payload && statusesFor(payload), ...options
  });
}

function assertValidTelegramHtml(text) {
  for (const line of text.split("\n")) {
    const open = [];
    for (const [, slash, tag] of line.matchAll(/<(\/?)([a-z]+)(?: href="[^"<>]*")?>/g)) {
      if (slash) assert.equal(open.pop(), tag, line);
      else open.push(tag);
    }
    assert.deepEqual(open, [], `unclosed tag: ${line}`);
    const rest = line.replace(/<\/?(?:a|b|i)(?: href="[^"<>]*")?>/g, "").replace(/&(?:amp|lt|gt|quot);/g, "");
    assert.doesNotMatch(rest, /[<>&]/, line);
  }
}

const PLAN = {
  basis: SIGNAL, ready: true, orderDate: "2026-12-24", decisionDate: "2026-12-28", buyDate: "2026-12-29", switchDays: 10,
  markets: { KOSPI: { above: false, gapPct: -15.49, held: false, order: "NONE" }, KOSDAQ: { above: true, gapPct: 0.9, held: false, order: "NONE" } }
};
const plain = (text) => text.replace(/<[^>]+>/g, "");

test("close: the list is the one of the home page, with link, price and change", () => {
  const payload = screener();
  const result = digest({ screener: payload, radarUrl: "https://radar.example/" });
  assert.deepEqual([result.action, result.deliver, result.reason, result.signalDate], ["SEND", true, null, SIGNAL]);
  const home = buildHomeCandidates(payload).map((item) => item.code);
  assert.equal(home.length, 20);
  assert.deepEqual(result.items.map((item) => item.code), home);
  assert.deepEqual([...result.text.matchAll(/^\d+\. .*?stock\/(\d{6})\/price/gm)].map((match) => match[1]), home);
  assert.match(result.text, /12\/23\(수\) 마감/);
  assert.match(result.text, /1\. <a href="https:\/\/stock\.naver\.com\/domestic\/stock\/\d{6}\/price">종목\d+<\/a> 10,\d{3}원 <b>▲1\.5%<\/b>\n/);
  assert.match(result.text, /<a href="https:\/\/radar\.example\/">레이더 열기<\/a>/);
  assertValidTelegramHtml(result.text);
});

test("what to do comes first, then the followed market; the resting one is only named", () => {
  const result = digest({ screener: screener(), plan: PLAN });
  const text = plain(result.text);
  assert.match(text, /마감\n\n🚦 지금은 사지 않고 기다립니다\n이 방법은 종목을 10거래일에 한 번만 정합니다\. 다음은 12월 28일\(월\) 마감 뒤입니다\.\n코스닥 평균선 위 \(0\.9% 차이, 곧 바뀔 수 있음\)\n코스피 평균선 아래 \(15\.5% 차이\)\n• 그때까지: 할 일이 없습니다\n• 12월 28일\(월\) 마감 뒤: .*\n• 12월 29일\(화\) 아침: .*전체 돈의 절반으로/);
  assert.match(text, /코스닥 먼저 볼 종목 10\n아직 사지 않습니다\. .*실제로는 12월 28일\(월\) 마감 순위로 정합니다/);
  assert.match(text, /코스피: 평균선 아래라 사지 않고 쉽니다\. 종목은 레이더에서 볼 수 있습니다/);
  assert.doesNotMatch(text, /종목1 /);
  assert.equal(text.match(/^\d+\. /gm).length, 10);
  assert.equal(result.items[0].market, "KOSDAQ");
  assertValidTelegramHtml(result.text);
});

test("an order names its stocks, and names from outside are escaped", () => {
  const stocks = { sell: ["가<나"], buy: ["다"], keep: ["라", "마"] };
  const result = digest({ screener: screener(), plan: { ...PLAN, markets: { ...PLAN.markets, KOSDAQ: { ...PLAN.markets.KOSDAQ, order: "SWITCH", stocks } } } });
  assert.match(plain(result.text), /코스닥에서 이 방법이 팔 종목: 가&lt;나\n코스닥에서 이 방법이 살 종목: 다\n코스닥에서 이 방법이 계속 가질 종목: 라, 마\n/);
  assertValidTelegramHtml(result.text);
});

test("a stock passed over is named, also when it was not on the list before", () => {
  const hot = screener({ edit: (value) => { value.rows.KOSDAQ.find((item) => item.code === code(103)).scout.ret5 = 80; } });
  assert.match(plain(digest({ screener: hot, plan: PLAN }).text), /급하게 올라 뺀 종목: 종목103/);
  assert.doesNotMatch(plain(digest({ screener: screener(), plan: PLAN }).text), /급하게 올라 뺀 종목/);
});

test("an order is the headline and is not repeated as a step", () => {
  const order = (KOSPI, KOSDAQ) => plain(digest({ screener: screener(), plan: { ...PLAN, markets: { KOSPI: { ...PLAN.markets.KOSPI, order: KOSPI }, KOSDAQ: { ...PLAN.markets.KOSDAQ, order: KOSDAQ } } } }).text);
  const buy = order("NONE", "BUY");
  assert.match(buy, /🚦 12월 24일\(목\) 아침: 코스닥 10종목 사기\n시장마다 전체 돈의 절반까지/);
  assert.equal(buy.match(/코스닥 10종목 사기/g).length, 1);
  assert.match(buy, /12월 23일\(수\) 마감 순위로 정한 살 종목은 맨 위에 있습니다/);
});

test("after a late close the message waits for the plan of the day, but not past the deadline", () => {
  const old = { ...PLAN, basis: "2026-12-22" };
  const early = digest({ screener: screener(), plan: old });
  assert.deepEqual([early.action, early.reason, early.waitUntil], ["WAIT", "PLAN_NOT_READY", "16:50"]);
  const late = digest({ screener: screener(), plan: old, marketTrend: { KOSPI: { date: "20261223", above: true, gapPct: 4 }, KOSDAQ: null }, now: new Date("2026-12-23T07:41:00Z") });
  assert.equal(late.action, "SEND");
  assert.match(plain(late.text), /🚦 오늘 할 일은 아직 계산 전입니다\n코스피 평균선 위/);
  assert.doesNotMatch(late.text, /12월 2[0-9]일/, "an old plan names the wrong days");
  const noIndex = digest({ screener: screener(), plan: old, marketTrend: { KOSPI: { date: "20261222", above: true, gapPct: 4 } }, now: new Date("2026-12-23T07:41:00Z") });
  assert.match(plain(noIndex.text), /오늘 할 일을 정하지 못했습니다\n지수 종가를 아직 받지 못했습니다/);
  assert.doesNotMatch(noIndex.text, /평균선 위/, "the state of the day before is not told as today's");
  assert.equal(digest({ screener: screener(), plan: null }).action, "SEND");
  assert.equal(digest({ screener: screener(), plan: null, planFailed: true }).action, "WAIT");
  assert.equal(digest({ screener: screener(), plan: { ...PLAN, ready: false } }).action, "WAIT", "no index close of today yet");
  const morning = digest({ slot: "morning", screener: morningScreener(), plan: PLAN });
  assert.match(morning.text, /🚦 <b>지금은 사지 않고/);
});

test("the answer is deterministic and never tells the reader to buy or sell", () => {
  const payload = screener();
  assert.deepEqual(digest({ screener: payload }), digest({ screener: payload }));
  assert.doesNotMatch(digest({ screener: payload, plan: PLAN }).text.replace("매수 추천이 아닙니다", ""), /매수|매도|사세요|파세요|추천/);
});

test("quiet day: sections without content are left out", () => {
  const text = digest({ screener: screener() }).text;
  assert.doesNotMatch(text, /바뀐 것|알아 둘 것|🚦|undefined|null|NaN/);
});

test("new and returning names are marked in the list, or named when both markets rest", () => {
  const payload = screener();
  const text = digest({
    screener: payload, plan: PLAN,
    freshness: freshnessFor(payload, {
      [code(101)]: { status: "NEW", streakTradingDays: 1, previousLeaderRank: null },
      [code(102)]: { status: "REENTRY", streakTradingDays: 1, gapTradingDays: 4, lastSeenBefore: "2026-12-15" },
      [code(3)]: { status: "NEW", streakTradingDays: 1, previousLeaderRank: 14 }
    })
  }).text;
  assert.match(text, />종목101<\/a>.* 🆕 새로 들어옴\n/);
  assert.match(text, />종목102<\/a>.* ↩️ 돌아옴\n/);
  assert.doesNotMatch(text, /바뀐 것|종목3</, "nothing is told of a market the method leaves alone");
  const markets = { ...PLAN.markets, KOSDAQ: { ...PLAN.markets.KOSDAQ, above: false } };
  const resting = digest({ screener: payload, plan: { ...PLAN, markets }, freshness: freshnessFor(payload, { [code(3)]: { status: "NEW" } }) }).text;
  assert.match(plain(resting), /코스피: 평균선 아래라 참고만\n종목1 ▲1\.5%, 종목2/);
  assert.match(resting, /바뀐 것<\/b>\n• 새로 들어오거나 돌아옴: 종목3\n\n/);
});

test("yesterday's stocks that are gone are named with the cause, in the evening only", () => {
  const gone = (payload) => previousFor(payload, [
    { code: code(51), market: "KOSPI", name: "종목51", previousLeaderRank: 8 },
    { code: code(151), market: "KOSDAQ", name: "종목151", previousLeaderRank: 3 },
    { code: "300720", market: "KOSPI", name: "한일시멘트", previousLeaderRank: 5 }
  ]);
  const payload = screener({ edit: (value) => { value.rows.KOSDAQ.find((item) => item.code === code(151)).scout.rs20 = null; } });
  const result = digest({ screener: payload, previousCandidates: gone(payload) });
  assert.deepEqual(result.dropped.map((item) => item.name), ["종목151", "한일시멘트", "종목51"]);
  assert.match(result.text, /• 빠짐: 종목151\(시총 100위 밖\), 한일시멘트\(순위권 밖\), 종목51\(주도 20위로 밀림\)/);
  const hot = screener({ edit: (value) => { Object.assign(value.rows.KOSPI.find((item) => item.code === code(51)).scout, { rs20: 99, ret15: 120 }); value.rows.KOSPI.find((item) => item.code === code(51)).leader.rank = 1; } });
  assert.match(digest({ screener: hot, previousCandidates: gone(hot) }).text, /종목51\(급하게 올라 뺌\)/);
  const morning = morningScreener();
  assert.doesNotMatch(digest({ slot: "morning", screener: morning, previousCandidates: gone(morning) }).text, /빠짐/);
  assert.match(digest({ screener: payload, previousCandidates: null }).text, /빠진 종목은 이번에 계산하지 못했습니다/);
});

test("official flags use the latest check and the KIS warning grade", () => {
  const payload = screener();
  const text = digest({
    screener: payload,
    marketStatuses: statusesFor(payload, [
      statusRow(1, "KOSPI", { marketWarning: true }, { raw: { mrkt_warn_cls_code: "01" }, checkedAt: "2026-12-23T07:00:00Z" }),
      statusRow(1, "KOSPI", { marketWarning: true }, { raw: { mrkt_warn_cls_code: "02" }, checkedAt: "2026-12-23T07:30:00Z" }),
      statusRow(2, "KOSPI", { temporaryHalt: true, shortTermOverheat: true }),
      statusRow(60, "KOSPI", { managedIssue: true })
    ])
  }).text;
  assert.match(text, /<b>투자경고<\/b>: 종목1\n/);
  assert.match(text, /투자경고는 짧은 기간에 급하게 올라/);
  assert.match(text, /<b>거래정지<\/b>: 종목2/);
  assert.match(text, /<b>단기과열<\/b>: 종목2/);
  assert.doesNotMatch(text, /투자주의|관리종목/, "older check and non-candidates are ignored");
});

test("missing, older or Map-shaped official checks are handled and disclosed", () => {
  const payload = screener();
  assert.match(digest({ screener: payload, marketStatuses: null }).text, /지정 여부는 아직 확인 전/);
  const older = statusesFor(payload, [statusRow(1, "KOSPI", { managedIssue: true })]).map((item) => ({ ...item, signalDate: "2026-12-22" }));
  const text = digest({ screener: payload, marketStatuses: older }).text;
  assert.match(text, /<b>관리종목<\/b>: 종목1 \(12\/22 확인\)/);
  assert.match(text, /지정 여부 확인 전: /);
  const map = new Map(statusesFor(payload).map((item) => [`${item.signalDate}|${item.market}|${item.code}`, item]));
  assert.doesNotMatch(digest({ screener: payload, marketStatuses: map }).text, /알아 둘 것/);
});

test("comparison date, missing freshness and failed indicators are disclosed", () => {
  const payload = screener({ edit: (value) => { value.errors = [{ code: code(3), type: "scout" }]; } });
  const previousCandidates = previousFor(payload, [{ code: code(3), market: "KOSPI", name: "종목3", previousLeaderRank: 3 }]);
  assert.match(digest({ screener: payload, previousCandidates }).text, /빠짐: 종목3\(지표 수신 실패\)/);
  assert.match(digest({ screener: payload, freshness: null }).text, /새로 들어온 종목은 이번에 계산하지 못했습니다/);
  assert.match(digest({ screener: payload, freshness: { ...freshnessFor(payload), signalDate: "2026-12-21" } }).text, /계산하지 못했습니다/);
  assert.match(digest({ screener: payload, freshness: { ...freshnessFor(payload), previousSignalDate: "2026-12-18" } }).text, /12\/18 기록과 비교/);
});

test("names from the feed are escaped", () => {
  const payload = screener({ edit: (value) => { value.rows.KOSPI[0].name = '<b>A&B"'; } });
  const text = digest({ screener: payload, radarUrl: 'https://radar.example/?a=1&b="x"' }).text;
  assert.match(text, /&lt;b&gt;A&amp;B&quot;/);
  assertValidTelegramHtml(text);
});

test("no ranking: one honest line instead of a list", () => {
  const payload = screener({ edit: (value) => { for (const item of Object.values(value.rows).flat()) item.scout.rs20 = null; } });
  const result = digest({ screener: payload });
  assert.equal(result.deliver, true);
  assert.deepEqual(result.items, []);
  assert.match(result.text, /주도 순위를 계산하지 못해/);
  assert.ok(result.text.split("\n").length <= 5);
});

test("the text stays under the limit even with long names and many flags", () => {
  const long = "가&".repeat(60);
  const payload = screener({ edit: (value) => {
    for (const item of [...value.rows.KOSPI, ...value.rows.KOSDAQ]) { item.name = `${long}${item.code}`; item.changeRate = 9; }
  } });
  const edits = Object.fromEntries(buildHomeCandidates(payload).map((item) => [item.code, { status: "NEW", previousLeaderRank: 40 }]));
  const result = digest({ screener: payload, freshness: freshnessFor(payload, edits) });
  assert.ok(result.text.length <= DIGEST_MAX_CHARS, String(result.text.length));
  assertValidTelegramHtml(result.text);
});

test("close waits until the EOD data of today is confirmed", () => {
  const intraday = digest({ screener: screener({ cloud: { dataMode: "INTRADAY_PARTIAL" } }) });
  assert.deepEqual([intraday.deliver, intraday.action, intraday.reason, intraday.waitUntil], [false, "WAIT", "CLOSE_NOT_CONFIRMED", "16:50"]);
  assert.ok(intraday.text.length < 200);
  assert.match(intraday.text, /마감 자료가 확정되지 않아/);
  assert.match(intraday.text, /남은 순위는 오늘 장중 잠정치입니다/, "today's close does not exist yet");
  assert.match(intraday.previewText, /먼저 볼 종목/);
  const yesterday = digest({ screener: screener(), now: new Date("2026-12-24T07:10:00Z") });
  assert.equal(yesterday.action, "WAIT");
  assert.match(yesterday.text, /12\/23 마감 기준/);
  assert.equal(digest({ screener: null, freshness: null, marketStatuses: null }).action, "WAIT");
});

test("close: a refresh that found no session today warns at once", () => {
  const result = digest({
    screener: screener({ cloud: { dataMode: "INTRADAY_PARTIAL", lastError: "MARKET_CLOSED_OR_NO_EOD_DATA: latest trading date 2026-12-23" } }),
    now: new Date("2026-12-24T07:10:00Z")
  });
  assert.deepEqual([result.deliver, result.action, result.reason], [false, "WARN", "NO_EOD_DATA_TODAY"]);
  assert.match(result.text, /임시 휴장일/);
});

test("morning: says that the ranking is yesterday's and shows today's move", () => {
  const result = digest({ slot: "morning", screener: morningScreener() });
  assert.equal(result.action, "SEND");
  assert.match(result.text, /12\/24\(목\) 아침/);
  assert.match(result.text, /가격은 09:21, 순위는 12\/23 마감 기준/);
  assert.match(result.text, /▼0\.7%/);
  assert.match(result.text, /알아 둘 것<\/b>\n• 거래소 지정은 12\/23 16:03 확인 기준이며, 그 뒤 바뀐 지정은 반영되지 않았습니다\.\n\n/);
  const today = statusesFor(morningScreener()).map((item) => ({ ...item, checkedAt: "2026-12-23T23:05:00Z" }));
  assert.match(digest({ slot: "morning", screener: morningScreener(), marketStatuses: today }).text, /거래소 지정은 오늘 08:05 확인 기준입니다/);
  assert.doesNotMatch(digest({ slot: "morning", screener: morningScreener(), marketStatuses: null }).text, /확인 기준/);
});

test("morning: an old ranking is sent with a warning, an unfinished one is marked provisional", () => {
  const old = morningScreener({ after: (value) => { value.marketDataAsOf = "2026-12-22"; } });
  const oldDigest = digest({ slot: "morning", screener: old });
  assert.equal(oldDigest.deliver, true);
  assert.match(oldDigest.text, /순위가 오래됐습니다.*12\/23.*12\/22/);
  const full = morningScreener({ cloud: { dataMode: "INTRADAY_FULL" }, after: (value) => { value.marketDataAsOf = "2026-12-24"; } });
  const fullText = digest({ slot: "morning", screener: full, freshness: freshnessFor(full, { [code(6)]: { status: "NEW" } }) }).text;
  assert.match(fullText, /순위는 오늘 장중 잠정치\n/);
  assert.match(fullText, /종목6<\/a>.*새로 들어옴/);
  assert.doesNotMatch(fullText, /12\/24 마감 기준/);
});

test("morning: a candidate whose quote failed shows no invented move", () => {
  const payload = morningScreener({ after: (value) => { value.intradayErrors = [{ code: code(1), message: "x" }]; } });
  const result = digest({ slot: "morning", screener: payload });
  assert.equal(result.items.find((item) => item.code === code(1)).changeRate, null);
  assert.match(result.text, /종목1<\/a> 10,001원 <b>\(이전 시세, 이번 갱신 실패\)<\/b>/);
});

test("morning: no refresh since the opening means wait, then warn", () => {
  for (const cloud of [
    { dataMode: "EOD_FULL", generatedAt: "2026-12-23T07:01:23.046Z" },
    { generatedAt: "2026-12-23T06:21:40.000Z" },
    { generatedAt: "2026-12-23T23:58:00.000Z" }
  ]) {
    const result = digest({ slot: "morning", screener: morningScreener({ cloud }) });
    assert.deepEqual([result.deliver, result.action, result.reason, result.waitUntil], [false, "WAIT", "NO_INTRADAY_REFRESH_TODAY", "09:50"]);
    assert.match(result.text, /마지막 갱신은 12\/2/);
  }
});

test("morning: quotes identical to the last session look like an unlisted holiday", () => {
  const result = digest({ slot: "morning", screener: morningScreener({ keepQuotes: true }) });
  assert.deepEqual([result.deliver, result.action, result.reason, result.waitUntil], [false, "WAIT", "NO_TRADES_TODAY", "10:25"]);
  assert.match(result.text, /휴장일로 보입니다/);
});

test("the first session of the year opens at 10:00", () => {
  const at = (generatedAt, now) => digest({
    slot: "morning", now: new Date(now),
    screener: morningScreener({ cloud: { generatedAt }, after: (value) => { value.marketDataAsOf = "2026-12-30"; } })
  });
  const early = at("2027-01-04T00:21:00Z", "2027-01-04T00:30:00Z");
  assert.deepEqual([early.action, early.waitUntil], ["WAIT", "10:25"]);
  const open = at("2027-01-04T01:03:00Z", "2027-01-04T01:04:00Z");
  assert.equal(open.action, "SEND");
  assert.doesNotMatch(open.text, /순위가 오래됐습니다/, "12/30 is the previous session");
});

test("a session that ends at 16:30 is waited for until 17:30, and its ranking is a close like any other", () => {
  const evening = (time, dataMode, signalDate) => digest({
    slot: "close", now: new Date(`2027-11-18T${time}:00+09:00`),
    screener: screener({ cloud: { dataMode }, edit: (value) => { value.marketDataAsOf = signalDate; } })
  });
  const running = evening("16:10", "INTRADAY_PARTIAL", "2027-11-17");
  assert.deepEqual([running.action, running.waitUntil], ["WAIT", "17:30"]);
  const closed = evening("17:02", "EOD_FULL", "2027-11-18");
  assert.equal(closed.action, "SEND");
  assert.doesNotMatch(closed.text, /잠정치/);

  const payload = morningScreener({ cloud: { generatedAt: "2027-11-19T00:21:00Z" }, after: (value) => { value.marketDataAsOf = "2027-11-18"; } });
  const { action, text } = digest({ slot: "morning", screener: payload, now: new Date("2027-11-19T00:30:00Z") });
  assert.equal(action, "SEND");
  assert.match(text, /순위는 11\/18 마감 기준\n/);
  assert.doesNotMatch(text, /마감 전 값|순위가 오래됐습니다/);
});

test("a holiday the broker told of is skipped, and the ranking of the day before it is not an old one", () => {
  const openDays = { "2026-12-24": false };
  for (const slot of ["morning", "close"]) {
    const { action, reason } = digest({ slot, screener: screener(), now: MORNING_NOW, openDays });
    assert.deepEqual([action, reason], ["SKIP", "MARKET_HOLIDAY:임시 휴장"]);
  }
  const monday = (known) => digest({
    slot: "morning", now: new Date("2026-12-28T00:30:00Z"), openDays: known, screener: morningScreener({ cloud: { generatedAt: "2026-12-28T00:21:00Z" } })
  }).text;
  assert.doesNotMatch(monday(openDays), /순위가 오래됐습니다/);
  assert.match(monday({}), /순위가 오래됐습니다/);
});

test("weekends and holidays are skipped, not warned about", () => {
  for (const now of ["2026-12-25T00:30:00Z", "2026-12-26T00:30:00Z", "2026-12-31T07:10:00Z", "2027-02-09T00:30:00Z"]) {
    for (const slot of ["morning", "close"]) {
      const result = digest({ slot, screener: screener(), now: new Date(now) });
      assert.deepEqual([result.deliver, result.action], [false, "SKIP"], now);
    }
  }
});

test("invalid input is refused", () => {
  assert.throws(() => digest({ slot: "noon", screener: screener() }), /INVALID_DIGEST_SLOT/);
  assert.throws(() => digest({ screener: screener(), now: "x" }), /INVALID_DIGEST_NOW/);
});

test("collector: asks for every listed stock and passes the day before on", async () => {
  const payload = screener();
  const home = buildHomeCandidates(payload).map((item) => item.code);
  const result = await collectRadarDigest({
    slot: "close", screener: payload, now: CLOSE_NOW,
    getFreshness: async ({ signalDate, candidates }) => {
      assert.equal(signalDate, SIGNAL);
      assert.deepEqual(candidates.map((item) => item.code), home);
      return freshnessFor(payload);
    },
    getPreviousCandidates: async ({ signalDate }) => {
      assert.equal(signalDate, SIGNAL);
      return previousFor(payload, [{ code: "300720", market: "KOSPI", name: "한일시멘트", previousLeaderRank: 5 }]);
    },
    getToday: async () => ({ plan: PLAN, trend: null }),
    getMarketStatuses: async ({ signalDate }) => statusesFor(payload).filter((item) => item.signalDate === signalDate)
  });
  assert.equal((await collectRadarDigest({ slot: "close", screener: payload, now: CLOSE_NOW, openDays: { [SIGNAL]: false } })).action, "SKIP");
  assert.match(result.text, /사지 않고 기다립니다/);
  assert.deepEqual(result.dropped.map((item) => item.name), ["한일시멘트"]);
  assert.doesNotMatch(result.text, /알아 둘 것/);
});

test("collector: failing sources do not fail the digest", async () => {
  const logs = [];
  const result = await collectRadarDigest({
    slot: "close", screener: screener(), now: new Date("2026-12-23T07:45:00Z"), log: (line) => logs.push(line),
    getFreshness: async () => { throw new Error("worker down"); },
    getPreviousCandidates: async () => { throw new Error("worker down"); },
    getMarketStatuses: async () => { throw new Error("no file"); },
    getToday: async () => { throw new Error("worker down"); }
  });
  assert.equal(result.deliver, true);
  assert.match(result.text, /계산하지 못했습니다/);
  assert.match(result.text, /아직 확인 전/);
  assert.match(result.text, /빠진 종목은 이번에/);
  assert.equal(logs.length, 4);
  assert.equal((await collectRadarDigest({ slot: "close", screener: screener(), now: CLOSE_NOW })).deliver, true);
});
