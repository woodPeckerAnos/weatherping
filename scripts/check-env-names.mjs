import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

// 环境变量名的唯一真源是仓库根的 env-names.json。这里做三件事：
// 1) 契约自洽；2) 各 consumer 的常量与契约逐项一致；3) 其它源码里不再出现 WEATHERPING_* 字面量。
// 用 tsx 运行（depcheck 里已配置），这样可以直接 import server 的 env.ts。

const root = fileURLToPath(new URL("../", import.meta.url));
const contract = JSON.parse(readFileSync(join(root, "env-names.json"), "utf8"));
const { names, consumers, literalExceptions = [] } = contract;
const violations = [];

// 1) 契约自洽：名字格式、唯一性，consumer 引用的逻辑名必须存在。
const seen = new Map();
for (const [key, name] of Object.entries(names)) {
  if (!/^WEATHERPING_[A-Z0-9_]+$/.test(name)) violations.push(`env-names.json: names.${key} = ${JSON.stringify(name)} 不符合 WEATHERPING_* 格式`);
  if (seen.has(name)) violations.push(`env-names.json: names.${key} 与 names.${seen.get(name)} 重复使用了 ${name}`);
  seen.set(name, key);
}
for (const [id, consumer] of Object.entries(consumers)) {
  const keys = consumer.export ? consumer.uses : Object.values(consumer.exports);
  for (const key of keys) {
    if (!(key in names)) violations.push(`env-names.json: consumer "${id}" 引用了未定义的逻辑名 "${key}"`);
  }
}

// 2) 各 consumer 的常量与契约逐项一致。
for (const [id, consumer] of Object.entries(consumers)) {
  const module = await import(pathToFileURL(join(root, consumer.module)).href);
  if (consumer.export) {
    const expected = Object.fromEntries(consumer.uses.map((key) => [key, names[key]]));
    if (!isDeepStrictEqual(module[consumer.export], expected)) {
      violations.push(`${consumer.module}: ${consumer.export} 与契约不一致\n  实际 ${JSON.stringify(module[consumer.export])}\n  期望 ${JSON.stringify(expected)}`);
    }
    continue;
  }
  for (const [exportName, key] of Object.entries(consumer.exports)) {
    if (module[exportName] !== names[key]) {
      violations.push(`${consumer.module}: ${exportName} = ${JSON.stringify(module[exportName])}，契约要求 ${JSON.stringify(names[key])}`);
    }
  }
  void id;
}

// 3) 其它源码里不允许出现 WEATHERPING_* 字面量。
//    扫描范围：各 package 的 src（不含测试）与 DSH bundle 的 js/yaml（不含测试、locale、素材、构建脚本和生成文件）。
const allowed = new Set([
  "env-names.json",
  ...Object.values(consumers).map((consumer) => consumer.module),
  ...literalExceptions.map((entry) => entry.path)
]);
const inScope = (path) =>
  (/^packages\/[^/]+\/src\/.+\.(ts|js)$/.test(path) && !/\.test\.ts$/.test(path)) ||
  (/^integrations\/dsh\/[^/]+\/.+\.(js|mjs|yml|yaml)$/.test(path) &&
    !/(^|\/)(test|locale|assets|scripts|node_modules)\//.test(path) &&
    !/\/client(\.template)?\.js$/.test(path));

function* files(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else yield path;
  }
}

for (const scope of ["packages", join("integrations", "dsh")]) {
  for (const file of files(join(root, scope))) {
    const path = file.slice(root.length).split(sep).join("/");
    if (!inScope(path) || allowed.has(path)) continue;
    for (const match of readFileSync(file, "utf8").matchAll(/\bWEATHERPING_[A-Z0-9_]+\b/g)) {
      violations.push(`${path}: 出现魔法变量名 ${match[0]}（名字只在 env-names.json 定义，源码应引用常量）`);
    }
  }
}

if (violations.length > 0) {
  console.error(`env-names check failed:\n${violations.join("\n")}`);
  process.exitCode = 1;
} else {
  console.log(`env-names check passed (${Object.keys(names).length} names, ${Object.keys(consumers).length} consumers).`);
}
