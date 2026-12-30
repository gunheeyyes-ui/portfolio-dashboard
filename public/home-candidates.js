// Home shortlist (먼저 볼 종목): the list of the rule that did best in the one-year review,
// the ten highest leader ranks among the 100 largest companies of each market, without the
// stocks that shot up in a few sessions. The same list
// as followList() in follow-account.js, read from the live page data instead of the records.
// Pure: no DOM, no fetch. The server's radar digest imports this file too, so browser-only
// code must stay out of it.
import { buildStrategyCandidates } from "./strategy-candidate-engine.js";
import { candidateFields } from "./entry-review-candidates.js";
import { numberOrNull } from "./lib/num.js";

export const HOME_TOP = 10;

function homeRow(item, index) {
  const { feature, row } = item;
  const stockEasy = row.stockEasy ?? {};
  return {
    ...candidateFields(item),
    position: index + 1,
    actualEntry: feature.actionable === true,
    rankingV2Tier: numberOrNull(feature.rankingV2Tier),
    rankingV2Rank: numberOrNull(feature.rankingV2Rank),
    scoutRank: numberOrNull(feature.scoutRank),
    reboundLabel: row.confirmation?.reboundState?.label ?? feature.scoutStatus ?? null,
    seMomentum: stockEasy.seMomentum === true,
    sePeak: stockEasy.sePeak === true,
    seValue: stockEasy.seValue === true
  };
}

const inOrder = (items, market) => items
  // rs20 exists only inside the 100 largest companies of a market.
  .filter(({ feature }) => feature.market === market && feature.leaderRank !== null && feature.rs20 !== null)
  .sort((a, b) => a.feature.leaderRank - b.feature.leaderRank || a.feature.code.localeCompare(b.feature.code));
const calm = ({ feature }) => feature.overheated !== true;

/** Both lists, KOSPI first; `first` names the market to put on top. */
export function buildHomeCandidates(payload, first = "KOSPI") {
  const items = buildStrategyCandidates(payload, { unmatched: true });
  return ["KOSPI", "KOSDAQ"].sort((a, b) => Number(b === first) - Number(a === first))
    .flatMap((market) => inOrder(items, market).filter(calm).slice(0, HOME_TOP).map(homeRow));
}

/** The stocks passed over on the way to a full list because they shot up: [{ market, code, name }]. */
export function overheatedOut(payload) {
  const items = buildStrategyCandidates(payload, { unmatched: true });
  return ["KOSPI", "KOSDAQ"].flatMap((market) => {
    let listed = 0;
    return inOrder(items, market).filter((item) => listed < HOME_TOP && (calm(item) ? (listed += 1, false) : true))
      .map(({ feature }) => ({ market, code: feature.code, name: feature.name }));
  });
}
