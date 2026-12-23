import { defineConfig } from "vitest/config";

// Tests call the API as `npm run dev:server` would, without a login; auth.test.ts turns it back on.
export default defineConfig({ test: { setupFiles: ["./vitest.setup.ts"], env: { SEEDPLAN_LOCAL: "1", SEEDPLAN_ALLOWED_HOSTS: "" } } });
