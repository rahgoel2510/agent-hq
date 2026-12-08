import { useRef } from "react";
import { Box, Tooltip } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { C, MONO } from "../theme";

const LH = 20;

/* plain textarea with a line-number gutter that marks lines with errors */
export default function YamlEditor({ value, onChange, errors = [], minRows = 18, onSave }) {
  const ta = useRef(null);
  const gut = useRef(null);
  const lines = value.split("\n").length;
  const bad = new Map();
  for (const e of errors) if (e.line) bad.set(e.line, [...(bad.get(e.line) || []), e.msg]);
  const rows = Math.max(minRows, lines + 1);

  const onKey = e => {
    if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); onSave?.(); return }
    if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      const t = e.target, s = t.selectionStart, en = t.selectionEnd;
      const next = value.slice(0, s) + "  " + value.slice(en);
      onChange(next);
      requestAnimationFrame(() => { t.selectionStart = t.selectionEnd = s + 2 });
    }
    if (e.key === "Enter") {
      const t = e.target, s = t.selectionStart;
      const lineStart = value.lastIndexOf("\n", s - 1) + 1;
      const indent = value.slice(lineStart, s).match(/^\s*/)[0] + (/:\s*$|:\s*\|\s*$/.test(value.slice(lineStart, s)) ? "  " : /^\s*-\s/.test(value.slice(lineStart, s)) ? "  " : "");
      if (indent) {
        e.preventDefault();
        const next = value.slice(0, s) + "\n" + indent + value.slice(t.selectionEnd);
        onChange(next);
        requestAnimationFrame(() => { t.selectionStart = t.selectionEnd = s + 1 + indent.length });
      }
    }
  };

  return (
    <Box sx={{ display: "flex", borderRadius: 3, border: `1px solid ${errors.length ? alpha(C.red, .5) : C.line2}`, bgcolor: "rgba(2,4,12,.75)", overflowY: "auto", overflowX: "hidden", maxHeight: 620, alignItems: "flex-start", "&:focus-within": { borderColor: C.cyan, boxShadow: `0 0 0 3px ${alpha(C.cyan, .12)}` } }}>
      <Box ref={gut} aria-hidden="true" sx={{ flex: "none", width: 46, py: 1.5, alignSelf: "stretch", userSelect: "none", borderRight: `1px solid ${C.line}`, bgcolor: "rgba(10,14,32,.6)" }}>
        {Array.from({ length: rows }, (_, i) => {
          const msg = bad.get(i + 1);
          const cell = <Box key={i} sx={{ height: LH, lineHeight: `${LH}px`, fontFamily: MONO, fontSize: 11.5, textAlign: "right", pr: 1.2, color: msg ? C.red : i < lines ? alpha(C.dim, .7) : "transparent", bgcolor: msg ? alpha(C.red, .14) : "transparent", fontWeight: msg ? 700 : 400 }}>{i + 1}</Box>;
          return msg ? <Tooltip key={i} title={msg.join("\n")} placement="left" arrow>{cell}</Tooltip> : cell;
        })}
      </Box>
      <Box component="textarea" ref={ta} value={value} spellCheck={false} aria-label="Workflow YAML" rows={rows}
        onChange={e => onChange(e.target.value)} onKeyDown={onKey}
        sx={{ flex: 1, minWidth: 0, resize: "none", border: 0, outline: "none", bgcolor: "transparent", color: C.text, fontFamily: MONO, fontSize: 12.5, lineHeight: `${LH}px`, py: 1.5, px: 1.5, whiteSpace: "pre", overflowX: "auto", overflowY: "hidden", height: rows * LH + 24 + 12, boxSizing: "border-box", pb: "18px", caretColor: C.cyan, tabSize: 2 }} />
    </Box>
  );
}
