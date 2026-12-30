// The one-year answer at the top of scoreboard.html. Numbers come from year-review.json
// (made by research/year-review, not by the server); only the market state is live.
import { dayText, escapeHtml, fmtInt, pct as shortPct, pctTone, plainPct, price, stockLink } from "./lib/format.js";
import { FOLLOW_STATE, METHOD_NAMES, marketName, strategyName } from "./lib/words.js";

// Columns of figures: always one decimal, so the points line up.
const pct = (value) => shortPct(value).replace(/^([+-][\d,]+)%$/, "$1.0%");

export const START_MONEY = 1000;
export const BEST = "leaders-rest";
const REBOUND = "rebound";
const NEAR_LINE_PCT = 3;

export const money = (returnPct) => Math.round(START_MONEY * (1 + returnPct / 100));
export const moneyText = (returnPct) => `${fmtInt.format(money(returnPct))}만원`;
const method = (review, id) => review.methods.find((item) => item.id === id);
const fullDay = (date) => `${date.slice(0, 4)}년 ${dayText(date)}`;
export const timesOfHundred = (winPct) => `100번 중 ${Math.round(winPct)}번`;

export function followState(trend, market) {
  const state = trend?.[market];
  if (!state) return null;
  return { ...state, name: state.above ? FOLLOW_STATE.follow : FOLLOW_STATE.rest, near: Math.abs(state.gapPct) < NEAR_LINE_PCT };
}

const monthNumber = (yearMonth) => Number(yearMonth.slice(4, 6));

export function yearLead(review) {
  return `${fmtInt.format(START_MONEY)}만원으로 ${fullDay(review.firstBuy)}부터 하루씩 늦춰 ${review.starts}번 시작해 보고, 모두 ${fullDay(review.lastDay)}에 끝냈다고 친 계산입니다. 종목을 갈아탈 때마다 비용을 냈고, 마지막 날 들고 있던 종목은 그날 값으로 쳤습니다.`;
}

const COUNTS = ["", "첫째", "둘째", "셋째", "넷째", "다섯째", "여섯째"];

/** The heading: the months in which every start won, and lost, most clearly. */
export function headline(review) {
  const months = review.startMonths.filter(([, starts]) => starts >= 5);
  const won = months.filter(([, starts, win]) => win === starts).sort((a, b) => b[4] - a[4])[0];
  const lost = months.filter(([, starts, , loss]) => loss === starts).sort((a, b) => a[4] - b[4])[0];
  const said = won && lost ? ` ${monthNumber(won[0])}월에 시작했다면 벌었고, ${monthNumber(lost[0])}월에 시작했다면 잃었습니다.` : "";
  return `주도주를 사고 내릴 때 쉬어도, 언제 시작했느냐에 달렸습니다.${said}`;
}

export function yearAnswer(review) {
  const best = method(review, BEST).year;
  const rebound = method(review, REBOUND).year;
  const place = [...review.methods].sort((a, b) => b.year.avg - a.year.avg).findIndex(({ id }) => id === REBOUND) + 1;
  const flat = Math.abs(rebound.avg) < 5 ? "거의 제자리" : rebound.avg > 0 ? "번 쪽" : "잃은 쪽";
  return `반등 우선은 1등이 아니었습니다. 1년으로 보면 아래 방법 ${review.methods.length}개 가운데 ${COUNTS[place]}로, ${fmtInt.format(START_MONEY)}만원이 평균 ${moneyText(rebound.avg)}이라 ${flat}였습니다. 가장 나았던 것은 꾸준히 오르는 큰 회사를 10종목씩 사고 시장이 내릴 때 쉬는 방법으로, 평균 ${moneyText(best.avg)}(${moneyText(best.min)}에서 ${moneyText(best.max)} 사이)이었습니다.`
    + ` 다만 ${fmtInt.format(START_MONEY)}만원으로는 비싼 종목을 한 주도 못 사는 때가 있어, 1주 단위로만 살 수 있는 실제 계좌라면 평균 ${moneyText(review.wholeShares.avg)}(${moneyText(review.wholeShares.min)}에서 ${moneyText(review.wholeShares.max)} 사이)입니다.`;
}

export function neverSure(review) {
  const { long } = method(review, BEST);
  const averages = Object.values(review.averages);
  return `무조건 버는 방법은 없었습니다. 이 방법도 2020년부터 보면 1년을 채웠을 때 ${timesOfHundred(long.winPct)}만 이익이었고, 가장 나빴던 1년은 ${pct(long.worstPct)}였습니다. 게다가 ${moneyText(method(review, BEST).year.avg)}은 지난 결과를 보고 잘 맞는 기준(${review.averageDays}일 평균)을 고른 값입니다. 기준을 60~200일로 바꾸면 평균 ${moneyText(Math.min(...averages))}에서 ${moneyText(Math.max(...averages))} 사이였습니다.`;
}

/** The same method, by the month of the first purchase, held to the last day. */
export function startMonthsHtml(review) {
  // The few starts at the very end of December would be a row of one.
  return review.startMonths.filter(([, starts]) => starts >= 5).map(([month, starts, win, loss, avg]) => {
    const flat = starts - win - loss;
    const said = [win && `${win}번 이익`, loss && `${loss}번 손해`, flat && `${flat}번 그대로`].filter(Boolean).join(", ");
    return `<tr><td class="l">${monthNumber(month)}월</td><td>${starts === win || starts === loss || starts === flat ? `${starts}번 모두 ${win ? "이익" : loss ? "손해" : "그대로"}` : said}</td><td class="${pctTone(avg)}">${pct(avg)}</td><td>${moneyText(avg)}</td></tr>`;
  }).join("");
}

export function peakText(review) {
  const values = review.months[BEST];
  const top = values.indexOf(Math.max(...values));
  const month = monthNumber(review.months.dates[top]);
  // From here on the line hardly moves: the method sat in cash.
  let still = values.length - 1;
  while (still > 0 && Math.abs(values[still - 1] - values.at(-1)) < 2) still -= 1;
  const resting = values.length - still > 2 ? ` ${monthNumber(review.months.dates[still])}월 뒤로 선이 평평한 것은 시장이 평균 아래라 거의 다 팔고 현금으로 있었기 때문입니다.` : "";
  return `번 돈은 거의 다 ${month}월까지 났습니다. ${month}월 말 ${moneyText(values[top])}까지 늘었다가 ${moneyText(values.at(-1))}으로 끝났습니다.${resting}`;
}

export function chanceText(review) {
  const [rest, always] = [BEST, "leaders"].map((id) => method(review, id).long);
  return `없었습니다. 2020년부터 아무 날에나 시작해 1년씩 따라 한 결과입니다. 보통은 쉬지 않고 계속 산 쪽이 더 벌었고(${pct(always.medianPct)}, 쉬면 ${pct(rest.medianPct)}), 쉬는 쪽은 크게 잃는 일이 적었습니다(가장 나빴던 1년 ${pct(rest.worstPct)}, 쉬지 않으면 ${pct(always.worstPct)}). '가운데 성적'은 결과를 모두 줄 세웠을 때 한가운데 값이고, '가장 크게 빠진 폭'은 7년 내내 따라 했을 때 가장 높았던 금액에서 빠진 폭입니다.`;
}

/** Years in which resting came out ahead of holding on. */
export function betterYears(review) {
  const [rest, always] = [BEST, "leaders"].map((id) => method(review, id).long.years);
  return Object.keys(rest).filter((year) => rest[year] > always[year]).sort();
}

export function yearsText(review) {
  const [rest, always] = [BEST, "leaders"].map((id) => method(review, id).long.years);
  const all = Object.keys(rest);
  const better = betterYears(review);
  const saved = better.reduce((most, year) => (rest[year] - always[year] > rest[most] - always[most] && always[year] < 0 ? year : most), better.find((year) => always[year] < 0) ?? better[0]);
  // The whole lead of resting comes from the last year: say so rather than let it look usual.
  const grown = (years) => all.slice(0, -1).reduce((product, year) => product * (1 + years[year] / 100), 1);
  const lateGain = grown(rest) < grown(always) * 1.1 && rest[all.at(-1)] > always[all.at(-1)]
    ? `${all.at(-2)}년까지 ${all.length - 1}년을 이으면 쉬나 쉬지 않으나 비슷했고, 차이는 거의 ${all.at(-1)}년에 났습니다. ` : "";
  return `2020년부터 죽 따라 한 계좌의 그해 성적입니다. 쉬는 규칙을 넣으면 ${all.length}년 가운데 ${all.length - better.length}년은 오히려 덜 벌었습니다. 대신 ${saved}년에는 ${pct(always[saved])}를 ${pct(rest[saved])}로 줄였습니다. ${lateGain}시작한 날이 달라 맨 위의 1년 금액과는 다릅니다.`;
}

const LINES = [BEST, "kospi", REBOUND];
const LABEL_GAP = 9;

export function monthsHtml(review) {
  const { dates } = review.months;
  const series = LINES.map((id) => ({ id, name: METHOD_NAMES[id][0], values: [0, ...review.months[id]] }));
  const all = series.flatMap(({ values }) => values);
  const [low, high] = [Math.min(...all), Math.max(...all)];
  const x = (index) => (index / dates.length) * 100;
  const y = (value) => 100 - ((value - low) / (high - low || 1)) * 100;
  const best = review.months[BEST];
  const peak = best.indexOf(Math.max(...best));
  // Labels sit at the end of their line; two close ends are pushed apart.
  let last = -Infinity;
  const labels = [...series].sort((a, b) => b.values.at(-1) - a.values.at(-1)).map(({ id, name, values }) => {
    last = Math.max(y(values.at(-1)), last + LABEL_GAP);
    return `<span class="${id}" style="top:${last.toFixed(1)}%">${escapeHtml(name)} <b>${moneyText(values.at(-1))}</b></span>`;
  }).join("");
  const lines = series.map(({ id, values }) => `<polyline class="${id}" points="${values.map((value, index) => `${x(index).toFixed(2)},${y(value).toFixed(2)}`).join(" ")}"/>`).join("");
  const bands = dates.map((date, index) => `<rect x="${x(index + 0.5).toFixed(2)}" y="0" width="${(100 / dates.length).toFixed(2)}" height="100"><title>${Number(date.slice(4, 6))}월 말\n${series.map(({ name, values }) => `${name} ${moneyText(values[index + 1])}`).join("\n")}</title></rect>`).join("");
  const spoken = series.map(({ name, values }) => `${name} ${values.slice(1).map((value, index) => `${Number(dates[index].slice(4, 6))}월 ${moneyText(value)}`).join(", ")}`).join(". ");
  return `<p class="sr-only">${escapeHtml(spoken)}</p>
    <div class="months" aria-hidden="true">
      <div class="months-plot"><span class="mark start" style="left:0;top:${y(0).toFixed(1)}%">${moneyText(0)}</span><span class="mark peak" style="left:${x(peak + 1).toFixed(1)}%;top:${y(best[peak]).toFixed(1)}%">${moneyText(best[peak])}</span><svg viewBox="0 0 100 100" preserveAspectRatio="none"><line class="start" x1="0" x2="100" y1="${y(0).toFixed(2)}" y2="${y(0).toFixed(2)}"/>${lines}${bands}</svg></div>
      <div class="months-names">${labels}</div>
      <div class="months-axis">${dates.map((date) => `<span>${Number(date.slice(4, 6))}월</span>`).join("")}</div>
    </div>`;
}

export function trendHtml(trend) {
  return ["KOSPI", "KOSDAQ"].map((market) => {
    const state = followState(trend, market);
    if (!state) return `<div><dt>${marketName(market)}</dt><dd>지수 기록이 120일보다 적어 아직 알 수 없습니다.</dd></div>`;
    return `<div><dt>${marketName(market)}</dt><dd><b>${state.name}</b><small>${dayText(state.date)} ${fmtInt.format(state.close)}, 120일 평균 ${fmtInt.format(state.average)}보다 ${plainPct(Math.abs(state.gapPct))} ${state.above ? "위" : "아래"}${state.changed ? ". 이번에 바뀌었습니다" : ""}${state.near ? ". 경계에 가까워 곧 바뀔 수 있습니다" : ""}</small></dd></div>`;
  }).join("");
}

export function barsHtml(review) {
  const values = review.methods.flatMap(({ year }) => [year.min, year.max, 0]);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const at = (value) => `${(((value - low) / (high - low || 1)) * 100).toFixed(2)}%`;
  return [...review.methods].sort((a, b) => b.year.avg - a.year.avg).map(({ id, year }) => {
    const [name, note] = METHOD_NAMES[id];
    const [from, to] = [0, year.avg].sort((a, b) => a - b);
    return `<div class="won-row${id === BEST ? " best" : ""}">
      <span><b>${escapeHtml(name)}</b><small>${escapeHtml(note)}</small></span>
      <span class="won-track" aria-hidden="true" style="--zero:${at(0)};--from:${at(from)};--to:${at(to)};--low:${at(year.min)};--high:${at(year.max)}">
        <i class="fill ${pctTone(year.avg)}"></i><i class="reach"></i><i class="zero"></i>
      </span>
      <span class="won"><b class="${pctTone(year.avg)}">${moneyText(year.avg)}</b><small>${fmtInt.format(money(year.min))}~${moneyText(year.max)}</small></span>
    </div>`;
  }).join("");
}

export function chanceHtml(review) {
  return review.methods.map(({ id, long }) => `<tr${id === BEST ? ' class="best"' : ""}>
    <td class="l"><b>${escapeHtml(METHOD_NAMES[id][0])}</b></td>
    <td data-label="1년 뒤 이익">${timesOfHundred(long.winPct)}</td>
    <td data-label="가운데 성적" class="${pctTone(long.medianPct)}">${pct(long.medianPct)}</td>
    <td data-label="가장 나빴던 1년" class="${pctTone(long.worstPct)}">${pct(long.worstPct)}</td>
    <td data-label="가장 크게 빠진 폭" class="${pctTone(long.mddPct)}">${pct(long.mddPct)}</td>
  </tr>`).join("");
}

export const YEAR_COLUMNS = ["leaders-rest", "leaders", "rebound", "kospi"];

export function yearsHtml(review) {
  const columns = YEAR_COLUMNS.map((id) => method(review, id).long.years);
  return Object.keys(columns[0]).sort().reverse().map((year) => `<tr><td class="l">${year}년</td>${columns.map((years) => `<td class="${pctTone(years[year])}">${pct(years[year])}</td>`).join("")}</tr>`).join("");
}

export function strategiesHtml(review) {
  return review.strategies.map(({ name, plain, rest }) => `<tr>
    <td class="l">${escapeHtml(strategyName(name))}</td>
    <td data-label="그냥 따라 했다면" class="${pctTone(plain.avg)}">${pct(plain.avg)}</td>
    <td data-label="내릴 때 쉬었다면" class="${pctTone(rest.avg)}">${pct(rest.avg)}</td>
    <td data-label="쉬었을 때 가장 나쁜 시작일" class="${pctTone(rest.min)}">${pct(rest.min)}</td>
    <td data-label="쉬었을 때 가장 크게 빠진 폭" class="${pctTone(rest.mdd)}">${pct(rest.mdd)}</td>
  </tr>`).join("");
}

export function followText(follow) {
  if (!follow) return "지수 기록이 아직 짧아 계산하지 못했습니다. 기록이 채워지면 나타납니다.";
  const { startDate, valuedDate, recordedDays, sessions, daysToSwitch, rest, always } = follow;
  const missing = sessions > recordedDays ? ` ${sessions}거래일 가운데 기록이 남은 ${recordedDays}일의` : ` ${sessions}거래일 동안 남긴`;
  return [
    `${dayText(startDate)}부터 ${dayText(valuedDate)}까지${missing} 순위와 가격으로 계산했고, 앞으로 날마다 이어집니다.`,
    rest.bought ? "쉬는 규칙은 2026년 12월 30일에 정했으니 진짜 시험은 그 뒤부터입니다."
      : "쉬는 방법은 갈아타는 날마다 두 시장이 모두 평균 아래라 한 번도 사지 않은 것으로 나옵니다. 이 규칙은 2026년 12월 30일에야 정했으니 실제로 지켜 낸 성적은 아닙니다.",
    `다음에 목록을 갈아타는 날은 ${daysToSwitch}거래일 뒤입니다.`,
    always.oldPrices ? `목록에서 빠진 ${always.oldPrices}종목은 며칠 전 가격으로 계산했습니다.` : ""
  ].filter(Boolean).join(" ");
}

function holdingText({ KOSPI, KOSDAQ }) {
  if (KOSPI && KOSDAQ) return "두 시장 모두 주식";
  return KOSPI || KOSDAQ ? `${marketName(KOSPI ? "KOSPI" : "KOSDAQ")}만 주식` : "모두 현금";
}

export function followHtml(follow) {
  if (!follow) return '<tr><td class="empty" colspan="4">아직 보여 줄 성적이 없습니다.</td></tr>';
  const row = (id, result, holding) => `<tr>
    <td class="l"><b>${escapeHtml(METHOD_NAMES[id][0])}</b></td>
    <td data-label="지금까지" class="${pctTone(result?.returnPct)}">${pct(result?.returnPct)}</td>
    <td data-label="가장 크게 빠진 폭" class="${pctTone(result?.maxDrawdownPct)}">${pct(result?.maxDrawdownPct)}</td>
    <td data-label="지금 가진 것">${holding}</td>
  </tr>`;
  return row(BEST, follow.rest, holdingText(follow.rest.holding)) + row("leaders", follow.always, holdingText(follow.always.holding))
    + row("kospi", follow.index.KOSPI, "지수") + row("kosdaq", follow.index.KOSDAQ, "지수");
}

export function wideText(review) {
  const { capped, wide, cappedBetterYears, years } = review.universe;
  return `주도주 화면의 순위에는 거래대금 상위 종목도 섞여 있습니다. 그 순위 그대로 따라 했다면 1년 성적이 ${pct(capped)}가 아니라 ${pct(wide)}였고, ${cappedBetterYears === years ? `${years}년 모두` : `${years}년 가운데 ${cappedBetterYears}년은`} 빼는 쪽이 나았습니다.`;
}

/** The chosen method was not the highest number: fewer stocks scored more, by more luck. */
export function higherText(review) {
  const own = method(review, BEST).year.avg;
  const higher = review.strategies.filter(({ rest }) => rest.avg > own).slice(0, 3);
  const said = [review.coreRest.avg > own && `핵심 후보 ${pct(review.coreRest.avg)}`, ...higher.map(({ name, rest }) => `${strategyName(name)} ${pct(rest.avg)}`)].filter(Boolean);
  return said.length ? `시장이 내릴 때 쉬면서 더 적은 종목만 샀다면 더 높기도 했습니다(${said.join(", ")}). 종목이 적을수록 한두 종목의 운에 좌우돼 10종목으로 잡았습니다.` : "";
}

export function followedText(followed, trend) {
  if (!followed?.signalDate) return "";
  const states = ["KOSPI", "KOSDAQ"].map((market) => [market, followState(trend, market)]).filter(([, state]) => state);
  const resting = states.filter(([, state]) => !state.above).map(([market]) => marketName(market));
  const now = !resting.length ? "" : resting.length === 2 ? " 두 시장 모두 쉬는 구간이라 이 방법대로면 지금은 사지 않습니다." : ` ${resting[0]}는 쉬는 구간이라 이 방법대로면 지금은 사지 않습니다.`;
  return `${dayText(followed.signalDate)} 마감 기준입니다.${now} 주도주 화면에는 거래대금 상위 종목도 섞여 있어 순서가 다릅니다.`;
}

export function followedHtml(followed, trend) {
  if (!followed?.rows.length) return '<p class="empty">마지막 마감에 고른 종목이 없습니다.</p>';
  return ["KOSPI", "KOSDAQ"].map((market) => {
    const state = followState(trend, market);
    const rows = followed.rows.filter((row) => row.market === market);
    return `<div><h3>${marketName(market)}${state ? ` <span class="chip">${state.name}</span>` : ""}</h3><ol>${rows.map((row, position) => `<li><span>${position + 1}</span>${stockLink(row)}<span>${price(row.price)}</span></li>`).join("") || "<li>없음</li>"}</ol></div>`;
  }).join("");
}
