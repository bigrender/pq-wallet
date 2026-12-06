import { defineConfig } from "cf/config";

// Assets-only Worker for the wallet: `npm run build && npx cf deploy --profile bigrender`.
// Files come from site/ (wrangler.config.ts). Security headers come from site/_headers (strict CSP, no framing).
export default defineConfig({
  worker: {
    "name": "pq-wallet",
    "domains": ["wallet.shieldagent.net"],
    "assets": {},
    "compatibilityDate": "2026-09-30",
    "observability": { "enabled": false }
  }
});
