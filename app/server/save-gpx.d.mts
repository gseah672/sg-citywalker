// Types for save-gpx.mjs (kept in JavaScript so the page's type check needs no Node types).
import type { Plugin } from "vite";

export declare const ROUTE: string;
export declare const FOLDER_LABEL: string;
export declare const ICLOUD_DIR: string;
export declare const MAX_BYTES: number;
export declare function cleanFileName(raw: unknown): string;
export declare function looksLikeGpx(text: string): boolean;
export declare function isOwnPage(remoteAddress: string | undefined, host: string | undefined, origin: string | undefined, port: number): boolean;
export declare class NoICloud extends Error {}
export declare function writeNew(dir: string, name: string, text: string): Promise<string>;
export declare function saveGpxPlugin(dir?: string): Plugin;
