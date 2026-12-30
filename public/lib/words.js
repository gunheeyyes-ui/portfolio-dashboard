// The one place that turns names from the server and the calculation modules into the
// words on screen. Ids, labels and texts in the data stay as they are. No DOM access.
import { dayText } from "./format.js";

const SIGNALS = {
  R: "엄격한 눌림",
  F: "순매수 눌림",
  F2: "연속 순매수 눌림",
  B: "연속 순매수",
  C: "거래강도 70 이상(비교용)",
  H2: "급락 뒤 순매수",
  H3: "급락 뒤 연속 순매수",
  I: "급락 뒤 회복 못 함(비교용)"
};

// Buying in these means net buying by foreigners or institutions (see buildFlags).
const SIGNAL_RULES = {
  R: "거래강도 60 이상, 3일 등락 -6~+3%, 이틀 이상 이어진 순매수, 당일 평균가 회복",
  F: "거래강도 50 이상, 3일 등락 -8~+5%, 당일 순매수",
  F2: "거래강도 50 이상, 3일 등락 -8~+5%, 이틀 이상 이어진 순매수",
  B: "거래강도 50 이상, 이틀 이상 이어진 순매수, 3일 상승 12% 이하",
  C: "거래강도만 70 이상인 종목. 다른 조건과 견주려고 기록합니다",
  H2: "하루 4~12% 내린 뒤 저점에서 1.5% 이상 회복, 당일 순매수와 많은 거래",
  H3: "하루 5~12% 내린 뒤 저점에서 2% 이상 회복, 이틀 이상 이어진 순매수",
  I: "하루 5% 넘게 내리고 회복하지 못한 종목. 다른 조건과 견주려고 기록합니다"
};

const EXACT = {
  "엄격 눌림 R": SIGNALS.R,
  "눌림 F": SIGNALS.F,
  "연속수급 눌림 F2": SIGNALS.F2,
  "수급 B": SIGNALS.B,
  "관심/관찰 C (대조군)": SIGNALS.C,
  "낙주 H2": SIGNALS.H2,
  "강수급 낙주 H3": SIGNALS.H3,
  "매수보류 I (대조군)": SIGNALS.I,
  "실험: 낙주": "급락 뒤 반등(실험)",
  "진입후보 전체": "진입판정 통과",
  "CAFE/MTT": "눌림목이나 장기추세",
  "RS": "상대강도",
  "주도": "주도력",
  "타이밍": "진입 타이밍",
  "진입": "매매 신호",
  "종합 최우선": "진입 타이밍 최우선",
  "종합 분할후보": "분할 후보",
  "반등/자리": "반등 자리"
};

const REPLACEMENTS = [
  [/[✅🔥⭐🆕①②③④⑤]\s*/gu, ""],
  [/ \+ (R|F2?|H3)$/, (_, flag) => ` + ${SIGNALS[flag]}`],
  [/\+ 반등 1차$/, "+ 반등 1차 후보"],
  [/\+ 하락정지$/, "+ 하락 멈춤 확인"],
  [/Leader반등|좋은종목 반등/g, "주도주 반등"],
  [/A·B/g, "A나 B"],
  [/Ranking (?:V2 )?T(\d)/g, "반등 우선 $1단계"],
  [/Ranking V2|반등우선/g, "반등 우선"],
  [/Main70\+Scout30/g, "기본 70, 반등 30"],
  [/반등후보(?:\(Scout\))? TOP ?(\d+)/g, "반등 화면 상위 $1"],
  [/Scout 1차매수/g, "반등 1차 매수 검토"],
  [/Scout 하락정지/g, "반등 하락 멈춤 확인"],
  [/Scout/g, "반등"],
  [/Leader TOP(\d+)/g, "주도 순위 상위 $1"],
  [/Leader (\d+)점/g, "주도력 $1 이상"],
  [/Leader ?\+ ?RS(?!\d)/g, "주도력 + 상대강도"],
  [/Leader/g, "주도력"],
  [/RS20 TOP/g, "상대강도 상위 "],
  [/RS20/g, "상대강도"],
  [/RS(\d+)/g, "상대강도 $1 이상"],
  [/\bRS\b/g, "상대강도"],
  [/Risk ?≤ ?(\d+)/g, "위험 $1 이하"],
  [/Stab ?≥ ?(\d+)/g, "하락 멈춤 $1 이상"],
  [/하락 ?정지/g, "하락 멈춤"],
  [/종합 ?타이밍/g, "진입 타이밍"],
  [/진입후보|실제 ?진입(?:판정)?|ACTIONABLE/g, "진입판정"],
  [/(?<!\()CAFE/g, "눌림목(CAFE)"],
  [/(?<!\()MTT/g, "장기추세(MTT)"],
  [/낙폭 (\d+(?:~\d+)?%)( 이상)?/g, "고점 대비 $1$2 하락"],
  [/깊은낙폭/g, "깊은 하락 뒤"],
  [/TOP ?(\d+)/g, "상위 $1"],
  [/(\d)전략\+|전략 (\d)개\+/g, (_, a, b) => `전략 ${a ?? b}개 이상`],
  [/(?:독립 )?(\d)계열\+/g, "계열 $1개 이상"],
  [/연속 외(\d+)·기(\d+)/g, "연속 순매수 외국인 $1일, 기관 $2일"],
  [/외\/기관 ?/g, "외국인이나 기관의 "],
  [/연속 ?수급은/g, "연속 순매수는"],
  [/연속 ?수급/g, "연속 순매수"],
  [/VWAP\/5일선/g, "당일 평균가와 5일선"],
  [/VWAP/g, "당일 평균가"],
  [/정찰병 1주/g, "1주만 시험 매수"],
  [/정찰병/g, "반등"],
  [/매수보류/g, "매수 보류"],
  [/추격주의/g, "추격 주의"],
  [/계산불가/g, "계산 못 함"],
  [/ [/·] |(?<=[가-힣)])·(?=[가-힣])/g, ", "]
];

export function plainWords(text) {
  const value = String(text ?? "").trim();
  return EXACT[value] ?? REPLACEMENTS.reduce((result, [pattern, next]) => result.replace(pattern, next), value);
}

export function strategyName(strategy) {
  return plainWords(typeof strategy === "string" ? strategy : strategy.displayName);
}

const RULES = {
  ACTIONABLE_ALL: "모의투자가 사는 조건을 통과한 종목 전체",
  COMBINED_TOP: "진입 타이밍 판정이 가장 높은 종목",
  COMBINED_SPLIT: "진입 타이밍 판정이 '분할 후보'인 종목",
  SPECIAL_SHORT: "급락 뒤 연속 순매수가 붙어 짧게만 보는 종목",
  CAFE: "주도력 A이고 52주 고점보다 5~20% 아래이며, 최근 5일 외국인이나 기관이 순매수한 종목",
  MTT: "50일, 150일, 200일 평균선 위에 차례로 놓여 오르고, 52주 고점에서 25% 넘게 내리지 않은 종목",
  LEADER_REBOUND: "주도력 A이고 2년 고점보다 20% 이상 내렸으며, 하락 멈춤 45 이상, 위험 39 이하인 종목",
  DEEP_RECOVERY: "2년 고점보다 35% 이상 내렸으며, 하락 멈춤 45 이상, 위험 39 이하인 종목",
  REBOUND_READY: "반등 상태가 '반등 1차 후보'인 종목",
  REBOUND_STOPPED: "반등 상태가 '하락 멈춤 확인'인 종목",
  DRAWDOWN_60_PLUS: "연구용 기록이며 매수 규칙이 아닙니다",
  LEADER_AB_AND_DRAWDOWN_40_PLUS: "연구용 기록이며 매수 규칙이 아닙니다"
};

// One line that adds something to the name, or "" when the name already says it all.
export function strategyRule(strategy) {
  if (RULES[strategy.id]) return RULES[strategy.id];
  const flag = /(?:^FLAG|_AND)_(R|F2?|B|C|H2|H3|I)$/.exec(strategy.id)?.[1];
  return flag ? SIGNAL_RULES[flag] : "";
}

export const SIGNAL_NAMES = SIGNALS;

export const GROUP_NAMES = {
  ranking: "순위 상위",
  entry: "진입판정과 신호",
  confirm: "확인 조건",
  combo: "조건 조합",
  consensus: "전략과 계열 수"
};

const MARKETS = { KOSPI: "코스피", KOSDAQ: "코스닥", ALL: "전체" };

export function marketName(market) {
  return MARKETS[market] ?? market ?? "";
}

/** What the server answers (403) and a page says to a device that may not see the holdings: mayReadHoldings() in server/http.mjs. */
export const PASSWORD_NEEDED = "비밀번호를 정하거나 사설망(Tailscale) 주소로 열어야 다른 기기에서 볼 수 있습니다.";

/** What a page says on a day without a session, from the `cloud` part of an answer; "" on any other day. */
export function closedDayText(cloud) {
  const { closedToday, dataMode, marketDataAsOf } = cloud ?? {};
  if (!closedToday) return "";
  const known = dataMode === "EOD_FULL" && marketDataAsOf === closedToday.lastSession;
  return `오늘은 휴장일입니다(${closedToday.reason}). ${dayText(closedToday.lastSession)} 종가${
    known ? "입니다." : "를 아직 받지 못했습니다. 위쪽 새로고침을 누르면 받습니다."}`;
}

// 반등 상태 (confirmation.reboundState): the state every page shows for a stock.
const REBOUND_STATES = {
  ready: { label: "반등 1차 후보", tone: "strong-text" },
  stopped: { label: "하락 멈춤 확인", tone: "" },
  early: { label: "초기 반등 관찰", tone: "" },
  falling: { label: "아직 하락 중", tone: "warn-text" },
  risk: { label: "위험 높음, 제외", tone: "warn-text" }
};

export function reboundState(row) {
  const state = row?.confirmation?.reboundState;
  return REBOUND_STATES[state?.key] ?? { label: state?.label ? plainWords(state.label) : "계산 못 함", tone: "muted" };
}

// 반등 매수 단계 (scout.status): a different, stricter rule than 반등 상태, because it
// also asks for a price in the low part of the two-year range.
const REBOUND_STEPS = {
  "관찰 목록": "지켜보기",
  "정찰병 1주": "1주만 시험 매수",
  "하락 정지 확인": "하락 멈춤 확인",
  "1차 매수 검토": "1차 매수 검토",
  "추가매수 금지": "추가 매수 금지"
};

export function reboundStep(status) {
  return REBOUND_STEPS[status] ?? "계산 못 함";
}

export function agreementText(row) {
  return `전략 ${row.strategyCount ?? 0}개, 계열 ${row.axisCount ?? 0}개`;
}

export const COHORTS = [
  { id: "actual", label: "진입판정" },
  { id: "core", label: "핵심 후보" },
  { id: "strong", label: "강한 후보" }
];

const ACCOUNTS = {
  actual: ["진입판정", "진입판정을 통과한 종목"],
  core: ["핵심 후보(옛 기준)", "주도 순위 10위 안, 전략 5개 이상, 계열 3개 이상. 시총 100위 밖 종목도 넣던 때의 기준 그대로"],
  strong: ["강한 후보(핵심 제외)", "주도력 A, 상대강도 80 이상, 계열 3개 이상. 핵심 후보는 뺌"],
  timing: ["진입 타이밍 상위 10", "진입 타이밍 점수로 시장마다 상위 10종목"],
  rebound: ["반등 우선 상위 10", "반등 우선 순위로 시장마다 상위 10종목"],
  leader: ["주도 순위 상위 10", "주도 순위로 시장마다 상위 10종목"],
  scout: ["반등 화면 상위 10", "반등 화면 순위로 시장마다 상위 10종목"],
  strategy: ["전략 통과 종목", "전략 화면에서 조건을 하나라도 통과한 종목"],
  cafe: ["눌림목(CAFE)", "눌림목(CAFE) 조건을 통과한 종목"],
  mtt: ["장기추세(MTT)", "장기추세(MTT) 조건을 통과한 종목"]
};

// The ways of following compared on the scoreboard, and what each one means.
export const METHOD_NAMES = {
  "leaders-rest": ["주도주 + 내릴 때 쉬기", "꾸준히 오르는 큰 회사 10종목씩, 시장이 내리면 팔고 쉼"],
  leaders: ["주도주만 계속", "주도주 10종목씩. 시장이 내려도 쉬지 않음"],
  "home-core": ["핵심 후보", "주도 10위 안이면서 전략도 여럿 통과. 쉬지 않음"],
  rebound: ["반등 우선", "크게 내렸다가 하락이 멈춘 10종목씩. 쉬지 않음"],
  kospi: ["코스피 지수", "지수를 사서 그대로 둠"],
  kosdaq: ["코스닥 지수", "지수를 사서 그대로 둠"]
};

export const FOLLOW_STATE = { follow: "평균선 위", rest: "평균선 아래" };

export function accountName(account) {
  return ACCOUNTS[account.baseId ?? account.id]?.[0] ?? plainWords(account.label);
}

export function accountRule(account) {
  return ACCOUNTS[account.baseId ?? account.id]?.[1] ?? plainWords(account.description);
}

export function exitRule(account) {
  const policy = account.policy ?? {};
  return policy.exitMode === "stop-take"
    ? `${policy.stopLossPct}% 손절, +${policy.takeProfitPct}% 익절`
    : `${policy.holdTradingDays ?? 3}거래일 보유`;
}
