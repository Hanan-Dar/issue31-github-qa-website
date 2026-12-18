// Craeft site kit: an Astro integration that writes dist/_editor/build.json with the branch and
// commit Workers Builds is building (plan/reference/architecture.md, the site kit). The kit reads it through ASSETS,
// and only preview builds ever serve /_editor/*.
// Build info v2: also forgets Astro's content cache when a file the content config imports changed
// (a block's schema in src/sections/schema.ts, say). Astro keys that cache by content.config's own
// text only, so a field added to an imported schema stayed out of pages until their data file
// changed again, in the editor's preview and in builds restoring node_modules/.astro (issue #65).
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BUILD_INFO_VERSION = 2;

const CONFIGS = [
  "src/content.config.ts",
  "src/content.config.mts",
  "src/content.config.js",
  "src/content.config.mjs",
  "src/content/config.ts",
  "src/content/config.mjs",
  "src/content/config.js",
];
const EXTS = ["", ".ts", ".mts", ".js", ".mjs", "/index.ts", "/index.js"];

/** The content config and the site's own files it imports (relative imports, followed), hashed; null without one. */
async function contentConfigHash(root: string): Promise<string | null> {
  let first: string | null = null;
  for (const c of CONFIGS)
    if ((await readFile(path.join(root, c), "utf8").catch(() => null)) !== null) {
      first = path.join(root, c);
      break;
    }
  if (!first) return null;
  const hash = createHash("sha256");
  const seen = new Set<string>();
  const queue = [first];
  while (queue.length && seen.size < 200) {
    const file = queue.shift() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = await readFile(file, "utf8").catch(() => null);
    if (text === null) continue;
    hash.update(`${path.relative(root, file)}\0${text}\0`);
    for (const m of text.matchAll(/(?:from\s*|import\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g)) {
      // "./schema", "./schema.ts", or "./schema.js" written for a .ts file.
      const spec = path.resolve(path.dirname(file), m[1]);
      const tries = [spec, ...EXTS.map((e) => spec.replace(/\.[cm]?js$/, "") + e)];
      for (const p of tries)
        if ((await readFile(p, "utf8").catch(() => null)) !== null) {
          queue.push(p);
          break;
        }
    }
  }
  return hash.digest("hex");
}

/** Forgets Astro's content cache in `dir` (.astro in dev, the cache folder in builds) when the content config's files changed. */
async function forgetStaleContent(root: string, dir: string) {
  const now = await contentConfigHash(root).catch(() => null);
  if (!now) return;
  const marker = path.join(dir, "craeft-content-config.txt");
  const before = await readFile(marker, "utf8").catch(() => null);
  if (before === now) return;
  await rm(path.join(dir, "data-store.json"), { force: true });
  await rm(path.join(dir, "data-store"), { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await writeFile(marker, now);
}

export function editorBuildInfo() {
  return {
    name: "craeft-build-info",
    hooks: {
      "astro:config:setup": async ({ config, command }: { config: { root: URL; cacheDir: URL }; command: string }) => {
        try {
          const root = fileURLToPath(config.root);
          await forgetStaleContent(root, command === "dev" ? path.join(root, ".astro") : fileURLToPath(config.cacheDir));
        } catch {
          // Only a cache: the build goes on as before.
        }
      },
      "astro:build:done": async ({ dir }: { dir: URL }) => {
        const out = new URL("_editor/", dir);
        await mkdir(out, { recursive: true });
        const info = {
          branch: process.env.WORKERS_CI_BRANCH ?? "local",
          commit: process.env.WORKERS_CI_COMMIT_SHA ?? "local",
          builtAt: new Date().toISOString(),
        };
        await writeFile(new URL("build.json", out), JSON.stringify(info));
      },
    },
  };
}
