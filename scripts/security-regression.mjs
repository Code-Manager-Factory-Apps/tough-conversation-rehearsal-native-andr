import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const root = join(appRoot, "..");
const files = [];
async function walk(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && ![".git", "node_modules", "dist", "target", ".lanes"].includes(entry.name)) await walk(path);
    else if (/\.(?:[cm]?[jt]sx?|rs|json|toml)$/.test(entry.name)) files.push(path);
  }
}
await walk(root);

const failures = [];
for (const path of files) {
  if (path === fileURLToPath(import.meta.url)) continue;
  const source = await readFile(path, "utf8");
  const name = relative(root, path);
  if (/\beval\s*\(/.test(source)) failures.push(`${name}: eval() is prohibited`);
  if (/\b(?:innerHTML|outerHTML)\s*=/.test(source)) failures.push(`${name}: HTML string assignment is prohibited`);
  if (/\b(?:fetch|WebSocket)\s*\(\s*["'`]https?:\/\//.test(source)) failures.push(`${name}: hardcoded remote service URL`);
  if (/\b(?:api[_-]?key|secret|password|token)\s*[:=]\s*["'][^"']{8,}["']/i.test(source)) failures.push(`${name}: possible hardcoded credential`);
}

const sourceText = (await Promise.all(files.map((path) => readFile(path, "utf8")))).join("\n");
if (/\b(?:invoke|convertFileSrc)\s*\(/.test(sourceText)
    && !/typeof window\s*!==\s*["']undefined["']\s*&&\s*["']__TAURI_INTERNALS__["']\s+in\s+window/.test(sourceText)) {
  failures.push("Tauri bridge use found without the required native runtime guard");
}
if (!files.length) failures.push("No source files found to scan");
if (failures.length) {
  console.error("Security regression check failed:\n- " + failures.join("\n- "));
  process.exitCode = 1;
} else {
  console.log(`Security regression check passed (${files.length} source files scanned).`);
}
