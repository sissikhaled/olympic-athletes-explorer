/* Runs the Dash app's callbacks with Pyodide (Python in WebAssembly), outside the page's main thread. */
import {loadPyodide} from "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs";

const PACKAGES = ["pandas", "pyarrow", "pydantic", "jinja2", "click", "markupsafe", "narwhals",
                  "packaging", "requests", "setuptools", "typing-extensions"];
const status = text => {
    console.log(`[worker ${Math.round(performance.now())} ms] ${text}`);
    postMessage({type: "status", text});
};

async function start() {
    status("Loading Python in your browser… (first visit: up to a minute)");
    const archive = fetch(new URL("python.zip", import.meta.url)).then(r => {
        if (!r.ok) throw new Error("python.zip: HTTP " + r.status);
        return r.arrayBuffer();
    });
    archive.catch(() => {});                 // reported where it is awaited below
    const py = await loadPyodide({env: {HOME: "/home/pyodide"}});
    await py.loadPackage(PACKAGES);
    status("Loading 126 years of Olympic data…");
    py.unpackArchive(await archive, "zip", {extractDir: "/app"});
    const handle = await py.runPythonAsync(`
import sys
sys.path.insert(0, "/app")
from app import server
client = server.test_client()

def handle(body):
    r = client.post("/_dash-update-component", data=body, content_type="application/json")
    return r.status_code, r.get_data(as_text=True)
handle
`);
    console.log(`[worker ${Math.round(performance.now())} ms] ready`);
    postMessage({type: "ready"});
    return {py, handle};
}

const ready = start();
// Only the Sports tab (PCA) needs scikit-learn, and it is large: load it once the first charts are drawn
let sklearn = null;
const loadSklearn = py => sklearn ??= py.loadPackage("scikit-learn").catch(e => { sklearn = null; throw e; });
ready.catch(e => postMessage({type: "failed", error: String(e)}));

onmessage = async ({data}) => {
    let py, handle;
    try { ({py, handle} = await ready); } catch { return; }      // the page was already told
    try {
        if (data.body.includes('"value":"sports"')) await loadSklearn(py);
        else setTimeout(() => loadSklearn(py).catch(console.error), 5000);
        const result = handle(data.body);
        const [code, body] = result.toJs();
        result.destroy();
        postMessage({type: "answer", id: data.id, status: code, body});
    } catch (e) {
        console.error(e);
        postMessage({type: "answer", id: data.id, status: 500, body: ""});
    }
};
