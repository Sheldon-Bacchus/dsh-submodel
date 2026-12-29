# 派活模型设置 · Subagent model settings

**给多个套餐排好备选，给不同任务挑对模型。** `dsh-swarm-system` 是 DeepSeek Harness（DSH）的多渠道、多模型路由插件，只管派给子代理的工作。

**Give your plans a backup and pick the right model for each job.** `dsh-swarm-system` is a multi-provider, multi-model routing plugin for delegated work in DeepSeek Harness (DSH).

- **多套餐接力 · Subscription failover**：同一模型的不同渠道可以排在同一档。开启自动改派后，遇到符合条件的限流等失败时，可尝试同档后续候选，不升档、不用受保护目标。备选渠道会收到任务，也可能收费。插件不管理套餐余额或定时切回。

  Put routes to the same model from different providers in the same tier. When enabled, failover on eligible failures such as rate limits can try later candidates in that tier, without upgrading or using protected targets. The backup provider receives the task and may charge for it. The plugin does not manage subscription balances or switch back on a timer.
- **按特长派活 · Model specialization**：给你认可的模型写上「前端界面」「后端逻辑」「报告写作」等备注，供主模型按任务选择，不是强制绑定。

  Notes such as “frontend UI,” “backend logic,” or “report writing” guide the main model's choices; they are not fixed rules.
- **日常任务降本 · Lower-cost routine work**：测试、检索和资料整理可交给性价比模型；复杂判断和终稿由主模型把关，必要时请专家协助。实际省多少取决于用量、单价和套餐。

  Send tests, searches, and source organization to cost-effective models. Keep complex decisions and final drafts with the main model, with expert help when needed. Savings depend on usage, pricing, and plans.
## 候选版配置 · Release candidate configuration

主分支仍处于开发预览阶段（`1.0.0-rc.1`），首个候选版尚未发布到 npm。候选版发布到 `next` 后，用 `dsh plugin --profile "<你的 profile>" add dsh-swarm-system@next` 试装；正式版发布到 `latest` 后，安装时可省略 `@next`。离线门禁已通过，真实宿主设置页与实机会话验收尚未执行。

The main branch is a development preview (`1.0.0-rc.1`), and the first release candidate is not yet on npm. Once it is published under `next`, try it with `dsh plugin --profile "<your-profile>" add dsh-swarm-system@next`. Omit `@next` after a stable version is published under `latest`. Offline checks passed; the live settings page and real conversations are still unverified.

### `modelPool`：统一模型池 · Unified model pool

五个固定档位：`fast`（速刷）、`work`（主力）、`check`（把关）、`think`（军师）、`rescue`（救火）。在「派活模型设置」中配置，或在 `swarm-system` 的 `config` 中设置 `{ defaultTier, rows, paidBeforeFallback }`。每个 `provider:model` 只允许出现一次。`defaultTier` 缺省为 `work`；`rows` 是有序列表，`[]` 合法，且不会回退到旧组。每行必须填 `provider`、`model`、`tier`；可填 `defaultEffort`（留空用后续默认值）、`preferred` 和 `protected`（默认 `false`）、`note`（最多 120 字符）、`costWeight`（有限正数）。`paidBeforeFallback` 默认 `false`；开启后，首派在合格候选中优先考虑标记 `preferred: true` 的行，不代表价格已核实或保证不收费。

Five fixed tiers: `fast`, `work`, `check`, `think`, and `rescue`. Configure them in Subagent model settings or set `{ defaultTier, rows, paidBeforeFallback }` under the `swarm-system` `config` block. Each `provider:model` can occur only once. `defaultTier` defaults to `work`; `rows` is ordered, and an empty `[]` does not fall back to legacy groups. Each row requires `provider`, `model`, and `tier`. Optional fields are `defaultEffort` (leave empty to use the next applicable default), `preferred` and `protected` (both default to `false`), `note` (up to 120 characters), and `costWeight` (a finite positive number). With `paidBeforeFallback` enabled (default `false`), initial routing prioritizes eligible rows marked `preferred: true`; this neither verifies prices nor guarantees a free route.

角色默认不绑定具体模型；在统一池中，`expertRoles.roles[].defaultTier` 可指定角色档位，否则优先用内置映射：`researcher`、`implementer`、`frontend`、`backend`、`verifier` → `work`；`integrator` → `check`；`planner`、`reviewer` → `think`；`rescue` → `rescue`。自定义角色未指定档位时，兼容映射 `defaultGroup` 的 `executors` / `experts` 为 `work` / `think`。未点名角色的按档位选择使用 `modelPool.defaultTier`。显式档位缺少模型时拒绝；内置 `integrator` 未显式点名档位且无 `check` 行时可回落到 `work`。

Roles do not bind a specific model by default. In the unified pool, `expertRoles.roles[].defaultTier` overrides the built-in mapping: `researcher`, `implementer`, `frontend`, `backend`, and `verifier` → `work`; `integrator` → `check`; `planner` and `reviewer` → `think`; `rescue` → `rescue`. Custom roles without a tier can still use the legacy `defaultGroup` mapping from `executors` / `experts` to `work` / `think`. Tier selection without a role uses `modelPool.defaultTier`. An explicitly requested empty tier is refused. The built-in `integrator` can fall back to `work` when no tier is explicitly requested and `check` has no rows.

### `teamCards`：队形卡片 · Team cards

- `defaults`（默认）：侦察小队、单兵开发、前后端并行队、高危攻坚队。 / `defaults`: Scout Squad, Solo Build, FE/BE Parallel Squad, and High-Risk Strike Team.
- `{ cards: [...] }`：替换内置卡片；`{ cards: [] }` 清空列表。每张卡需要唯一 `id`、`name`、`mode`（`serial` / `partial_parallel` / `parallel`）及非空 `slots`。槽位需要卡内唯一 `slotId` 和 `role`，可选 `count`、`minCount`、`maxCount`、`when`（`always` / `blocked_and_authorized`）、`writeScopes`（相对路径或 `$name` 占位符）及 `blockedBy`（同卡槽位 ID，不得成环）。 / Replaces the presets; `{ cards: [] }` clears the list. A card needs a unique `id`, `name`, `mode` (`serial` / `partial_parallel` / `parallel`), and nonempty `slots`. A slot needs a card-local unique `slotId` and a `role`. It can also have `count`, `minCount`, `maxCount`, `when` (`always` / `blocked_and_authorized`), `writeScopes` (relative paths or `$name` placeholders), and `blockedBy` (acyclic references to other slots on the card).

设置页只预览角色、依赖、写域冲突与保护标记：零激活，不会创建任务或启动子代理。损坏的卡片配置不会静默恢复预设；可显式设回 `teamCards: defaults`。 / The settings page previews roles, dependencies, write-scope conflicts, and protection indicators with zero activation: it creates no tasks or agents. Invalid card settings do not silently restore the presets; set `teamCards: defaults` to restore them explicitly.

### `effortPolicy.protectedTiers`：保护与授权 · Protection and authorization

`protectedTiers` 默认 `['rescue']`，可显式填写不重复的模型档位 ID；`[]` 只取消按模型档位的保护，不会取消其他保护。模型档位与 `low` / `medium` / `high` / `xhigh` / `max` 五档思考强度独立；`protectedEfforts` 默认 `['max']`。路由行的 `protected`、该行配置的强度、角色保护（含默认开启的 `protectRescueRole`）和请求使用的强度也会影响保护判定。受保护首派不默认放行；弹窗确认流程使用绑定当前任务与计划、校验后仅使用一次的 `approvalRef`。点名档位不是用户授权，自动改派不会放行受保护目标或重试 `rescue` 角色。

`protectedTiers` defaults to `['rescue']` and accepts unique model tier IDs. An explicit `[]` removes only tier-based protection. Model tiers are separate from the five reasoning effort levels (`low` / `medium` / `high` / `xhigh` / `max`); `protectedEfforts` defaults to `['max']`. A route row's `protected` flag and configured effort, role protection (including `protectRescueRole`, on by default), and the effort used by the request also affect the decision. Protected targets are not released by default. The confirmation dialog uses a verified, single-use `approvalRef` bound to the task and dispatch plan. Naming a tier is not user approval, and automatic failover never releases protected targets or retries the `rescue` role.

统一池实际派发另需宿主确认 `hostAuthorization: allowed`；`denied` / `unknown` 均停止派发。`legacy` 模式则沿用宿主原生派发权限检查。插件配置不能代替宿主授权；更新宿主允许列表后请新开会话。 / Actual dispatch in unified pool mode separately requires `hostAuthorization: allowed`; `denied` and `unknown` both block it. Legacy mode continues to use the host's native dispatch permission checks. Plugin configuration cannot replace host authorization. Start a new conversation after updating the host allowlist.

### 兼容与回滚 · Compatibility and rollback

省略 `modelPool` 或显式填写 `modelPool: legacy` 时，优先使用已保存的 `modelGroups`，否则使用旧 `executor` / `experts`。设置页切换统一池时保留原配置，并以 `executors` → `work`、`experts` → `think` 生成草稿；重复路由只保留首次出现的行，请检查顺序、备注和强度后再保存。损坏的模型池不会回退到旧组。回滚前备份当前配置，在 `swarm-system` 配置中显式设 `modelPool: legacy`，保留或恢复旧字段，重启 profile 并新开会话验证。不要同一 profile 同时启用 `dsh-swarm-system` 和旧 `dsh-submodel`；两者仅支持隔离 profile 共存，不自动导入或为旧插件键建立别名。

Omit `modelPool` or set `modelPool: legacy` to use saved `modelGroups`, or the old `executor` / `experts` if no groups are saved. Switching in settings keeps the original configuration and seeds a draft with `executors` → `work` and `experts` → `think`. The first occurrence wins for duplicate routes, so review ordering, notes, and efforts before saving. An invalid pool does not fall back to the old groups. To roll back, back up the current config, explicitly set `modelPool: legacy` in the `swarm-system` config, keep or restore the old fields, restart the profile, and verify in a new conversation. Run `dsh-swarm-system` and the old `dsh-submodel` only in separate profiles. There is no automatic import or alias for the old plugin keys.

项目主页、安装说明与更新日志 · Project home, install guide and changelog: [Sheldon-Bacchus/swarm-system](https://github.com/Sheldon-Bacchus/swarm-system)（npm: `dsh-swarm-system`）

基于上游 / Based on [angel291592/dsh-submodel](https://github.com/angel291592/dsh-submodel) (MIT).
