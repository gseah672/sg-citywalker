import { defineConfig } from "vite";
import { saveGpxPlugin } from "./server/save-gpx.mjs";

// The page calls /gh/...; Vite forwards it to the local GraphHopper router (localhost only).
export default defineConfig({
  // MapLibre's worker is an ES module.
  worker: { format: "es" },
  // "Save to iPhone folder": writes the GPX file into iCloud Drive → Hiking routes (dev server only).
  plugins: [saveGpxPlugin()],
  server: {
    host: "localhost",
    port: 5173,
    strictPort: true,
    proxy: {
      "/gh": { target: "http://localhost:8989", rewrite: (p) => p.replace(/^\/gh/, "") },
    },
  },
});
