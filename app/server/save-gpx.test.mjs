import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NoICloud, cleanFileName, isOwnPage, looksLikeGpx, writeNew } from "./save-gpx.mjs";

test("file names cannot leave the folder", () => {
  assert.equal(cleanFileName("../../etc/passwd"), "etc passwd.gpx");
  assert.equal(cleanFileName("a/b\\c:d.gpx"), "a b c d.gpx");
  assert.equal(cleanFileName("..."), "Hiking route.gpx");
  assert.equal(cleanFileName(null), "Hiking route.gpx");
  assert.equal(cleanFileName("2026-12-06 Coney Island (2).GPX"), "2026-12-06 Coney Island (2).gpx");
  assert.ok(cleanFileName("x".repeat(500)).length <= 84);
  const emoji = cleanFileName("a".repeat(79) + "𝐀𝐁"); // letters outside the 16-bit range
  assert.equal(emoji, "a".repeat(79) + "𝐀.gpx");
  assert.ok(!emoji.includes("�"));
});

test("a name held by an iCloud placeholder counts as taken", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sghp-gpx-"));
  try {
    await writeFile(join(dir, ".a.gpx.icloud"), "placeholder");
    assert.equal(await writeNew(dir, "a.gpx", "new"), "a (2).gpx");
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("only this Mac, this server and its own page may save", () => {
  assert.equal(isOwnPage("127.0.0.1", "localhost:5173", "http://localhost:5173", 5173), true);
  assert.equal(isOwnPage("::1", "localhost:5173", "http://localhost:5173", 5173), true);
  assert.equal(isOwnPage("192.168.1.20", "localhost:5173", "http://localhost:5173", 5173), false); // phone on Wi-Fi
  assert.equal(isOwnPage("127.0.0.1", "evil.example:5173", "http://evil.example:5173", 5173), false); // DNS rebinding
  assert.equal(isOwnPage("127.0.0.1", "localhost:5173", "https://evil.example", 5173), false); // other site
  assert.equal(isOwnPage("127.0.0.1", "localhost:5173", undefined, 5173), false); // no Origin
});

test("body must be a GPX document", () => {
  assert.equal(looksLikeGpx('<?xml version="1.0"?>\n<gpx version="1.1"></gpx>\n'), true);
  assert.equal(looksLikeGpx("<html></html>"), false);
  assert.equal(looksLikeGpx('<?xml version="1.0"?><gpx>'), false);
});

test("never overwrites: a second save gets (2)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sghp-gpx-"));
  try {
    assert.equal(await writeNew(join(dir, "Hiking routes"), "a.gpx", "one"), "a.gpx");
    assert.equal(await writeNew(join(dir, "Hiking routes"), "a.gpx", "two"), "a (2).gpx");
    assert.deepEqual((await readdir(join(dir, "Hiking routes"))).sort(), ["a (2).gpx", "a.gpx"]);
    assert.equal(await readFile(join(dir, "Hiking routes", "a.gpx"), "utf8"), "one");
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("no iCloud Drive: refuses, and makes no folders", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sghp-gpx-"));
  try {
    await assert.rejects(writeNew(join(dir, "com~apple~CloudDocs", "Hiking routes"), "a.gpx", "one"), NoICloud);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true });
  }
});
