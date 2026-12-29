// Wording shared by the validation pages. No DOM access, so the sentences can be tested.
import { dayText } from "./format.js";
import { finite } from "./num.js";

const decimal = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 });
const integer = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });

// Below this the tracker itself does not call a sample solid (SAMPLE_GRADES).
export const ENOUGH_RECORDS = 50;

export function round2(value) {
  return finite(value) ? Number(Number(value).toFixed(2)) + 0 : null;
}

export function signedPct(value) {
  const rounded = round2(value);
  return rounded === null ? "-" : `${rounded > 0 ? "+" : ""}${decimal.format(rounded)}%`;
}

// Same value with two decimals always shown, so table columns line up.
export function fixedPct(value) {
  const rounded = round2(value);
  if (rounded === null) return "-";
  return rounded === 0 ? "0%" : `${rounded > 0 ? "+" : ""}${rounded.toFixed(2)}%`;
}

// A difference between two percentages, not a return.
export function fixedPoints(value) {
  return finite(value) ? `${fixedPct(value)}p` : "-";
}

export function rate(value) {
  return finite(value) ? `${Number(value).toFixed(1)}%` : "-";
}

export function count(value) {
  return integer.format(Number(value) || 0);
}

// Daily baskets and single stocks are counted in different units.
export function recordUnit(level) {
  return level === "trades" ? "건" : "묶음";
}

export const RANK_LABELS = { "1": "1위", "2~3": "2~3위", "4~5": "4~5위", "6~10": "6~10위", "11~30": "11~30위", "31+": "30위 밖" };

function oppositeSigns(average, median) {
  return average * median < 0;
}

function directionNote(label, block) {
  const average = round2(block.averageReturnPct);
  const median = round2(block.medianReturnPct);
  if (!oppositeSigns(average, median)) return null;
  const why = average > 0
    ? "절반 이상은 손실이었고, 크게 오른 일부가 평균을 끌어올렸습니다."
    : "절반 이상은 이익이었고, 크게 내린 일부가 평균을 끌어내렸습니다.";
  return `${label}의 중앙값은 ${signedPct(median)}로 평균과 방향이 다릅니다. ${why}`;
}

function orderNote(blocks) {
  const averages = blocks.map(([label, block]) => [label, round2(block.averageReturnPct)]);
  const index = averages.findIndex(([, value], i) => i > 0 && value > averages[i - 1][1]);
  if (index < 0) return null;
  const [lower, lowerValue] = averages[index];
  const [upper, upperValue] = averages[index - 1];
  return `순위대로 고르게 낮아지지는 않았습니다. ${upper}는 ${signedPct(upperValue)}, ${lower}는 ${signedPct(lowerValue)}로 뒤쪽이 더 높았습니다.`;
}

export function rankingVerdict(rankBuckets, horizon, date = "") {
  const blocks = Object.entries(RANK_LABELS)
    .map(([key, label]) => [label, rankBuckets?.[key]?.[horizon]])
    .filter(([, block]) => block?.n > 0 && finite(block.averageReturnPct));
  const top = blocks.find(([label]) => label === RANK_LABELS["1"]);
  const rest = blocks.find(([label]) => label === RANK_LABELS["31+"]);
  if (!top || !rest) {
    return { headline: `${date ? `${dayText(date)}에 기록한 순위는` : "이 조건은"} ${horizon}거래일 뒤 결과가 아직 확정되지 않았습니다.`, notes: [] };
  }
  const thin = [top, rest].filter(([, block]) => block.n < ENOUGH_RECORDS);
  return {
    headline: `${horizon}거래일 뒤, 반등 우선 1위 종목은 평균 ${signedPct(top[1].averageReturnPct)}, 30위\u00a0밖은 ${signedPct(rest[1].averageReturnPct)}였습니다.`,
    notes: [
      ...thin.map(([label, block]) => `${label} 기록이 ${count(block.n)}건뿐이라 우연에 크게 흔들리는 숫자입니다.`),
      directionNote(...top),
      directionNote(...rest),
      orderNote(blocks)
    ].filter(Boolean)
  };
}

export function strategyVerdict(rows, level, label) {
  if (!rows.length) return { headline: "조건에 맞는 전략이 없습니다.", notes: [] };
  const block = (row) => row.horizons?.["10"]?.[level];
  const measured = rows.filter((row) => finite(block(row)?.avgReturnPct));
  if (!measured.length) return { headline: `${label} ${rows.length}개는 10거래일 뒤 결과가 아직 확정되지 않았습니다.`, notes: [] };
  const gained = measured.filter((row) => round2(block(row).avgReturnPct) > 0);
  const beat = measured.filter((row) => round2(block(row).avgExcessReturnPct) > 0);
  const skewed = gained.filter((row) => oppositeSigns(round2(block(row).avgReturnPct), round2(block(row).medianReturnPct)));
  const thin = gained.filter((row) => (block(row).n ?? 0) < ENOUGH_RECORDS);
  const waiting = rows.length - measured.length;
  return {
    headline: `10거래일 뒤, ${waiting ? "결과가 나온 " : ""}${label} ${measured.length}개 가운데 평균 수익이 난 것은 ${gained.length}개, 시장 평균보다 나았던 것은 ${beat.length}개였습니다.`,
    notes: [
      skewed.length ? `수익이 난 ${gained.length}개 중 ${skewed.length}개는 중앙값이 마이너스입니다. 절반 이상은 손실이었고, 크게 오른 일부가 평균을 끌어올렸습니다.` : null,
      thin.length ? `수익이 난 ${gained.length}개 중 ${thin.length}개는 기록이 ${ENOUGH_RECORDS}${recordUnit(level)} 미만이라 우연일 수 있습니다.` : null,
      waiting ? `나머지 ${waiting}개는 아직 결과가 없습니다.` : null
    ].filter(Boolean)
  };
}
