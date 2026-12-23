import { createRoot } from "react-dom/client";
import { App } from "./App";
import { LoginGate } from "./components/Login";
import "./style.css";
createRoot(document.getElementById("root")!).render(<LoginGate><App /></LoginGate>);
