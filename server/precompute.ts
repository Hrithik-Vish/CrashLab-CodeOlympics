import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { collectStats } from "../src/stats.js";

const outputPath = fileURLToPath(
  new URL("./generated/stats.json", import.meta.url),
);
const stats = collectStats(10_000, { maxOps: 200 }, true);

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(stats, null, 2)}\n`, "utf8");
console.log(`Wrote precomputed stats to ${outputPath}`);
