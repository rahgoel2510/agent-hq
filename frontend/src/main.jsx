import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CssBaseline, GlobalStyles, ThemeProvider } from "@mui/material";
import { theme } from "./theme";
import { DataProvider, RouterProvider, ToastProvider, useRoute } from "./store";
import { ConfirmProvider } from "./components/ui";
import Background from "./components/Background";
import Layout from "./components/Layout";
import Overview from "./pages/Overview";
import Agents from "./pages/Agents";
import AgentPage from "./pages/AgentPage";
import Runs from "./pages/Runs";
import RunDetail from "./pages/RunDetail";
import Alerts from "./pages/Alerts";
import Logs from "./pages/Logs";
import Settings from "./pages/Settings";
import Knowledge from "./pages/Knowledge";

function Routes() {
  const { parts } = useRoute();
  const [a, b] = parts;
  if (a === "agents" && b) return <AgentPage key={b} name={b} />;
  if (a === "agents") return <Agents />;
  if (a === "runs" && b) return <RunDetail key={b} id={b} />;
  if (a === "runs") return <Runs />;
  if (a === "knowledge") return <Knowledge />;
  if (a === "alerts") return <Alerts />;
  if (a === "logs") return <Logs />;
  if (a === "settings") return <Settings />;
  return <Overview />;
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <GlobalStyles styles={{ "@keyframes hqpulse": { "0%,100%": { opacity: 1 }, "50%": { opacity: .35 } } }} />
      <ToastProvider>
        <ConfirmProvider>
          <RouterProvider>
            <DataProvider>
              <Background />
              <Layout><Routes /></Layout>
            </DataProvider>
          </RouterProvider>
        </ConfirmProvider>
      </ToastProvider>
    </ThemeProvider>
  </StrictMode>
);
