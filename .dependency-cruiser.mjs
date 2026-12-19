export default {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true }
    },
    {
      name: "core-is-standalone",
      severity: "error",
      from: { path: "^packages/core/src", pathNot: "\\.test\\.ts$" },
      to: { path: "^(node:|@weatherping/)" }
    },
    {
      name: "adapters-only-use-core",
      severity: "error",
      from: { path: "^packages/adapters/src" },
      to: { path: "^@weatherping/(?!core)" }
    },
    {
      name: "no-adapter-cross-imports",
      severity: "error",
      from: { path: "^packages/adapters/src/([^/]+)/" },
      to: { path: "^packages/adapters/src/(?!\\1/)" }
    },
    {
      name: "app-only-uses-core-outside-wiring",
      severity: "error",
      from: { path: "^packages/app/src", pathNot: "^packages/app/src/wiring/" },
      to: { path: "^@weatherping/(?!core)" }
    },
    {
      name: "no-unresolved-internal-packages",
      severity: "error",
      from: { path: "^packages/" },
      to: { path: "^@weatherping/", couldNotResolve: true }
    }
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      extensions: [".ts", ".js", ".json"],
      conditionNames: ["import", "require", "node", "default"]
    },
    reporterOptions: { dot: { collapsePattern: "node_modules/[^/]+" } }
  }
};
