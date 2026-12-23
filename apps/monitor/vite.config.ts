import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Deployed under /seedplan/monitor/ next to Seedplan, whose API it reads at /seedplan/api. In dev it proxies /api.
export default defineConfig({
  base: process.env.VITE_BASE ?? "/",
  plugins: [react()],
  server: { port: 5174, strictPort: true, proxy: { "/api": process.env.MONITOR_API ?? "http://127.0.0.1:8787" } },
});
