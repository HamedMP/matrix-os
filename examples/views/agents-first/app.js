// An example sandboxed view (spec 2773 B5): it reaches Matrix only through the App OS bridge with the
// scopes it was granted (terminal.list). No fetch to Matrix, no localStorage: the sandbox blocks both.
(function () {
  "use strict";
  var columns = document.getElementById("columns");
  var notice = document.getElementById("notice");
  var os = window.MatrixOS && window.MatrixOS.os;

  function text(tag, value, className) {
    var node = document.createElement(tag);
    node.textContent = value;
    if (className) node.className = className;
    return node;
  }

  function render(result) {
    var workspaces = (result && result.workspaces) || [];
    columns.replaceChildren();
    notice.textContent = workspaces.length === 0 ? "No terminals yet. Open one in Matrix and it appears here." : "";
    workspaces.forEach(function (workspace) {
      var section = document.createElement("section");
      section.appendChild(text("h2", workspace.scope === "main" ? "Main" : workspace.scope));
      var list = document.createElement("ul");
      (workspace.tabs || []).forEach(function (tab) {
        var item = document.createElement("li");
        item.appendChild(text("span", tab.name + " "));
        item.appendChild(text("span", tab.status, "status"));
        list.appendChild(item);
      });
      section.appendChild(list);
      columns.appendChild(section);
    });
  }

  function load() {
    return os.call("terminal.tabs.list", {}).then(render, function (error) {
      console.warn("[agents-first] terminal list refused", error && error.code ? error.code : "unknown");
      notice.textContent = "Matrix didn't allow this view to see terminals. Check its permissions in Settings → Views & plugins.";
    });
  }

  if (!os || typeof os.call !== "function") {
    notice.textContent = "Open this view from Matrix to see your terminals.";
    return;
  }
  load();
  // Refresh when tabs change; the stream resumes from its cursor after a drop.
  if (typeof os.subscribe === "function") {
    Promise.resolve(os.subscribe("terminal.events", {}, { onEvent: function () { load(); } })).catch(function (error) {
      // Without the stream the list still works; it just doesn't update live.
      console.warn("[agents-first] live updates unavailable", error && error.code ? error.code : "unknown");
      notice.textContent = notice.textContent || "Live updates are unavailable; reopen the view to refresh.";
    });
  }
})();
