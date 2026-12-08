import { alpha, createTheme } from "@mui/material/styles";

export const C = {
  bg: "#05060d", cyan: "#22e6ff", violet: "#a78bfa", magenta: "#ff4fd8", green: "#2bffa3",
  red: "#ff4d6d", amber: "#ffc857", blue: "#6ea8ff", text: "#e2e8ff", dim: "#8a95c0",
  line: "rgba(130,150,255,.14)", line2: "rgba(130,150,255,.26)",
};
export const MONO = '"JetBrains Mono","Cascadia Code",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
export const SANS = '"Inter","Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,sans-serif';
export const STATUS_COLOR = {
  queued: C.dim, in_progress: C.cyan, running: C.cyan, success: C.green, ok: C.green,
  failure: C.red, error: C.red, skipped: C.dim, cancelled: C.amber,
};
export const glass = (strength = 0.6) => ({
  background: `linear-gradient(180deg, rgba(20,25,52,${strength}), rgba(10,13,30,${strength - 0.1}))`,
  backdropFilter: "blur(16px) saturate(140%)",
  border: `1px solid ${C.line}`,
  boxShadow: "inset 0 1px 0 rgba(255,255,255,.05), 0 24px 60px -34px rgba(0,0,0,.95)",
});

export const theme = createTheme({
  palette: {
    mode: "dark",
    primary: { main: C.cyan, contrastText: "#02121a" },
    secondary: { main: C.violet },
    success: { main: C.green }, error: { main: C.red }, warning: { main: C.amber }, info: { main: C.blue },
    background: { default: C.bg, paper: "#0d1126" },
    text: { primary: C.text, secondary: C.dim },
    divider: C.line,
  },
  shape: { borderRadius: 14 },
  typography: {
    fontFamily: SANS, fontSize: 13,
    h4: { fontWeight: 800, letterSpacing: "-.02em" }, h5: { fontWeight: 800, letterSpacing: "-.01em" },
    h6: { fontWeight: 700 }, button: { textTransform: "none", fontWeight: 650, letterSpacing: ".01em" },
    overline: { fontFamily: MONO, letterSpacing: ".22em", fontWeight: 600, fontSize: 10.5, lineHeight: 1.6 },
    caption: { color: C.dim },
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        body: { backgroundColor: C.bg, overflow: "hidden" },
        "::selection": { background: alpha(C.cyan, 0.3) },
        "*::-webkit-scrollbar": { width: 10, height: 10 },
        "*::-webkit-scrollbar-thumb": { background: "rgba(130,150,255,.2)", borderRadius: 10, border: "3px solid transparent", backgroundClip: "padding-box" },
        "@media (prefers-reduced-motion: reduce)": { "*": { animationDuration: "0.01ms !important", transitionDuration: "0.01ms !important" } },
      },
    },
    MuiPaper: { styleOverrides: { root: { backgroundImage: "none" } } },
    MuiCard: { styleOverrides: { root: { ...glass(), borderRadius: 18 } } },
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: { borderRadius: 11 },
        containedPrimary: { background: `linear-gradient(135deg, ${C.cyan}, #7c6bff)`, color: "#020611", boxShadow: `0 0 24px -6px ${alpha(C.cyan, 0.8)}`, "&:hover": { boxShadow: `0 0 32px -2px ${alpha(C.cyan, 0.9)}` } },
        outlined: { borderColor: C.line2, "&:hover": { borderColor: C.cyan, background: alpha(C.cyan, 0.06) } },
      },
    },
    MuiChip: { styleOverrides: { root: { fontFamily: MONO, fontWeight: 600, fontSize: 11, borderRadius: 999 }, outlined: { borderColor: C.line2 } } },
    MuiTooltip: { styleOverrides: { tooltip: { background: "rgba(14,18,40,.96)", border: `1px solid ${C.line2}`, fontSize: 12, backdropFilter: "blur(10px)" } } },
    MuiTextField: { defaultProps: { size: "small", fullWidth: true } },
    MuiSelect: { defaultProps: { size: "small" } },
    MuiOutlinedInput: {
      styleOverrides: {
        root: { background: "rgba(3,5,14,.6)", borderRadius: 11, "& fieldset": { borderColor: C.line2 }, "&.Mui-focused fieldset": { boxShadow: `0 0 0 3px ${alpha(C.cyan, 0.15)}` } },
      },
    },
    MuiDialog: { styleOverrides: { paper: { ...glass(0.92), borderRadius: 20, border: `1px solid ${alpha(C.cyan, 0.3)}` } } },
    MuiTableCell: { styleOverrides: { root: { borderColor: C.line }, head: { fontFamily: MONO, fontSize: 10.5, letterSpacing: ".16em", textTransform: "uppercase", color: C.dim } } },
    MuiTab: { styleOverrides: { root: { textTransform: "none", fontWeight: 600, minHeight: 42 } } },
    MuiSwitch: { defaultProps: { color: "primary" } },
  },
});
