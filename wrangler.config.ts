import { defineWranglerConfig } from "wrangler/experimental-config";

// Build settings for cf: the wallet is the static files in site/ (made by `npm run build`).
export default defineWranglerConfig({
  "assetsDirectory": "site"
});
