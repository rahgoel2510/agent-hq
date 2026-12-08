import { Box } from "@mui/material";
import { motion, useReducedMotion } from "motion/react";
import { C } from "../theme";

/* slow drifting aurora + grid; purely decorative */
export default function Background() {
  const still = useReducedMotion();
  const orb = (color, size, x, y, dx, dy, dur) => (
    <motion.div aria-hidden="true"
      animate={still ? {} : { x: [0, dx, 0], y: [0, dy, 0] }} transition={{ duration: dur, repeat: Infinity, ease: "easeInOut" }}
      style={{ position: "absolute", left: x, top: y, width: size, height: size, borderRadius: "50%", background: `radial-gradient(circle, ${color}, transparent 65%)`, filter: "blur(40px)", opacity: .32 }} />
  );
  return (
    <Box aria-hidden="true" sx={{ position: "fixed", inset: 0, zIndex: 0, pointerEvents: "none", overflow: "hidden", bgcolor: C.bg }}>
      {orb(C.cyan, 620, "-8%", "-14%", 120, 80, 26)}
      {orb(C.violet, 700, "58%", "-20%", -140, 110, 32)}
      {orb(C.magenta, 520, "70%", "62%", -90, -80, 28)}
      {orb("#1d4ed8", 640, "-10%", "60%", 110, -60, 34)}
      <Box sx={{
        position: "absolute", inset: 0, opacity: .5,
        backgroundImage: `linear-gradient(rgba(120,140,255,.05) 1px, transparent 1px), linear-gradient(90deg, rgba(120,140,255,.05) 1px, transparent 1px)`,
        backgroundSize: "44px 44px", maskImage: "radial-gradient(ellipse at 50% 30%, #000 25%, transparent 75%)",
      }} />
      <Box sx={{ position: "absolute", inset: 0, background: "radial-gradient(ellipse at 50% 120%, rgba(5,6,13,0), #05060d 70%)", opacity: .6 }} />
    </Box>
  );
}
