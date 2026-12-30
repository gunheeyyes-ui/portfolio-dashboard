// A stock that rose this much in a few sessions is left out when a new list is made. The size of
// the move is close to what the exchange looks at before it puts a stock under 투자경고, but it
// is our own rule. In the past such stocks mostly fell back in the 20 sessions that followed
// (research/strategy-review/README.md). Pure: the server imports this file too.
export const HOT_PCT = Object.freeze({ days5: 60, days15: 100 });

const reached = (value, limit) => Number.isFinite(value) && value >= limit;

/** `scout` carries the returns of 5 and 15 sessions in percent; an unknown one leaves nothing out. */
export function isOverheated(scout) {
  return reached(scout?.ret5, HOT_PCT.days5) || reached(scout?.ret15, HOT_PCT.days15);
}
