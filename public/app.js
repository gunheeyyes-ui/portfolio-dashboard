// Home page: market explorer now, holdings when they come near the viewport,
// and the refresh buttons for both.
import { loadEntryHistory, showBackgroundRefresh, showScreener, showScreenerError } from "./home-explorer.js";
import { loadMarketScreener } from "./lib/market-data.js";

const POLL_MS = 5000;
const POLL_LIMIT = 180;
let holdings = null;
let polling = false;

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
  if (polling) return;
  polling = true;
  try {
    for (let attempt = 0; attempt < POLL_LIMIT; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      const response = await fetch("/api/refresh-status");
      if (!response.ok) return;
      const status = await response.json();
      showBackgroundRefresh(status);
      if (status.status === "error") return;
      if (status.status === "success" && (!refreshId || status.refreshId === refreshId)) {
        await loadExplorer({ refresh: true });
        await holdings?.loadHoldings();
        return;
      }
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
