/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" shows "Save to iPhone folder" (set in app/.env.local; off by default). */
  readonly VITE_SAVE_TO_ICLOUD?: string;
}
