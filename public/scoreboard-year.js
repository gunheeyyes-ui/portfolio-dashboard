// The one-year answer at the top of scoreboard.html. Numbers come from year-review.json
// (made by research/year-review, not by the server); only the market state is live.
import { dayText, escapeHtml, fmtInt, pct as shortPct, pctTone, plainPct } from "./lib/format.js";
import { METHOD_NAMES, marketName, strategyName } from "./lib/words.js";

// Columns of figures: always one decimal, so the points line up.
const pct = (value) => shortPct(value).replace(/^([+-][\d,]+)%$/, "$1.0%");

export const START_MONEY = 1000;
export const BEST = "leaders-rest";
const REBOUND = "rebound";

export const money = (returnPct) => Math.round(START_MONEY * (1 + returnPct / 100));
export const moneyText = (returnPct) => `${fmtInt.format(money(returnPct))}만원`;
const timesText = (times) => moneyText((times - 1) * 100);
const method = (review, id) => review.methods.find((item) => item.id === id);
const fullDay = (date) => `${date.slice(0, 4)}년 ${dayText(date)}`;
export const timesOfHundred = (winPct) => `100번 중 ${Math.round(winPct)}번`;

const monthNumber = (yearMonth) => Number(yearMonth.slice(4, 6));

/** What to know before trusting the method: [name, figure, note]. */
export function yearFacts(review) {
  const { year, long } = method(review, BEST);
  const always = method(review, "leaders").long;
  return [
    [`지난 1년, ${fmtInt.format(START_MONEY)}만원으로 했다면`, moneyText(year.avg), `시작한 날 ${review.starts}가지의 평균. ${moneyText(year.min)}에서 ${moneyText(year.max)}까지`],
    ["1년 뒤 이익이었던 때", timesOfHundred(long.winPct), `2020년부터 계산. 쉬지 않고 계속 샀다면 ${timesOfHundred(always.winPct)}`],
    ["가장 나빴던 1년", pct(long.worstPct), `2020년부터 계산. 쉬지 않고 계속 샀다면 ${pct(always.worstPct)}`]
  ];
}

export function yearFactsHtml(review) {
  return yearFacts(review).map(([name, figure, note]) => `<div><dt>${escapeHtml(name)}</dt><dd><b>${escapeHtml(figure)}</b><small>${escapeHtml(note)}</small></dd></div>`).join("");
}

export function yearAnswer(review) {
  const { avg, winPct, worstPct } = review.before;
  return `${earnedText(review)} ${fullDay(review.madeOn)}에 규칙을 고쳐 다시 계산한 값입니다. 고치기 전 규칙으로는 평균 ${moneyText(avg)}, 1년 뒤 이익은 ${timesOfHundred(winPct)}, 가장 나빴던 1년은 ${pct(worstPct)}였습니다.`;
}

/** The decade in which resting lost, in money: { from, to, hold, rest } of one market. */
function lostDecade(review, market) {
  const { from, to, hold, rest } = review.index.filter((item) => item.market === market && item.rest.times < 1).sort((a, b) => a.rest.times - b.rest.times)[0];
  return { from, to, hold: timesText(hold.times), rest: timesText(rest.times) };
}

/** Both stand in index.html too, word for word: the bad news is always in sight. */
export function oddsText(review) {
  return `지난 기록으로는 1년씩 따라 했을 때 100번 중 ${100 - Math.round(method(review, BEST).long.winPct)}번은 손해였습니다.`;
}

export function riskText(review) {
  const { long } = method(review, BEST);
  const { from, to, rest } = lostDecade(review, "KOSPI");
  return `2020년 뒤로 가장 나빴던 1년에는 1,000만원이 ${moneyText(long.worstPct)}이 됐습니다. ${from}~${to}년에 코스피 지수를 사고팔며 쉬는 규칙만 지켰다면 10년 동안 1,000만원이 ${rest}으로 줄었습니다.`;
}

export function neverSure(review) {
  const months = review.startMonths.filter(([, starts]) => starts >= 5);
  const won = months.filter(([, starts, win]) => win === starts).sort((a, b) => b[4] - a[4])[0];
  const lost = months.filter(([, starts, , loss]) => loss === starts).sort((a, b) => a[4] - b[4])[0];
  const said = won && lost ? `언제 시작했느냐가 컸습니다. ${won[0].slice(0, 4)}년 ${monthNumber(won[0])}월에 시작해 12월 말까지 했다면 모두 벌었지만, ${monthNumber(lost[0])}월에 시작했다면 모두 잃었습니다. ` : "";
  const { from, to, hold, rest } = lostDecade(review, "KOSPI");
  return `${said}${from}~${to}년에 코스피 지수를 사고팔며 쉬는 규칙만 지켰다면 10년 동안 1,000만원이 ${rest}으로 줄었습니다(들고만 있었다면 ${hold}). 지난 결과를 보고 고른 규칙이라 앞으로는 더 못할 수 있습니다.`;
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

/** When the money was made, and since when the method sits in cash; the line is flat from there. */
function earned(review) {
  const values = review.months[BEST];
  const top = values.indexOf(Math.max(...values));
  let still = values.length - 1;
  while (still > 0 && Math.abs(values[still - 1] - values.at(-1)) < 2) still -= 1;
  const month = (index) => monthNumber(review.months.dates[index]);
  return { top: values[top], last: values.at(-1), topMonth: month(top), stillMonth: values.length - still > 2 ? month(still) : null };
}

export function earnedText(review) {
  const { topMonth, stillMonth } = earned(review);
  return `번 돈은 거의 다 ${topMonth}월까지 났${stillMonth ? `고, ${stillMonth}월 뒤로는 대부분 현금으로 쉬었습니다` : "습니다"}.`;
}

export function peakText(review) {
  const { top, last, topMonth } = earned(review);
  return `${earnedText(review)} ${topMonth}월 말 ${moneyText(top)}까지 늘었다가 ${moneyText(last)}으로 끝났습니다.`;
}

export function chanceText(review) {
  const [rest, always] = [BEST, "leaders"].map((id) => method(review, id).long);
  const usual = Math.abs(always.medianPct - rest.medianPct) < 1 ? `보통의 성적은 쉬나 쉬지 않으나 비슷했지만(${pct(rest.medianPct)}),`
    : always.medianPct > rest.medianPct ? `보통은 쉬지 않고 계속 산 쪽이 더 벌었고(${pct(always.medianPct)}, 쉬면 ${pct(rest.medianPct)}),`
      : `보통의 성적도 쉬는 쪽이 나았고(${pct(rest.medianPct)}, 쉬지 않으면 ${pct(always.medianPct)}),`;
  return `늘 이익이었던 방법은 없었습니다. 2020년부터 아무 날에나 시작해 1년씩 따라 한 결과입니다. ${usual} 쉬는 쪽은 크게 잃는 일이 적었습니다(가장 나빴던 1년 ${pct(rest.worstPct)}, 쉬지 않으면 ${pct(always.worstPct)}). '가운데 성적'은 결과를 모두 줄 세웠을 때 한가운데 값이고, '가장 크게 빠진 폭'은 7년 내내 따라 했을 때 가장 높았던 금액에서 빠진 폭입니다.`;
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

/** The resting rule alone, on index closes from before the rule was made. */
export function indexTestHtml(review) {
  const cells = ({ yearly, worst }, label) => `<td data-label="${label}" class="${pctTone(yearly)}">한 해 ${pct(yearly)}<span class="sub">최대 하락 ${pct(worst)}</span></td>`;
  return review.index.map(({ market, from, to, hold, rest }) => `<tr><td class="l">${marketName(market)}<span class="sub">${from}~<wbr>${to}년</span></td>${cells(hold, "들고만 있었다면")}${cells(rest, "쉬었다면")}</tr>`).join("");
}

export function indexText(review) {
  const helped = review.index.filter(({ market, to, hold, rest }) => market === "KOSPI" && to < 2020 && rest.times > hold.times);
  const [kospi, kosdaq] = ["KOSPI", "KOSDAQ"].map((market) => lostDecade(review, market));
  return `지수만 사고판 것으로 치고 쉬는 규칙만 따로 시험했습니다. 코스피는 ${helped.map(({ from, to }) => `${from}~${to}년`).join(", ")}에 쉬는 쪽이 나았습니다. 하지만 지수가 오르내리기만 한 ${kospi.from}~${kospi.to}년에는 쉬는 쪽이 1,000만원을 코스피에서 ${kospi.rest}, 코스닥에서 ${kosdaq.rest}으로 줄였습니다(들고만 있었다면 ${kospi.hold}, ${kosdaq.hold}). 비싸게 다시 사고 싸게 파는 일이 되풀이됐기 때문입니다. 앞으로 그런 장이 오면 이 방법도 10년 가까이 잃을 수 있습니다. 표의 수익은 사는 날을 하루씩 옮긴 10번의 평균이고, 쉬었을 때 최대 하락은 그 가운데 가장 나쁜 값입니다.`;
}

/** How often the rule buys, for the page to warn of the costs. */
export function boughtText(review) {
  return `20거래일 대신 10거래일마다 갈아타면 한 해에 새로 사는 횟수가 ${review.bought["20"]}번쯤에서 ${review.bought["10"]}번쯤으로 늘고, 그만큼 팔기도 해서 수수료와 세금이 더 듭니다.`;
}

export const YEAR_COLUMNS = ["leaders-rest", "leaders", "rebound", "kospi"];

export function yearsHtml(review) {
  const columns = YEAR_COLUMNS.map((id) => method(review, id).long.years);
  return Object.keys(columns[0]).sort().reverse().map((year) => `<tr><td class="l">${year}년</td>${columns.map((years) => `<td class="${pctTone(years[year])}">${pct(years[year])}</td>`).join("")}</tr>`).join("");
}

export function strategiesHtml(review) {
  return review.strategies.map(({ name, plain, rest, poor }) => `<tr>
    <td class="l">${escapeHtml(strategyName(name))}${poor ? '<span class="sub warn-text">두 기간 모두 못함</span>' : ""}</td>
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
    rest.bought ? "규칙은 2026년 12월 30일에 고쳐 정했으니 진짜 시험은 그 뒤부터입니다. 급하게 오른 종목을 빼는 것도 그 뒤 기록부터입니다."
      : "쉬는 방법은 갈아타는 날마다 두 시장이 모두 평균 아래라 한 번도 사지 않은 것으로 나옵니다. 이 규칙은 2026년 12월 30일에야 정했으니 실제로 지켜 낸 성적은 아닙니다.",
    `다음에 종목을 정하는 날은 ${daysToSwitch}거래일 뒤입니다.`,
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
  return `주도주 화면의 순위에는 거래대금 상위 종목도 섞여 있습니다. 급등 종목을 빼기 전으로 견주면, 섞인 순위는 1년 성적이 ${pct(wide)}, 거래대금 종목을 뺀 순위는 ${pct(capped)}였고, ${cappedBetterYears === years ? `${years}년 모두` : `${years}년 가운데 ${cappedBetterYears}년은`} 빼는 쪽이 나았습니다.`;
}

/** The chosen method was not the highest number: fewer stocks scored more, by more luck. */
export function higherText(review) {
  const own = review.split.best.avg;
  const higher = review.strategies.filter(({ rest }) => rest.avg > own).slice(0, 3);
  const said = [review.split.coreRest.avg > own && `핵심 후보 ${pct(review.split.coreRest.avg)}`, ...higher.map(({ name, rest }) => `${strategyName(name)} ${pct(rest.avg)}`)].filter(Boolean);
  return said.length ? `시장이 내릴 때 쉬면서 더 적은 종목만 샀다면 더 높기도 했습니다(${said.join(", ")}). 종목이 적을수록 한두 종목의 운에 좌우돼 10종목으로 잡았습니다.` : "";
}
