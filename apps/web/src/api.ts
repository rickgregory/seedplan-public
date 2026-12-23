import { ApiClient } from "@seedplan/core";

// Hosted under a path prefix (e.g. /seedplan/) Vite exposes BASE_URL = "/seedplan/"; strip the
// trailing slash so API calls become /seedplan/api/... At the root (base "/") this stays "" —
// no behaviour change for the normal dev/prod build.
export const api = new ApiClient(import.meta.env.BASE_URL.replace(/\/$/, ""));
