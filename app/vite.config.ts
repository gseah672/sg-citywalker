import { defineConfig, loadEnv } from "vite";
import { saveGpxPlugin } from "./server/save-gpx.mjs";

// The page calls /gh/...; Vite forwards it to the local GraphHopper router (localhost only).
export default defineConfig(({ mode }) => {
  // "Save to iPhone folder" is off by default: the page offers "Download GPX" only.
  // To turn it on (macOS with iCloud Drive): put VITE_SAVE_TO_ICLOUD=1 in app/.env.local.
  // It writes the GPX file into iCloud Drive → Hiking routes (dev server only).
  const saveToICloud = loadEnv(mode, ".", "VITE_").VITE_SAVE_TO_ICLOUD === "1";
  return {
    // MapLibre's worker is an ES module.
    worker: { format: "es" },
    plugins: saveToICloud ? [saveGpxPlugin()] : [],
    server: {
      host: "localhost",
      port: 5173,
      strictPort: true,
      proxy: {
        "/gh": { target: "http://localhost:8989", rewrite: (p) => p.replace(/^\/gh/, "") },
      },
    },
  };
});
