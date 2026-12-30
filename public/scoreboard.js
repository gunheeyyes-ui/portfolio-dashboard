import { fetchJson } from "./lib/api.js";
import { dayText, escapeHtml, fmtInt, gapText, pct, pctTone, plainPct, price, stockLink, withParticle } from "./lib/format.js";
import { accountName, accountRule, marketName, strategyName, strategyRule } from "./lib/words.js";
import { barsHtml, chanceHtml, chanceText, followedHtml, followedText, followHtml, followText, headline, higherText, monthsHtml, neverSure, peakText, startMonthsHtml, strategiesHtml, trendHtml, wideText, yearAnswer, yearLead, yearsHtml, yearsText } from "./scoreboard-year.js";
import { byId, cell, emptyRow, runPage } from "./research-view.js";

const signed = (label, value, options) => cell(label, pct(value), { tone: pctTone(value), ...options });

function holdRow(hold, result, passed) {
  return `<tr>
    <td class="l">${hold}거래일${passed ? "" : '<span class="sub">기준 못 미침</span>'}</td>
    <td class="${pctTone(result.netPct)}">${pct(result.netPct)}</td>
    <td class="${pctTone(result.gapPct)}">${gapText(result.gapPct)}</td>
    <td>${result.days}일 중 ${result.daysAhead ?? 0}일</td>
  </tr>`;
}

// The rounded value decides: "0%p 더" says nothing.
const shown = (value) => Math.round(value * 10) / 10;

const REBOUND_RULE = "2년 고점보다 20% 이상 내렸지만 장기추세가 살아 있거나 하락이 멈춘 종목을 앞에 두고, 위험 점수가 높으면 뒤로 보냅니다.";

function ruleText({ id, name }) {
  if (/^RANKING_V2_TOP/.test(id)) return REBOUND_RULE;
  const rule = strategyRule({ id, name });
  return rule && `고르는 조건: ${rule}.`;
}

function verdict(board) {
  const [best] = board.steady;
  if (!best) return { title: "꾸준히 앞선 전략이 아직 없습니다.", basis: "다섯 가지 기준을 모두 통과한 전략이 없습니다. 지금은 어느 전략도 다른 전략보다 낫다고 말하기 어렵습니다." };
  const result = best.holds[board.rules.mainHold];
  const steady = best.passedHolds === board.rules.holds.length;
  const gap = shown(result.gapPct);
  const against = gap === 0 ? "산 것과 비슷했고" : `산 것보다 ${plainPct(Math.abs(gap))}p ${gap > 0 ? "나았고" : "못했고"}`;
  return {
    title: steady
      ? `가장 꾸준히 앞선 전략은 '${strategyName(best.name)}'입니다.`
      : `지금 가장 나은 전략은 '${strategyName(best.name)}'이지만 아직 들쭉날쭉합니다.`,
    basis: `신호 다음 날 사서 ${board.rules.mainHold}거래일 보유하면 평균 ${pct(result.netPct)}였습니다. 같은 날 목록에 있던 종목을 고르게 ${against}, ${result.days}일 가운데 ${result.daysAhead}일에서 앞섰습니다.`
  };
}

function marketText({ KOSPI = null, KOSDAQ = null } = {}) {
  return KOSPI === null || KOSDAQ === null ? "" : ` 같은 기간 코스피는 ${pct(KOSPI)}, 코스닥은 ${pct(KOSDAQ)}였습니다.`;
}

function againstMarket(returnPct, { KOSPI = null, KOSDAQ = null } = {}) {
  if (KOSPI === null || KOSDAQ === null) return "";
  if (returnPct > Math.max(KOSPI, KOSDAQ)) return returnPct > 0 ? " 시장보다 나았습니다." : " 번 것은 아니고 시장보다 덜 잃었습니다.";
  return returnPct < Math.min(KOSPI, KOSDAQ) ? " 시장보다 못했습니다." : "";
}

function accountText(board) {
  const account = board.bestAccounts;
  const hold = board.rules.mainHold;
  const result = account?.holds?.[hold];
  if (!result?.trades) return "";
  const others = board.rules.holds.filter((days) => days !== hold && account.holds[days]?.trades)
    .map((days) => `${days}거래일 보유 계좌는 ${pct(account.holds[days].returnPct)}`);
  return `실제로 사고파는 것처럼 ${dayText(account.startDate)}부터 1억원으로 최대 10종목을 굴린 모의 계좌는 ${hold}거래일 보유에서 ${pct(result.returnPct)}입니다.`
    + marketText(account.marketPct) + againstMarket(result.returnPct, account.marketPct)
    + (others.length ? ` ${others.join(", ")}입니다.` : "");
}

function periodText({ days, marketPct }) {
  const { KOSPI = null, KOSDAQ = null } = marketPct ?? {};
  const base = `${days}거래일 기록입니다.`;
  if (KOSPI === null || KOSDAQ === null) return base;
  if (KOSPI < 0 && KOSDAQ < 0) return `${base} 그동안 시장이 내렸으니 오르는 시장에서도 통할지는 아직 모릅니다.`;
  if (KOSPI > 0 && KOSDAQ > 0) return `${base} 그동안 시장이 올랐으니 내리는 시장에서도 통할지는 아직 모릅니다.`;
  return `${base} 시장이 한 방향으로 크게 움직일 때도 통할지는 아직 모릅니다.`;
}

function picksText({ signalDate, ranked, count, rows }) {
  const more = count > rows.length ? ` 모두 ${count}개이고 시장마다 10개만 보여 줍니다.${ranked ? "" : " 순위가 없는 전략이라 순서에는 뜻이 없습니다."}` : "";
  return `${dayText(signalDate)} 마감 기준${ranked ? " 순위" : ""}이며 매수 추천이 아닙니다.${more}`;
}

function picksHtml(picks) {
  if (!picks?.rows.length) return '<p class="empty">마지막 마감에 고른 종목이 없습니다.</p>';
  return ["KOSPI", "KOSDAQ"].map((market) => {
    const rows = picks.rows.filter((row) => row.market === market);
    return `<div><h3>${marketName(market)}</h3><ol>${rows.map((row, position) => `<li><span>${picks.ranked ? position + 1 : ""}</span>${stockLink(row)}<span>${price(row.price)}</span></li>`).join("") || "<li>없음</li>"}</ol></div>`;
  }).join("");
}

const GROUP_ROWS = {
  core: ["핵심 후보", "첫 화면 맨 앞"],
  strong: ["강한 후보 전체", "핵심 후보와 겹친 종목도 넣음"],
  actual: ["진입판정", "진입판정을 통과한 종목"]
};

function gapRows(board) {
  const hold = board.rules.mainHold;
  const ahead = ({ days, daysAhead }) => `${days}일 중 ${daysAhead}일 앞섬`;
  const alone = ({ bestStock }) => `${bestStock.name} 하나만 빼도 ${gapText(bestStock.withoutPct)}`;
  const rows = board.steady.map((entry) => ({ name: strategyName(entry.name), note: ahead(entry.holds[hold]), result: entry.holds[hold] }));
  if (board.lucky) rows.push({ name: strategyName(board.lucky.name), note: alone(board.lucky.holds[hold]), result: board.lucky.holds[hold] });
  for (const { id, holds } of board.groups) {
    const [name, note] = GROUP_ROWS[id];
    const few = holds[hold].days < board.rules.minDays ? " (기록이 적음)" : "";
    rows.push({ name, note: `${note}, ${ahead(holds[hold])}${few}`, result: holds[hold] });
  }
  return rows.filter(({ result }) => result.days);
}

function gapsHtml(rows) {
  const values = rows.flatMap(({ result }) => [result.gapPct, result.withoutBestPct ?? result.gapPct, 0]);
  const low = Math.floor(Math.min(...values));
  const high = Math.ceil(Math.max(...values));
  const share = (value) => ((value - low) / (high - low || 1)) * 100;
  const at = (value) => `${share(value).toFixed(2)}%`;
  // The zero line is the average of the list; its name must not run into the end labels.
  const end = (value) => (value === 0 ? "목록 평균" : gapText(value));
  const middle = share(0) >= 25 && share(0) <= 75 ? `<span class="mid" style="--zero:${at(0)}">목록 평균</span>` : "";
  const head = `<div class="gap-row head"><span></span><span class="axis" aria-hidden="true"><span>${end(low)}</span>${middle}<span>${end(high)}</span></span><span class="value">실제 성적</span><span class="value">3종목 빼면</span></div>`;
  return head + rows.map(({ name, note, result }) => {
    const rest = result.withoutBestPct;
    const ends = [result.gapPct, rest ?? result.gapPct].sort((a, b) => a - b);
    return `<div class="gap-row">
      <span><b>${escapeHtml(name)}</b><small>${escapeHtml(note)}</small></span>
      <span class="track" aria-hidden="true" style="--zero:${at(0)};--from:${at(ends[0])};--to:${at(ends[1])}">
        <i class="zero"></i><i class="span"></i>
        ${rest === null ? "" : `<i class="dot hollow ${pctTone(rest)}" style="--at:${at(rest)}"></i>`}
        <i class="dot ${pctTone(result.gapPct)}" style="--at:${at(result.gapPct)}"></i>
      </span>
      <span class="value ${pctTone(result.gapPct)}" data-label="실제 성적">${gapText(result.gapPct)}</span>
      <span class="value ${pctTone(rest)}" data-label="3종목 빼면">${gapText(rest)}</span>
    </div>`;
  }).join("");
}

function luckText(board) {
  const hold = board.rules.mainHold;
  const core = board.groups.find(({ id }) => id === "core")?.holds[hold];
  const lucky = board.lucky?.holds[hold];
  return [
    `${hold}거래일 보유했을 때 목록 평균보다 얼마나 나았는지입니다.`,
    lucky && `${withParticle(`'${strategyName(board.lucky.name)}'`, "은", "는")} 평균만 보면 ${gapText(lucky.gapPct)}로 높지만 ${lucky.bestStock.name} 하나가 만든 성적입니다.`,
    core?.days && `첫 화면 맨 앞에 뜬 핵심 후보들은 평균보다 ${shown(core.gapPct) > 0 ? "나았습니다" : "낫지 않았습니다"}(${gapText(core.gapPct)}).`
  ].filter(Boolean).join(" ");
}

function accountsText({ startDate, marketPct, rows }, minTrades) {
  const enough = rows.filter((row) => row.enough);
  const winners = enough.filter((row) => row.returnPct > 0).length;
  const few = rows.length - enough.length;
  const result = !enough.length ? "아직 거래가 적어 순위를 말하기 어렵습니다"
    : winners ? `거래가 충분한 ${enough.length}개 가운데 ${winners}개가 이익입니다`
      : `거래가 충분한 ${enough.length}개 가운데 이익인 계좌가 없습니다. 가장 덜 잃은 곳은 '${accountName(enough[0])}'입니다`;
  return `${dayText(startDate)}부터 1억원씩 굴렸습니다. ${result}.${marketText(marketPct)}${few ? ` 끝난 거래가 ${minTrades}건이 안 되는 ${few}개는 맨 아래에 따로 뒀습니다.` : ""}`;
}

function accountHtml(row, labels) {
  return `<tr${row.enough ? "" : ' class="few"'}>
    <td class="l"><span class="name">${escapeHtml(accountName(row))}</span>${row.enough ? "" : ' <span class="chip">거래가 적어 판단 보류</span>'}<span class="sub">${escapeHtml(accountRule(row))}</span></td>
    ${signed(labels[0], row.returnPct)}
    ${signed(labels[1], row.stopTakePct)}
    ${cell("끝난 거래", `${fmtInt.format(row.trades)}건`)}
    ${cell("이긴 비율", plainPct(row.winRatePct))}
    ${signed("최대 하락폭", row.maxDrawdownPct)}
  </tr>`;
}

function renderYear(review, board) {
  byId("yearTitle").textContent = headline(review);
  byId("yearLead").textContent = yearLead(review);
  byId("yearAnswer").textContent = yearAnswer(review);
  byId("neverSure").textContent = neverSure(review);
  byId("peak").textContent = peakText(review);
  byId("months").innerHTML = monthsHtml(review);
  byId("trend").innerHTML = trendHtml(board.trend);
  byId("bars").innerHTML = barsHtml(review);
  byId("startMonths").innerHTML = startMonthsHtml(review);
  byId("chanceNote").textContent = chanceText(review);
  byId("chances").innerHTML = chanceHtml(review);
  byId("yearsNote").textContent = yearsText(review);
  byId("years").innerHTML = yearsHtml(review);
  byId("followed").innerHTML = followedHtml(board.followed, board.trend);
  byId("followedNote").textContent = followedText(board.followed, board.trend);
  byId("follow").innerHTML = followHtml(board.follow);
  if (board.follow) byId("followTitle").textContent = `${dayText(board.follow.startDate)}부터 따라 했다고 치면`;
  byId("followNote").textContent = followText(board.follow);
  byId("limitHigher").textContent = higherText(review);
  byId("limitWide").textContent = wideText(review);
  byId("strategies").innerHTML = strategiesHtml(review);
  byId("strategiesNote").textContent = `전략 ${review.strategies.length}개를 20거래일마다 갈아타는 같은 방식으로 계산했습니다. 거래대금 상위 종목도 섞인 순위라 맨 위의 주도주 숫자와는 다릅니다. 1년 동안 고른 종목이 없던 ${review.empty}개는 뺐습니다. 이 밖에 외국인과 기관이 얼마나 샀는지를 보는 ${review.skipped}개는 지난 자료를 믿을 만큼 되살리지 못해 뺐습니다.`;
  byId("limitDrop").textContent = `가장 많이 보탠 3종목을 빼면 1년 성적이 ${pct(review.methods[0].year.avg)}에서 ${pct(review.withoutBest["3"])}로 줄어듭니다.`;
  const averages = Object.values(review.averages);
  byId("limitAverage").textContent = `평균을 내는 날수는 다섯 가지 가운데 성적이 가장 높은 값이고, 60일에서 200일까지 바꿔 보면 1년 성적이 ${pct(Math.min(...averages))}에서 ${pct(Math.max(...averages))} 사이입니다.`;
  byId("limitMade").textContent = dayText(review.madeOn);
}

// The last months and the year can name different winners; say why before someone wonders.
function recentText({ steady: [best], rules }) {
  const result = best?.holds[rules.mainHold];
  if (!result) return "1년보다 짧아 참고로만 봅니다.";
  return `여기서는 '${strategyName(best.name)}'이 가장 꾸준히 앞섰지만, 목록 평균보다 ${result.netPct > 0 ? "나았다" : "덜 잃었다"}는 뜻이고 1년보다 짧아 참고로만 봅니다.`;
}

function render([review, board]) {
  renderYear(review, board);
  const { period, rules, accounts } = board;
  const [best] = board.steady;
  const { title, basis } = verdict(board);
  byId("boardPeriod").textContent = !period.days ? "아직 견줄 기록이 없습니다." : `${dayText(period.firstDate)}부터 ${dayText(period.lastDate)}까지 레이더가 그날그날 남긴 ${period.days}일 기록입니다. ${recentText(board)}`;
  byId("bestTitle").textContent = title;
  byId("bestBasis").textContent = [basis, best && ruleText(best)].filter(Boolean).join(" ");
  byId("bestHolds").innerHTML = best
    ? rules.holds.map((hold) => holdRow(hold, best.holds[hold], best.holds[hold].passed)).join("")
    : emptyRow(4, "보여 줄 전략이 없습니다.");
  const account = accountText(board);
  byId("bestAccount").textContent = account;
  byId("bestAccount").hidden = !account;
  byId("picksTitle").textContent = best ? `'${strategyName(best.name)}' 전략이 고른 종목` : "전략이 고른 종목";
  byId("picksNote").textContent = board.picks?.signalDate ? picksText(board.picks) : "";
  byId("bestPicks").innerHTML = best ? picksHtml(board.picks) : '<p class="empty">꾸준히 앞선 전략이 나오면 그 전략이 고른 종목을 보여 줍니다.</p>';
  byId("luckNote").textContent = luckText(board);
  const rows = gapRows(board);
  byId("gaps").innerHTML = rows.length ? gapsHtml(rows) : '<p class="empty">아직 견줄 기록이 없습니다.</p>';
  byId("accountsNote").textContent = accountsText(accounts, rules.minAccountTrades);
  const labels = [`${accounts.holdDays}거래일 보유`, `${accounts.stopLossPct}% 손절, +${accounts.takeProfitPct}% 익절`];
  [byId("holdHead").textContent, byId("stopHead").textContent] = labels;
  byId("accounts").innerHTML = accounts.rows.map((row) => accountHtml(row, labels)).join("") || emptyRow(6, "모의 계좌 기록이 없습니다.");
  byId("limitDays").textContent = periodText(period);
  byId("limitCount").textContent = `전략 ${board.compared}개를 견줬으니`;
  byId("ruleEnough").textContent = `${rules.minDays}일, ${rules.minStocks}종목 이상`;
  byId("ruleOften").textContent = `평균을 앞선 날이 ${rules.minDaysAheadPct}% 이상`;
  byId("limitHalted").hidden = !board.haltedRecords;
  byId("limitHalted").innerHTML = `<b>거래가 멈춘 종목의 기록은 뺐습니다.</b> 거래정지 중 멈춰 있던 가격으로 신호가 난 ${board.haltedRecords}건은 어느 성적에도 넣지 않습니다.`;
}

runPage({ what: "성적을", load: () => Promise.all([fetchJson("/year-review.json"), fetchJson("/api/scoreboard", { cache: "no-store" })]), render });
