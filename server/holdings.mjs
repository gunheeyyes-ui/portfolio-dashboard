// The owner's holdings and theme labels. portfolio.js is personal and
// gitignored, so a fresh checkout (CI, a new PC) runs with an empty portfolio.
const personal = await import("../portfolio.js").catch((error) => {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  console.error("[portfolio] portfolio.js is missing; copy portfolio.example.js to add holdings");
  return {};
});

export const portfolio = personal.portfolio ?? [];
export const themes = personal.themes ?? {};
