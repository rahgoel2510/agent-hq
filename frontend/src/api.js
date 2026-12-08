let tokenPrompt = null;
function askToken() {
  if (!tokenPrompt) {
    tokenPrompt = Promise.resolve().then(() => {
      const t = window.prompt("HQ access token");
      if (t) localStorage.setItem("hq_token", t);
      return !!t;
    }).finally(() => setTimeout(() => { tokenPrompt = null }, 1500));
  }
  return tokenPrompt;
}

export async function api(path, opts = {}) {
  const headers = { "x-hq-token": localStorage.getItem("hq_token") || "" };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(path, { ...opts, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  if (r.status === 401) { if (await askToken()) return api(path, opts); throw new Error("unauthorized") }
  if (!r.ok) {
    let m = await r.text();
    try { const j = JSON.parse(m); m = j.detail ?? m } catch { /* plain text */ }
    if (Array.isArray(m)) m = m.map(e => `${(e.loc || []).slice(1).join(".")}: ${e.msg}`).join("; ");
    throw new Error(typeof m === "string" ? m : JSON.stringify(m));
  }
  const ct = r.headers.get("content-type") || "";
  return ct.includes("json") ? r.json() : r.text();
}
export const get = p => api(p);
export const put = (p, b) => api(p, { method: "PUT", body: b });
export const post = (p, b) => api(p, { method: "POST", body: b ?? {} });
export const del = p => api(p, { method: "DELETE" });

export async function download(path, name) {
  const r = await fetch(path, { headers: { "x-hq-token": localStorage.getItem("hq_token") || "" } });
  if (!r.ok) throw new Error(`download failed: ${r.status}`);
  saveBlob(await r.blob(), name);
}
export function saveBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* formatting */
export const ms = v => v >= 1000 ? (v / 1000).toFixed(1) + "s" : Math.round(v || 0) + "ms";
export const num = n => n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(Math.round(n || 0));
export const bytes = n => n == null ? "n/a" : n >= 1 << 30 ? (n / (1 << 30)).toFixed(2) + " GiB" : n >= 1 << 20 ? (n / (1 << 20)).toFixed(1) + " MiB" : (n / 1024).toFixed(0) + " KiB";
export const ago = t => { if (!t) return "never"; const s = Math.max(0, Date.now() / 1000 - t); return s < 60 ? Math.round(s) + "s ago" : s < 3600 ? Math.round(s / 60) + "m ago" : s < 86400 ? Math.round(s / 3600) + "h ago" : Math.round(s / 86400) + "d ago" };
export const dur = s => s < 60 ? s + "s" : s < 3600 ? Math.floor(s / 60) + "m" : s < 86400 ? Math.floor(s / 3600) + "h " + Math.floor(s % 3600 / 60) + "m" : Math.floor(s / 86400) + "d " + Math.floor(s % 86400 / 3600) + "h";
export const fmtDur = s => s < 1 ? Math.round(s * 1000) + "ms" : s < 60 ? s.toFixed(1) + "s" : Math.floor(s / 60) + "m " + Math.round(s % 60) + "s";
export const clock = t => new Date(t * 1000).toTimeString().slice(0, 8);
export const clip = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n) + "…" : s };
export const RS = s => ({ running: "in_progress", ok: "success", error: "failure" }[s] || s);
export const EXP = x => "${{ " + x + " }}";
