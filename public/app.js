// Home page: market explorer now, holdings when they come near the viewport,
// and the refresh buttons for both.
import { loadEntryHistory, showBackgroundRefresh, showScreener, showScreenerError } from "./home-explorer.js";
import { loadMarketScreener } from "./lib/market-data.js";

const POLL_MS = 5000;
const POLL_LIMIT = 180;
const RANK_MOVES_RETRY_MS = 10000;
let holdings = null;
let polling = false;
// The refresh whose result the page is waiting for: always the latest one asked for.
let watchedId = null;
let rankMovesRequested = false;

const nextPaint = () => new Promise((resolve) => {
  // Background tabs do not run animation frames.
  if (document.hidden) resolve();
  else requestAnimationFrame(() => setTimeout(resolve));
});

async function loadExplorer(options) {
  const history = loadEntryHistory();
  try {
    const payload = await loadMarketScreener(options);
    // The shortlist renders inside the same load; let it reach the screen first.
    await nextPaint();
    if (payload.rankMovesPending && !rankMovesRequested) {
      rankMovesRequested = true;
      setTimeout(loadExplorer, RANK_MOVES_RETRY_MS, { refresh: true });
    }
    await showScreener(payload, history);
  } catch (error) {
    showScreenerError(error.message);
  }
}

async function requestBackgroundRefresh() {
  try {
    const response = await fetch("/api/refresh", { method: "POST" });
    if (response.status !== 202) return false;
    const accepted = await response.json();
    showBackgroundRefresh({ status: "running" });
    pollBackgroundRefresh(accepted.refreshId);
    return true;
  } catch {
    return false;
  }
}

async function pollBackgroundRefresh(refreshId) {
  watchedId = refreshId;
  if (polling) return;
  polling = true;
  try {
    let id = watchedId;
    for (let attempt = 0; attempt < POLL_LIMIT; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      if (id !== watchedId) {
        id = watchedId;
        attempt = 0;
      }
      const response = await fetch("/api/refresh-status");
      if (!response.ok) return;
      const status = await response.json();
      showBackgroundRefresh(status);
      const finished = status.status === "success" && (!id || status.refreshId === id);
      if (finished) {
        await loadExplorer({ refresh: true });
        await holdings?.loadHoldings();
      }
      // Another refresh may have been asked for while this answer was on its way.
      if ((finished || status.status === "error") && id === watchedId) return;
    }
  } catch {
    showBackgroundRefresh(null);
  } finally {
    polling = false;
  }
}

async function refresh() {
  const accepted = await requestBackgroundRefresh();
  // An unchanged snapshot costs one 304; local mode recomputes instead.
  await loadExplorer(accepted ? { refresh: true } : { force: true });
  return accepted;
}

document.querySelector("#refreshBtn").addEventListener("click", async () => {
  const accepted = await refresh();
  await holdings?.loadHoldings(!accepted);
});
document.querySelector("#screenerRefresh").addEventListener("click", refresh);

function watchPortfolioArea() {
  new IntersectionObserver(async (entries, observer) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    holdings = await import("./home-holdings.js");
    await holdings.loadHoldings();
  }, { rootMargin: "600px" }).observe(document.querySelector("#portfolioArea"));
}

// Watch only once the table has its height; before that the area sits near the top.
loadExplorer().then(watchPortfolioArea);
