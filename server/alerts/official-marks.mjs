// Exchange designations (거래정지, 투자경고 ...) of the newest check, for the digest and the home page.
const FLAG_LABELS = [
  ["temporaryHalt", "거래정지"],
  ["liquidationTrading", "정리매매(상장폐지 전 거래)"],
  ["managedIssue", "관리종목"],
  ["marketWarning", null],
  ["investmentCaution", "투자유의"],
  ["shortTermOverheat", "단기과열"],
  ["referencePriceDiscontinuity", "기준가 급변(액면분할·병합 등)"]
];
const WARNING_LABELS = { "01": "투자주의", "02": "투자경고", "03": "투자위험" };

export function flagLabels(status) {
  return FLAG_LABELS
    .filter(([key]) => status?.flags?.[key] === true)
    .map(([key, label]) => label ?? WARNING_LABELS[status.raw?.mrkt_warn_cls_code] ?? "시장경보");
}

/** The latest row of each stock, by `market|code`. */
export function statusByStock(marketStatuses) {
  const rows = marketStatuses instanceof Map ? [...marketStatuses.values()]
    : Array.isArray(marketStatuses) ? marketStatuses
    : Array.isArray(marketStatuses?.rows) ? marketStatuses.rows
    : Object.values(marketStatuses ?? {});
  const latest = new Map();
  for (const row of rows) {
    if (!row?.code || !row.flags) continue;
    const key = `${row.market}|${row.code}`;
    const prior = latest.get(key);
    if (!prior || String(row.checkedAt ?? "") > String(prior.checkedAt ?? "")) latest.set(key, row);
  }
  return latest;
}

/** { "KOSDAQ|053800": ["투자경고"] }: only stocks that carry a designation. */
export function officialMarks(marketStatuses) {
  return Object.fromEntries([...statusByStock(marketStatuses)].map(([key, status]) => [key, flagLabels(status)]).filter(([, labels]) => labels.length));
}
