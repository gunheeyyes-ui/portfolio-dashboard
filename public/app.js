// Home page: market explorer now, holdings when they come near the viewport,
// and the refresh button for both.
import { loadEntryHistory, showBackgroundRefresh, showScreener, showScreenerError } from "./home-explorer.js";
import { loadMarketScreener, marketFailureText } from "./lib/market-data.js";

const POLL_MS = 5000;
const POLL_LIMIT = 180;
const RANK_MOVES_RETRY_MS = 10000;
let holdings = null;
let loadedOnce = false;
let polling = false;
// The refresh whose result the page is waiting for: always the latest one asked for.
let watchedId = null;
let rankMovesRequested = false;
let clicksInProgress = 0;

const refreshBtn = document.querySelector("#refreshBtn");
const staleNote = document.querySelector("#picksStale");

const nextPaint = () => new Promise((resolve) => {
  // Background tabs do not run animation frames.
  if (document.hidden) resolve();
  else requestAnimationFrame(() => setTimeout(resolve));
});

async function loadExplorer(options) {
  const history = loadEntryHistory();
  try {
    const payload = await loadMarketScreener(options);
    loadedOnce = true;
    staleNote.hidden = true;
    // The shortlist renders inside the same load; let it reach the screen first.
    await nextPaint();
    if (payload.rankMovesPending && !rankMovesRequested) {
      rankMovesRequested = true;
      setTimeout(loadExplorer, RANK_MOVES_RETRY_MS, { refresh: true });
    }
    await showScreener(payload, history);
  } catch (error) {
    console.error("[home]", error);
    // Without an earlier answer the shortlist says itself that it failed.
    staleNote.hidden = !loadedOnce;
    showScreenerError(marketFailureText(error));
  }
}

// Turning means the page still waits for something the button asked for, the
// recalculation on the server included. It can be pressed again meanwhile.
function showBusy() {
  refreshBtn.setAttribute("aria-busy", String(polling || clicksInProgress > 0));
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
  showBusy();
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
      // Another refresh may have been asked for while this answer was on its way. On a closed
      // day a failure is "idle": the last close is still all there is.
      if ((finished || ["error", "idle"].includes(status.status)) && id === watchedId) return;
    }
  } catch {
    showBackgroundRefresh(null);
  } finally {
    polling = false;
    showBusy();
  }
}

refreshBtn.addEventListener("click", async () => {
  clicksInProgress += 1;
  showBusy();
  try {
    const accepted = await requestBackgroundRefresh();
    // An unchanged snapshot costs one 304; local mode recomputes instead.
    await loadExplorer(accepted ? { refresh: true } : { force: true });
    await holdings?.loadHoldings(!accepted);
  } finally {
    clicksInProgress -= 1;
    showBusy();
  }
});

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
