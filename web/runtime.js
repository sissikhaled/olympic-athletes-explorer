/* Static-site runtime: answers Dash's server requests without a server (see scripts/build_static_site.py).
   Layout and callback list come from files; callbacks go to Python running in worker.js. */
(function () {
    const base = document.currentScript.dataset.base;
    const worker = new Worker(base + "worker.js", {type: "module"});
    const waiting = new Map();
    let nextId = 0, failed = null, pill = null, message = "Starting Python in your browser…";

    function showStatus(text, isError) {
        message = text;
        if (!document.body) return;
        if (!pill) {
            pill = document.createElement("div");
            pill.setAttribute("role", "status");
            pill.style.cssText = "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:3000;" +
                "max-width:90vw;padding:10px 18px;border-radius:20px;color:#fff;font:500 14px Inter,sans-serif;" +
                "box-shadow:0 4px 16px rgba(0,0,0,.25);text-align:center";
            document.body.appendChild(pill);
        }
        pill.style.background = isError ? "#b3261e" : "#1f2937";
        pill.textContent = text;
    }
    document.addEventListener("DOMContentLoaded", () => { if (message) showStatus(message, failed); });

    function fail(reason) {
        failed = reason || "unknown error";
        console.error("Python could not start:", failed);
        showStatus("The dashboard could not start in this browser. Reload the page, or try a current version " +
                   "of Chrome, Edge, Firefox or Safari.", true);
        waiting.forEach(resolve => resolve(new Response("", {status: 500})));
        waiting.clear();
    }

    worker.onerror = e => fail(e.message);
    worker.onmessage = ({data}) => {
        if (data.type === "status") showStatus(data.text);
        else if (data.type === "ready") { message = null; if (pill) { pill.remove(); pill = null; } }
        else if (data.type === "failed") fail(data.error);
        else {
            const resolve = waiting.get(data.id);
            waiting.delete(data.id);
            if (resolve) resolve(new Response(data.status === 204 ? null : data.body,
                {status: data.status, headers: {"Content-Type": "application/json"}}));
        }
    };

    const realFetch = window.fetch.bind(window);
    window.fetch = function (resource, options) {
        const url = new URL(resource instanceof Request ? resource.url : resource, location.href);
        if (url.origin === location.origin && url.pathname.startsWith(base)) {
            const path = url.pathname.slice(base.length);
            if (path === "_dash-layout" || path === "_dash-dependencies") return realFetch(base + path + ".json");
            if (path === "_dash-update-component") {
                if (failed) return Promise.resolve(new Response("", {status: 500}));
                return new Promise(resolve => {
                    const id = nextId++;
                    waiting.set(id, resolve);
                    worker.postMessage({id, body: options.body});
                });
            }
        }
        return realFetch(resource, options);
    };
})();
