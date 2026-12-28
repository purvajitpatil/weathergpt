/**
 * Runs before the app and repairs a page whose files did not arrive.
 *
 * Right after a release a file can be missing for some seconds, and a browser may remember that
 * answer. Each missing file is asked for again past the browser's memory, then the page starts
 * again. If that does not help, the page says so instead of staying blank.
 *
 * It is not part of the build and is written for old browsers too.
 */
(function () {
  var KEY = "weathergpt:repairs";
  var MAX = 4;
  var repairing = false;
  var reason = "";

  function repairs() {
    try {
      var r = JSON.parse(sessionStorage.getItem(KEY) || "{}");
      return Date.now() - r.at < 300000 ? r.n : 0;
    } catch (e) { return 0; }
  }
  function count(n) {
    try { sessionStorage.setItem(KEY, JSON.stringify({ n: n, at: Date.now() })); return true; } catch (e) { return false; }
  }
  function explain() {
    // index.html shows this line until the app has drawn itself.
    var starting = document.getElementById("starting");
    var root = document.getElementById("root");
    if (!starting || !root) return;
    root.removeChild(starting);
    var box = document.createElement("div");
    box.setAttribute("role", "alert");
    box.style.cssText = "font:17px/1.5 system-ui,sans-serif;max-width:26rem;margin:20vh auto 0;padding:0 24px";
    var text = document.createElement("p");
    text.textContent = "WeatherGPT could not load. Check your connection and try again.";
    var button = document.createElement("button");
    button.type = "button";
    button.textContent = "Try again";
    button.style.cssText = "font:inherit;padding:12px 24px;border:0;border-radius:24px;background:#1a4fd6;color:#fff";
    button.onclick = function () { count(0); location.reload(); };
    box.appendChild(text);
    box.appendChild(button);
    if (reason) {
      var detail = document.createElement("p");
      detail.textContent = "Reason: " + reason;
      detail.style.cssText = "font-size:13px;opacity:.75;overflow-wrap:anywhere";
      box.appendChild(detail);
    }
    root.appendChild(box);
  }
  function repair(url) {
    if (repairing) return;
    var n = repairs();
    if (n >= MAX || !window.fetch || !count(n + 1)) return explain();
    repairing = true;
    setTimeout(function () {
      // "reload" also replaces the copy that the browser has kept.
      fetch(url, { cache: "reload", credentials: "same-origin" }).then(function () { location.reload(); }, function () { repairing = false; explain(); });
    }, n * 2000);
  }

  // Load errors of scripts and style sheets do not bubble, so they are caught on the way down.
  window.addEventListener("error", function (event) {
    var el = event.target;
    var url = el && (el.tagName === "SCRIPT" ? el.src : el.tagName === "LINK" && el.rel === "stylesheet" ? el.href : "");
    if (url && url.indexOf(location.origin + "/assets/") === 0) {
      reason = "missing file " + url.slice(location.origin.length);
      repair(url);
    } else if (event.message && document.getElementById("starting")) {
      reason = String(event.message).slice(0, 200);
      setTimeout(explain, 1000);
    }
  }, true);
  window.addEventListener("load", function () { setTimeout(explain, 15000); });
})();
