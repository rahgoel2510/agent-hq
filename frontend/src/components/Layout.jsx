import { createContext, useContext, useEffect, useRef, useState } from "react";
import { AppBar, Box, Button, Chip, Dialog, DialogContent, DialogTitle, Divider, Drawer, IconButton, List, ListItemButton, ListItemIcon, ListItemText, Stack, Toolbar, Tooltip, Typography, useMediaQuery } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { motion } from "motion/react";
import Dashboard from "@mui/icons-material/Dashboard";
import SmartToy from "@mui/icons-material/SmartToy";
import PlayCircle from "@mui/icons-material/PlayCircle";
import NotificationsActive from "@mui/icons-material/NotificationsActive";
import Terminal from "@mui/icons-material/Terminal";
import Tune from "@mui/icons-material/Tune";
import Menu from "@mui/icons-material/Menu";
import Add from "@mui/icons-material/Add";
import KeyboardIcon from "@mui/icons-material/Keyboard";
import Shield from "@mui/icons-material/Shield";
import MenuBook from "@mui/icons-material/MenuBook";
import { C, MONO, glass } from "../theme";
import { useData, useRoute } from "../store";
import { Dot } from "./ui";
import AgentDialog from "./AgentDialog";

const NAV = [
  { p: "/overview", label: "Overview", Icon: Dashboard, key: "o" },
  { p: "/agents", label: "Agents & workflows", Icon: SmartToy, key: "a" },
  { p: "/runs", label: "Runs", Icon: PlayCircle, key: "r" },
  { p: "/knowledge", label: "Knowledge (RAG)", Icon: MenuBook, key: "k" },
  { p: "/alerts", label: "Alerts", Icon: NotificationsActive, key: "e" },
  { p: "/logs", label: "Server logs", Icon: Terminal, key: "l" },
  { p: "/settings", label: "Settings", Icon: Tune, key: "s" },
];
const W = 248;

/* lets any page open the agent editor */
const EditorCtx = createContext(() => {});
export const useAgentEditor = () => useContext(EditorCtx);

function Brand() {
  return (
    <Stack direction="row" sx={{ alignItems: "center", gap: 1.3, px: 2.5, height: 64 }}>
      <Box sx={{ position: "relative", width: 30, height: 30 }}>
        <motion.div animate={{ rotate: 360 }} transition={{ duration: 14, repeat: Infinity, ease: "linear" }}
          style={{ position: "absolute", inset: 0, borderRadius: 9, border: `1.5px solid ${C.cyan}`, boxShadow: `0 0 16px ${alpha(C.cyan, .6)}` }} />
        <Box sx={{ position: "absolute", inset: 8, borderRadius: 4, background: `linear-gradient(135deg, ${C.cyan}, ${C.violet})` }} />
      </Box>
      <Box>
        <Typography sx={{ fontWeight: 800, letterSpacing: ".04em", lineHeight: 1 }}>AGENT HQ</Typography>
        <Typography sx={{ fontFamily: MONO, fontSize: 9.5, color: "text.secondary", letterSpacing: ".2em" }}>COMMAND CENTER</Typography>
      </Box>
    </Stack>
  );
}

function NavList({ onPick }) {
  const { parts, navigate } = useRoute();
  const { firing } = useData();
  const active = "/" + (parts[0] || "overview");
  return (
    <List sx={{ px: 1.2 }}>
      {NAV.map(n => {
        const on = active === n.p;
        return (
          <ListItemButton key={n.p} component="a" href={n.p} selected={on} aria-current={on ? "page" : undefined}
            onClick={e => { if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return; e.preventDefault(); navigate(n.p); onPick?.() }}
            sx={{ borderRadius: 2.5, mb: .4, position: "relative", "&.Mui-selected": { bgcolor: alpha(C.cyan, .09), "&:hover": { bgcolor: alpha(C.cyan, .13) } } }}>
            {on && <motion.div layoutId="navglow" style={{ position: "absolute", left: 0, top: 8, bottom: 8, width: 3, borderRadius: 3, background: C.cyan, boxShadow: `0 0 12px ${C.cyan}` }} />}
            <ListItemIcon sx={{ minWidth: 36, color: on ? C.cyan : "text.secondary" }}><n.Icon fontSize="small" /></ListItemIcon>
            <ListItemText primary={n.label} slotProps={{ primary: { fontSize: 13.5, fontWeight: on ? 700 : 500 } }} />
            {n.p === "/alerts" && firing.length > 0 && <Chip size="small" label={firing.length} color="error" sx={{ height: 20 }} />}
            <Typography sx={{ fontFamily: MONO, fontSize: 10, color: alpha(C.dim, .6), ml: 1 }}>g {n.key}</Typography>
          </ListItemButton>
        );
      })}
    </List>
  );
}

function StatusStrip() {
  const { health, sys, firing, error, ready } = useData();
  const provs = health.providers || [];
  return (
    <Stack direction="row" sx={{ gap: 1, alignItems: "center", overflow: "hidden" }}>
      {error && <Chip size="small" color="error" variant="outlined" label="API unreachable" />}
      {ready && provs.map(p => (
        <Tooltip key={p.id} title={p.up ? `${p.label}: ${p.models.length} models${p.free_only ? " · free only" : ""}` : `${p.label}: ${p.error || "down"}`}>
          <Chip size="small" variant="outlined" icon={<Box sx={{ ml: "8px !important", display: "flex" }}><Dot color={p.up ? C.green : C.red} pulse={p.up} /></Box>}
            label={p.id === "local" ? "local" : "openrouter"} sx={{ display: { xs: "none", sm: "inline-flex" } }} />
        </Tooltip>
      ))}
      {ready && <Chip size="small" variant="outlined" label={`${sys.live_runs ?? 0} live`} sx={{ color: sys.live_runs ? C.cyan : "text.secondary", display: { xs: "none", md: "inline-flex" } }} />}
      {ready && firing.length > 0 && <Chip size="small" color="error" label={`${firing.length} firing`} />}
      {ready && sys.free_only && <Tooltip title="Only zero-price OpenRouter models may run"><Chip size="small" variant="outlined" icon={<Shield sx={{ fontSize: 14 }} />} label="free only" sx={{ color: C.green, display: { xs: "none", lg: "inline-flex" } }} /></Tooltip>}
    </Stack>
  );
}

const SHORTCUTS = [["g o", "Overview"], ["g a", "Agents"], ["g r", "Runs"], ["g k", "Knowledge"], ["g e", "Alerts"], ["g l", "Server logs"], ["g s", "Settings"], ["n", "New agent"], ["?", "This help"], ["Esc", "Close dialogs"]];

export default function Layout({ children }) {
  const wide = useMediaQuery("(min-width:1100px)");
  const [mobile, setMobile] = useState(false);
  const [help, setHelp] = useState(false);
  const [editor, setEditor] = useState(null); // {agent} | {agent:null}
  const { navigate, path } = useRoute();
  const g = useRef(0);
  const main = useRef(null);

  useEffect(() => { main.current?.scrollTo?.({ top: 0 }) }, [path]);
  useEffect(() => {
    const h = e => {
      const t = e.target;
      if (e.ctrlKey || e.metaKey || e.altKey || /input|textarea|select/i.test(t.tagName) || t.isContentEditable) return;
      if (document.querySelector(".MuiDialog-root")) return;
      if (e.key === "?") { setHelp(true); return }
      if (e.key === "n") { e.preventDefault(); setEditor({ agent: null }); return }
      if (e.key === "g") { g.current = Date.now(); return }
      if (Date.now() - g.current < 1200) {
        const n = NAV.find(x => x.key === e.key);
        if (n) { navigate(n.p); g.current = 0 }
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [navigate]);

  const drawer = (
    <Box sx={{ height: "100%", display: "flex", flexDirection: "column" }}>
      <Brand />
      <Box sx={{ px: 2, pb: 1.5 }}>
        <Button fullWidth variant="contained" startIcon={<Add />} onClick={() => { setEditor({ agent: null }); setMobile(false) }}>New agent</Button>
      </Box>
      <NavList onPick={() => setMobile(false)} />
      <Box sx={{ flex: 1 }} />
      <Divider />
      <Button onClick={() => setHelp(true)} startIcon={<KeyboardIcon />} sx={{ m: 1.5, justifyContent: "flex-start", color: "text.secondary" }}>Keyboard shortcuts</Button>
    </Box>
  );
  const paper = { width: W, ...glass(.7), borderRight: `1px solid ${C.line}`, borderTop: 0, borderBottom: 0, borderLeft: 0, borderRadius: 0 };

  return (
    <EditorCtx.Provider value={agent => setEditor({ agent: agent || null })}>
      <Box sx={{ display: "flex", height: "100vh", position: "relative", zIndex: 1 }}>
        {wide
          ? <Drawer variant="permanent" slotProps={{ paper: { sx: paper } }} sx={{ width: W, flex: "none" }}>{drawer}</Drawer>
          : <Drawer open={mobile} onClose={() => setMobile(false)} slotProps={{ paper: { sx: paper } }}>{drawer}</Drawer>}
        <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
          <AppBar position="static" elevation={0} sx={{ ...glass(.5), borderRadius: 0, borderTop: 0, borderLeft: 0, borderRight: 0 }}>
            <Toolbar sx={{ gap: 1.5, minHeight: "60px !important" }}>
              {!wide && <IconButton edge="start" aria-label="Open navigation" onClick={() => setMobile(true)}><Menu /></IconButton>}
              {!wide && <Typography sx={{ fontWeight: 800 }}>AGENT HQ</Typography>}
              <Box sx={{ flex: 1 }} />
              <StatusStrip />
              <Tooltip title="Keyboard shortcuts (?)"><IconButton aria-label="Keyboard shortcuts" onClick={() => setHelp(true)}><KeyboardIcon fontSize="small" /></IconButton></Tooltip>
            </Toolbar>
          </AppBar>
          <Box ref={main} component="main" sx={{ flex: 1, overflow: "auto", px: { xs: 2, md: 3.5 }, py: 3 }}>
            <motion.div key={path.split("/")[1]} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .3 }}>
              <Box sx={{ maxWidth: 1600, mx: "auto" }}>{children}</Box>
            </motion.div>
          </Box>
        </Box>
      </Box>
      <Dialog open={help} onClose={() => setHelp(false)} maxWidth="xs" fullWidth>
        <DialogTitle>Keyboard shortcuts</DialogTitle>
        <DialogContent>
          {SHORTCUTS.map(([k, d]) => (
            <Stack key={k} direction="row" sx={{ justifyContent: "space-between", py: .8, borderBottom: `1px solid ${C.line}` }}>
              <Typography>{d}</Typography>
              <Box component="kbd" sx={{ fontFamily: MONO, fontSize: 12, px: 1, py: .2, borderRadius: 1.5, border: `1px solid ${C.line2}`, bgcolor: alpha(C.blue, .08) }}>{k}</Box>
            </Stack>
          ))}
        </DialogContent>
      </Dialog>
      {editor && <AgentDialog agent={editor.agent} onClose={() => setEditor(null)} />}
    </EditorCtx.Provider>
  );
}
