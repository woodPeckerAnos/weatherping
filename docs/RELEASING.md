# 发布指南（npm）

本文描述 WeatherPing 当前的正式分发流程：**发布 5 个 npm 包（全部在 `@weatherping` scope 下）**，Git tag / GitHub Release 作为版本锚点；如果需要让 DSH「插件 → 发现」页能搜索到，再额外托管一份插件索引 JSON。

> 当前 DSH（`0.4.0-rc.1`）没有统一内置第三方插件市场。「发现」页属于实验性的 **自定义插件索引** bundle，默认关闭；官方内置的 Official 列表编译在 DSH 安装包中，外部仓库无法通过改自己的配置进入。因此**把包发到 npm 就是第三方发布的主链路**，插件索引是可选的“目录页”。

---

## 1. 发什么、不发什么

公开发布固定为以下 **5 个包**，版本号保持一致：

| 包名 | 目录 | 说明 |
| :--- | :--- | :--- |
| `@weatherping/server` | `packages/server` | **唯一从 `packages/` 发布的包**。自带 `weatherping` CLI 与 Node API；发布产物通过 `tsdown` **内联了 `core` / `adapters` / `app`**，外部依赖只有 `yaml`、`zod`、`@modelcontextprotocol/sdk` |
| `@weatherping/dsh-mcp` | `integrations/dsh/weatherping-mcp` | DSH 原子插件：托管/复用 daemon 并挂载 MCP 工具；依赖 `@weatherping/server` |
| `@weatherping/dsh-notifier` | `integrations/dsh/weatherping-notifier` | DSH 原子插件：桌面通知与 SSE 中继 |
| `@weatherping/dsh-ui` | `integrations/dsh/weatherping-ui` | DSH 原子插件：动态天气球与扁平会话 UI |
| `@weatherping/dsh` | `integrations/dsh/weatherping` | **聚合包**（纯 YAML Bundle），依赖上述 3 个原子插件；用户装它一个即可装齐完整 DSH 体验 |

不发布：
- `@weatherping/core`、`@weatherping/adapters`、`@weatherping/app` 都已标记 `"private": true`，它们的代码在 `pack` / `publish` 时被打进 `@weatherping/server`，不会以独立 npm 包形式出现。
- 仓库根 `package.json`（`private: true`）也不发布。

### 构建机制（避免本地与发布互相污染）

- **本地开发**：根 `pnpm build` 仍然只做 `weatherping-ui` 的 `client.js` 内联 + `tsc -b` 输出 `packages/*/dist`；所有 workspace 包通过**包根**软链接互相引用（`exports` 指向 `./dist/...`）。因此干净克隆只要 `pnpm install && pnpm build` 就能跑测试和本地 DSH 目录安装，不需要任何额外的 `dist/package.json`。
- **server 发布产物**：`packages/server/package.json` 配置了 `publishConfig.directory: "release-dist"` 且 `linkDirectory: false`，并在 `prepack` 钩子自动执行 `node scripts/build-release.mjs`：
  - 用 `tsdown` 打包 `src/index.ts` 与 `src/cli.ts` 到 `release-dist/`（`@weatherping/*` 强制内联，npm 依赖外置）；
  - 生成自包含的 `index.d.ts`（同样内联了内部包的类型，不会 import 未发布的 `@weatherping/core` 等）；
  - 写出 `release-dist/package.json`（依赖只含外部 npm 包）并复制 `README.md` 与根 `LICENSE`。
- **版本号改写**：插件包之间的 `workspace:*` 依赖在 `pnpm pack` / `pnpm publish` 时自动改写为精确版本号（如 `1.0.0`），发布的 `package.json` 不会残留 `workspace:`。

---

## 2. 一次性前置准备

1. **npm 账号与 `@weatherping` scope 权限**
   - 确认 `weatherping` 这个 npm 组织/scope 由你的账号拥有（若尚未存在，先到 <https://www.npmjs.com/> 用有权限的账号创建 `weatherping` Organization，或确认它是你的个人 scope）。
   - 本机登录：`npm login`。检查：`npm whoami`、`npm org ls weatherping`（组织成员或有写权限的 maintainer 才能发 scoped 包）。
   - 5 个包都已配置 `"publishConfig": { "access": "public" }`（`@weatherping/server` 在外层 `package.json` 配了 `access: public`），脚本也显式传 `--access public`，避免 scoped 包被当成私有包发布（免费账号发私有 scoped 包会 402）。
2. **Git 与 GitHub**
   - 已配置远程 `origin`（当前为 `git@github.com:woodPeckerAnos/weatherping.git`）。
   - 正式发布前把要发布的代码提交并推送到 `main`：发布脚本默认要求**干净 Git 工作树**（不加 `--no-git-checks`），`pnpm publish` 自身也会检查分支/脏树。
3. **运行环境**
   - Node.js `>= 22`、`pnpm@12.18.0`。
   - 提示说明：`pnpm install` 时出现的 `Agent skills awaiting approval: tsdown` 是 pnpm 12 对 `tsdown` 包内附带 AI Agent skills 的安全提示，与 JS 打包执行无关；发布不需要也不建议为了消除提示去批准来源未审查的 skills。

---

## 3. 每次发布的标准流程

### Step 1：统一修改 5 个包的版本号

把以下 5 个文件里的 `"version"` 改成同一个 SemVer（例如 `1.0.0` → `1.0.1`，首次发布可保持 `1.0.0`）：

- `packages/server/package.json`
- `integrations/dsh/weatherping-mcp/package.json`
- `integrations/dsh/weatherping-notifier/package.json`
- `integrations/dsh/weatherping-ui/package.json`
- `integrations/dsh/weatherping/package.json`

然后同步锁文件元数据：

```bash
pnpm install --lockfile-only
```

> 发布脚本和打包校验都会强制检查这 5 个包版本一致，并且聚合包内对三个原子包的依赖会被转成该精确版本，避免版本错配。

### Step 2：跑完整质量门禁

```bash
pnpm check
```

涵盖 `typecheck`、`depcheck`（含 core 纯度与 env-names 契约）、全部 workspace 单测、DSH 插件测试、UI 测试/语法检查与端到端测试。

### Step 3：本地打包并自动校验（不触碰 npm）

```bash
pnpm release:pack
# 默认输出到 .tmp/release-packages/；也可指定目录：
# pnpm release:pack -- --out /tmp/weatherping-tarballs
```

该命令按 `server → mcp / notifier / ui → dsh` 顺序执行 `pnpm pack`（自动触发 server 的 `prepack` 自包含构建），并逐个检查 tarball：

- 不含 `private: true`、不残留 `workspace:`；
- 不依赖未发布的 `@weatherping/core`、`adapters`、`app`；
- `@weatherping/server` 的依赖只有外部 npm 包，且包含 `index.js` / `cli.js` / `index.d.ts`；
- 4 个插件包都带 `engines.dsh`、`dsh.bundle.patch`、`icon.svg`、`locale/en.json`、`locale/zh.json` 并导出 `./locale/*.json`；
- 聚合包与 mcp 的内部依赖已改写为当前精确版本号，且没有测试文件混入。

### Step 4：提交并模拟发布（dry-run）

```bash
git add -A
git commit -m "chore(release): v1.0.0"
git push origin main

pnpm release:dry-run
```

`dry-run` 会对 5 个包依次执行 `pnpm publish --dry-run --access public`（运行 `prepack`、检查 git 状态、不实际上传）。如果只是想在不提交的情况下先看 dry-run 输出，可显式加 `--no-git-checks`（真实发布不建议跳过 Git 检查）：

```bash
pnpm release:dry-run -- --no-git-checks
```

### Step 5：真实发布到 npm

```bash
pnpm release:publish
```

`release:publish` 按以下顺序自动执行，任何一步失败都会中止后续包的上传：

1. 校验 5 个包版本一致；
2. 检查 Git 工作树干净（可用 `-- --no-git-checks` 显式覆盖）；
3. 执行 `npm whoami` 确认已登录；
4. **预检 npm registry**：查询待发布包的 `name@version` 均返回 404（尚未公开发布）；查询遇到非 404 网络错误也会中止（注意：**已暂存但未批准**的版本在公开 registry 仍显示 404，脚本会通过 `--skip` 由你明确跳过）；
5. 运行 `pnpm check`（已通过的话可加 `-- --skip-check` 跳过）；
6. 按拓扑顺序逐个执行 `pnpm publish --access public --embed-readme`：
   1. `@weatherping/server`
   2. `@weatherping/dsh-mcp`
   3. `@weatherping/dsh-notifier`
   4. `@weatherping/dsh-ui`
   5. `@weatherping/dsh`
   - `readmeFilename` 与 `--embed-readme` 双保险：pnpm 上传时虽会自动把 `README.md` 正文放进 `readme` 字段（`--embed-readme` 可提前放进打包清单），但**不会写 `readmeFilename`**。缺了它 registry 会把顶层 `readmeFilename` 记为 `""`，导致 npm 网页 Readme 页签空白。因此 5 个包的 `package.json` 都显式声明了 `"readmeFilename": "README.md"`，并由 `release:pack` 强制校验。
   - 不开启 `--publish-wait-timeout`（pnpm 默认是 `0` 即不等待）：避免 CDN 延迟或 npm 暂存发布导致“上传已受理但查不到”的假超时。npm 上传包时也不要求被依赖的版本当时已可下载。
7. 如果 npm 账号开启了 2FA 且提示输入一次性验证码（OTP），按提示输入即可。**如果包被 npm 放入 Staged Packages（暂存区），脚本跑完后还需要人工 2FA 审批才会公开**，见下一节。

可选参数（放在 `--` 之后传给脚本）：
- `--skip-check`：跳过第 5 步的 `pnpm check`；
- `--skip <pkg1,pkg2>`：跳过已上传/已暂存的包（支持短名 `server` 或全名 `@weatherping/server`，逗号分隔）；
- `--no-git-checks`：显式跳过干净工作树检查；
- `--registry <url>`：指定 registry（默认走本机 npm 配置，公开分发应为 `https://registry.npmjs.org/`）。

### Step 5.5：处理 npm 暂存发布（Staged Packages，2FA 审批）

npm 在账号开启 **2FA（auth-and-writes）** 且上传凭证未在同一请求里完成 2FA 证明时（常见于 Web 登录会话 token 或 bypass-2FA 的 CI token），会把 `publish` 版本**放进暂存区而不是直接公开**。此时你会看到：

- pnpm 打印 `✅ Published package ...`（上传已被受理），但立刻 `npm view` / `npm install` 是 **404**——这不是网络慢，也不是发布失败；
- 首次暂存全新包时，npmjs 包页面可能已经能看到（可能带自动占位版本 `0.0.0-stage`，占位版本本身**没有 README**），但 `1.0.0` 仍在暂存队列里等你批准（因此页面上可能显示 `2 Versions`）。

处理方法：
1. 打开 <https://www.npmjs.com/settings/>你的用户名`/staged-packages`（即账号设置左侧菜单 **Staged Packages**）。例如 `woodpeckeranos` 的地址是 <https://www.npmjs.com/settings/woodpeckeranos/staged-packages>。
2. 等待自动验证（Validating）结束——验证未完成时 `Approve` 按钮是灰的，可刷新页面。
3. 检查包名、版本、文件，然后点 **Approve** 并完成 **2FA** 验证：
   - 支持网页批量批准（`Add to batch` → `Approve (N)`，一次 2FA 通过全部所选版本；如果你的账号已开放批量功能）；
   - 若逐个批准且担心短暂依赖顺序问题：先批 `@weatherping/server`，再批三个原子插件，最后批聚合包 `@weatherping/dsh`（npm 上传本身不校验依赖已存在，审批后版本都在即可）。
4. 批准完成后再跑 `npm view @weatherping/<name>@<version> version` 验证公开可见。

如果暂存版本本身有问题（例如漏了 `readme` 导致 Readme 页为空）：
- 在 **Staged Packages** 里对该暂存版本点 **Reject**——这会直接撤销暂存记录而不发布它，因此**不会占用该版本号**（不像已公开版本 unpublish 后不能重发同号），随后可修复并用同一版本号重新发布。
- 如果你升级本机 npm 到 `>=11.15.0`（官方 `npm stage` 子命令要求），也可以用 `npm stage list` / `npm stage approve <stage-id>` 管理暂存；不升级则用网页审批即可。

Step 6 的公开验证请**在 Staged Packages 审批完成后**再执行。

### Step 6：发布后验证与 GitHub 归档

```bash
for name in server dsh dsh-mcp dsh-notifier dsh-ui; do
  npm view "@weatherping/$name@1.0.0" version
done
```

用隔离的临时 profile 实测从 registry 安装聚合包（不影响你的 `desktop` profile）：

```bash
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile verify add @weatherping/dsh
dsh --profile verify --dump-config
```

确认输出配置里包含 `@weatherping/dsh`、`@weatherping/dsh-mcp`、`@weatherping/dsh-notifier`、`@weatherping/dsh-ui` 四层（或对应插件行），然后可以启动 `dsh --profile verify` 做一次完整体验验证。

最后在 GitHub 打 tag 归档（tag 名与版本一致）：

```bash
git tag v1.0.0
git push origin v1.0.0
```

可在 GitHub 网页上基于 `v1.0.0` 创建 **Release**，贴上本版变更摘要；也可以把 `pnpm release:pack` 产出的 5 个 `.tgz` 挂到 Release 附件里供离线用户下载（离线同时安装多个包时需一起传给 `dsh plugin add`，因为聚合包仍按版本号声明内部依赖）。

---

## 4. 用户侧安装方式（与发布结果对应）

发布后 README 中的安装命令即可直接用：

- **聚合包（推荐，二选一）**：`dsh plugin --profile <name> add @weatherping/dsh`，或 Desktop **Plugins → Add plugin** 填 `@weatherping/dsh`。
- **三个原子包**：`dsh plugin --profile <name> add @weatherping/dsh-mcp @weatherping/dsh-notifier @weatherping/dsh-ui`。
- **独立服务 / CLI**：`npm install -g @weatherping/server` 后运行 `weatherping serve`。

> 提醒：Desktop 的 `desktop` profile 由 Electron 独占管理，外部 `dsh plugin --profile desktop ...` 会被拒绝；Desktop 用户走 **Plugins** 界面或 Agent `plugin_manager` 安装即可。npm 源安装后 DSH 能按 registry 检查更新；聚合包与原子包不要混装（行 `id` 重叠会后写覆盖）。

---

## 5. 可选：发布自定义插件索引（让「发现」页可浏览）

如果你的用户希望直接在 **插件 → 发现** 里搜索安装，而不只是手填包名，可以额外发布一个静态索引：

1. 用户先开启 **插件 → 实验性插件 → 自定义插件索引**，然后在 **发现 → 添加索引源** 填你的索引 URL。
2. 索引就是一个放在 HTTPS 静态托管（GitHub Pages、对象存储等）上的 `index.json`（**最终 URL 直接返回 200，不能跳转；无用户名密码或 `#`**）。把图标放在旁边的 `icons/` 目录，用相对路径引用最省事。
3. 最小示例（实际发布时把 `publishTimestamp` 改成真实发布时间的 Unix 秒）：

```json
{
  "format": 1,
  "title": { "en": "WeatherPing plugins", "zh": "WeatherPing 天气插件" },
  "plugins": [
    {
      "name": "@weatherping/dsh",
      "title": { "en": "WeatherPing", "zh": "WeatherPing 天气助手" },
      "description": { "en": "All-in-one WeatherPing DSH bundle", "zh": "WeatherPing 一体化 DSH 聚合插件" },
      "icon": "icons/weatherping.svg",
      "repository": {
        "url": "https://github.com/woodPeckerAnos/weatherping",
        "directory": "integrations/dsh/weatherping"
      },
      "versions": [
        {
          "version": "1.0.0",
          "publishTimestamp": 1790476800,
          "source": { "type": "npm" },
          "engines": { "dsh": "^0.3.0-rc.4 || ^0.4.0-0" }
        }
      ]
    }
  ]
}
```

4. 每次发新版后往对应插件的 `versions` 数组里追加新版本记录（保留旧版本可让用户装历史版本），重新上传静态文件即可（DSH 端默认有约 10 分钟缓存，用户在界面里刷新/手动刷新可立即拉新）。
5. 也可以在 DeepSeek Harness 源码仓库中用官方参考生成器自动生成，在输入文本里每行写一个插件包名（`@weatherping/dsh`、`@weatherping/dsh-mcp`、`@weatherping/dsh-notifier`、`@weatherping/dsh-ui`），运行 `pnpm --filter @deepseek-ai/dsh-plugin-market-generator start --input plugins.txt --output site/index.json --title "WeatherPing"`，再把生成的 `site/` 发布到 GitHub Pages。这 4 个插件包都没有 `private: true` 且声明了 `dsh.bundle`，生成器会正常收录；`@weatherping/server` 是供插件依赖的服务端库（不带 `dsh.bundle`），不要放进插件索引列表。

---

## 6. 常见报错速查

| 报错 / 现象 | 原因与处理 |
| :--- | :--- |
| `npm whoami` 报 `ENEEDAUTH` | 未登录 npm；先 `npm login`（沙箱/受限环境若报缓存目录权限错，检查 `~/.npm` 所有者或设 `npm_config_cache` 指向可写目录） |
| 发布返回 `403 Forbidden` 且提示 scope | 当前账号不是 `weatherping` 组织的成员/无发布权限；到 npmjs 组织设置里加权限或换有权限账号 |
| 发布返回 `402 Payment Required` | scoped 包被按私有包发布；确认使用 `pnpm release:publish`（已带 `--access public` 与 `publishConfig.access`） |
| `ERR_PNPM_GIT_UNCLEAN` | 有未提交的改动；先 `git commit`（或明确传 `-- --no-git-checks` 跳过保护） |
| `already exists on the registry` 或 npm `EPUBLISHCONFLICT` | 该版本号已经公开；npm 不允许覆盖同版本，必须把 5 个包版本号一起 bump 后重发（或用 `--skip` 跳过已公开的包） |
| `Cannot publish over previously staged version` / `409` | 同名版本已在 Staged Packages 暂存队列里！不要重复上传；去网页批准（Approve）它，或用 `-- --skip <包名>` 只上传剩余未暂存的包 |
| pnpm 显示已发布但 `npm view` / tarball 仍 404 | 包被放进了 Staged Packages 等待 2FA 批准；去 <https://www.npmjs.com/settings/woodpeckeranos/staged-packages> 查看并 Approve |
| 包页显示 "This package does not have a README"（但 `npm view readme` 有内容） | pnpm 上传清单只带 `readme` 正文、不带 `readmeFilename`，registry 把顶层 `readmeFilename` 置成 `""`，npm 网页因此不渲染。解法：5 个包声明 `"readmeFilename": "README.md"`（脚本 `release:pack` 已强制校验）并配合 `publish` 的 `--embed-readme` 双保险。已发布的旧版本清单不可原地改，需发新版本（如 `1.0.2`）生效 |
| `ERR_PNPM_PUBLISH_AVAILABILITY_TIMEOUT` | 上传已被受理（或已暂存），只是 registry 立即可见性检查超时；**不要重发同版本**，先查公开 registry 和 Staged Packages（新版脚本默认不再开启等待，已避免此误报） |
| 发到一半失败（例如后一个包报错） | 已上传或已暂存的包用 `-- --skip <包1,包2>` 跳过，只重跑剩余包（注意先确认失败那个包是不是其实已进暂存区） |
| 干净克隆后本地 `import '@weatherping/server'` 失败 | 先确认执行过 `pnpm install && pnpm build`（server 本地入口在 `packages/server/dist/index.js`，`linkDirectory` 已设为 `false`，链接的是包根） |
| 安装了聚合包后端口/Token 配置不生效 | 检查是否同时装了原子 `notifier`/`ui` 导致行 `id` 后写覆盖；聚合包与原子包必须二选一 |
