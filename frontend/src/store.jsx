import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Alert, Box } from "@mui/material";
import { AnimatePresence, motion } from "motion/react";
import { get } from "./api";
import { glass } from "./theme";

/* ---------- live data polled for every page ---------- */
const DataCtx = createContext(null);
export function DataProvider({ children }) {
  const [d, setD] = useState({ ready: false, health: {}, sys: {}, stats: [], ts: [], agents: [], firing: [], events: [], error: null });
  const ev = useRef({ after: 0, list: [] });
  const busy = useRef(false);
  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const after = ev.current.after;
      const [health, sys, stats, ts, agents, firing, events] = await Promise.all([
        get("/api/health"), get("/api/system"), get("/api/stats?minutes=60"), get("/api/timeseries?minutes=60"),
        get("/api/agents"), get("/api/alerts?state=firing"), get(`/api/events?after=${after}&limit=${after ? 200 : 500}`),
      ]);
      if (events.length) { ev.current.list = ev.current.list.concat(events).slice(-1000); ev.current.after = events[events.length - 1].id }
      setD({ ready: true, health, sys, stats: stats.agents, ts, agents, firing, events: ev.current.list, error: null, at: Date.now() });
    } catch (e) {
      setD(p => ({ ...p, error: e.message }));
    } finally { busy.current = false }
  }, []);
  useEffect(() => { refresh(); const t = setInterval(refresh, 3000); return () => clearInterval(t) }, [refresh]);
  return <DataCtx.Provider value={{ ...d, refresh }}>{children}</DataCtx.Provider>;
}
export const useData = () => useContext(DataCtx);

/* poll an endpoint while a page is open */
export function usePoll(path, ms = 3000, enabled = true) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const reload = useCallback(async () => {
    if (!path) return;
    try { const data = await get(path); setState({ data, error: null, loading: false }) }
    catch (e) { setState(s => ({ ...s, error: e.message, loading: false })) }
  }, [path]);
  useEffect(() => {
    setState({ data: null, error: null, loading: true });
    if (!enabled || !path) return;
    reload();
    if (!ms) return;
    const t = setInterval(reload, ms);
    return () => clearInterval(t);
  }, [reload, ms, enabled, path]);
  return { ...state, reload, setData: data => setState(s => ({ ...s, data })) };
}

/* ---------- toasts ---------- */
const ToastCtx = createContext(() => {});
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((msg, severity = "info") => {
    const id = Math.random();
    setItems(x => [...x.slice(-4), { id, msg, severity }]);
    setTimeout(() => setItems(x => x.filter(i => i.id !== id)), 4800);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <Box sx={{ position: "fixed", right: 20, bottom: 20, zIndex: 2000, display: "flex", flexDirection: "column", gap: 1.2, maxWidth: 440 }} role="status" aria-live="polite">
        <AnimatePresence>
          {items.map(t => (
            <motion.div key={t.id} layout initial={{ opacity: 0, y: 24, scale: .94 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, x: 60 }} transition={{ type: "spring", stiffness: 420, damping: 32 }}>
              <Alert severity={t.severity} variant="outlined" onClose={() => setItems(x => x.filter(i => i.id !== t.id))} sx={{ ...glass(0.92), borderRadius: 3, fontSize: 12.5 }}>{t.msg}</Alert>
            </motion.div>
          ))}
        </AnimatePresence>
      </Box>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

/* ---------- path router (History API) with leave guards ---------- */
const RouteCtx = createContext(null);
const HOME = "/overview";
// Clean URLs: /agents/hello, never #/agents/hello. Old hash links and the bare root are rewritten in place.
const current = () => {
  const { pathname, hash } = window.location;
  if (hash.startsWith("#/")) { window.history.replaceState(null, "", hash.slice(1)); return hash.slice(1) }
  if (pathname === "/" || pathname === "") { window.history.replaceState(null, "", HOME); return HOME }
  return pathname.replace(/\/+$/, "") || HOME;
};
export function RouterProvider({ children }) {
  const [path, setPath] = useState(current);
  const guards = useRef(new Set());
  const last = useRef(path);
  const allowed = () => [...guards.current].every(g => g());
  useEffect(() => {
    const on = () => {
      const next = current();
      // back/forward away from unsaved work: put the URL back and stay
      if (next !== last.current && !allowed()) { window.history.pushState(null, "", last.current); return }
      last.current = next; setPath(next);
    };
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  const navigate = useCallback(p => {
    if (p === last.current) return;
    if (!allowed()) return;
    last.current = p; window.history.pushState(null, "", p); setPath(p);
    window.scrollTo({ top: 0 });
  }, []);
  const addGuard = useCallback(fn => { guards.current.add(fn); return () => guards.current.delete(fn) }, []);
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  return <RouteCtx.Provider value={{ path, parts, navigate, addGuard }}>{children}</RouteCtx.Provider>;
}
export const useRoute = () => useContext(RouteCtx);
export function useLeaveGuard(fn) {
  const { addGuard } = useRoute();
  const ref = useRef(fn); ref.current = fn;
  useEffect(() => addGuard(() => ref.current()), [addGuard]);
  useEffect(() => {
    const h = e => { if (!ref.current()) { e.preventDefault(); e.returnValue = "" } };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, []);
}
