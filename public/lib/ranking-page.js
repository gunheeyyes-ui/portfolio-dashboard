// Frame shared by the three stock lists (leader.js, scout.js, strategies.js): market and
// condition choice, search, sorting, and rows that open to show the rest of the figures.
// The pages bring the numbers.
import { fetchJson } from "./api.js";
import { escapeHtml, finite, fmtNum, momentText, naverStockUrl, pct, pctTone, price } from "./format.js";
import { marketName, plainWords, reboundState, strategyName } from "./words.js";

const MARKETS = ["KOSPI", "KOSDAQ"];
const PAGE_ROWS = 30;
const PHONE_CELLS = 3;

const $ = (selector) => document.querySelector(selector);

export function strategyNames(row, none) {
  return (row.confirmation?.badges ?? [])
    .map((name) => `<span class="strategy">${escapeHtml(strategyName(name))}</span>`).join(", ") || none;
}

export function points(value, max) {
  if (!Number.isFinite(value)) return "-";
  return max ? `${fmtNum.format(value)}<small class="of">/${max}</small>` : fmtNum.format(value);
}

export function pointsText(value) {
  return Number.isFinite(value) ? `${fmtNum.format(value)}점` : "-";
}

// What rounds to nothing has no sign.
function signedText(value) {
  return finite(value) && pctTone(value) === "flat" ? "0%" : pct(value);
}

export function signed(value, unit = "") {
  return `<span class="${pctTone(value)}">${signedText(value)}${finite(value) ? unit : ""}</span>`;
}

// A distance from a high is never a gain, so it carries no colour.
export function fromHigh(value) {
  return signedText(value);
}

export function graded(leader) {
  return `${points(leader?.score)}${leader?.grade ? ` <small class="of">${escapeHtml(leader.grade)}</small>` : ""}`;
}

export function stateText(row) {
  const { label, tone } = reboundState(row);
  return `<span class="${tone}">${escapeHtml(label)}</span>`;
}

export function risk(row) {
  return `<span class="${row?.riskScore >= 65 ? "warn-text" : ""}">${points(row?.riskScore)}</span>`;
}

export function timingLabel(row) {
  const { label = "관망", tone } = row.combined ?? {};
  return `<span class="${tone === "danger" ? "warn-text" : ""}">${escapeHtml(plainWords(label))}</span>`;
}

// value and sub are markup; every text from the server is escaped by the caller.
// core: stays on the phone card. sort: the data-sort of its heading.
export function cell(label, value, { sub = "", cls = "", core = false, sort = "" } = {}) {
  return { label, value, sub, cls, core, sort };
}

export function pairs(title, entries) {
  return `<div><h3>${title}</h3><dl class="pairs">${entries
    .map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join("")}</dl></div>`;
}

export function fillFacts(values) {
  for (const [key, value] of Object.entries(values)) $(`[data-fact="${key}"]`).textContent = value;
}

export function rankingPage(page) {
  const filters = page.filters ?? { all: () => true };
  const state = { data: null, market: "ALL", filter: "all", query: "", open: new Set(), shown: {}, ...page.initialSort };
  const table = $(".ranking");
  const body = $("#rankingRows");
  const status = $("#rankingStatus");
  const failure = $("#rankingFailure");
  const sortPick = $("#sortPick");
  const sortDirection = $("#sortDirection");
  const sortButtons = [...table.querySelectorAll("[data-sort]")];
  const filterButtons = [...document.querySelectorAll("#filterPick button")];
  const columns = table.tHead.rows[0].cells.length;

  // A page can list more keys of its own in the select, for figures without a column.
  sortPick.insertAdjacentHTML("afterbegin", sortButtons.map((button) => `<option value="${button.dataset.sort}">${button.textContent}</option>`).join(""));

  const marketsOf = (market) => MARKETS.filter((key) => market === "ALL" || market === key);
  // One list per market, unless the page ranks both markets together.
  const listsOf = (market) => (page.mergeMarkets ? [market] : marketsOf(market));
  const listRows = (list) => page.rowsOf(state.data, list);
  const filteredRows = (market, filter) => listsOf(market).flatMap(listRows).filter(filters[filter]);

  function visibleRows(market) {
    const query = state.query.trim().toLowerCase();
    const direction = state.sortDirection === "asc" ? 1 : -1;
    const last = direction * Number.POSITIVE_INFINITY;
    const value = (row) => {
      const number = page.sortValue(row, state.sortKey);
      return Number.isFinite(number) ? number : last;
    };
    return filteredRows(market, state.filter)
      .filter((row) => !query || row.name.toLowerCase().includes(query) || row.code.toLowerCase().includes(query))
      .sort((a, b) => (state.sortKey === "name"
        ? String(a.name).localeCompare(String(b.name), "ko") * direction
        : (value(a) - value(b)) * direction || page.tieBreak(a, b)));
  }

  function renderDetail(row) {
    return `<tr class="detail" id="detail-${escapeHtml(row.code)}"><td class="l wide" colspan="${columns}">${page.renderDetail(row)}
      <a class="btn" href="${naverStockUrl(row.code)}" target="_blank" rel="noopener noreferrer">네이버 증권에서 보기</a></td></tr>`;
  }

  // The phone card has room for three figures; the one the list is sorted by is among them.
  function phoneCells(cells) {
    const core = cells.filter((item) => item.core);
    const sorted = cells.find((item) => item.sort && item.sort === state.sortKey);
    return sorted && !sorted.core ? [...core.slice(0, PHONE_CELLS - 1), sorted] : core;
  }

  function renderCells(row) {
    const cells = page.renderCells(row, state.sortKey);
    const onPhone = phoneCells(cells);
    return cells.map((item) => {
      const cls = `${item.cls}${onPhone.includes(item) ? " core" : ""}`.trim();
      return `<td data-label="${item.label}"${cls ? ` class="${cls}"` : ""}>${item.value}${item.sub ? `<span class="sub">${item.sub}</span>` : ""}</td>`;
    }).join("");
  }

  function renderRow(row) {
    const code = escapeHtml(row.code);
    const open = state.open.has(row.code);
    const market = page.mergeMarkets && state.market === "ALL" ? ` ${marketName(row.market)}` : "";
    return `
      <tr data-code="${code}">
        <td class="l rank">${page.rankOf(row) ?? "-"}</td>
        <td class="l who"><b class="stock">${escapeHtml(row.name)}</b><span class="sub">${code}${market}</span></td>
        <td class="now">${price(row.price)}<span class="sub">${signed(row.changeRate)}</span></td>
        ${renderCells(row)}
        <td class="act"><button class="more" type="button" aria-expanded="${open}"${open ? ` aria-controls="detail-${code}"` : ""} aria-label="${escapeHtml(row.name)} 자세히"></button></td>
      </tr>${open ? renderDetail(row) : ""}`;
  }

  function listName(list) {
    return list === "ALL" ? "전체" : marketName(list);
  }

  function renderMore(market, left) {
    return left > 0
      ? `<tr class="more-row"><td class="empty wide" colspan="${columns}"><button class="btn" type="button" data-more="${market}">${listName(market)} ${Math.min(left, PAGE_ROWS)}종목 더 보기 (${left}종목 남음)</button></td></tr>`
      : "";
  }

  function emptyText() {
    if (state.query.trim()) return `찾는 종목이 없습니다. ${filterButtons.length ? "시장이나 조건" : "시장"}을 바꾸거나 검색어를 지워 보세요.`;
    return "지금은 이 조건에 맞는 종목이 없습니다.";
  }

  function renderRows() {
    const sections = listsOf(state.market)
      .map((market) => ({ market, rows: visibleRows(market), shown: state.shown[market] ?? PAGE_ROWS }))
      .filter(({ rows }) => rows.length);
    body.innerHTML = sections.map(({ market, rows, shown }) => `
      <tr class="market-row"><th class="l" colspan="${columns}">${listName(market)} <small>${rows.length}종목</small></th></tr>
      ${rows.slice(0, shown).map(renderRow).join("")}${renderMore(market, rows.length - shown)}`).join("")
      || `<tr><td class="empty" colspan="${columns}">${emptyText()}</td></tr>`;
  }

  // A new view starts at the top again; a data refresh keeps what the reader opened.
  function renderFromStart() {
    state.shown = {};
    if (state.data) renderRows();
  }

  function showMore(button) {
    const market = button.dataset.more;
    const rows = visibleRows(market);
    const start = state.shown[market] ?? PAGE_ROWS;
    state.shown[market] = start + PAGE_ROWS;
    const moreRow = button.closest("tr");
    const before = moreRow.previousElementSibling;
    moreRow.insertAdjacentHTML("beforebegin", rows.slice(start, start + PAGE_ROWS).map(renderRow).join(""));
    moreRow.outerHTML = renderMore(market, rows.length - start - PAGE_ROWS);
    before.nextElementSibling.querySelector(".more").focus({ preventScroll: true });
  }

  function directionText() {
    const ascending = state.sortDirection === "asc";
    if (state.sortKey.startsWith("drawdown")) return ascending ? "많이 내린 것부터 보는 중" : "덜 내린 것부터 보는 중";
    return ascending ? "작은 값부터 보는 중" : "큰 값부터 보는 중";
  }

  function renderSort() {
    for (const button of sortButtons) {
      const active = button.dataset.sort === state.sortKey;
      button.closest("th").setAttribute("aria-sort", active ? `${state.sortDirection}ending` : "none");
    }
    sortPick.value = state.sortKey;
    const label = directionText();
    sortDirection.dataset.direction = state.sortDirection;
    sortDirection.title = label;
    sortDirection.setAttribute("aria-label", `${label}, 순서 뒤집기`);
  }

  function renderChoices() {
    for (const button of document.querySelectorAll("#marketPick button")) {
      button.querySelector(".count").textContent = filteredRows(button.dataset.market, state.filter).length;
    }
    const counts = new Map(filterButtons.map((button) => [button, filteredRows(state.market, button.dataset.filter).length]));
    for (const [button, count] of counts) button.querySelector(".count").textContent = count;
    // Conditions nobody meets today wait at the end.
    const ordered = [...filterButtons].sort((a, b) => Number(!counts.get(a)) - Number(!counts.get(b)));
    const group = $("#filterPick");
    if (ordered.some((button, index) => group.children[index] !== button)) group.append(...ordered);
  }

  function renderSummary() {
    const failed = state.data.errors?.length;
    const checked = page.statusText?.(state.data, marketsOf(state.market)) ?? "";
    status.textContent = `${state.data.asOf ? `${momentText(state.data.asOf)} 기준` : "기준 시각 알 수 없음"}${failed ? `, ${failed}건은 받지 못함` : ""}${checked}`;
    page.renderFacts?.(state.data, marketsOf(state.market));
    renderChoices();
  }

  function sortBy(key) {
    if (state.sortKey === key) state.sortDirection = state.sortDirection === "desc" ? "asc" : "desc";
    else {
      state.sortKey = key;
      state.sortDirection = page.ascendingFirst.includes(key) ? "asc" : "desc";
    }
    renderSort();
    renderFromStart();
  }

  function toggleRow(rowElement) {
    const { code } = rowElement.dataset;
    const open = !state.open.has(code);
    const button = rowElement.querySelector(".more");
    button.setAttribute("aria-expanded", open);
    if (open) {
      state.open.add(code);
      const row = listsOf(state.market).flatMap(listRows).find((item) => item.code === code);
      rowElement.insertAdjacentHTML("afterend", renderDetail(row));
      button.setAttribute("aria-controls", `detail-${code}`);
    } else {
      state.open.delete(code);
      rowElement.nextElementSibling.remove();
      button.removeAttribute("aria-controls");
    }
  }

  // Has its own line, so choosing a market or a filter does not wipe it.
  function renderFailure() {
    const old = state.data?.asOf ? ` 아래는 앞서 받은 ${momentText(state.data.asOf)} 기준 자료입니다.` : " 아래는 앞서 받은 자료입니다.";
    failure.textContent = `${page.what} 불러오지 못했습니다. 위쪽 새로고침을 눌러 주세요.${state.data ? old : ""}`;
    failure.hidden = false;
    if (state.data) return;
    status.textContent = "";
    body.innerHTML = `<tr><td class="empty" colspan="${columns}">보여 줄 자료가 없습니다.</td></tr>`;
  }

  async function load(force = false) {
    const refresh = $("#refreshBtn");
    refresh.setAttribute("aria-busy", "true");
    try {
      state.data = await fetchJson(`${page.url}${force ? `&t=${Date.now()}` : ""}`, { timeoutMs: 300000 });
      failure.hidden = true;
      renderSummary();
      renderRows();
    } catch (error) {
      console.error(error);
      renderFailure();
    } finally {
      refresh.removeAttribute("aria-busy");
    }
  }

  function pickOne(group, onPick) {
    $(group)?.addEventListener("click", (event) => {
      const picked = event.target.closest("button");
      if (!picked) return;
      for (const button of picked.parentElement.children) button.setAttribute("aria-pressed", button === picked);
      onPick(picked);
      if (state.data) renderSummary();
      renderFromStart();
    });
  }

  for (const button of sortButtons) button.addEventListener("click", () => sortBy(button.dataset.sort));
  sortPick.addEventListener("change", () => sortBy(sortPick.value));
  sortDirection.addEventListener("click", () => sortBy(state.sortKey));
  $("#rankingSearch").addEventListener("input", (event) => {
    state.query = event.target.value;
    renderFromStart();
  });
  pickOne("#marketPick", (button) => { state.market = button.dataset.market; });
  pickOne("#filterPick", (button) => { state.filter = button.dataset.filter; });
  body.addEventListener("click", (event) => {
    const more = event.target.closest("[data-more]");
    const row = event.target.closest("tr[data-code]");
    if (more) showMore(more);
    else if (row) toggleRow(row);
  });
  $("#refreshBtn").addEventListener("click", () => load(true));

  renderSort();
  load();
}
