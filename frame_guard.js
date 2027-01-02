// Clickjacking guard. GitHub Pages can't send X-Frame-Options or a CSP
// frame-ancestors header, so the page refuses to show itself inside another
// site's frame. Loaded before the app, as a file (the CSP allows no inline
// scripts).
(function () {
  if (window.top === window.self) return;
  document.documentElement.style.display = "none";
  try {
    window.top.location.replace(window.self.location.href);
  } catch (e) {
    // A sandboxed frame can't navigate the top window; the page stays hidden.
  }
})();
