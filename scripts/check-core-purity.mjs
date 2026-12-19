import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../packages/core/src/", import.meta.url));
const forbidden = [
  [/\bDate\.now\s*\(/, "Date.now()"],
  [/\bnew\s+Date\s*\(/, "new Date()"],
  [/\bMath\.random\s*\(/, "Math.random()"],
  [/\bprocess\.env\b/, "environment access"],
  [/\bfrom\s+["'](?:node:)?(?:fs|http|https|net|dgram|tls|child_process|worker_threads)(?:\/|["'])/, "I/O import"]
];

function files(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });
}

const violations = [];
for (const file of files(root)) {
  const source = readFileSync(file, "utf8");
  for (const [pattern, label] of forbidden) {
    if (pattern.test(source)) violations.push(`${file}: ${label}`);
  }
}
if (violations.length > 0) {
  console.error(`Core purity violations:\n${violations.join("\n")}`);
  process.exitCode = 1;
} else {
  console.log("Core purity check passed.");
}
