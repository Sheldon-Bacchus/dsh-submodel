# 派活模型设置 · Subagent model settings

**给多个套餐排好备选，给不同任务挑对模型。** `dsh-swarm-system` 是 DeepSeek Harness（DSH）的多渠道、多模型路由插件，只管派给子代理的工作。

**Give your plans a backup and pick the right model for each job.** `dsh-swarm-system` is a multi-provider, multi-model routing plugin for delegated work in DeepSeek Harness (DSH).

- **多套餐接力 · Subscription failover**：同一模型的不同渠道，可以排在同一组。遇到符合条件的限流等失败时，可尝试下一位。5 小时限额只是使用场景，插件不读套餐额度或重置时间。

  Order the same model across providers in one group. Eligible failures such as rate limits can move to the next entry. A 5-hour quota is a use case, not a timer or balance the plugin tracks.
- **按特长派活 · Model specialization**：给你认可的模型写上「前端界面」「后端逻辑」「报告写作」等备注，供主模型按任务选择，不是强制绑定。

  Notes such as “frontend UI,” “backend logic,” or “report writing” guide the main model's choices; they are not fixed rules.
- **日常任务降本 · Lower-cost routine work**：测试、检索和资料整理可交给性价比模型；复杂判断和终稿由主模型把关，必要时请专家协助。实际省多少取决于用量、单价和套餐。

  Send tests, searches, and source organization to cost-effective models. Keep complex decisions and final drafts with the main model, with expert help when needed. Savings depend on usage, pricing, and plans.
- **专家角色与强度保护 · Expert roles and effort protection**：内置 9 个默认角色（规划、研究、实现、前端、后端、整合、审阅、验证、兜底救援），默认不绑定具体模型，可在设置页自由增删、编辑、排序或恢复默认，派活时用 `role` 点名。5 档思考强度 `low` / `medium` / `high` / `xhigh` / `max` 按「显式 > 角色默认 > 模型行默认 > 旧执行器档位 > 模型默认」取档；受保护档位、受保护角色与 `rescue` 的自动改派永不使用，首派需显式 `allow_protected: true` 放行。例外：角色 `protected` 与 `effortPolicy.protectRescueRole` 双开关均关闭时，`rescue` 不再因角色轴受保护（模型档位或请求档位仍可使其受保护），但看护仍永不自动重试 `rescue`。

  Nine built-in default roles (planner, researcher, implementer, frontend, backend, integrator, reviewer, verifier, rescue) bind no model by default; add, edit, reorder or restore them in settings and name one with `role` when delegating. Five effort tiers `low` / `medium` / `high` / `xhigh` / `max` resolve as explicit > role default > model-row default > legacy executor effort > model default. Protected tiers, protected roles and `rescue` are never used for automatic re-dispatch and need an explicit `allow_protected: true` on first dispatch. Exception: with both `role.protected` and `effortPolicy.protectRescueRole` off, `rescue` loses only the role-axis protection (the model or requested tier can still protect it), while the watchdog still never retries `rescue` automatically.

  *以上为未发布契约：已通过离线门禁（L2），真实宿主设置页与实机会话验收（L3）尚未执行。 This is an unreleased contract: offline gates pass (L2); the real host settings page and live conversation acceptance (L3) have not been executed.*

项目主页、安装说明与更新日志 · Project home, install guide and changelog: [Sheldon-Bacchus/swarm-system](https://github.com/Sheldon-Bacchus/swarm-system)（npm: `dsh-swarm-system`）
