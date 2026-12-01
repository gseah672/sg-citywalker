// Builds app/public/data/elevation.json: a Singapore height grid cut from 2 SRTM tiles (feature 3, climb).
// Usage (from app/): node scripts/build-elevation.mjs ../engine/elevation public/data
// Input: N01E103.hgt and N01E104.hgt (SRTM 3 arc-second, 1201 x 1201 big-endian int16, rows north to south).
// Output: { source, west, north, perDeg, cols, rows, voids, data } where data is base64 Int16 little-endian,
// row 0 = north edge, column 0 = west edge, one cell every 1/perDeg degree.
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [inDir, outDir] = process.argv.slice(2);
if (!inDir || !outDir) {
  console.error("usage: node scripts/build-elevation.mjs <folder with .hgt files> <output folder>");
  process.exit(1);
}

const PER = 1200; // SRTM3 cells per degree
const SIZE = 1201; // samples per tile side (the edges overlap the next tile)
const VOID = -32768;
// Singapore with a small margin, in whole cells: west 103.59, north 1.48, east 104.10, south 1.15.
const W = 103.59 * PER, N = 1.48 * PER, E = 104.1 * PER, S = 1.15 * PER;
const west = Math.round(W), north = Math.round(N);
const cols = Math.round(E) - west + 1, rows = north - Math.round(S) + 1;

const tiles = new Map();
function tile(latDeg, lonDeg) {
  const name = `N${String(latDeg).padStart(2, "0")}E${String(lonDeg).padStart(3, "0")}.hgt`;
  if (!tiles.has(name)) {
    const path = join(inDir, name);
    const st = statSync(path); // check before reading, so a wrong file is never loaded
    if (!st.isFile() || st.size !== SIZE * SIZE * 2) throw new Error(`${name}: not a ${SIZE * SIZE * 2}-byte file`);
    const buf = readFileSync(path);
    if (buf.length !== SIZE * SIZE * 2) throw new Error(`${name}: ${buf.length} bytes, expected ${SIZE * SIZE * 2}`);
    tiles.set(name, buf);
  }
  return tiles.get(name);
}

const grid = new Int16Array(cols * rows);
let voids = 0;
for (let r = 0; r < rows; r++) {
  const gr = north - r; // latitude x PER
  const latDeg = Math.floor((gr - 1) / PER); // a row on a whole degree belongs to the tile below it
  const tr = (latDeg + 1) * PER - gr;
  for (let c = 0; c < cols; c++) {
    const gc = west + c; // longitude x PER
    const lonDeg = Math.min(Math.floor(gc / PER), 104);
    const tc = gc - lonDeg * PER;
    const v = tile(latDeg, lonDeg).readInt16BE((tr * SIZE + tc) * 2);
    if (v === VOID) voids++;
    grid[r * cols + c] = v;
  }
}

// Fill voids with the mean of the filled neighbours, repeating until none is left.
for (let left = voids, pass = 0; left > 0 && pass < 1000; pass++) {
  const next = grid.slice();
  left = 0;
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] !== VOID) continue;
    const r = Math.floor(i / cols), c = i % cols;
    let sum = 0, n = 0;
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const rr = r + dr, cc = c + dc;
      if (rr < 0 || rr >= rows || cc < 0 || cc >= cols) continue;
      const v = grid[rr * cols + cc];
      if (v !== VOID) { sum += v; n++; }
    }
    if (n) next[i] = Math.round(sum / n); else left++;
  }
  grid.set(next);
}

// Refuse to write a grid that still has voids or heights Singapore cannot have (Bukit Timah is 164 m).
let min = Infinity, max = -Infinity, left = 0;
for (const v of grid) { if (v === VOID) { left++; continue; } if (v < min) min = v; if (v > max) max = v; }
if (left || min < -100 || max > 300) {
  console.error(`elevation.json NOT written: ${left} voids left, heights ${min} to ${max} m (expected -100 to 300)`);
  process.exit(1);
}

const out = {
  source: "NASA SRTM 3 arc-second (public domain), tiles N01E103 and N01E104 from srtm.kurviger.de/SRTM3",
  west: west / PER, north: north / PER, perDeg: PER, cols, rows, voids,
  data: Buffer.from(grid.buffer).toString("base64"),
};
writeFileSync(join(outDir, "elevation.json"), JSON.stringify(out));
console.log(`elevation.json: ${cols} x ${rows} cells, ${voids} voids filled, heights ${min} to ${max} m`);
