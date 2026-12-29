// Frame shared by every page: the light/dark button. The choice is applied before
// the first paint by the inline script in each page head.
const button = document.querySelector("#themeBtn");

function current() {
  return document.documentElement.dataset.theme
    ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
}

button?.addEventListener("click", () => {
  const next = current() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("theme", next); } catch { /* storage may be blocked */ }
});
