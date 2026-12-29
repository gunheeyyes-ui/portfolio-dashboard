// UI-only research triage. It does not alter trading strategies or forward OOS.
// The historical backtest has severe fixed-universe survivorship bias.
export const MIN_RESEARCH_OOS_COHORTS = 20;
const comparable = (a, o) => {
  const h = a.choice?.holdout;
  return Boolean(
    o && o.n >= MIN_RESEARCH_OOS_COHORTS &&
    o.net > 0 && o.excess > 0 &&
    h && h.net >= -15 && h.drawdown >= -40
  );
};
const byIds = (accounts, ids, blocked) => ids
  .filter((id)=>!blocked.has(id))
  .map((id)=>accounts.find((a)=>a.id===id)).filter(Boolean);
const group = (key,title,subtitle,accounts) => ({key,title,subtitle,accounts});
export function buildCandidateGuide(accounts=[], oosById=new Map()) {
  const ranked = accounts.filter(a => comparable(a,oosById.get(a.id)) &&
    !["FLAG_C","FLAG_I"].includes(a.id))
    .sort((a,b) =>
      (oosById.get(b.id)?.excess??0)-(oosById.get(a.id)?.excess??0) ||
      (oosById.get(b.id)?.net??0)-(oosById.get(a.id)?.net??0) ||
      a.id.localeCompare(b.id)
    ).slice(0,3);
  const blocked = new Set(ranked.map(a=>a.id));
  const historical = byIds(accounts,["LEADER_TOP5","LEADER_90_AND_RS90","MTT"],blocked);
  for(const a of historical)blocked.add(a.id);
  const caution = byIds(accounts,["DRAWDOWN_40_50","REBOUND_READY","DRAWDOWN_30_40"],blocked);
  return [
    group("forward","모의 계좌로 먼저 지켜볼 전략","최근 실전 기록이 플러스이고, 과거 2026년 1~7월의 수익과 최대 하락폭도 살펴본 연구 대상입니다.",ranked),
    group("historic","과거에는 강했지만 실전 기록을 더 봐야 하는 전략","과거 계산이 좋아도 실전 기록이 손실이거나 시장보다 못하면 위 단계로 올리지 않습니다.",historical),
    group("caution","위험해서 자동매매를 보류한 전략","최근 실전 기록이 플러스인 때가 있어도, 과거 계좌의 손실이나 최대 하락폭이 커서 실전 후보에서 뺐습니다.",caution)
  ];
}

// Written by hand in October 2026. Each one shows only while the numbers still agree.
const CAUTIONS = {
  LEADER_AB_AND_REBOUND_READY: ["과거 최대 하락폭이 컸고, 가장 크게 번 5건을 빼면 손실이었습니다.", (recent, past) => past.drawdown < -30 && past.clean < 0],
  LEADER_TOP5: ["과거 수익은 높지만 최근 실전 기록이 손실이라 보류했습니다.", (recent, past) => past.net > 0 && recent.net < 0],
  LEADER_90_AND_RS90: ["과거에 강했던 모습이 최근 실전 기록에서는 되풀이되지 않았습니다.", (recent, past) => past.net > 0 && recent.excess < 0],
  MTT: ["과거에는 강했지만 최근 실전 기록은 시장보다 못합니다.", (recent, past) => past.net > 0 && recent.excess < 0],
  DRAWDOWN_40_50: ["최근 실전 기록이 플러스로 나와도, 과거에는 계좌 손실과 최대 하락폭이 컸습니다.", (recent, past) => past.net < 0 && past.drawdown < -30],
  REBOUND_READY: ["과거 최대 하락폭이 매우 컸습니다.", (recent, past) => past.drawdown < -40],
  DRAWDOWN_30_40: ["과거 계좌 손실과 최대 하락폭이 커서 연구용으로만 지켜봅니다.", (recent, past) => past.net < 0 && past.drawdown < -30]
};

export function cautionNote(account, recent) {
  const [text, stillTrue] = CAUTIONS[account.id] ?? [];
  const past = account.choice?.holdout;
  return text && past && stillTrue(recent ?? {}, past) ? text : "";
}
