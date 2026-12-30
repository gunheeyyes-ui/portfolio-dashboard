import test from "node:test";
import assert from "node:assert/strict";
import { buildHomeEntryCandidates } from "./public/home-candidates.js";
import { buildRadarDigest, DIGEST_MAX_CHARS } from "./server/alerts/radar-digest.mjs";
import { collectRadarDigest } from "./server/alerts/collect-digest.mjs";

const SIGNAL = "2026-12-23";
const CLOSE_NOW = new Date("2026-12-23T07:10:00Z");
const MORNING_NOW = new Date("2026-12-24T00:30:00Z");

function code(index) {
  return String(100000 + index);
}

// A stock that passes the 핵심 rule while its Leader rank is 10 or better.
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

function screener({ kospi = 6, kosdaq = 6, cloud = {}, edit = () => {} } = {}) {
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
    rows: buildHomeEntryCandidates(payload).map((item) => ({
      code: item.code, market: item.market, status: "MAINTAIN", streakTradingDays: 4, gapTradingDays: 0,
      lastSeenBefore: "2026-12-22", currentLeaderRank: item.leaderRank, previousLeaderRank: item.leaderRank,
      ...edit[item.code]
    }))
  };
}

// Candidates of the day before; `gone` are stocks that are no candidates any more.
function previousFor(payload, gone = []) {
  return {
    signalDate: payload.marketDataAsOf, previousSignalDate: "2026-12-22",
    rows: [
      ...buildHomeEntryCandidates(payload).map((item) => ({ code: item.code, market: item.market, name: item.name, previousLeaderRank: item.leaderRank })),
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
  return [...special, ...buildHomeEntryCandidates(payload).filter((item) => !known.has(item.code))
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

test("close: the first five follow the home page order, with link, price, change and reasons", () => {
  const payload = screener();
  const result = digest({ screener: payload, radarUrl: "https://radar.example/" });
  assert.equal(result.action, "SEND");
  assert.equal(result.deliver, true);
  assert.equal(result.reason, null);
  assert.equal(result.signalDate, SIGNAL);
  const home = buildHomeEntryCandidates(payload);
  assert.ok(home.length >= 12);
  assert.deepEqual(result.items.map((item) => item.code), home.slice(0, 16).map((item) => item.code));
  const listed = [...result.text.matchAll(/^\d\. .*?stock\/(\d{6})\/price/gm)].map((match) => match[1]);
  assert.deepEqual(listed, home.slice(0, 5).map((item) => item.code));
  assert.match(result.text, /12\/23\(수\) 마감/);
  assert.match(result.text, /1\. 🔥 <a href="https:\/\/stock\.naver\.com\/domestic\/stock\/\d{6}\/price">종목\d+<\/a> 10,\d{3}원 <b>▲1\.5%<\/b>/);
  assert.match(result.text, /주도 1위 · \d+전략·\d계열 · 4일째 유지/);
  assert.match(result.text, /<a href="https:\/\/radar\.example\/">레이더 열기<\/a>/);
  assertValidTelegramHtml(result.text);
});

test("the answer is deterministic and never tells the reader to buy or sell", () => {
  const payload = screener();
  assert.deepEqual(digest({ screener: payload }), digest({ screener: payload }));
  assert.doesNotMatch(digest({ screener: payload }).text, /매수|매도|사세요|파세요|추천/);
});

test("quiet day: sections without content are left out", () => {
  const text = digest({ screener: screener() }).text;
  assert.doesNotMatch(text, /새로 볼 종목|특기 사항|undefined|null|NaN/);
});

test("new and returning names outside the top five get their own section, once", () => {
  const payload = screener();
  const last = buildHomeEntryCandidates(payload).at(-1);
  const second = buildHomeEntryCandidates(payload).at(-2);
  const first = buildHomeEntryCandidates(payload)[0];
  const text = digest({
    screener: payload,
    freshness: freshnessFor(payload, {
      [last.code]: { status: "NEW", streakTradingDays: 1, previousLeaderRank: null },
      [second.code]: { status: "REENTRY", streakTradingDays: 1, gapTradingDays: 4, lastSeenBefore: "2026-12-15", previousLeaderRank: 9 },
      [first.code]: { status: "NEW", streakTradingDays: 1, previousLeaderRank: 14 }
    })
  }).text;
  const section = text.split("새로 볼 종목")[1];
  assert.match(section, new RegExp(`>${last.name}</a>.*\\n.*🆕 신규`));
  assert.match(section, new RegExp(`>${second.name}</a>.*\\n.*9→\\d위 · ↩️ 12\\/15 이후 복귀`));
  assert.ok(section.indexOf(last.name) < section.indexOf(second.name), "NEW comes before REENTRY");
  assert.doesNotMatch(section, new RegExp(`>${first.name}<`), "already shown on top");
  assert.match(text, /주도 14→1위 · \d+전략·\d계열 · 🆕 신규/);
  assert.match(text, /👀 <b>그 밖에 새로 볼 종목<\/b>/, "the title does not claim to list the one on top");
  assert.equal(text.split(`>${last.name}<`).length, 2);
});

test("yesterday's candidates that are gone are named with the cause, in the evening only", () => {
  const gone = (payload) => previousFor(payload, [
    { code: code(52), market: "KOSPI", name: "종목52", previousLeaderRank: 22 },
    { code: code(51), market: "KOSPI", name: "종목51", previousLeaderRank: 8 },
    { code: code(151), market: "KOSDAQ", name: "종목151", previousLeaderRank: 3 },
    { code: "300720", market: "KOSPI", name: "한일시멘트", previousLeaderRank: 5 }
  ]);
  const edit = (value) => Object.assign(value.rows.KOSDAQ.find((item) => item.code === code(151)), {
    leader: { rank: 9, score: 40, grade: "C" }, confirmation: {}, strategy: { flags: {} }, scout: { rs20 }, combined: {}
  });
  let rs20 = 30;
  const payload = screener({ edit });
  const result = digest({ screener: payload, previousCandidates: gone(payload) });
  assert.deepEqual(result.dropped.map((item) => item.name), ["종목151", "한일시멘트", "종목51", "종목52"]);
  assert.match(result.text, /목록에서 빠짐: 종목151\(조건 부족\), 한일시멘트\(순위권 밖\), 종목51\(주도 20위로 밀림\), 종목52\(조건 부족\)/);
  rs20 = null;
  const smaller = screener({ edit });
  assert.match(digest({ screener: smaller, previousCandidates: gone(smaller) }).text, /종목151\(시총 100위 밖\)/, "still ranked, but only for its turnover");
  const morning = morningScreener();
  assert.doesNotMatch(digest({ slot: "morning", screener: morning, previousCandidates: gone(morning) }).text, /목록에서 빠짐/);
  assert.match(digest({ screener: payload, previousCandidates: null }).text, /빠진 종목은 이번에 계산하지 못했습니다/);
});

test("more candidates than the list holds: no false exit, an honest total, new names still named", () => {
  const payload = screener({ kospi: 10, kosdaq: 10 });
  const all = buildHomeEntryCandidates(payload);
  assert.equal(all.length, 20);
  const result = digest({ screener: payload, freshness: freshnessFor(payload, { [all[17].code]: { status: "NEW", lastSeenBefore: null, previousLeaderRank: null } }) });
  assert.equal(result.items.length, 16);
  assert.deepEqual(result.dropped, []);
  assert.doesNotMatch(result.text, /목록에서 빠짐/);
  assert.match(result.text, /전체 20종목 중 앞 16종목 \(/);
  assert.match(result.text, new RegExp(`새로 볼 종목</b>\\n• 그 외: ${all[17].name}\\n`));
  assert.match(digest({ screener: screener() }).text, /전체 12종목 \(/);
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
  assert.doesNotMatch(digest({ screener: payload, marketStatuses: map }).text, /특기 사항/);
});

test("a large move already printed with a top stock is not repeated under 특기 사항", () => {
  const payload = screener({ edit: (value) => {
    for (const item of [...value.rows.KOSPI, ...value.rows.KOSDAQ]) item.changeRate = 9;
  } });
  const result = digest({ screener: payload });
  const line = result.text.split("\n").find((entry) => entry.includes("7% 이상 움직임"));
  for (const item of result.items.slice(0, 5)) assert.doesNotMatch(line, new RegExp(`${item.name} `));
  assert.match(line, new RegExp(`${result.items[5].name} <b>▲9\\.0%`));
});

test("large moves, rank jumps and high risk are reported once, with their thresholds", () => {
  const payload = screener({
    edit: (value) => {
      value.rows.KOSPI[5].changeRate = -13.38;
      value.rows.KOSDAQ[5].scout.riskScore = 70;
      value.rows.KOSPI[0].changeRate = 11;
    }
  });
  const text = digest({ screener: payload, freshness: freshnessFor(payload, { [code(106)]: { previousLeaderRank: 25 } }) }).text;
  const special = text.split("특기 사항")[1];
  assert.match(special, /7% 이상 움직임: 종목6 <b>▼13\.4%<\/b>, 종목1 <b>▲11\.0%<\/b>\n/);
  assert.match(special, /주도 순위 급등: 종목106 25→6위/);
  assert.match(special, /위험 점수 높음\(65점 이상\): 종목106 70점/);
  assert.equal(text.split("▼13.4%").length, 2, "a fact is written once");
  assert.equal(text.split("▲11.0%").length, 2);
});

test("comparison date, missing freshness and failed indicators are disclosed", () => {
  const payload = screener({ edit: (value) => { value.errors = [{ code: code(3), type: "scout" }]; } });
  const previousCandidates = previousFor(payload, [{ code: code(3), market: "KOSPI", name: "종목3", previousLeaderRank: 3 }]);
  assert.match(digest({ screener: payload, previousCandidates }).text, /빠짐: 종목3\(지표 수신 실패\)/);
  assert.match(digest({ screener: payload, freshness: null }).text, /신규·유지 여부는 이번에 계산하지 못했습니다/);
  assert.match(digest({ screener: payload, freshness: { ...freshnessFor(payload), signalDate: "2026-12-21" } }).text, /계산하지 못했습니다/);
  assert.match(digest({ screener: payload, freshness: { ...freshnessFor(payload), previousSignalDate: "2026-12-18" } }).text, /12\/18 기록과 비교/);
});

test("names from the feed are escaped", () => {
  const payload = screener({ edit: (value) => { value.rows.KOSPI[0].name = '<b>A&B"'; } });
  const text = digest({ screener: payload, radarUrl: 'https://radar.example/?a=1&b="x"' }).text;
  assert.match(text, /&lt;b&gt;A&amp;B&quot;/);
  assertValidTelegramHtml(text);
});

test("no candidate: one honest line instead of a list", () => {
  const payload = screener({ kospi: 0, kosdaq: 0 });
  const result = digest({ screener: payload });
  assert.equal(result.deliver, true);
  assert.deepEqual(result.items, []);
  assert.match(result.text, /조건을 채운 종목이 없습니다/);
  assert.ok(result.text.split("\n").length <= 3);
});

test("the text stays under the limit even with long names and many flags", () => {
  const long = "가&".repeat(60);
  const payload = screener({ kospi: 10, kosdaq: 10, edit: (value) => {
    for (const item of [...value.rows.KOSPI, ...value.rows.KOSDAQ]) { item.name = `${long}${item.code}`; item.changeRate = 9; }
  } });
  const edits = Object.fromEntries(buildHomeEntryCandidates(payload).map((item) => [item.code, { status: "NEW", previousLeaderRank: 40 }]));
  const result = digest({ screener: payload, freshness: freshnessFor(payload, edits) });
  assert.equal(result.items.length, 16, "same cut as the home page");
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
  assert.match(result.text, /가격은 09:21, 종목과 순위는 12\/23 마감 기준/);
  assert.match(result.text, /▼0\.7%/);
  assert.match(result.text, /특기 사항<\/b>\n• 거래소 지정은 12\/23 16:03 확인 기준이며, 그 뒤 바뀐 지정은 반영되지 않았습니다\.\n\n/);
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
  assert.match(fullText, /종목과 순위는 오늘 장중 잠정치\n/);
  assert.match(fullText, /오늘 새로 들어온 종목/);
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

test("the morning after a session that ended late does not call its ranking the close", () => {
  const payload = morningScreener({ cloud: { generatedAt: "2027-11-19T00:21:00Z" }, after: (value) => { value.marketDataAsOf = "2027-11-18"; } });
  const { action, text } = digest({ slot: "morning", screener: payload, now: new Date("2027-11-19T00:30:00Z") });
  assert.equal(action, "SEND");
  assert.match(text, /종목과 순위는 11\/18 기준\n/);
  assert.match(text, /11\/18은 16:30에 끝난 날이라 순위가 마감 전 값일 수 있습니다/);
  assert.doesNotMatch(text, /마감 기준|순위가 오래됐습니다/);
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

test("collector: asks for every candidate, not only the listed ones, and passes the day before on", async () => {
  const payload = screener({ kospi: 10, kosdaq: 10 });
  const home = buildHomeEntryCandidates(payload).map((item) => item.code);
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
    getMarketStatuses: async ({ signalDate }) => statusesFor(payload).filter((item) => item.signalDate === signalDate)
  });
  assert.deepEqual(result.dropped.map((item) => item.name), ["한일시멘트"]);
  assert.doesNotMatch(result.text, /특기 사항/);
});

test("collector: failing sources do not fail the digest", async () => {
  const logs = [];
  const result = await collectRadarDigest({
    slot: "close", screener: screener(), now: CLOSE_NOW, log: (line) => logs.push(line),
    getFreshness: async () => { throw new Error("worker down"); },
    getPreviousCandidates: async () => { throw new Error("worker down"); },
    getMarketStatuses: async () => { throw new Error("no file"); }
  });
  assert.equal(result.deliver, true);
  assert.match(result.text, /계산하지 못했습니다/);
  assert.match(result.text, /아직 확인 전/);
  assert.match(result.text, /빠진 종목은 이번에/);
  assert.equal(logs.length, 3);
  assert.equal((await collectRadarDigest({ slot: "close", screener: screener(), now: CLOSE_NOW })).deliver, true);
});

test("the digest says whether each market is being followed or rested, and skips it when unknown", () => {
  const payload = screener();
  const state = (gapPct, changed = false) => ({ date: "20261223", gapPct, above: gapPct > 0, changed });
  const build = (marketTrend) => buildRadarDigest({ slot: "close", screener: payload, freshness: freshnessFor(payload), marketTrend, now: CLOSE_NOW }).text;
  const text = build({ KOSPI: state(-15.49), KOSDAQ: state(0.9, true) });
  assert.match(text, /코스피 <b>쉬는 구간<\/b>\(120일 평균 -15\.5%\), 코스닥 <b>따라가는 구간<\/b>\(120일 평균 \+0\.9%, 이번에 바뀜\) · 12\/23 마감/);
  assert.doesNotMatch(build(null), /🚦/);
  assert.doesNotMatch(build({ KOSPI: null, KOSDAQ: null }), /🚦/);
});
