// One line on the home page: what following for a year would have come to, and whether
// that rule is following or resting today.
import { sharedJson } from "./lib/api.js";
import { pct, withParticle } from "./lib/format.js";
import { METHOD_NAMES, marketName } from "./lib/words.js";
import { BEST, followState } from "./scoreboard-year.js";

export function bestLine(review, board) {
  const year = (id) => pct(review.methods.find((item) => item.id === id).year.avg);
  const states = ["KOSPI", "KOSDAQ"].map((market) => [marketName(market), followState(board?.trend, market)?.name]).filter(([, name]) => name);
  const resting = states.every(([market]) => market) && ["KOSPI", "KOSDAQ"].every((market) => board?.trend?.[market]?.above === false);
  const now = !states.length ? ""
    : states.length === 2 && states[0][1] === states[1][1] ? `지금은 두 시장 모두 <b>${states[0][1]}</b>입니다${resting ? "(성적이 앞섰던 방법대로면 새로 사지 않고 현금으로 기다림)" : ""}. `
      : `지금 ${states.map(([market, name]) => `${withParticle(market, "은", "는")} <b>${name}</b>`).join(", ")}입니다. `;
  return `${now}지난 1년 계산에서 <b>${METHOD_NAMES[BEST][0]}</b>는 평균 ${year(BEST)}, 반등 우선은 ${year("rebound")}였습니다. 결과를 보고 고른 규칙이라 앞으로는 다를 수 있습니다.`;
}

const line = globalThis.document?.querySelector("#bestLine");
if (line) {
  Promise.all([sharedJson("/year-review.json"), sharedJson("/api/scoreboard")]).then(([review, board]) => { line.querySelector("span").innerHTML = bestLine(review, board); }).catch((error) => {
    console.warn(error);
    line.querySelector("span").textContent = "1년을 따라 했을 때의 성적을 한 화면에서 견줍니다.";
  });
}
