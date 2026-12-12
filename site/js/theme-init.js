// Runs before first paint (loaded in <head>, no module) so the saved theme never flashes.
(function () {
  try {
    var t = JSON.parse(localStorage.getItem("ipo.pref.theme"));
    if (t !== "midnight" && t !== "dark" && t !== "light") {
      t = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "midnight";
    }
    document.documentElement.setAttribute("data-theme", t);
  } catch (e) { /* keep the default */ }
})();
