import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `base` is driven by VITE_BASE so a subpath build needs no remembered CLI flags (see the
// `build:subpath` script). It defaults to the origin root, leaving normal dev/prod builds
// unchanged. When VITE_BASE is set for `vite dev`, the proxy also maps the prefixed API path
// back to the server so the dev experience matches the deployed layout.
const base = process.env.VITE_BASE ?? "/";
const prefix = base.replace(/\/$/, "");

export default defineConfig({
  base,
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true, // the API takes changes only from a page on this port
    proxy: {
      "/api": "http://127.0.0.1:8787",
      ...(prefix
        ? {
            [`${prefix}/api`]: {
              target: "http://127.0.0.1:8787",
              rewrite: (p: string) => p.replace(prefix, ""),
            },
          }
        : {}),
    },
  },
});
