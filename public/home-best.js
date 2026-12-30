// One line on the home page: which strategy has done best, and how this list itself did.
import { sharedJson } from "./lib/api.js";
import { escapeHtml, gapText } from "./lib/format.js";
import { strategyName } from "./lib/words.js";

export function bestLine({ period, rules, steady, groups }) {
  if (!period.days) return "아직 견줄 성적 기록이 없습니다.";
  const hold = rules.mainHold;
  const [best] = steady;
  const core = groups.find(({ id }) => id === "core")?.holds[hold];
  const measured = `${hold}거래일 보유, 시장 목록 평균보다`;
  const name = best && `<b>${escapeHtml(strategyName(best.name))}</b> 전략`;
  const first = !best ? "꾸준히 앞선 전략이 아직 없습니다."
    : `${name}이 가장 ${best.passedHolds === rules.holds.length ? "꾸준했습니다" : "나았지만 아직 들쭉날쭉합니다"}(${measured} ${gapText(best.holds[hold].gapPct)}).`;
  const second = core?.days ? ` 그동안 핵심 후보였던 종목들은 ${gapText(core.gapPct)}였습니다${best ? "" : `(${measured})`}.` : "";
  return `지난 ${period.days}거래일 기록에서는 ${first}${second}`;
}

const line = globalThis.document?.querySelector("#bestLine");
if (line) {
  sharedJson("/api/scoreboard").then((board) => { line.querySelector("span").innerHTML = bestLine(board); }).catch((error) => {
    console.warn(error);
    line.querySelector("span").textContent = "전략과 모의 계좌의 성적을 한 화면에서 견줍니다.";
  });
}
