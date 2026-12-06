/* 在后台线程里跑项目原本的 Python 代码（Pyodide），这样网页在等 DeepSeek 时不会卡住。
   和网页之间只用消息来往：
     网页 → 这里：{type:"run", id, settings, mode:"stub"|"deepseek", key, unlocked} / {type:"confirm", id, rows} /
                  {type:"week1", id, rows, seed, mode, key} / {type:"week2", id, settings, seed, mode, key}
     这里 → 网页：{type:"boot", pct, text} / {type:"ready", defaults, raw} / {type:"call", n} /
                  {type:"result", id, out} / {type:"error", id, message}
   体验者填的 DeepSeek key 只在一次运行里用，只发给 api.deepseek.com，不存任何地方。 */

const BASE = new URL("./", self.location.href).href;
const packed = /\/pyodide\/(python_stdlib\.zip|[^/]+\.whl)$/;
const realFetch = self.fetch.bind(self);
// Claude 的网页不提供 .zip/.whl 文件，这几个存成了 base64 的 .json，取的时候还原
self.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  const m = url.split("?")[0].match(packed);
  if (!m) return realFetch(input, init);
  const b64 = await (await realFetch(BASE + "pyodide/" + m[1] + ".json")).json();
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  return new Response(bytes, {status: 200, headers: {"Content-Type": "application/octet-stream"}});
};

let py = null, bridge = null, callCount = 0, freshCount = 0, currentKey = "";
const cache = new Map();  // 同一个问题不重复问 DeepSeek（改标准重跑时省时间、省钱）

// Python 里的 openai 替身会同步调用它：后台线程里可以用同步请求
self.ds_post = (url, body) => {
  if (!url.startsWith("https://api.deepseek.com/")) return JSON.stringify({status: 0, text: "只允许连接 api.deepseek.com"});
  if (cache.has(body)) { callCount++; return cache.get(body); }
  let last = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const x = new XMLHttpRequest();
    try {
      x.open("POST", url, false);
      x.timeout = 60000;
      x.setRequestHeader("Content-Type", "application/json");
      x.setRequestHeader("Authorization", "Bearer " + currentKey);
      x.send(body);
      last = {status: x.status, text: x.responseText};
    } catch (e) {
      last = {status: 0, text: "连不上 DeepSeek：" + e.message};
    }
    if (last.status === 200 || (last.status >= 400 && last.status < 500 && last.status !== 429)) break;
  }
  callCount++; freshCount++;
  postMessage({type: "call", n: freshCount});
  const out = JSON.stringify(last);
  if (last.status === 200) cache.set(body, out);
  return out;
};

const OPENAI_SHIM = `
import json
from js import ds_post


class APIError(Exception):
    pass


class _Obj:
    def __init__(self, d):
        for k, v in d.items():
            setattr(self, k, _wrap(v))


def _wrap(v):
    if isinstance(v, dict):
        return _Obj(v)
    if isinstance(v, list):
        return [_wrap(x) for x in v]
    return v


class _Completions:
    def __init__(self, client):
        self._c = client

    def create(self, **kw):
        r = json.loads(ds_post(self._c.base_url.rstrip("/") + "/chat/completions", json.dumps(kw, ensure_ascii=False)))
        if r["status"] != 200:
            raise APIError(f"DeepSeek 返回 {r['status']}：{r['text'][:200]}")
        return _wrap(json.loads(r["text"]))


class _Chat:
    def __init__(self, client):
        self.completions = _Completions(client)


class OpenAI:
    def __init__(self, api_key=None, base_url=None, **kw):
        self.base_url = base_url or "https://api.deepseek.com"
        self.chat = _Chat(self)
`;

async function boot() {
  const say = (pct, text) => postMessage({type: "boot", pct, text});
  say(8, "正在下载运行环境（约 25 MB，只有第一次要下载）…");
  importScripts(BASE + "pyodide/pyodide.js");
  py = await loadPyodide({indexURL: BASE + "pyodide/"});
  say(50, "正在安装项目要用的工具包…");
  await py.loadPackage("pydantic");
  say(75, "正在载入项目代码和模拟数据…");
  const bundle = await (await realFetch(BASE + "bundle.json")).json();
  const base = "/home/pyodide/app";
  for (const [p, txt] of Object.entries(bundle)) {
    const full = base + "/" + p;
    py.FS.mkdirTree(full.slice(0, full.lastIndexOf("/")));
    py.FS.writeFile(full, txt);
  }
  py.FS.writeFile(base + "/openai.py", OPENAI_SHIM);
  py.FS.writeFile(base + "/dotenv.py", "def load_dotenv(*a, **k):\n    return False\n");
  py.runPython(`import sys, os\nsys.path.insert(0, "${base}")\nos.chdir("${base}")`);
  bridge = py.pyimport("web.bridge");
  postMessage({type: "ready", defaults: JSON.parse(bridge.defaults()), raw: {
    creators: bundle["data/creators/creators.csv"],
    leads: bundle["data/leads/leads.csv"],
    leadLabels: bundle["data/leads/labels.csv"],
    products: bundle["data/world/products.csv"],
    merchants: bundle["data/world/merchants.csv"],
    merchantMetrics: bundle["data/service/merchant_metrics.csv"],
  }});
}

const booting = boot().catch(e => postMessage({type: "boot", pct: -1, text: "加载失败：" + e.message + "。请检查网络后刷新页面。"}));

self.onmessage = async (e) => {
  const m = e.data;
  await booting;
  try {
    const key = m.mode === "deepseek" ? m.key : "";
    if (m.type === "run" || m.type === "week1" || m.type === "week2") {
      callCount = 0; freshCount = 0;
      currentKey = key;
      const t = performance.now();
      let text;
      if (m.type === "run") text = bridge.run(JSON.stringify(m.settings), m.mode, key, JSON.stringify(m.unlocked || []));
      else if (m.type === "week1") text = bridge.week1(JSON.stringify(m.rows), m.seed, m.mode, key);
      else text = bridge.week2(JSON.stringify(m.settings), m.seed, m.mode, key);
      currentKey = "";
      const out = JSON.parse(text);
      out.ms = Math.round(performance.now() - t);
      out.fresh = freshCount;
      postMessage({type: "result", id: m.id, out});
    } else if (m.type === "confirm") {
      postMessage({type: "result", id: m.id, out: JSON.parse(bridge.confirm(JSON.stringify(m.rows)))});
    }
  } catch (err) {
    currentKey = "";
    postMessage({type: "error", id: m.id, message: String(err.message || err).split("\n").slice(-3).join(" ")});
  }
};
