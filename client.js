window.__ModuleLoader__.load({
  id: 'dsh-swarm-system',
  factory(require) {
    const { createElement: element, useEffect, useId, useRef, useState, useSyncExternalStore } = require('react');
    const namespace = 'swarm-system.settings';
    // Mirrors lib/config.js (kept in-file so client.js loads standalone); public-profile-smoke.mjs asserts the parity.
    const UI_EFFORT_TIERS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
    const UI_ROLE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
    const UI_MODEL_TIERS = Object.freeze(['fast', 'work', 'check', 'think', 'rescue']);
    const UI_CORE_MODEL_TIERS = Object.freeze(['work', 'check', 'think']);
    const UI_EDGE_MODEL_TIERS = Object.freeze(['fast', 'rescue']);
    const UI_MODEL_POOL_DEFAULTS = Object.freeze({ defaultTier: 'work', paidBeforeFallback: false });
    const UI_ROLE_DEFAULT_TIERS = Object.freeze({
      planner: 'think', researcher: 'work', implementer: 'work', frontend: 'work', backend: 'work',
      integrator: 'check', reviewer: 'think', verifier: 'work', rescue: 'rescue',
    });
    const UI_EFFORT_POLICY_DEFAULTS = Object.freeze({
      protectedEfforts: Object.freeze(['max']),
      protectedTiers: Object.freeze(['rescue']),
      protectRescueRole: true,
      preferHeterogeneousReview: true,
    });
    const UI_DEFAULT_TEAM_CARDS = Object.freeze([
      Object.freeze({
        id: 'card-research', name: '侦察小队', nameEn: 'Scout Squad', description: '只读调研小队（1 人串行，2–3 人并行）。',
        mode: 'serial', builtIn: true,
        slots: Object.freeze([Object.freeze({ slotId: 'researcher', role: 'researcher', count: 1, minCount: 1, maxCount: 3, when: 'always', writeScopes: Object.freeze([]), blockedBy: Object.freeze([]) })]),
      }),
      Object.freeze({
        id: 'card-single-impl', name: '单兵开发', nameEn: 'Solo Build', description: '单人实现后接只读验证者复核。',
        mode: 'serial', builtIn: true,
        slots: Object.freeze([
          Object.freeze({ slotId: 'implementer', role: 'implementer', count: 1, when: 'always', writeScopes: Object.freeze(['$module']), blockedBy: Object.freeze([]) }),
          Object.freeze({ slotId: 'verifier', role: 'verifier', count: 1, when: 'always', writeScopes: Object.freeze([]), blockedBy: Object.freeze(['implementer']) }),
        ]),
      }),
      Object.freeze({
        id: 'card-parallel-dev', name: '前后端并行队', nameEn: 'FE/BE Parallel Squad', description: '前后端并行开发，经把关档整合收口后由军师档独立审阅。',
        mode: 'partial_parallel', builtIn: true,
        slots: Object.freeze([
          Object.freeze({ slotId: 'frontend', role: 'frontend', count: 1, when: 'always', writeScopes: Object.freeze(['$frontend']), blockedBy: Object.freeze([]) }),
          Object.freeze({ slotId: 'backend', role: 'backend', count: 1, when: 'always', writeScopes: Object.freeze(['$backend']), blockedBy: Object.freeze([]) }),
          Object.freeze({ slotId: 'integrator', role: 'integrator', count: 1, when: 'always', writeScopes: Object.freeze(['$integration']), blockedBy: Object.freeze(['frontend', 'backend']) }),
          Object.freeze({ slotId: 'reviewer', role: 'reviewer', count: 1, when: 'always', writeScopes: Object.freeze([]), blockedBy: Object.freeze(['integrator']) }),
        ]),
      }),
      Object.freeze({
        id: 'card-high-risk-review', name: '高危攻坚队', nameEn: 'High-Risk Strike Team', description: '军师规划 + 独立审阅串行，救火档仅在卡死且获单次授权后启动。',
        mode: 'serial', builtIn: true,
        slots: Object.freeze([
          Object.freeze({ slotId: 'planner', role: 'planner', count: 1, when: 'always', writeScopes: Object.freeze([]), blockedBy: Object.freeze([]) }),
          Object.freeze({ slotId: 'reviewer', role: 'reviewer', count: 1, when: 'always', writeScopes: Object.freeze([]), blockedBy: Object.freeze(['planner']) }),
          Object.freeze({ slotId: 'rescue', role: 'rescue', count: 1, when: 'blocked_and_authorized', writeScopes: Object.freeze([]), blockedBy: Object.freeze(['reviewer']) }),
        ]),
      }),
    ]);
    const UI_DEFAULT_EXPERT_ROLES = Object.freeze([
      Object.freeze({ id: 'planner', name: '规划者', description: '拆解任务、依赖关系与写入范围，产出可执行计划与验收标准。', defaultGroup: 'experts', provider: '', model: '', defaultEffort: 'high', promptTemplate: '先确认范围与验收标准，再输出带依赖顺序的执行计划；标明并行/串行与写入边界，不要直接修改文件。', protected: false, builtIn: true }),
      Object.freeze({ id: 'researcher', name: '研究者', description: '检索、核对与汇总证据，区分已核实事实与推断。', defaultGroup: 'executors', provider: '', model: '', defaultEffort: 'medium', promptTemplate: '只回报可核验的证据与来源；明确标注未验证项，不要把推断写成事实。', protected: false, builtIn: true }),
      Object.freeze({ id: 'implementer', name: '实现者', description: '在声明边界内完成最小干净实现，并运行相关测试。', defaultGroup: 'executors', provider: '', model: '', defaultEffort: 'high', promptTemplate: '只修改任务声明范围内的文件；完成最小实现后运行相关测试，并回报真实命令输出。', protected: false, builtIn: true }),
      Object.freeze({ id: 'frontend', name: '前端', description: '实现界面交互、可访问性与双语展示，并验证布局和焦点。', defaultGroup: 'executors', provider: '', model: '', defaultEffort: 'high', promptTemplate: '在给定 UI 范围内实现；关注键盘可达性、焦点、aria 与 EN/ZH 文案一致性，回报实际验证情况。', protected: false, builtIn: true }),
      Object.freeze({ id: 'backend', name: '后端', description: '实现服务端逻辑、配置校验与持久化语义，覆盖失败路径。', defaultGroup: 'executors', provider: '', model: '', defaultEffort: 'high', promptTemplate: '保持接口与数据契约稳定；对失败路径做显式校验并补测试，回报未覆盖的边界。', protected: false, builtIn: true }),
      Object.freeze({ id: 'integrator', name: '整合者', description: '整合多路结果、审阅最终差异并运行回归验收。', defaultGroup: 'experts', provider: '', model: '', defaultEffort: 'high', promptTemplate: '核对所有改动与约束，整合结果并运行相关回归；指出未覆盖风险，不掩盖测试失败。', protected: false, builtIn: true }),
      Object.freeze({ id: 'reviewer', name: '审阅者', description: '独立审阅高风险变更，优先寻找缺陷、反例与安全风险。', defaultGroup: 'experts', provider: '', model: '', defaultEffort: 'high', promptTemplate: '按正确性、安全性、兼容性审阅变更；给出可定位的问题、反例与最小复现，区分阻塞项与建议。', protected: false, builtIn: true }),
      Object.freeze({ id: 'verifier', name: '验证者', description: '独立复跑关键验证，核对声明与证据是否一致。', defaultGroup: 'executors', provider: '', model: '', defaultEffort: 'medium', promptTemplate: '复跑关键验证并核对声明与证据；逐项标注通过、失败、未运行，不得虚报已验证。', protected: false, builtIn: true }),
      Object.freeze({ id: 'rescue', name: '兜底救援', description: '处理反复失败或已被证伪的高难问题，要求受保护首派且不自动重试。', defaultGroup: 'experts', provider: '', model: '', defaultEffort: 'xhigh', promptTemplate: '先说明已尝试方案为何失败，再给可验证的下一步；处理超出常规能力且需要更强推理的问题。', protected: true, builtIn: true }),
    ]);
    const dictionaries = {
      en: {
        title: 'Delegation settings', loading: 'Loading settings…', unavailable: 'Settings are unavailable in this profile.',
        intro: 'When the main model hands work to a subagent, it picks from these groups in order and reads your notes. Saved changes apply to new conversations.',
        overview: 'At a glance', routine: 'Everyday tasks', hard: 'Difficult problems', notChosen: 'Not chosen yet', optionalNone: 'None (optional)',
        backups: '{count} more after it',
        needExecutor: 'Add a cost-effective model first. Without one, the main model cannot hand off everyday tasks.',
        needAccess: 'Models not yet allowed for subagents: {count}. Allow them under Plugins → Subagent; new conversations pick up the change.',
        needAccessOff: 'Model selection is off in Subagent settings, so chosen models cannot be used yet ({count}). Turn it on under Plugins → Subagent and allow them; new conversations pick up the change.',
        unavailableSaved: 'Saved models unavailable right now: {count}. Keep them or remove them below.',
        fixNumbers: 'Some highlighted numbers below are out of range. Fix them before saving.',
        staleDraft: 'This draft is based on older settings. Choose “Load saved settings and review draft” below, then save.',
        readySaved: 'Ready. New conversations use these settings.', readyDraft: 'Ready to save. New conversations use these settings once saved.',
        readOnly: 'These settings are read-only.', loadFailed: 'Could not load settings.', retry: 'Try again',
        reconnect: 'Connection refreshed. This draft was written on the previous connection — review it before saving.',
        saving: 'Saving…', saved: 'Saved. New conversations will use these settings.',
        grantFailed: 'Model added, but allowing it for subagents did not go through. It is already allowed the next time this page loads; you can also allow it under Plugins → Subagent.',
        offline: 'Not connected to the background service. Reconnecting…',
        pending: 'Unsaved changes', saveFailed: 'Could not save settings. Try again.', transport: 'Connection lost. Please try again.',
        invalid: 'Some numbers are out of range. Fix the highlighted fields, then save.',
        conflict: 'Settings changed elsewhere. Choose “Load saved settings and review draft”, then save.',
        retain: 'Load saved settings and review draft', review: 'Saved settings reloaded. Review the draft before saving again.',
        reviewOverlap: 'The same settings changed elsewhere. Saving will replace those changes with the draft shown here.',
        poolReviewConflict: 'The model pool also changed elsewhere. Saving is blocked to protect the saved pool. Discard the draft to start from the saved settings.',
        noChanges: 'The latest settings already match your draft.',
        discard: 'Discard draft', save: 'Save settings',
        authorization: 'Allow models separately under Plugins → Subagent. Authorization applies to new conversations.',
        notAuthorized: 'Authorization needed', unavailableModel: 'Saved choice (currently unavailable)', unavailableChip: 'Unavailable',
        directoryLoading: 'Loading available models…', directoryFailed: 'Some models could not be loaded.', directoryFailedAll: 'Could not load the model list.',
        noModels: 'There are no available models.', noModelsHelp: 'No models are available yet. Connect a model provider in DSH, then reload the model list.',
        noMoreModels: 'Every available model is already in this group', retryCatalog: 'Reload model list',
        models: 'Delegation models', orderHelp: 'Put your usual choice first. The main model sees this order and your notes, and can choose a different starting model for the task.',
        executors: 'Primary execution model pool (executors)', experts: 'Advanced / review model pool (experts)',
        executorHelp: 'For routine work such as reading files and checking results.', expertHelp: 'For difficult decisions and problems that need stronger reasoning.',
        primary: 'Usual starting point',
        emptyExecutors: 'No execution pool model yet. Pick one below so the main model can hand off everyday tasks.',
        emptyExperts: 'No advanced / review pool model yet. This pool can stay empty; add one for difficult tasks or review roles.',
        chooseModel: 'Choose a model', addExecutor: 'Add an execution pool model', addExpert: 'Add an advanced / review pool model',
        note: 'Use for', noteExample: 'For example, coding first',
        effort: 'Reasoning effort', defaultEffort: 'Model default', previousEffort: 'Saved effort (currently unavailable)',
        remove: 'Remove', up: 'Move up', down: 'Move down', items: 'Selected models',
        legacyLists: 'Saving a group replaces the old backup lists with the order shown here. Review both groups before saving.',
        watchdog: 'Usage reminders', optional: 'Optional',
        watchdogHelp: 'Keeps an eye on the subagent tasks you hand off: asks a long task to wrap up, or moves a failed task to the next model in its group. Off by default.',
        usageHelp: 'Usage is what the model reports in tokens, the units it uses to count text. A single request can go over this amount.',
        mode: 'Reminder mode',
        off: 'Off', offHelp: 'No reminders and no automatic model switching.',
        notify: 'Remind to wrap up', notifyHelp: 'When usage reaches the reminder amount, ask the subagent to return its results soon.',
        stop: 'Remind, then ask me to stop', stopHelp: 'After the reminder and a wait, tell me if the task is still running. Tasks are never stopped for you.',
        retryMode: 'Switch models after failure', retryModeHelp: 'Also reminds. When the current model has used up its retries and still fails from rate limits, timeouts or service errors, hand the task to the next model in the same group.',
        manualStop: 'If the task is still running after the wait, use the Subagent panel to stop it.',
        retryHelp: 'The task moves to the next model in the same group only when the current model has used up its retries (five by default), the failed attempt has produced no output, and usage is still below the reminder amount. The next model must be authorized, and a different provider may charge for it. Enter 0 to keep reminders without switching models.',
        legacyRetryHelp: 'Your saved backup lists still apply until you save the new group order.',
        tiers: 'Apply to', executorTier: 'Primary execution model pool (executors)', expertTier: 'Advanced / review model pool (experts)',
        warnTokens: 'Remind me at this usage (tokens)', graceSeconds: 'Wait after the reminder (seconds)', maxRetries: 'Maximum number of model switches',
        invalidWarn: 'Enter a whole number greater than 0.', invalidGrace: 'Enter a number of seconds from 1 to 600.', invalidRetries: 'Enter 0, 1 or 2.',
        expertRoles: 'Expert roles', expertRolesHelp: 'By default, roles only define persona, boundaries, and effort—leave the model empty for policy-driven dispatch. Fill in the optional default model only when pinning is needed.',
        effortPolicy: 'Effort protections', protectedEfforts: 'Protected effort levels',
        protectedEffortsHelp: 'First dispatch to these levels needs explicit release; automatic retries never use them.',
        protectRescueRole: 'Always protect the rescue role',
        protectRescueRoleHelp: "Even if the rescue role's own protection is off, first dispatch needs explicit release and it is never retried automatically.",
        preferHeterogeneousReview: 'Prefer a different model for review roles',
        preferHeterogeneousReviewHelp: 'When a review role is routed automatically, prefer a candidate with a different provider:model from the execution side. Requires at least two eligible non-protected candidates.',
        roleId: 'Role ID', roleName: 'Role name', roleDescription: 'Role description', roleGroup: 'Default group',
        roleGroupExecutors: 'Primary execution model pool (executors)', roleGroupExperts: 'Advanced / review model pool (experts)', roleDefaultEffort: 'Default effort',
        rolePrompt: 'Extra role instructions', roleProtected: 'Protect this role', roleBuiltIn: 'Built-in', roleCustom: 'Custom',
        roleBinding: 'Default model (optional)', roleNoBinding: "First model in the role's group",
        roleBindingHelp: 'Only models in your configured delegation list can be bound.',
        addRole: 'Add role', saveRole: 'Save role', edit: 'Edit', cancel: 'Cancel', confirmRestore: 'Restore defaults',
        restoreDefaultRoles: 'Restore the 9 default roles',
        restoreRolesConfirm: 'Restore the 9 default roles? Your custom roles and edits will be replaced.',
        rolesEmpty: 'No expert roles. Add one or restore the defaults before naming a role.',
        rolesCorrupt: 'The saved role list could not be read. Restore the nine default roles, or add a role to replace it.',
        roleIdInvalid: 'Use 1–32 lowercase letters, digits, `_` or `-`, starting with a letter.',
        roleIdReserved: 'This ID belongs to a built-in role. Restore defaults or choose another ID.',
        roleIdDuplicate: 'Role IDs must be unique.', roleNameRequired: 'Enter a role name.',
        roleNameTooLong: 'Role name must be 40 characters or fewer.',
        roleNameControl: 'Role name must not contain control characters.',
        roleDescriptionTooLong: 'Description must be 240 characters or fewer.',
        roleDescriptionControl: 'Description must not contain control characters other than line breaks.',
        rolePromptTooLong: 'Extra role instructions must be 4000 characters or fewer.',
        rolePromptControl: 'Extra role instructions must not contain control characters other than line breaks and tabs.',
        roleShapeInvalid: 'This saved role is not a valid entry. Edit it to replace it, remove it, or restore the defaults.',
        roleBuiltInInvalid: 'The built-in flag must be true or false. Restore the defaults or add the role again.',
        roleBindingPair: 'Choose both a provider and a model, or leave both empty.',
        roleBindingInvalid: 'Provider and model must be identifiers without control characters or spaces.',
        roleBindingUnavailable: 'Choose a model that is in your configured delegation list.',
        roleProtectedInvalid: 'The protected flag must be true or false.',
        roleBuiltInMismatch: 'Built-in flags must match built-in role IDs. Restore defaults or add the role again.',
        roleGroupInvalid: 'Choose a valid default group.', roleEffortInvalid: 'Choose a valid default effort.',
        protectedTag: 'Protected', effortUnsupported: 'Not supported', effortLow: 'Low', effortMedium: 'Medium',
        effortHigh: 'High', effortXhigh: 'Extra high', effortMax: 'Max',
        rolesOverview: '{count} roles, {protected} protected',
        protectionOverview: 'Protected levels: {levels}; rescue protection {rescue}', protectionNone: 'No protected levels',
        invalidRoles: 'Fix the highlighted role fields, then save.', invalidPolicy: 'Choose valid effort protection settings, then save.',
        allowProtectedLabel: 'Allow this protected delegation',
        allowProtectedHelp: 'Removes the protection block for one first dispatch only. Automatic retries remain disabled.',
        protectedBlocked: 'Protected role or effort. Lower the effort, choose another role, or explicitly allow this protected delegation.',
        retryProtected: 'This task is protected and will not be retried automatically.', on: 'On',
        tierFast: 'Fast', tierWork: 'Work', tierCheck: 'Check', tierThink: 'Think', tierRescue: 'Rescue',
        tierFastHelp: 'Cheapest quick checks and lightweight lookups; avoid for deep work.',
        tierWorkHelp: 'Default everyday execution tier for main implementation work.',
        tierCheckHelp: 'Integration and verification tier; catches issues before review.',
        tierThinkHelp: 'Planning and independent high-reasoning review tier.',
        tierRescueHelp: 'Last-resort rescue tier for stuck tasks; needs explicit release.',
        modelPool: 'Unified 5-tier model pool',
        modelPoolHelp: 'One pool with five tiers replaces the two separate groups. Each provider:model may appear only once, in exactly one tier.',
        coreTiers: 'Core tiers', edgeTiers: 'Complementary tiers',
        modelPoolLegacy: 'Legacy two-pool mode',
        legacyPoolNotice: 'The saved configuration still uses the legacy two-pool layout (executors / experts). Both editors stay available below; switching to the unified 5-tier pool keeps the legacy rows and imports them without loss.',
        switchToModelPool: 'Switch to unified 5-tier model pool',
        poolOverview: '{rows} rows · default tier: {tier}',
        poolLegacyOverview: 'Legacy two-pool mode',
        poolEdgeCount: '{count} rows',
        poolEmpty: 'No models in the unified pool yet. Add one from a tier below.',
        modelPoolCorrupt: 'The saved model pool could not be read. It is shown fail-closed until you repair or replace it; defaults are not applied silently.',
        poolDefaultTier: 'Default tier',
        paidBeforeFallback: 'Prioritize preferred paid rows before fallback',
        paidBeforeFallbackHelp: 'When enabled, rows marked preferred rank higher even when they may be paid, instead of waiting for fallback.',
        poolProvider: 'Provider', poolModel: 'Model', poolTier: 'Tier', poolPreferred: 'Preferred',
        poolProtected: 'Protected', poolCostWeight: 'Cost weight', poolNote: 'Note',
        poolNotePlaceholder: 'Optional note (max 120 characters)',
        poolAdd: 'Add to {tier}', poolChoose: 'Choose a model to add',
        poolRowCount: '{count} rows', poolEdgeToggle: 'Complementary tiers ({count} rows)',
        poolInvalid: 'Fix the highlighted model pool fields, then save.',
        poolRowInvalid: 'This row is not a valid model entry.',
        poolProviderInvalid: 'Provider must be a non-empty identifier without spaces or control characters.',
        poolModelInvalid: 'Model must be a non-empty identifier without spaces or control characters.',
        poolTierInvalid: 'Choose a valid tier.',
        poolDuplicate: 'This provider:model already appears in the pool. Each route can belong to only one tier.',
        poolCostInvalid: 'Cost weight must be a finite number greater than 0.',
        poolNoteInvalid: 'Note must be 120 characters or fewer.',
        poolEffortInvalid: 'Choose a valid default effort.',
        roleDefaultTier: 'Default tier', roleTierInherit: 'Follow default / legacy group',
        roleTierInvalid: 'Choose a valid default tier.',
        roleDefaultTierHelp: 'Optional model tier for this role; leave empty to follow the legacy default group.',
        teamCards: 'Team design cards',
        teamCardsHelp: 'Preview of preset and custom team formations. This is a display-only registry; no automatic dispatch is triggered from this page.',
        teamCardsCorrupt: 'The saved team cards could not be read. It is shown fail-closed; defaults are not applied silently.',
        teamCardsDefaults: 'Default presets', teamCardsCustom: 'Custom cards', teamCardsBuiltIn: 'Built-in',
        cardMode: 'Mode', cardModeSerial: 'Serial', cardModePartialParallel: 'Partial parallel', cardModeParallel: 'Parallel',
        cardSlots: 'Role slots', cardSlotCount: 'Count', cardSlotRange: 'Min {min} · Max {max}',
        cardSlotRole: 'Role: {role}', cardSlotMissingRole: 'Cannot run: role is not configured',
        cardSlotWhenAlways: 'Always', cardSlotWhenBlocked: 'Only when blocked and authorized',
        cardReadOnly: 'Read-only', cardBlockedBy: 'After: {slots}', cardTier: 'Tier', cardNoSlots: 'No role slots defined.',
        cardWriteScopes: 'Write scopes',
        cardWriteScopeConflict: 'Write-scope overlap: {slotA} ({pathA}) ↔ {slotB} ({pathB})',
        cardWriteScopeNone: 'No basic write-scope overlap detected between concurrent slots.',
        cardWriteScopeHint: 'Basic local check only; read-only or gated slots are skipped.',
        zeroActivationPreview: 'Zero-activation preview: protected model tiers and the rescue tier start only after explicit confirmation in the dialog.',
        zeroActivationPreviewHelp: 'This page never dispatches tasks. Protected tiers and rescue runs require a per-dispatch confirmation dialog.',
        protectedModelTiers: 'Protected model tiers',
        protectedModelTiersHelp: 'First dispatch to these model tiers needs explicit release; automatic retries never start on them. This is separate from reasoning effort.',
        protectedModelTiersOverview: 'Protected model tiers: {tiers}',
        protectedEffortsOverview: 'Protected reasoning efforts: {levels}',
        tierVsEffort: 'Model tier (fast / work / check / think / rescue — which pool a model belongs to) and reasoning effort (low / medium / high / xhigh / max — how hard it thinks) are independent dimensions. Do not mix them.',
        collapse: 'Collapse', expand: 'Expand', cardBlockedByEmpty: '—',
        invalidCards: 'Fix the highlighted team cards, then save.',
        invalidPool: 'Fix the highlighted model pool fields, then save.',
      },
      zh: {
        title: '派活设置', loading: '正在加载设置', unavailable: '当前配置环境没有可用的设置页。',
        intro: '主模型把任务交给子代理时，会按这里的分组和顺序挑选模型，并参考你写的用途备注。保存后对新会话生效。',
        overview: '派活一览', routine: '日常任务', hard: '棘手问题', notChosen: '还没选择', optionalNone: '未设置（可选）',
        backups: '后面还有 {count} 个',
        needExecutor: '先添加一个性价比模型。没有它，主模型无法把日常任务派出去。',
        needAccess: '有 {count} 个已选模型还没授权给子代理。请到「插件 → 子代理」设置里允许它们，新会话生效。',
        needAccessOff: '「子代理」设置里还没启用模型选择，{count} 个已选模型暂时都用不上。请到「插件 → 子代理」启用它，并把这些模型加入允许列表，新会话生效。',
        unavailableSaved: '有 {count} 个已保存的模型当前不可用，可以先保留，也可以在下面移除。',
        fixNumbers: '下面有标红的数值超出允许范围，改好后才能保存。',
        staleDraft: '这份草稿基于旧设置。请先点下方「读取最新设置并核对草稿」，核对后再保存。',
        readySaved: '已就绪：新会话会按这里的设置派活。', readyDraft: '可以保存：保存后，新会话按这里的设置派活。',
        readOnly: '当前配置只读', loadFailed: '无法加载设置。', retry: '重试',
        reconnect: '连接已刷新。这份草稿是在上一段连接上写的，请先核对再保存。',
        saving: '正在保存…', saved: '已保存。新会话使用此配置',
        grantFailed: '模型已加入，但自动授权这次没写成功。下次打开本页会自动补；也可以到「插件 → 子代理」允许它。',
        offline: '与后台的连接已断开，正在重新连接…',
        pending: '有未保存的修改', saveFailed: '保存失败。请重试', transport: '连接失败。请重试。',
        invalid: '有数值超出允许范围，请按提示修改后再保存。',
        conflict: '设置已在别处更新。点「读取最新设置并核对草稿」，核对后再保存。',
        retain: '读取最新设置并核对草稿', review: '已读到最新设置。请核对草稿后再保存。',
        reviewOverlap: '你编辑的设置在别处也改过。保存会用当前草稿覆盖这部分修改。',
        poolReviewConflict: '模型池在别处也有修改。为保留已保存的模型池，当前无法保存。请放弃草稿，再从已保存的设置开始编辑。',
        noChanges: '最新设置已和草稿一致。',
        discard: '放弃草稿', save: '保存设置',
        authorization: '请在插件里的「子代理」设置允许模型。授权对新会话生效。',
        notAuthorized: '需另行授权', unavailableModel: '已保存的选择（当前不可用）', unavailableChip: '当前不可用',
        directoryLoading: '正在加载模型列表…', directoryFailed: '部分模型暂时无法加载', directoryFailedAll: '模型列表加载失败。',
        noModels: '暂无可选模型。', noModelsHelp: '暂无可选模型。在 DSH 里接入模型渠道后，点「重试加载模型」。',
        noMoreModels: '可选模型都已在这一组', retryCatalog: '重试加载模型',
        models: '派活模型', orderHelp: '常用模型排在第一位。主模型会看到顺序和备注，也可以按任务选择从哪一位开始。',
        executors: '主力执行模型池（executors）', experts: '高阶/审阅模型池（experts）',
        executorHelp: '适合查资料、读文件和验证结果等日常任务。', expertHelp: '适合棘手的判断和需要更强推理的任务。',
        primary: '通常从这里开始',
        emptyExecutors: '还没有主力执行模型。从下面选一个，主模型就能把日常任务交给它。',
        emptyExperts: '还没有高阶/审阅模型。这一组可以留空；想让棘手问题升级或由审阅角色使用时再添加。',
        chooseModel: '选择模型', addExecutor: '添加主力执行模型', addExpert: '添加高阶/审阅模型',
        note: '用途备注', noteExample: '例如：代码优先',
        effort: '默认推理强度', defaultEffort: '模型默认', previousEffort: '已保存档位（当前不可用）',
        remove: '移除', up: '上移', down: '下移', items: '已选模型',
        legacyLists: '保存后，这里的分组顺序会替换旧的备选列表；想保留的旧备选，请先加到对应组里。',
        watchdog: '用量提醒', optional: '可选',
        watchdogHelp: '盯住派出去的子任务：用量过高时提醒它收尾，失败时可以改派同组下一位模型。默认关闭。',
        usageHelp: '词元是模型计算文字用量的单位，以模型报告为准。单次请求可能超过提醒值。',
        mode: '提醒方式',
        off: '关闭', offHelp: '不提醒，也不会自动换模型。',
        notify: '提醒收尾', notifyHelp: '用量达到提醒值时，提醒子代理尽快交回结果。',
        stop: '提醒后提示我停止', stopHelp: '提醒后再等一会儿，任务仍在运行就提示你；插件不会替你停止任务。',
        retryMode: '失败后换下一位', retryModeHelp: '同样会提醒收尾；原模型重试用尽后仍因限流、超时或服务出错失败时，改派给同组下一位模型。',
        manualStop: '等候时间到了如果任务还在运行，可以在「子代理」面板停止。',
        retryHelp: '只有原模型用完重试次数（默认 5 次）、这次失败前还没产出内容、且用量没到提醒值时，才会改派给同组下一位；下一位须已授权，换到其他渠道可能产生费用。填 0 表示只提醒、不换模型。',
        legacyRetryHelp: '保存新的分组顺序之前，仍按已保存的旧备选设置处理。',
        tiers: '应用于', executorTier: '主力执行模型池（executors）', expertTier: '高阶/审阅模型池（experts）',
        warnTokens: '用量达到多少时提醒（词元）', graceSeconds: '提醒后再等（秒）', maxRetries: '最多换几次模型',
        invalidWarn: '请输入大于 0 的整数。', invalidGrace: '请输入 1 到 600 之间的秒数。', invalidRetries: '请输入 0、1 或 2。',
        expertRoles: '专家角色', expertRolesHelp: '默认只定义人格/边界/强度，模型留空由派发策略动态选择；仅在需要固定时才填写可选默认模型。',
        effortPolicy: '思考强度保护', protectedEfforts: '受保护强度档位',
        protectedEffortsHelp: '首派到这些档位需要显式放行；自动改派永不使用。',
        protectRescueRole: '始终保护 rescue 角色',
        protectRescueRoleHelp: '即使 rescue 角色自身未勾选保护，首派仍需显式放行，且永不自动重试。',
        preferHeterogeneousReview: '审阅角色优先使用不同模型',
        preferHeterogeneousReviewHelp: '审阅角色自动路由时，优先选与执行侧不同的 provider:model 候选；至少需要两个合格且非受保护的候选。',
        roleId: '角色 ID', roleName: '角色名称', roleDescription: '角色说明', roleGroup: '默认分组',
        roleGroupExecutors: '主力执行模型池（executors）', roleGroupExperts: '高阶/审阅模型池（experts）', roleDefaultEffort: '默认强度',
        rolePrompt: '角色附加指令', roleProtected: '保护此角色', roleBuiltIn: '内置', roleCustom: '自定义',
        roleBinding: '默认模型（可选）', roleNoBinding: '使用该角色分组内的首个模型',
        roleBindingHelp: '只能绑定已配置的派活模型。',
        addRole: '新增角色', saveRole: '保存角色', edit: '编辑', cancel: '取消', confirmRestore: '恢复默认',
        restoreDefaultRoles: '恢复默认 9 个角色',
        restoreRolesConfirm: '恢复默认 9 个角色？自定义角色与修改将被替换。',
        rolesEmpty: '尚未配置专家角色。新增角色或恢复默认前，`role` 点名会被拒绝。',
        roleIdInvalid: 'ID 须以字母开头，仅含小写字母、数字、`_` 或 `-`，长度 1–32。',
        roleIdReserved: '该 ID 属于内置角色；请恢复默认或换一个 ID。',
        roleIdDuplicate: '角色 ID 不能重复。', roleNameRequired: '请填写角色名称。',
        roleNameTooLong: '角色名称不超过 40 个字符。',
        roleNameControl: '角色名称不能包含控制字符。',
        roleDescriptionTooLong: '角色说明不超过 240 个字符。',
        roleDescriptionControl: '角色说明不能包含换行以外的控制字符。',
        rolePromptTooLong: '角色附加指令不超过 4000 个字符。',
        rolePromptControl: '角色附加指令不能包含换行与制表符以外的控制字符。',
        roleShapeInvalid: '这条已保存的角色不是合法条目；请编辑替换、移除，或恢复默认角色。',
        roleBuiltInInvalid: '内置标记只能是 true 或 false；请恢复默认或重新新增该角色。',
        roleBindingPair: 'provider 与 model 必须同时选择或同时留空。',
        roleBindingInvalid: 'provider 与 model 须为不含控制字符与空白的标识符。',
        roleBindingUnavailable: '请选择已配置派活列表中的模型。',
        roleProtectedInvalid: '受保护标记只能是 true 或 false。',
        rolesCorrupt: '已保存的角色列表无法读取。请恢复默认 9 个角色，或新增角色替换它。',
        roleBuiltInMismatch: '内置标记必须与内置角色 ID 对应；请恢复默认或重新新增该角色。',
        roleGroupInvalid: '请选择有效的默认分组。', roleEffortInvalid: '请选择有效的默认强度。',
        protectedTag: '受保护', effortUnsupported: '不支持', effortLow: '低', effortMedium: '中',
        effortHigh: '高', effortXhigh: '超高', effortMax: '最高',
        rolesOverview: '{count} 个角色，{protected} 个受保护',
        protectionOverview: '受保护档位：{levels}；rescue 保护：{rescue}', protectionNone: '无受保护档位',
        invalidRoles: '请修正高亮的角色字段后再保存。', invalidPolicy: '请选择有效的思考强度保护设置后再保存。',
        allowProtectedLabel: '允许本次受保护委派',
        allowProtectedHelp: '仅对本次首派解除保护阻断；自动改派仍然禁用。',
        protectedBlocked: '受保护的角色或强度。请降低档位、换角色，或显式允许本次受保护委派。',
        retryProtected: '该任务受保护，不会自动重试。', on: '开启',
        tierFast: '速刷', tierWork: '主力', tierCheck: '把关', tierThink: '军师', tierRescue: '救火',
        tierFastHelp: '最省的快速检查与轻量检索；不要用于深度任务。',
        tierWorkHelp: '日常主力执行档，承担主要实现工作。',
        tierCheckHelp: '整合与验证档，在审阅前发现问题。',
        tierThinkHelp: '规划与独立高推理审阅档。',
        tierRescueHelp: '卡死任务的最后救援档；需要显式放行。',
        modelPool: '统一 5 档模型池',
        modelPoolHelp: '用五档统一模型池替代原来的双池分组；同一 provider:model 只能出现在一个档位中。',
        coreTiers: '核心 3 档', edgeTiers: '互补 2 档',
        modelPoolLegacy: '旧双池兼容模式',
        legacyPoolNotice: '已保存的配置仍使用旧双池结构（executors / experts）。下方两个旧编辑器继续保留；切换到统一 5 档模型池时会无损导入旧行。',
        switchToModelPool: '切换到统一 5 档模型池',
        poolOverview: '{rows} 行 · 默认档位：{tier}',
        poolLegacyOverview: '旧双池兼容模式',
        poolEdgeCount: '{count} 行',
        poolEmpty: '统一模型池里还没有模型，请从下方某个档位添加。',
        modelPoolCorrupt: '已保存的统一模型池无法读取。当前按 fail-closed 显示且不会静默套用默认空池；请修复或替换。',
        poolDefaultTier: '默认档位',
        paidBeforeFallback: '回退前优先使用标记为优先的付费档',
        paidBeforeFallbackHelp: '开启后，标记为「优先」的行即使可能付费也会排在前面，而不是等回退时才用。',
        poolProvider: '渠道', poolModel: '模型', poolTier: '档位', poolPreferred: '优先',
        poolProtected: '受保护', poolCostWeight: '权重', poolNote: '备注',
        poolNotePlaceholder: '可选备注（最多 120 字符）',
        poolAdd: '添加到 {tier} 档', poolChoose: '选择要添加的模型',
        poolRowCount: '{count} 行', poolEdgeToggle: '互补 2 档（{count} 行）',
        poolInvalid: '请修正高亮的模型池字段后再保存。',
        poolRowInvalid: '这一行不是合法的模型条目。',
        poolProviderInvalid: '渠道须为不含空白与控制字符的非空标识符。',
        poolModelInvalid: '模型须为不含空白与控制字符的非空标识符。',
        poolTierInvalid: '请选择有效档位。',
        poolDuplicate: '该 provider:model 已在池中出现；同一条路由只能属于一个档位。',
        poolCostInvalid: '权重须为大于 0 的有限数字。',
        poolNoteInvalid: '备注不超过 120 个字符。',
        poolEffortInvalid: '请选择有效的默认推理强度。',
        roleDefaultTier: '默认档位', roleTierInherit: '跟随默认/旧组',
        roleTierInvalid: '请选择有效的默认档位。',
        roleDefaultTierHelp: '该角色的可选模型档位；留空则跟随旧默认分组。',
        teamCards: '队形设计卡片',
        teamCardsHelp: '展示内置预设与自定义编队。这里只是只读清单，本页不会触发自动派发。',
        teamCardsCorrupt: '已保存的队形卡片无法读取。当前按 fail-closed 显示且不会静默套用默认卡片。',
        teamCardsDefaults: '内置默认', teamCardsCustom: '自定义卡片', teamCardsBuiltIn: '内置',
        cardMode: '模式', cardModeSerial: '串行', cardModePartialParallel: '部分并行', cardModeParallel: '并行',
        cardSlots: '角色槽位', cardSlotCount: '数量', cardSlotRange: '最少 {min} · 最多 {max}',
        cardSlotRole: '角色：{role}', cardSlotMissingRole: '不可执行：未配置此角色',
        cardSlotWhenAlways: '始终', cardSlotWhenBlocked: '仅卡死并获授权后',
        cardReadOnly: '只读', cardBlockedBy: '依赖：{slots}', cardTier: '档位', cardNoSlots: '未定义角色槽位。',
        cardWriteScopes: '写域',
        cardWriteScopeConflict: '写域重叠：{slotA}（{pathA}）↔ {slotB}（{pathB}）',
        cardWriteScopeNone: '并发槽位间未检测到基础写域重叠。',
        cardWriteScopeHint: '仅本地基础检查；只读或受门控槽位不参与。',
        zeroActivationPreview: '零激活预览：受保护模型档位与救火档仅在弹窗明确确认后启动。',
        zeroActivationPreviewHelp: '本页不会派发任务；受保护档位与救火档位每次都需要单独的派发确认弹窗。',
        protectedModelTiers: '受保护模型档位',
        protectedModelTiersHelp: '首派到这些模型档位需要显式放行；自动改派永不启用。此维度与思考强度相互独立。',
        protectedModelTiersOverview: '受保护模型档位：{tiers}',
        protectedEffortsOverview: '受保护思考强度：{levels}',
        tierVsEffort: '模型档位（速刷/主力/把关/军师/救火——模型所属的池）与思考强度（低/中/高/超高/最高——思考投入）是两个独立维度，请勿混淆。',
        collapse: '折叠', expand: '展开', cardBlockedByEmpty: '—',
        invalidCards: '请修正高亮的队形卡片后再保存。',
        invalidPool: '请修正高亮的模型池字段后再保存。',
      },
    };
    const style = `
      .swarm-system-settings {container-type:inline-size;display:grid;gap:20px;min-width:0;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:1.5}
      .swarm-system-settings [hidden] {display:none}
      .swarm-system-settings :is(h3,h4,h5,p,dl,dd,ol,ul) {margin:0;overflow-wrap:anywhere}
      .swarm-system-settings :is(ol,ul) {padding:0;list-style:none}
      .swarm-system-settings fieldset {margin:0;padding:0;border:0;min-width:0}
      .swarm-system-settings legend {padding:0;margin-bottom:8px;font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-secondary)}
      .swarm-system-header {display:grid;gap:4px}
      .swarm-system-header h3 {font-size:16px;line-height:24px;font-weight:600}
      .swarm-system-intro {max-width:72ch;color:var(--dsw-alias-label-secondary);line-height:22px;text-wrap:pretty}
      .swarm-system-muted {color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;text-wrap:pretty}
      .swarm-system-models {display:grid;gap:28px}
      .swarm-system-settings [data-tone] {--swarm-system-tone:var(--dsw-alias-label-tertiary)}
      .swarm-system-settings [data-tone=success] {--swarm-system-tone:var(--dsw-alias-state-success-primary)}
      .swarm-system-settings :is([data-tone=warning],[data-tone=attention]) {--swarm-system-tone:var(--dsw-alias-state-warn-primary)}
      .swarm-system-settings [data-tone=danger] {--swarm-system-tone:var(--dsw-alias-state-error-primary)}
      .swarm-system-settings [data-tone=info] {--swarm-system-tone:var(--dsw-alias-state-business-primary)}
      .swarm-system-settings [data-tone=accent] {--swarm-system-tone:var(--dsw-alias-label-primary)}
      .swarm-system-settings :is(.swarm-system-checks li,.swarm-system-feedback,.swarm-system-chip,.swarm-system-empty,.swarm-system-callout)[data-tone]::before {content:'';flex:none;width:7px;height:7px;border-radius:50%;background:var(--swarm-system-tone)}
      .swarm-system-overview {display:grid;gap:14px;padding:16px 18px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-card-fill)}
      .swarm-system-overview h4 {font-size:15px;line-height:22px;font-weight:600}
      .swarm-system-overview dl {display:grid;grid-template-columns:max-content minmax(0,1fr);gap:8px 24px;align-items:baseline}
      .swarm-system-overview-row {display:contents}
      .swarm-system-overview dt {font-size:13px;color:var(--dsw-alias-label-secondary)}
      .swarm-system-overview dd {font-weight:600}
      .swarm-system-overview dd[data-empty] {font-weight:400;color:var(--dsw-alias-label-secondary)}
      .swarm-system-overview dd[data-empty=required] {font-weight:500;color:var(--dsw-alias-state-error-primary)}
      .swarm-system-overview-more {margin-inline-start:8px;font-size:12px;font-weight:400;color:var(--dsw-alias-label-secondary)}
      .swarm-system-checks {display:grid;gap:6px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l1)}
      .swarm-system-checks li {display:flex;align-items:flex-start;gap:10px;font-size:13px;line-height:20px;text-wrap:pretty}
      .swarm-system-section {display:grid;gap:14px;padding-top:24px;border-top:1px solid var(--dsw-alias-border-l1)}
      .swarm-system-section-head {display:grid;gap:4px}
      .swarm-system-section-head h4 {display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:15px;line-height:22px;font-weight:600}
      .swarm-system-callout,.swarm-system-empty {display:flex;flex-wrap:wrap;align-items:flex-start;gap:8px 10px;padding:10px 14px;border-radius:10px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-card-fill)}
      .swarm-system-settings :is(.swarm-system-checks li,.swarm-system-callout,.swarm-system-empty)[data-tone]::before {margin-top:7px}
      .swarm-system-callout > p {flex:1 1 240px}
      .swarm-system-callout > button {align-self:center}
      .swarm-system-callout[data-tone=info] {background:var(--dsw-alias-state-business-tertiary)}
      .swarm-system-settings :is(.swarm-system-callout,.swarm-system-empty)[data-tone=warning] {background:var(--dsw-alias-state-warn-tertiary)}
      .swarm-system-empty {color:var(--dsw-alias-label-secondary)}
      .swarm-system-empty[data-tone] {color:var(--dsw-alias-label-primary)}
      .swarm-system-group {display:grid;gap:10px;min-width:0}
      .swarm-system-group + .swarm-system-group {margin-top:14px}
      .swarm-system-group-head {display:grid;gap:2px}
      .swarm-system-group-head h5 {font-size:14px;line-height:22px;font-weight:600}
      .swarm-system-list {display:grid;gap:8px}
      .swarm-system-choice {display:grid;gap:12px;min-width:0;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px}
      .swarm-system-choice[data-swarm-system-primary] {background:var(--dsw-alias-card-fill)}
      .swarm-system-choice[draggable="true"] {cursor:grab}
      .swarm-system-choice[data-swarm-system-dragging] {opacity:.55;cursor:grabbing}
      .swarm-system-choice[data-swarm-system-drag-over] {border-color:var(--dsw-alias-button-primary-fill);box-shadow:0 0 0 1px var(--dsw-alias-button-primary-fill)}
      .swarm-system-choice-head {display:flex;align-items:center;gap:10px;min-width:0}
      .swarm-system-rank {display:grid;place-items:center;flex:none;width:22px;height:22px;border-radius:6px;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary);box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l2)}
      .swarm-system-choice[data-swarm-system-primary] .swarm-system-rank {color:var(--dsw-alias-label-primary-foreground);background:var(--dsw-alias-button-primary-fill);box-shadow:none}
      .swarm-system-choice-title {display:flex;flex:1;flex-wrap:wrap;align-items:center;gap:4px 8px;min-width:0}
      .swarm-system-model-name {font-weight:600;overflow-wrap:anywhere}
      .swarm-system-model-name.swarm-system-muted {font-size:14px;font-weight:500}
      .swarm-system-row-actions {display:flex;flex:none;align-items:center;gap:2px}
      .swarm-system-choice-fields {display:grid;grid-template-columns:minmax(0,1fr) minmax(0,220px);gap:12px}
      .swarm-system-pool-fields {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
      .swarm-system-pool-flags {display:flex;flex-wrap:wrap;align-items:center;gap:8px 18px;min-height:36px}
      .swarm-system-pool-flags label {display:inline-flex;align-items:center;gap:8px;font-size:13px;cursor:pointer}
      .swarm-system-tier-group {display:grid;gap:10px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px}
      .swarm-system-tier-group > h5 {font-size:13px;line-height:20px;font-weight:600}
      .swarm-system-tier-head {display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}
      .swarm-system-card-grid {display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
      .swarm-system-card {display:grid;gap:8px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;min-width:0}
      .swarm-system-card h5 {font-size:14px;line-height:20px;font-weight:600}
      .swarm-system-card-slots {display:grid;gap:8px}
      .swarm-system-card-slot {display:grid;gap:4px;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-card-fill);font-size:13px;line-height:20px}
      .swarm-system-card-meta {display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
      .swarm-system-chip {display:inline-flex;align-items:center;gap:6px;padding:1px 8px;border-radius:999px;font-size:12px;line-height:18px;font-weight:500;white-space:nowrap;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-button-ghost-active-fill)}
      .swarm-system-chip[data-tone=warning] {color:var(--dsw-alias-label-primary);background:var(--dsw-alias-state-warn-tertiary)}
      .swarm-system-settings .swarm-system-chip[data-tone]::before {width:6px;height:6px}
      .swarm-system-add {display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:10px 14px;border:1px dashed var(--dsw-alias-border-l2);border-radius:10px}
      .swarm-system-add > label {font-size:13px;font-weight:500;color:var(--dsw-alias-label-secondary)}
      .swarm-system-add > label::before {content:'+';margin-inline-end:6px;font-weight:600}
      .swarm-system-settings .swarm-system-add > select {flex:1 1 220px;width:auto;max-width:420px}
      .swarm-system-field {display:grid;gap:6px;min-width:0}
      .swarm-system-field > :is(label,span) {font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-secondary)}
      .swarm-system-settings :is(select,input[type=number],input[type=text]) {box-sizing:border-box;width:100%;min-height:36px;padding:6px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-module-platform);color:inherit;font:inherit;font-size:14px;transition:border-color .15s ease-out}
      .swarm-system-settings :is(select,input[type=number],input[type=text]):not(:disabled):hover {border-color:var(--dsw-alias-border-l3)}
      .swarm-system-settings input[type=number] {max-width:260px;font-variant-numeric:tabular-nums}
      .swarm-system-settings input[aria-invalid=true] {border-color:var(--dsw-alias-state-error-primary)}
      .swarm-system-field-error {font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
      .swarm-system-settings textarea {box-sizing:border-box;width:100%;min-height:80px;padding:6px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-module-platform);color:inherit;font:inherit;font-size:14px;line-height:20px;resize:vertical;transition:border-color .15s ease-out}
      .swarm-system-settings textarea:not(:disabled):hover {border-color:var(--dsw-alias-border-l3)}
      .swarm-system-settings :is(textarea,input[readonly])[aria-invalid=true] {border-color:var(--dsw-alias-state-error-primary)}
      .swarm-system-settings input[readonly] {opacity:.7}
      .swarm-system-role-form {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;min-width:0;padding-top:4px}
      .swarm-system-role-form .swarm-system-role-full {grid-column:1/-1}
      .swarm-system-role-actions {display:flex;flex-wrap:wrap;align-items:center;gap:8px}
      .swarm-system-settings :is(input[type=checkbox],input[type=radio]) {flex:none;width:16px;height:16px;margin:0;accent-color:var(--dsw-alias-brand-primary)}
      .swarm-system-settings :is(input,select,button):focus-visible {outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
      .swarm-system-settings button {box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:0 12px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:13px;font-weight:500;cursor:pointer;box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l2);transition:background-color .15s ease-out,transform .1s ease-out}
      .swarm-system-settings button:not(:disabled):hover {background:var(--dsw-alias-interactive-bg-hover)}
      .swarm-system-settings button:not(:disabled):active {transform:scale(.97)}
      .swarm-system-settings button:disabled {opacity:.4;cursor:default}
      .swarm-system-settings button[aria-disabled=true] {opacity:.4;cursor:default}
      .swarm-system-settings button[aria-disabled=true]:active {transform:none}
      .swarm-system-settings .swarm-system-icon-button {width:30px;min-height:30px;padding:0;font-size:15px;color:var(--dsw-alias-label-secondary);box-shadow:none}
      .swarm-system-settings .swarm-system-icon-button[aria-disabled=true]:hover {background:transparent}
      .swarm-system-settings .swarm-system-quiet-button {color:var(--dsw-alias-label-secondary);box-shadow:none}
      .swarm-system-settings .swarm-system-quiet-button:not(:disabled):hover {color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-interactive-bg-hover-danger)}
      .swarm-system-settings .swarm-system-save {padding:0 16px;color:var(--dsw-alias-label-primary-foreground);background:var(--dsw-alias-button-primary-fill);box-shadow:none}
      .swarm-system-settings .swarm-system-save:not(:disabled):hover {background:var(--dsw-alias-button-primary-hover)}
      .swarm-system-modes {display:grid}
      .swarm-system-mode-grid {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
      .swarm-system-mode {display:grid;grid-template-columns:auto minmax(0,1fr);align-items:start;gap:10px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;cursor:pointer;transition:background-color .15s ease-out,border-color .15s ease-out}
      .swarm-system-models:not(:disabled) .swarm-system-mode:not([data-checked]):hover {background:var(--dsw-alias-interactive-bg-hover)}
      .swarm-system-mode[data-checked] {border-color:var(--dsw-alias-label-primary);background:var(--dsw-alias-card-fill)}
      .swarm-system-models:disabled :is(.swarm-system-mode,.swarm-system-choices label) {cursor:default}
      .swarm-system-models[data-locked] :is(input,select,.swarm-system-mode,.swarm-system-choices label,.swarm-system-add) {opacity:.6}
      .swarm-system-settings .swarm-system-mode input {margin-top:3px}
      .swarm-system-mode-text {display:grid;gap:2px;min-width:0}
      .swarm-system-mode-title {font-weight:600;line-height:22px}
      .swarm-system-rules {display:grid;gap:16px;padding:16px 18px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-card-fill)}
      .swarm-system-choices {display:flex;flex-wrap:wrap;gap:4px 20px}
      .swarm-system-choices label {display:inline-flex;align-items:center;gap:8px;min-height:32px;cursor:pointer}
      .swarm-system-savebar {display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 16px;margin-top:24px;padding:12px 0;border-top:1px solid var(--dsw-alias-border-l1)}
      .swarm-system-savebar[data-pinned] {position:sticky;bottom:0;z-index:1;border-top-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base)}
      .swarm-system-savebar-actions {display:flex;flex-wrap:wrap;gap:8px;margin-inline-start:auto}
      .swarm-system-feedback {display:flex;align-items:center;gap:8px;min-height:20px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
      .swarm-system-feedback[data-tone=danger] {color:var(--dsw-alias-state-error-primary)}
      .swarm-system-feedback:is([data-tone=warning],[data-tone=attention]) {color:var(--dsw-alias-label-primary)}
      .swarm-system-state {display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:14px 16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-card-fill)}
      .swarm-system-banner {position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;padding:12px 16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-card-fill)}
      .swarm-system-banner p {flex:1 1 240px;font-size:13px;line-height:20px}
      .swarm-system-banner[data-tone=danger] {border-color:var(--dsw-alias-state-error-primary)}
      .swarm-system-banner[data-tone=danger] p {color:var(--dsw-alias-state-error-primary)}
      @container (max-width:600px) {
        .swarm-system-overview dl {grid-template-columns:minmax(0,1fr);gap:2px}
        .swarm-system-overview dd {margin-bottom:8px}
        .swarm-system-choice-fields,.swarm-system-mode-grid,.swarm-system-role-form,.swarm-system-pool-fields {grid-template-columns:minmax(0,1fr)}
      }
      @media (prefers-reduced-motion:reduce) {
        .swarm-system-settings *,.swarm-system-settings *::before {transition:none !important}
        .swarm-system-settings button:not(:disabled):active {transform:none}
      }
    `;
    const fields = ['modelGroups', 'modelPool', 'expertRoles', 'effortPolicy', 'watchdog', 'teamCards'];
    // <swarm-system-logic>
    // Pure helpers (no React or host state): tests evaluate this block on its own.
    /** A route row only counts when both halves are non-empty strings. */
    const hasPair = (route) => typeof route?.provider === 'string' && route.provider !== ''
      && typeof route?.model === 'string' && route.model !== '';
    const pair = ({ provider, model }) => ({ provider, model });
    const keyOf = (route) => JSON.stringify([route?.provider, route?.model]);
    const unique = (rows) => {
      const seen = new Set();
      return rows.filter(row => {
        const key = keyOf(row);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    };
    const reorder = (rows, index, by) => {
      const next = rows.slice();
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    };
    const canonical = (value) => Array.isArray(value) ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
    const equal = (left, right) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
    /** Directory label when the model is known; otherwise the saved route itself, so the user can tell which one it was. */
    const labelOf = (row, catalog) => catalog.get(keyOf(row))?.label ?? `${row.model} · ${row.provider}`;
    const isReady = (snapshot) => snapshot?.status === 'ready' && Boolean(snapshot.value) && Number.isSafeInteger(snapshot.revision);
    // </swarm-system-logic>
    const sourceOf = (store) => ({ listen: callback => store.subscribe(callback), read: () => store.getSnapshot() });
    function modelCatalogCall(bound) {
      const models = typeof bound?.get === 'function' ? bound.get('remote.models') : undefined;
      if (typeof models?.catalog === 'function') return models.catalog();
      const session = bound?.remote?.session
        ?? (typeof bound?.get === 'function' ? bound.get('remote.session') : undefined);
      if (typeof session?.modelCatalog === 'function') return session.modelCatalog();
      return undefined;
    }
    const text = (name, value, className = 'swarm-system-muted') => element('p', { className, key: name }, value);
    const button = (label, onClick, disabled, ariaLabel, extra = {}) => element('button', {
      type: 'button', onClick, disabled, ...(ariaLabel === undefined ? {} : { 'aria-label': ariaLabel }), ...extra,
    }, label);
    const didLoad = (result) => result?.ok === true && Array.isArray(result.value?.groups);
    // A stalled catalog request must end in a retryable failure, never in an endless "loading" label.
    const catalogTimeoutMs = 15000;
    const withTimeout = (promise, milliseconds) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('model catalog request timed out')), milliseconds);
      Promise.resolve(promise).then(
        value => { clearTimeout(timer); resolve(value); },
        error => { clearTimeout(timer); reject(error); },
      );
    });
    // One rule set drives inline field errors, field visibility and the save-time check.
    const watchdogLimits = { warnTokens: [1, Number.MAX_SAFE_INTEGER], graceMs: [1000, 600000], maxRetries: [0, 2] };
    const modeFields = { off: [], notify: ['warnTokens'], stop: ['warnTokens', 'graceMs'], retry: ['warnTokens', 'maxRetries'] };
    const modeLabels = { off: 'off', notify: 'notify', stop: 'stop', retry: 'retryMode' };
    const statusTones = {
      saved: 'success', pending: 'attention', review: 'attention', reviewOverlap: 'warning', conflict: 'warning', poolReviewConflict: 'warning',
      reconnect: 'warning', offline: 'warning', saveFailed: 'danger', invalid: 'danger', transport: 'danger', loadFailed: 'danger',
      grantFailed: 'danger',
    };
    const invalidNumber = (field, raw) => {
      const [minimum, maximum] = watchdogLimits[field];
      const number = field === 'graceMs' && typeof raw !== 'number' ? NaN : Number(raw);
      return raw === '' || !Number.isSafeInteger(number) || number < minimum || number > maximum;
    };
    // <swarm-system-roles-logic>
    // Roles, effort policy and authorization rules mirror lib/config.js and lib/policy.js.
    // Kept free of React so tests can evaluate this block on its own.
    const tierKey = tier => `effort${tier.charAt(0).toUpperCase()}${tier.slice(1)}`;
    const modelTierKey = tier => `tier${tier.charAt(0).toUpperCase()}${tier.slice(1)}`;
    const clone = value => structuredClone(value);
    const defaultPolicy = () => clone({ ...UI_EFFORT_POLICY_DEFAULTS, protectedEfforts: [...UI_EFFORT_POLICY_DEFAULTS.protectedEfforts] });
    /** Draft-facing policy shape; undefined when the saved value is unusable. Missing keys fall back to schema defaults; only undefined gets defaults. */
    function normalizePolicy(value) {
      if (value === undefined) return defaultPolicy();
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
      const protectedEfforts = value.protectedEfforts === undefined ? [...UI_EFFORT_POLICY_DEFAULTS.protectedEfforts] : value.protectedEfforts;
      const protectedTiers = value.protectedTiers === undefined ? [...UI_EFFORT_POLICY_DEFAULTS.protectedTiers] : value.protectedTiers;
      const protectRescueRole = value.protectRescueRole === undefined ? true : value.protectRescueRole;
      const preferHeterogeneousReview = value.preferHeterogeneousReview === undefined ? true : value.preferHeterogeneousReview;
      if (!Array.isArray(protectedEfforts) || !Array.isArray(protectedTiers) || typeof protectRescueRole !== 'boolean' || typeof preferHeterogeneousReview !== 'boolean') return undefined;
      if (new Set(protectedEfforts).size !== protectedEfforts.length || !protectedEfforts.every(tier => UI_EFFORT_TIERS.includes(tier))) return undefined;
      if (new Set(protectedTiers).size !== protectedTiers.length || !protectedTiers.every(tier => UI_MODEL_TIERS.includes(tier))) return undefined;
      return {
        protectedEfforts: UI_EFFORT_TIERS.filter(tier => protectedEfforts.includes(tier)),
        protectedTiers: UI_MODEL_TIERS.filter(tier => protectedTiers.includes(tier)),
        protectRescueRole, preferHeterogeneousReview,
      };
    }
    // Display fallback only: an invalid saved policy stays flagged by `policyInvalid` and blocks saving.
    const readSavedEffortPolicy = value => normalizePolicy(value) ?? defaultPolicy();
    /** Only undefined means "use defaults"; 'defaults' stays a sentinel. null and every other value are kept as-is so corruption is reported instead of hidden. */
    const readSavedExpertRoles = value => value === undefined || value === 'defaults' ? 'defaults' : value;
    const isRoleObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const textOf = value => typeof value === 'string' ? value : '';
    /** 'defaults' expands the nine built-ins for display; a table keeps its entries; anything else is corrupt and yields no roles. */
    const roleTable = (value) => {
      const saved = readSavedExpertRoles(value);
      if (saved === 'defaults') return { corrupt: false, roles: UI_DEFAULT_EXPERT_ROLES.map(role => ({ ...role })) };
      if (isRoleObject(saved) && Array.isArray(saved.roles)) return { corrupt: false, roles: saved.roles };
      return { corrupt: true, roles: [] };
    };
    const rolesOf = value => roleTable(value).roles;
    const rolesCorrupt = value => roleTable(value).corrupt;
    const normalizeField = (field, value) => field === 'effortPolicy' ? normalizePolicy(value) ?? value
      : field === 'expertRoles' ? readSavedExpertRoles(value)
      : field === 'modelPool' ? (value === undefined ? 'legacy'
        : poolState(value).mode === 'pool' && poolState(value).valid ? normalizePool(value) : value)
      : field === 'teamCards' ? (value === undefined ? 'defaults' : value) : value;
    const emptyRole = () => ({ id: '', name: '', description: '', defaultGroup: 'experts', defaultTier: '', provider: '', model: '', defaultEffort: '', promptTemplate: '', protected: false, builtIn: false });
    const builtinRoleIds = new Set(UI_DEFAULT_EXPERT_ROLES.map(role => role.id));
    /** lib/config.js ROLE_IDENT: non-empty, no control characters, at least one non-space character. */
    const roleIdent = /^[^\p{Cc}]*[^\p{Cc}\s][^\p{Cc}]*$/u;
    const controlChar = /\p{Cc}/u;
    const roleTextControl = (value, allowed) => controlChar.test(value.replace(allowed, ''));
    /** Same checks as lib/config.js validateExpertRole/validateExpertRoles, keyed by the dictionary message name for each field. */
    function roleErrors(role, index, roles, configuredKeys) {
      if (!isRoleObject(role)) return { id: 'roleShapeInvalid' };
      const errors = {};
      const id = textOf(role.id);
      if (typeof role.id !== 'string' || !UI_ROLE_ID_PATTERN.test(id)) errors.id = 'roleIdInvalid';
      else if (roles.some((other, position) => position !== index && isRoleObject(other) && other.id === id)) errors.id = 'roleIdDuplicate';
      else if (role.builtIn !== undefined && typeof role.builtIn !== 'boolean') errors.builtIn = 'roleBuiltInInvalid';
      else if (role.builtIn === true && !builtinRoleIds.has(id)) errors.id = 'roleBuiltInMismatch';
      else if (role.builtIn !== true && builtinRoleIds.has(id)) errors.id = 'roleIdReserved';
      const name = role.name === undefined ? '' : role.name;
      if (typeof name !== 'string' || name.trim() === '') errors.name = 'roleNameRequired';
      else if (name.length > 40) errors.name = 'roleNameTooLong';
      else if (controlChar.test(name)) errors.name = 'roleNameControl';
      const description = role.description === undefined ? '' : role.description;
      if (typeof description !== 'string' || description.length > 240) errors.description = 'roleDescriptionTooLong';
      else if (roleTextControl(description, /[\r\n]/gu)) errors.description = 'roleDescriptionControl';
      const promptTemplate = role.promptTemplate === undefined ? '' : role.promptTemplate;
      if (typeof promptTemplate !== 'string' || promptTemplate.length > 4000) errors.prompt = 'rolePromptTooLong';
      else if (roleTextControl(promptTemplate, /[\r\n\t]/gu)) errors.prompt = 'rolePromptControl';
      const provider = role.provider === undefined ? '' : role.provider;
      const model = role.model === undefined ? '' : role.model;
      if (typeof provider !== 'string' || typeof model !== 'string') errors.binding = 'roleBindingPair';
      else if ((provider === '') !== (model === '')) errors.binding = 'roleBindingPair';
      else if (provider !== '' && (!roleIdent.test(provider) || !roleIdent.test(model))) errors.binding = 'roleBindingInvalid';
      else if (provider !== '' && !configuredKeys.has(keyOf({ provider, model }))) errors.binding = 'roleBindingUnavailable';
      const defaultGroup = role.defaultGroup === undefined ? 'experts' : role.defaultGroup;
      if (!['executors', 'experts'].includes(defaultGroup)) errors.group = 'roleGroupInvalid';
      const defaultTier = role.defaultTier === undefined ? '' : role.defaultTier;
      if (defaultTier !== '' && !UI_MODEL_TIERS.includes(defaultTier)) errors.tier = 'roleTierInvalid';
      const defaultEffort = role.defaultEffort === undefined ? '' : role.defaultEffort;
      if (defaultEffort !== '' && !UI_EFFORT_TIERS.includes(defaultEffort)) errors.effort = 'roleEffortInvalid';
      if (role.protected !== undefined && typeof role.protected !== 'boolean') errors.protected = 'roleProtectedInvalid';
      return errors;
    }
    /** Fail-closed view of the unified pool: undefined/'legacy' is legacy mode, bad shapes are corrupt, row problems stay visible in place. */
    function poolState(value) {
      if (value === undefined || value === 'legacy') return { mode: 'legacy' };
      if (!isRoleObject(value)) return { mode: 'corrupt' };
      const defaultTier = value.defaultTier === undefined ? UI_MODEL_POOL_DEFAULTS.defaultTier : value.defaultTier;
      const paidBeforeFallback = value.paidBeforeFallback === undefined ? false : value.paidBeforeFallback;
      if (!UI_MODEL_TIERS.includes(defaultTier) || typeof paidBeforeFallback !== 'boolean' || !Array.isArray(value.rows)) return { mode: 'corrupt' };
      if (!value.rows.every(isRoleObject)) return { mode: 'corrupt' };
      const rows = value.rows.map(row => ({ ...row }));
      const errors = rows.map((row, index) => poolRowErrors(row, index, rows));
      return {
        mode: 'pool', pool: { defaultTier, paidBeforeFallback, rows }, errors,
        valid: errors.every(entry => Object.keys(entry).length === 0),
      };
    }
    function poolRowErrors(row, index, rows) {
      if (!isRoleObject(row)) return { row: 'poolRowInvalid' };
      const errors = {};
      if (typeof row.provider !== 'string' || !roleIdent.test(row.provider)) errors.provider = 'poolProviderInvalid';
      if (typeof row.model !== 'string' || !roleIdent.test(row.model)) errors.model = 'poolModelInvalid';
      if (UI_MODEL_TIERS.includes(row.tier) === false) errors.tier = 'poolTierInvalid';
      if (typeof row.provider === 'string' && typeof row.model === 'string') {
        const key = keyOf(row);
        if (rows.some((other, position) => position !== index && isRoleObject(other) && keyOf(other) === key)) errors.route = 'poolDuplicate';
      }
      if (row.defaultEffort !== undefined && row.defaultEffort !== '' && !UI_EFFORT_TIERS.includes(row.defaultEffort)) errors.defaultEffort = 'poolEffortInvalid';
      if (row.preferred !== undefined && typeof row.preferred !== 'boolean') errors.preferred = 'poolRowInvalid';
      if (row.protected !== undefined && typeof row.protected !== 'boolean') errors.protected = 'poolRowInvalid';
      if (row.note !== undefined && (typeof row.note !== 'string' || row.note.length > 120)) errors.note = 'poolNoteInvalid';
      if (row.costWeight !== undefined) {
        const weight = typeof row.costWeight === 'string' ? (row.costWeight.trim() === '' ? NaN : Number(row.costWeight)) : row.costWeight;
        if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) errors.costWeight = 'poolCostInvalid';
      }
      return errors;
    }
    function normalizePool(value) {
      const state = poolState(value);
      if (state.mode !== 'pool' || !state.valid) return undefined;
      const { defaultTier, paidBeforeFallback, rows } = state.pool;
      return {
        defaultTier, paidBeforeFallback,
        rows: rows.map(row => {
          const out = {
            provider: row.provider, model: row.model, tier: row.tier,
            defaultEffort: typeof row.defaultEffort === 'string' ? row.defaultEffort : '',
            preferred: row.preferred === true, protected: row.protected === true,
            note: typeof row.note === 'string' ? row.note : '',
          };
          if (row.costWeight !== undefined) out.costWeight = typeof row.costWeight === 'string' ? Number(row.costWeight) : row.costWeight;
          return out;
        }),
      };
    }
    const poolValid = (value) => {
      const state = poolState(value);
      return state.mode !== 'corrupt' && (state.mode === 'legacy' || state.valid);
    };
    /** Lossless seed for the legacy -> unified switch (executors -> work, experts -> think, first duplicate wins). */
    function legacyPoolRows(groups) {
      if (!isRoleObject(groups)) return [];
      const seen = new Set();
      const rows = [];
      for (const [group, tier] of [['executors', 'work'], ['experts', 'think']]) {
        const list = Array.isArray(groups[group]) ? groups[group] : [];
        for (const row of list) {
          if (!hasPair(row)) continue;
          const key = keyOf(row);
          if (seen.has(key)) continue;
          seen.add(key);
          rows.push({
            provider: row.provider, model: row.model, tier,
            defaultEffort: UI_EFFORT_TIERS.includes(row.reasoningEffort) ? row.reasoningEffort : '',
            preferred: false, protected: row.protected === true,
            note: typeof row.note === 'string' ? row.note.slice(0, 120) : '',
          });
        }
      }
      return rows;
    }
    /** Same precedence as lib/policy.js roleDefaultTier: explicit tier > built-in map > legacy group > pool default. */
    function roleTierOf(roleId, roles) {
      const role = Array.isArray(roles) ? roles.find(item => isRoleObject(item) && item.id === roleId) : undefined;
      if (role && UI_MODEL_TIERS.includes(role.defaultTier)) return role.defaultTier;
      if (Object.prototype.hasOwnProperty.call(UI_ROLE_DEFAULT_TIERS, roleId)) return UI_ROLE_DEFAULT_TIERS[roleId];
      if (role?.defaultGroup === 'executors') return 'work';
      if (role?.defaultGroup === 'experts') return 'think';
      return UI_MODEL_POOL_DEFAULTS.defaultTier;
    }
    function teamCardsOf(value) {
      if (value === undefined || value === 'defaults') return { corrupt: false, custom: false, cards: UI_DEFAULT_TEAM_CARDS };
      if (isRoleObject(value) && Array.isArray(value.cards)) return { corrupt: false, custom: true, cards: value.cards };
      return { corrupt: true, custom: false, cards: [] };
    }
    const UI_SCOPE_PARAM = /^\$[a-zA-Z][a-zA-Z0-9_-]*$/;
    const UI_SCOPE_GLOB = /[*?[\]{}]/;
    function normalizeWriteScope(raw) {
      if (typeof raw !== 'string' || /\p{Cc}/u.test(raw)) return undefined;
      const trimmed = raw.trim();
      if (trimmed === '' || UI_SCOPE_PARAM.test(trimmed) || UI_SCOPE_GLOB.test(trimmed)) return undefined;
      if (/^(?:[\\/]{2}|[\\/]|[a-zA-Z]:)/.test(trimmed)) return undefined;
      const segments = trimmed.replace(/\\/gu, '/').split('/').filter(segment => segment !== '' && segment !== '.');
      if (segments.length === 0 || segments.some(segment => segment === '..')) return undefined;
      return segments.join('/').toLowerCase();
    }
    /** Same overlap rule as lib/cards.js: equal or one path is a directory ancestor of the other; unknown scopes never conflict. */
    const writeScopesOverlap = (left, right) => {
      const a = normalizeWriteScope(left);
      const b = normalizeWriteScope(right);
      if (a === undefined || b === undefined) return false;
      return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
    };
    function detectWriteScopeConflicts(slots) {
      const list = Array.isArray(slots) ? slots : [];
      const valid = [];
      const skipped = new Set();
      for (const slot of list) {
        if (!isRoleObject(slot)) continue;
        const id = typeof slot.slotId === 'string' ? slot.slotId : '';
        if (id === '' || skipped.has(id)) continue;
        skipped.add(id);
        if (slot.when === 'blocked_and_authorized') continue;
        if (!Array.isArray(slot.writeScopes) || slot.writeScopes.length === 0) continue;
        valid.push(slot);
      }
      const byId = new Map(valid.map(slot => [slot.slotId, slot]));
      const ancestorsOf = (slotId) => {
        const out = new Set();
        const stack = [slotId];
        while (stack.length > 0) {
          const id = stack.pop();
          const slot = byId.get(id);
          if (!slot || !Array.isArray(slot.blockedBy)) continue;
          for (const dependency of slot.blockedBy) {
            if (typeof dependency !== 'string' || out.has(dependency)) continue;
            out.add(dependency);
            stack.push(dependency);
          }
        }
        return out;
      };
      const conflicts = [];
      for (let i = 0; i < valid.length; i += 1) {
        const a = valid[i];
        const aAncestors = ancestorsOf(a.slotId);
        for (let j = i + 1; j < valid.length; j += 1) {
          const b = valid[j];
          if (aAncestors.has(b.slotId) || ancestorsOf(b.slotId).has(a.slotId)) continue;
          for (const left of a.writeScopes) {
            const pathA = normalizeWriteScope(left);
            if (pathA === undefined) continue;
            for (const right of b.writeScopes) {
              const pathB = normalizeWriteScope(right);
              if (pathB === undefined || !writeScopesOverlap(left, right)) continue;
              conflicts.push({ slotA: a.slotId, slotB: b.slotId, paths: [pathA, pathB] });
            }
          }
        }
      }
      return conflicts;
    }
    /** A model directory entry may list more effort ids than the five policy tiers; never call a listed one unavailable. */
    const effortEntry = (efforts, tier) => Array.isArray(efforts)
      ? efforts.find(item => isRoleObject(item) && item.id === tier) : undefined;
    function tierOptions(policy, known, efforts, value, translate) {
      const protectedEfforts = Array.isArray(policy?.protectedEfforts) ? policy.protectedEfforts : [];
      return UI_EFFORT_TIERS.map(tier => {
        const option = known ? effortEntry(efforts, tier) : undefined;
        const supported = !known || Boolean(option);
        const saved = value === tier;
        let label = (typeof option?.name === 'string' && option.name !== '' ? option.name : translate(tierKey(tier)));
        if (protectedEfforts.includes(tier)) label += ` · ${translate('protectedTag')}`;
        if (!supported) label += saved ? ` · ${translate('previousEffort')}` : ` (${translate('effortUnsupported')})`;
        return element('option', { key: tier, value: tier, disabled: !supported && !saved }, label);
      });
    }
    /** Saved value outside the five policy tiers: keep it when the directory lists it (or the model is unknown); flag it only when a known model proves it is gone. */
    function extraEffortOption(value, known, efforts, translate) {
      if (typeof value !== 'string' || value === '' || UI_EFFORT_TIERS.includes(value)) return null;
      if (!known) return element('option', { value, disabled: false }, value);
      const entry = effortEntry(efforts, value);
      if (entry) return element('option', { value, disabled: false }, typeof entry.name === 'string' && entry.name !== '' ? entry.name : value);
      return element('option', { value, disabled: true }, translate('previousEffort'));
    }
    /**
     * Grants the wanted models to the host's subagent allowlist (D-02=A: only models configured for delegation are passed in).
     * An empty set needs no write and is not a failure. Returns false only when a required write was refused.
     */
    async function grantModels(rows, { readAuthorization, mutate }) {
      const wanted = unique((Array.isArray(rows) ? rows : []).filter(hasPair).map(pair));
      if (wanted.length === 0) return true;
      if (typeof mutate !== 'function') return false;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const current = readAuthorization();
        if (!isReady(current) || !current.writable) return false;
        const value = current.value ?? {};
        const existing = Array.isArray(value.allowedModels) ? value.allowedModels.filter(hasPair).map(pair) : [];
        const missing = wanted.filter(row => !existing.some(item => keyOf(item) === keyOf(row)));
        if (missing.length === 0 && value.enabled === true) return true;
        const operations = [{ op: 'set', path: ['allowedModels'], value: [...existing, ...missing] }];
        // An allowlist is inert while model selection is off, so enable it in the same write;
        // otherwise the authorization would look done and still be ignored.
        if (value.enabled !== true) operations.push({ op: 'set', path: ['enabled'], value: true });
        try {
          if (await mutate(operations, current.revision)) return true;
        } catch { /* Retry once with a freshly read revision, then let the caller report it. */ }
      }
      return false;
    }
    /** Guards asynchronous authorization feedback so only the newest request may replace the current message. */
    function makeGrantGuard() {
      let sequence = 0;
      return {
        next: () => { sequence += 1; return sequence; },
        invalidate: () => { sequence += 1; return sequence; },
        isCurrent: ticket => ticket === sequence,
      };
    }
    // </swarm-system-roles-logic>
    /** D-02=A: role bindings are chosen only from configured models, so the group rows are the complete single-source grant set. */
    const authorizationRows = settings => {
      const groups = importedGroups(settings);
      return unique([...groups.executors, ...groups.experts].filter(hasPair).map(pair));
    };
    /** All five tiers are always offered; support is marked only when the directory knows the model the role is bound to. */
    function EffortTier(props) {
      const { id, label, value, policy, onChange, translate, known = false, efforts = [], ...rest } = props;
      const current = typeof value === 'string' ? value : '';
      return element('select', { id, value: current, 'aria-label': label, ...rest,
        onChange: event => { if (event.target.value !== current) onChange(event.target.value); } },
        element('option', { value: '' }, translate('defaultEffort')),
        ...tierOptions(policy, known, efforts, current, translate),
        extraEffortOption(current, known, efforts, translate));
    }

    /** Number fields that matter for the chosen mode, plus any invalid value that would otherwise block saving unseen. */
    function watchdogFields(value) {
      const shown = new Set(modeFields[value?.mode] ?? []);
      for (const field of Object.keys(watchdogLimits)) if (invalidNumber(field, value?.[field])) shown.add(field);
      return shown;
    }

    /** Overview checks, derived only from the draft, the model directory and the host's subagent authorization. */
    function readinessOf({ groups, catalog, catalogStatus, allowed }) {
      const rows = unique([...groups.executors, ...groups.experts]);
      const unavailable = row => catalogStatus === 'ready' && !catalog.has(keyOf(row));
      const blocked = allowed ? rows.filter(row => !unavailable(row) && !allowed.has(keyOf(row))).length : 0;
      const missing = rows.filter(unavailable).length;
      const issues = [];
      if (groups.executors.length === 0) issues.push({ key: 'needExecutor' });
      if (blocked > 0) issues.push({ key: 'needAccess', count: blocked });
      if (missing > 0) issues.push({ key: 'unavailableSaved', count: missing });
      return issues;
    }

    function directoryOf(catalog) {
      const models = (catalog?.groups ?? []).flatMap((group) => (group.models ?? [])
        .filter(model => typeof model.name === 'string' && model.name.trim())
        .map(model => ({ provider: group.id, model: model.id, name: model.name,
          // The catalog group carries the provider's display name; fall back to its id.
          channel: typeof group.name === 'string' && group.name.trim() ? group.name.trim() : group.id,
          // The directory may list more effort ids than the five policy tiers; keep every listed id usable.
          efforts: (Array.isArray(model.reasoning?.efforts) ? model.reasoning.efforts : [])
            .filter(effort => isRoleObject(effort) && typeof effort.id === 'string' && effort.id.trim() !== '')
            .map(effort => ({ id: effort.id, name: typeof effort.name === 'string' ? effort.name : effort.id })) })));
      // Always name the owning channel: one model can be served by several routes,
      // and the host's own model lists print the provider beside every model.
      return unique(models).map(model => ({ ...model,
        label: model.channel ? `${model.name} · ${model.channel}` : model.name }));
    }

    function PickModel({ label, placeholder, rows, onPick, pickerProps = {} }) {
      const id = useId();
      return element('div', { className: 'swarm-system-add' },
        element('label', { htmlFor: id }, label),
        element('select', { id, value: '', 'data-swarm-system-model-picker': '', disabled: rows.length === 0, ...pickerProps,
          onChange: event => { if (event.target.value !== '') onPick(rows[Number(event.target.value)]); } },
        element('option', { value: '', disabled: true }, placeholder),
        ...rows.map((row, index) => element('option', { key: keyOf(row), value: String(index) }, row.label))));
    }

    function importedGroups(settings) {
      if (Array.isArray(settings.modelGroups?.executors) && Array.isArray(settings.modelGroups?.experts)) return settings.modelGroups;
      const executor = settings.executor;
      return {
        executors: hasPair(executor) ? [{ ...pair(executor), note: '', reasoningEffort: executor.reasoningEffort ?? 'max' }] : [],
        experts: unique((settings.experts ?? []).filter(hasPair)).map(row => ({
          ...pair(row), reasoningEffort: row.reasoningEffort ?? '',
          note: ([row.model, `${row.provider}/${row.model}`].includes(row.label) ? '' : row.label ?? '').slice(0, 120),
        })),
      };
    }

    function RowEffort({ row, name, update, catalog, policy, translate }) {
      const id = useId();
      const known = catalog.has(keyOf(row));
      const entry = known ? catalog.get(keyOf(row)) : undefined;
      const efforts = entry?.efforts ?? [];
      const value = row.reasoningEffort ?? '';
      return element('div', { className: 'swarm-system-field' }, element('label', { htmlFor: id }, translate('effort')),
        element('select', { id, value, 'aria-label': `${translate('effort')}: ${name}`,
          onChange: event => { if (event.target.value !== value) update({ reasoningEffort: event.target.value }); } },
          element('option', { value: '' }, translate('defaultEffort')),
          ...tierOptions(policy, known, efforts, value, translate),
          // A saved value outside the five tiers is kept visible; only a known model can prove it is gone.
          extraEffortOption(value, known, efforts, translate)));
    }

    function OrderedModels({ group, rows, update, models, catalog, catalogStatus, allowed, grant, policy, translate }) {
      const title = translate(group);
      const executor = group === 'executors';
      const groupRef = useRef(null);
      const available = models.filter(model => !rows.some(row => keyOf(row) === keyOf(model)));
      const placeholder = catalogStatus === 'loading' ? translate('directoryLoading')
        : catalogStatus === 'offline' ? translate('offline')
          : catalogStatus === 'error' ? translate('directoryFailedAll')
            : available.length > 0 ? translate('chooseModel') : translate(models.length > 0 ? 'noMoreModels' : 'noModels');
      // Keyboard users keep their place: after a removal, focus the next row's remove button or the add picker.
      const focusAfterRemove = (index) => requestAnimationFrame(() => {
        const removes = groupRef.current?.querySelectorAll('[data-swarm-system-remove]') ?? [];
        (removes[Math.min(index, removes.length - 1)] ?? groupRef.current?.querySelector('[data-swarm-system-model-picker]'))?.focus();
      });
      return element('section', { ref: groupRef, className: 'swarm-system-group', 'data-swarm-system-group': group, 'aria-label': title },
        element('div', { className: 'swarm-system-group-head' }, element('h5', null, title),
          text('help', translate(executor ? 'executorHelp' : 'expertHelp'))),
        rows.length ? element('ol', { className: 'swarm-system-list' }, ...rows.map((row, index) => {
          const known = catalog.has(keyOf(row));
          const unavailable = !known && catalogStatus === 'ready';
          const name = labelOf(row, catalog);
          const updateRow = fields => update(rows.map((item, position) => position === index ? { ...item, ...fields } : item));
          return element('li', { key: keyOf(row), className: 'swarm-system-choice', 'data-swarm-system-primary': index === 0 ? '' : undefined },
            element('div', { className: 'swarm-system-choice-head' },
              element('span', { className: 'swarm-system-rank', 'aria-hidden': 'true' }, String(index + 1)),
              element('div', { className: 'swarm-system-choice-title' },
                element('span', { className: known ? 'swarm-system-model-name' : 'swarm-system-model-name swarm-system-muted' }, name),
                index === 0 ? element('span', { className: 'swarm-system-chip', 'data-tone': 'accent' }, translate('primary')) : null,
                unavailable ? element('span', { className: 'swarm-system-chip', 'data-tone': 'warning' }, translate('unavailableChip')) : null,
                !unavailable && allowed && !allowed.has(keyOf(row)) ? element('span', { className: 'swarm-system-chip', 'data-tone': 'warning',
                  'data-swarm-system-not-authorized': '' }, translate('notAuthorized')) : null),
              element('div', { className: 'swarm-system-row-actions' },
                // Boundary moves stay focusable (aria-disabled) so the focused arrow is not lost when its row reaches an end.
                button('↑', () => { if (index > 0) update(reorder(rows, index, -1)); }, undefined, `${translate('up')}: ${name}`,
                  { className: 'swarm-system-icon-button', title: translate('up'), 'aria-disabled': index === 0 ? 'true' : undefined }),
                button('↓', () => { if (index < rows.length - 1) update(reorder(rows, index, 1)); }, undefined, `${translate('down')}: ${name}`,
                  { className: 'swarm-system-icon-button', title: translate('down'), 'aria-disabled': index === rows.length - 1 ? 'true' : undefined }),
                button(translate('remove'), () => {
                  update(rows.filter((_item, position) => position !== index));
                  focusAfterRemove(index);
                }, false, `${translate('remove')}: ${name}`, { className: 'swarm-system-quiet-button', 'data-swarm-system-remove': '' }))),
            element('div', { className: 'swarm-system-choice-fields' },
              element('label', { className: 'swarm-system-field' }, element('span', null, translate('note')),
                element('input', { type: 'text', value: row.note, maxLength: 120, placeholder: translate('noteExample'),
                  'aria-label': `${translate('note')}: ${name}`, onChange: event => updateRow({ note: event.target.value }) })),
              element(RowEffort, { row, name, update: updateRow, catalog, policy, translate })));
        })) : element('p', { className: 'swarm-system-empty', 'data-tone': executor ? 'warning' : undefined },
          translate(executor ? 'emptyExecutors' : 'emptyExperts')),
        element(PickModel, { label: translate(executor ? 'addExecutor' : 'addExpert'), placeholder, rows: available,
          // Picking a model IS the authorization: allow it for subagents at the same moment,
          // so the user never has to repeat the same choice under Plugins → Subagent.
          onPick: model => {
            update([...rows, { ...pair(model), note: '', reasoningEffort: '' }]);
            void grant([model]);
          } }));
    }

    function UnifiedPoolFields({ value, change, models, catalog, catalogStatus, allowed, grant, policy, translate }) {
      const rootRef = useRef(null);
      const edgeId = useId();
      const state = poolState(value);
      const initialRows = state.mode === 'pool' ? state.pool.rows : [];
      const [edgeOpen, setEdgeOpen] = useState(() => initialRows.some(row => UI_EDGE_MODEL_TIERS.includes(row.tier)));
      const [dragging, setDragging] = useState(null);
      const [dragOver, setDragOver] = useState(null);
      if (state.mode !== 'pool') return null;
      const { defaultTier, paidBeforeFallback, rows } = state.pool;
      const updatePool = patch => change('modelPool', { ...state.pool, ...patch });
      const updateRows = nextRows => updatePool({ rows: nextRows });
      const updateRow = (index, fields) => updateRows(rows.map((row, position) => position === index ? { ...row, ...fields } : row));
      const groupKeyOf = row => UI_MODEL_TIERS.includes(row.tier) ? row.tier : 'invalid';
      const entriesOf = key => rows.map((row, index) => ({ row, index })).filter(entry => groupKeyOf(entry.row) === key);
      const placeholder = catalogStatus === 'loading' ? translate('directoryLoading')
        : catalogStatus === 'offline' ? translate('offline')
          : catalogStatus === 'error' ? translate('directoryFailedAll')
            : models.length > 0 ? translate('poolChoose') : translate('noModels');
      const reorderRow = (key, fromTierIndex, toTierIndex) => {
        const positions = entriesOf(key).map(entry => entry.index);
        if (fromTierIndex === toTierIndex || fromTierIndex < 0 || toTierIndex < 0 || fromTierIndex >= positions.length || toTierIndex >= positions.length) return;
        const tierRows = positions.map(position => rows[position]);
        const [moved] = tierRows.splice(fromTierIndex, 1);
        tierRows.splice(toTierIndex, 0, moved);
        const nextRows = rows.slice();
        positions.forEach((position, slot) => { nextRows[position] = tierRows[slot]; });
        updateRows(nextRows);
      };
      const moveRow = (key, tierIndex, by) => {
        const positions = entriesOf(key).map(entry => entry.index);
        const target = tierIndex + by;
        if (target < 0 || target >= positions.length) return;
        const nextRows = rows.slice();
        [nextRows[positions[tierIndex]], nextRows[positions[target]]] = [nextRows[positions[target]], nextRows[positions[tierIndex]]];
        updateRows(nextRows);
        requestAnimationFrame(() => {
          rootRef.current?.querySelector(`[data-swarm-system-pool-${by < 0 ? 'up' : 'down'}="${key}:${target}"]`)?.focus();
        });
      };
      const removeRow = (key, tierIndex, index) => {
        const nextRows = rows.filter((_row, position) => position !== index);
        updateRows(nextRows);
        const remaining = nextRows.filter(row => groupKeyOf(row) === key).length;
        requestAnimationFrame(() => {
          const root = rootRef.current;
          if (!root) return;
          if (remaining > 0) {
            root.querySelector(`[data-swarm-system-pool-tier="${key}"] [data-swarm-system-pool-remove="${Math.min(tierIndex, remaining - 1)}"]`)?.focus();
            return;
          }
          const picker = root.querySelector(`[data-swarm-system-pool-add="${key}"]`);
          if (picker && !picker.disabled) picker.focus();
          else (root.querySelector(`[data-swarm-system-pool-tier-group="${key}"] h5`)
            ?? root.querySelector('.swarm-system-group-head h5'))?.focus();
        });
      };
      const fieldError = (message, id) => message ? element('p', { className: 'swarm-system-field-error', id, role: 'alert' }, translate(message)) : null;
      const addPicker = key => {
        const available = models.filter(model => !rows.some(row => keyOf(row) === keyOf(model)));
        return element(PickModel, {
          label: translate('poolAdd', { tier: translate(modelTierKey(key)) }), placeholder, rows: available,
          pickerProps: { 'data-swarm-system-pool-add': key },
          onPick: model => {
            updateRows([...rows, { provider: model.provider, model: model.model, tier: key, defaultEffort: '', preferred: false, protected: false, note: '' }]);
            void grant([model]);
          },
        });
      };
      const renderRow = (entry, tierIndex, key) => {
        const { row, index } = entry;
        const errors = state.errors[index] ?? {};
        const known = catalog.has(keyOf(row));
        const entryModel = known ? catalog.get(keyOf(row)) : undefined;
        const efforts = entryModel?.efforts ?? [];
        const name = typeof row.provider === 'string' && row.provider !== '' && typeof row.model === 'string' && row.model !== ''
          ? `${row.model} · ${row.provider}` : translate('poolRowInvalid');
        const invalid = field => errors[field] ? 'true' : undefined;
        const providerErrorId = `${edgeId}-pool-${index}-provider`;
        const duplicate = errors.route;
        const isDragging = dragging !== null && dragging.key === key && dragging.tierIndex === tierIndex;
        const isDragOver = dragOver !== null && dragOver.key === key && dragOver.tierIndex === tierIndex && !isDragging;
        const parseDragPayload = event => {
          if (dragging && dragging.key === key) return dragging.tierIndex;
          const raw = event.dataTransfer?.getData('text/plain') ?? '';
          const prefix = `${key}:`;
          if (!raw.startsWith(prefix)) return -1;
          const parsed = Number.parseInt(raw.slice(prefix.length), 10);
          return Number.isInteger(parsed) && String(parsed) === raw.slice(prefix.length) ? parsed : -1;
        };
        return element('li', {
          key: `${index}:${keyOf(row)}`, className: 'swarm-system-choice', 'data-swarm-system-pool-row': String(index),
          draggable: true, 'data-swarm-system-dragging': isDragging ? '' : undefined, 'data-swarm-system-drag-over': isDragOver ? '' : undefined,
          onDragStart: event => {
            if (event.target?.closest?.('input,select,textarea,button')) { event.preventDefault(); return; }
            setDragging({ key, tierIndex });
            setDragOver(null);
            if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', `${key}:${tierIndex}`); }
          },
          onDragOver: event => {
            if (dragging && dragging.key !== key) return;
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
            if (!dragOver || dragOver.key !== key || dragOver.tierIndex !== tierIndex) setDragOver({ key, tierIndex });
          },
          onDragLeave: event => {
            if (!event.currentTarget?.contains?.(event.relatedTarget) && dragOver && dragOver.key === key && dragOver.tierIndex === tierIndex) setDragOver(null);
          },
          onDrop: event => {
            event.preventDefault();
            const fromTierIndex = parseDragPayload(event);
            setDragging(null);
            setDragOver(null);
            if (fromTierIndex >= 0 && fromTierIndex !== tierIndex) reorderRow(key, fromTierIndex, tierIndex);
          },
          onDragEnd: () => { setDragging(null); setDragOver(null); },
        },
          element('div', { className: 'swarm-system-choice-head' },
            element('span', { className: 'swarm-system-rank', 'aria-hidden': 'true' }, String(tierIndex + 1)),
            element('div', { className: 'swarm-system-choice-title' },
              element('span', { className: known ? 'swarm-system-model-name' : 'swarm-system-model-name swarm-system-muted' }, name),
              row.preferred === true ? element('span', { className: 'swarm-system-chip', 'data-tone': 'accent' }, translate('poolPreferred')) : null,
              (row.protected === true || policy.protectedTiers.includes(row.tier)) ? element('span', { className: 'swarm-system-chip', 'data-tone': 'accent' }, translate('poolProtected')) : null,
              known ? null : element('span', { className: 'swarm-system-chip', 'data-tone': 'warning' }, translate('unavailableChip'))),
            element('div', { className: 'swarm-system-row-actions' },
              button('↑', () => { if (tierIndex > 0) moveRow(key, tierIndex, -1); }, undefined, `${translate('up')}: ${name}`,
                { className: 'swarm-system-icon-button', title: translate('up'), 'aria-disabled': tierIndex === 0 ? 'true' : undefined, 'data-swarm-system-pool-up': `${key}:${tierIndex}` }),
              button('↓', () => { const count = entriesOf(key).length; if (tierIndex < count - 1) moveRow(key, tierIndex, 1); }, undefined, `${translate('down')}: ${name}`,
                { className: 'swarm-system-icon-button', title: translate('down'), 'aria-disabled': tierIndex === entriesOf(key).length - 1 ? 'true' : undefined, 'data-swarm-system-pool-down': `${key}:${tierIndex}` }),
              button(translate('remove'), () => removeRow(key, tierIndex, index), false, `${translate('remove')}: ${name}`,
                { className: 'swarm-system-quiet-button', 'data-swarm-system-pool-remove': String(tierIndex) }))),
          duplicate ? element('p', { className: 'swarm-system-field-error', role: 'alert' }, translate(duplicate)) : null,
          element('div', { className: 'swarm-system-pool-fields' },
            element('div', { className: 'swarm-system-field' },
              element('span', null, translate('poolProvider')),
              element('input', { type: 'text', value: textOf(row.provider), 'aria-label': `${translate('poolProvider')}: ${name}`,
                'aria-invalid': invalid('provider') ?? (duplicate ? 'true' : undefined), 'aria-describedby': errors.provider ? providerErrorId : undefined,
                onChange: event => updateRow(index, { provider: event.target.value }) }),
              fieldError(errors.provider, providerErrorId)),
            element('div', { className: 'swarm-system-field' },
              element('span', null, translate('poolModel')),
              element('input', { type: 'text', value: textOf(row.model), 'aria-label': `${translate('poolModel')}: ${name}`,
                'aria-invalid': invalid('model') ?? (duplicate ? 'true' : undefined),
                onChange: event => updateRow(index, { model: event.target.value }) }),
              fieldError(errors.model)),
            element('div', { className: 'swarm-system-field' },
              element('span', null, translate('poolTier')),
              element('select', { value: UI_MODEL_TIERS.includes(row.tier) ? row.tier : '', 'aria-label': `${translate('poolTier')}: ${name}`,
                'aria-invalid': invalid('tier'), onChange: event => updateRow(index, { tier: event.target.value }) },
                UI_MODEL_TIERS.includes(row.tier) ? null : element('option', { value: '', disabled: true }, translate('poolTierInvalid')),
                ...UI_MODEL_TIERS.map(tier => element('option', { key: tier, value: tier }, translate(modelTierKey(tier))))),
              fieldError(errors.tier)),
            element('div', { className: 'swarm-system-field' },
              element('span', null, translate('defaultEffort')),
              element(EffortTier, {
                label: `${translate('defaultEffort')}: ${name}`, value: typeof row.defaultEffort === 'string' ? row.defaultEffort : '',
                policy, known, efforts, translate, 'aria-invalid': invalid('defaultEffort'),
                onChange: next => updateRow(index, { defaultEffort: next }),
              }),
              fieldError(errors.defaultEffort)),
            element('div', { className: 'swarm-system-field' },
              element('span', null, translate('poolCostWeight')),
              element('input', { type: 'number', min: '0', step: 'any', value: row.costWeight ?? '',
                'aria-label': `${translate('poolCostWeight')}: ${name}`, 'aria-invalid': invalid('costWeight'),
                onChange: event => updateRow(index, { costWeight: event.target.value === '' ? undefined : event.target.value }) }),
              fieldError(errors.costWeight)),
            element('div', { className: 'swarm-system-field' },
              element('span', null, translate('poolNote')),
              element('input', { type: 'text', value: textOf(row.note), maxLength: 120, placeholder: translate('poolNotePlaceholder'),
                'aria-label': `${translate('poolNote')}: ${name}`, 'aria-invalid': invalid('note'),
                onChange: event => updateRow(index, { note: event.target.value }) }),
              fieldError(errors.note))),
          element('div', { className: 'swarm-system-pool-flags' },
            element('label', null,
              element('input', { type: 'checkbox', checked: row.preferred === true, 'aria-invalid': invalid('preferred'),
                onChange: event => updateRow(index, { preferred: event.target.checked }) }),
              translate('poolPreferred')),
            element('label', null,
              element('input', { type: 'checkbox', checked: row.protected === true, 'aria-invalid': invalid('protected'),
                onChange: event => updateRow(index, { protected: event.target.checked }) }),
              translate('poolProtected')),
            errors.preferred ? element('span', { className: 'swarm-system-field-error', role: 'alert' }, translate(errors.preferred)) : null,
            errors.protected ? element('span', { className: 'swarm-system-field-error', role: 'alert' }, translate(errors.protected)) : null),
          allowed && !allowed.has(keyOf(row)) ? element('p', { className: 'swarm-system-field-error' }, translate('notAuthorized')) : null);
      };
      const renderTier = key => {
        const entries = entriesOf(key);
        const title = key === 'invalid' ? translate('poolTierInvalid') : translate(modelTierKey(key));
        const help = key === 'invalid' ? translate('poolRowInvalid') : translate(`${modelTierKey(key)}Help`);
        return element('div', { className: 'swarm-system-tier-group', key, 'data-swarm-system-pool-tier-group': key },
          element('div', { className: 'swarm-system-tier-head' },
            element('h5', { tabIndex: -1 }, title),
            key === 'invalid' ? null : element('span', { className: 'swarm-system-chip' }, translate('poolRowCount', { count: entries.length }))),
          text(`${key}-help`, help),
          entries.length
            ? element('ol', { className: 'swarm-system-list', 'data-swarm-system-pool-tier': key, 'aria-label': title },
              ...entries.map((entry, tierIndex) => renderRow(entry, tierIndex, key)))
            : null,
          key === 'invalid' ? null : addPicker(key));
      };
      const edgeCount = rows.filter(row => UI_EDGE_MODEL_TIERS.includes(row.tier)).length;
      const hasErrors = !state.valid;
      return element('div', { ref: rootRef, className: 'swarm-system-group', 'data-swarm-system-pool': '' },
        element('div', { className: 'swarm-system-group-head' }, element('h5', { tabIndex: -1 }, translate('modelPool')),
          text('pool-help', translate('modelPoolHelp'))),
        hasErrors ? element('p', { className: 'swarm-system-callout', 'data-tone': 'danger', 'data-swarm-system-pool-errors': '', role: 'alert' }, translate('poolInvalid')) : null,
        element('div', { className: 'swarm-system-choice-fields' },
          element('div', { className: 'swarm-system-field' },
            element('label', { htmlFor: `${edgeId}-default` }, translate('poolDefaultTier')),
            element('select', { id: `${edgeId}-default`, value: defaultTier,
              onChange: event => updatePool({ defaultTier: event.target.value }) },
              ...UI_MODEL_TIERS.map(tier => element('option', { key: tier, value: tier }, `${translate(modelTierKey(tier))} · ${tier}`)))),
          element('div', { className: 'swarm-system-field' },
            element('span', null, translate('paidBeforeFallback')),
            element('label', { className: 'swarm-system-field' },
              element('input', { type: 'checkbox', checked: paidBeforeFallback, onChange: event => updatePool({ paidBeforeFallback: event.target.checked }) }),
              element('span', { className: 'swarm-system-muted' }, translate('paidBeforeFallbackHelp'))))),
        rows.length === 0 ? element('p', { className: 'swarm-system-empty' }, translate('poolEmpty')) : null,
        element('div', { className: 'swarm-system-group-head' }, element('h5', null, translate('coreTiers'))),
        rows.some(row => !UI_MODEL_TIERS.includes(row.tier)) ? renderTier('invalid') : null,
        ...UI_CORE_MODEL_TIERS.map(renderTier),
        element('div', { className: 'swarm-system-tier-head' },
          element('h5', null, translate('edgeTiers')),
          button(`${translate(edgeOpen ? 'collapse' : 'expand')} · ${translate('poolEdgeToggle', { count: edgeCount })}`, () => setEdgeOpen(open => !open), undefined, undefined,
            { 'aria-expanded': edgeOpen, 'aria-controls': `${edgeId}-edge`, 'data-swarm-system-pool-toggle': '' })),
        element('div', { id: `${edgeId}-edge`, hidden: !edgeOpen }, ...UI_EDGE_MODEL_TIERS.map(renderTier)));
    }

    function ModelFields({ settings, legacyLists, change, models, catalog, catalogStatus, reloadCatalog, allowed, grant, policy, translate }) {
      const groups = importedGroups(settings);
      const pool = poolState(settings.modelPool);
      const switchToPool = () => change('modelPool', {
        defaultTier: UI_MODEL_POOL_DEFAULTS.defaultTier,
        paidBeforeFallback: UI_MODEL_POOL_DEFAULTS.paidBeforeFallback,
        rows: legacyPoolRows(groups),
      });
      const legacyEditors = ['executors', 'experts'].map(group => element(OrderedModels, { key: group, group, rows: groups[group],
        update: rows => change('modelGroups', { ...groups, [group]: rows }), models, catalog, catalogStatus, allowed, grant, policy, translate }));
      return element('section', { className: 'swarm-system-section', 'aria-label': translate('models') },
        element('div', { className: 'swarm-system-section-head' }, element('h4', null, translate('models')),
          text('order-help', translate('orderHelp'))),
        catalogStatus === 'ready' && models.length === 0
          ? element('div', { className: 'swarm-system-callout', 'data-tone': 'warning' },
            element('p', null, translate('noModelsHelp')), button(translate('retryCatalog'), reloadCatalog)) : null,
        catalogStatus === 'offline'
          ? element('div', { className: 'swarm-system-callout', 'data-tone': 'warning' }, element('p', null, translate('offline'))) : null,
        catalogStatus === 'partial' || catalogStatus === 'error'
          ? element('div', { className: 'swarm-system-callout', 'data-tone': 'warning' },
            element('p', null, translate(catalogStatus === 'error' ? 'directoryFailedAll' : 'directoryFailed')),
            button(translate('retryCatalog'), reloadCatalog)) : null,
        pool.mode === 'corrupt'
          ? element('div', { className: 'swarm-system-callout', 'data-tone': 'danger', 'data-swarm-system-pool-corrupt': '',
            'data-swarm-system-invalid': '', tabIndex: -1, role: 'alert' },
            element('p', null, translate('modelPoolCorrupt')), button(translate('switchToModelPool'), switchToPool))
          : null,
        pool.mode === 'legacy'
          ? element('div', { className: 'swarm-system-group', 'data-swarm-system-pool': 'legacy' },
            element('div', { className: 'swarm-system-group-head' }, element('h5', null, translate('modelPool')),
              text('pool-legacy-notice', translate('legacyPoolNotice'))),
            element('p', { className: 'swarm-system-callout', 'data-tone': 'warning' }, translate('poolLegacyOverview')),
            button(translate('switchToModelPool'), switchToPool, undefined, undefined, { 'data-swarm-system-pool-switch': '' }))
          : null,
        pool.mode === 'pool'
          ? element(UnifiedPoolFields, { value: settings.modelPool, change, models, catalog, catalogStatus, allowed, grant, policy, translate })
          : null,
        pool.mode === 'legacy' && legacyLists ? element('p', { className: 'swarm-system-callout', 'data-tone': 'warning' }, translate('legacyLists')) : null,
        pool.mode === 'legacy' ? legacyEditors : null);
    }

    /** The page's focal point: what the saved draft does right now, and what is still missing. */
    function Overview({ groups, mode, issues, accessKnown, accessEnabled, changed, stale, numbersInvalid, policy, pool, roles, rolesInvalid, policyInvalid, catalogStatus, catalog, translate }) {
      const route = (key, rows, emptyKey, required) => element('div', { className: 'swarm-system-overview-row', key },
        element('dt', null, translate(key)),
        element('dd', rows.length ? null : { 'data-empty': required ? 'required' : 'optional' },
          rows.length ? labelOf(rows[0], catalog) : translate(emptyKey),
          rows.length > 1 ? element('span', { className: 'swarm-system-overview-more' }, translate('backups', { count: rows.length - 1 })) : null));
      const notes = issues.map(issue => ({ ...issue, tone: issue.key === 'needExecutor' ? 'danger' : 'warning' }));
      if (numbersInvalid) notes.push({ key: 'fixNumbers', tone: 'danger' });
      if (rolesInvalid) notes.push({ key: 'invalidRoles', tone: 'danger' });
      if (policyInvalid) notes.push({ key: 'invalidPolicy', tone: 'danger' });
      if (pool.mode === 'corrupt' || (pool.mode === 'pool' && !pool.valid)) notes.push({ key: 'invalidPool', tone: 'danger' });
      if (stale) notes.push({ key: 'staleDraft', tone: 'warning' });
      if (!accessKnown && groups.executors.length + groups.experts.length > 0) notes.push({ key: 'authorization', tone: 'info' });
      // Claim readiness only after the model directory and the authorization have actually been checked.
      if (notes.length === 0 && accessKnown && catalogStatus === 'ready') notes.push({ key: changed ? 'readyDraft' : 'readySaved', tone: 'success' });
      const protectedRoles = roles.filter(role => role?.protected === true || (role?.id === 'rescue' && policy.protectRescueRole === true)).length;
      const levels = policy.protectedEfforts.length ? policy.protectedEfforts.map(tier => translate(tierKey(tier))).join(' / ') : translate('protectionNone');
      const tierLevels = policy.protectedTiers.length ? policy.protectedTiers.map(tier => translate(modelTierKey(tier))).join(' / ') : translate('protectionNone');
      const poolTier = pool.mode === 'pool' ? pool.pool.defaultTier : '';
      const edgeRows = pool.mode === 'pool' ? pool.pool.rows.filter(row => UI_EDGE_MODEL_TIERS.includes(row.tier)).length : 0;
      return element('section', { className: 'swarm-system-overview', 'aria-label': translate('overview') },
        element('h4', null, translate('overview')),
        element('dl', null,
          route('routine', groups.executors, 'notChosen', true),
          route('hard', groups.experts, 'optionalNone', false),
          element('div', { className: 'swarm-system-overview-row', key: 'modelPool' },
            element('dt', null, translate('modelPool')),
            element('dd', pool.mode === 'pool' ? null : { 'data-empty': pool.mode === 'corrupt' ? 'required' : 'optional' },
              pool.mode === 'corrupt' ? translate('modelPoolCorrupt')
                : pool.mode === 'legacy' ? translate('poolLegacyOverview')
                  : translate('poolOverview', { rows: pool.pool.rows.length, tier: translate(modelTierKey(poolTier)) }),
              pool.mode === 'pool'
                ? element('span', { className: 'swarm-system-overview-more' }, translate('poolEdgeCount', { count: edgeRows })) : null)),
          element('div', { className: 'swarm-system-overview-row', key: 'watchdog' },
            element('dt', null, translate('watchdog')),
            element('dd', mode === 'off' ? { 'data-empty': 'optional' } : null, translate(modeLabels[mode] ?? 'off'))),
          element('div', { className: 'swarm-system-overview-row', key: 'expertRoles' },
            element('dt', null, translate('expertRoles')),
            element('dd', rolesInvalid ? { 'data-empty': 'required' } : roles.length ? null : { 'data-empty': 'optional' },
              rolesInvalid ? translate('invalidRoles') : roles.length
                ? translate('rolesOverview', { count: roles.length, protected: protectedRoles }) : translate('rolesEmpty'))),
          element('div', { className: 'swarm-system-overview-row', key: 'effortPolicy' },
            element('dt', null, translate('effortPolicy')),
            element('dd', policyInvalid ? { 'data-empty': 'required' } : null,
              policyInvalid ? translate('invalidPolicy') : element('span', null, translate('protectedEffortsOverview', { levels })),
              element('span', { className: 'swarm-system-overview-more' },
                translate('protectedModelTiersOverview', { tiers: tierLevels })),
              element('span', { className: 'swarm-system-overview-more' },
                `${translate('protectRescueRole')}: ${translate(policy.protectRescueRole ? 'on' : 'off')}`),
              element('span', { className: 'swarm-system-overview-more' },
                `${translate('preferHeterogeneousReview')}: ${translate(policy.preferHeterogeneousReview ? 'on' : 'off')}`)))),
        notes.length ? element('ul', { className: 'swarm-system-checks' },
          ...notes.map(note => element('li', { key: note.key, 'data-tone': note.tone },
            translate(note.key === 'needAccess' && accessEnabled === false ? 'needAccessOff' : note.key,
              note.count === undefined ? undefined : { count: note.count })))) : null);
    }

    function EffortPolicyFields({ policy, invalid, change, translate }) {
      const id = useId();
      const update = patch => change('effortPolicy', { ...policy, ...patch });
      const toggleTier = (tier, checked) => update({ protectedEfforts: UI_EFFORT_TIERS.filter(item => item === tier ? checked : policy.protectedEfforts.includes(item)) });
      const toggleModelTier = (tier, checked) => update({ protectedTiers: UI_MODEL_TIERS.filter(item => item === tier ? checked : policy.protectedTiers.includes(item)) });
      const levels = policy.protectedEfforts.length ? policy.protectedEfforts.map(tier => translate(tierKey(tier))).join(' / ') : translate('protectionNone');
      const tierLevels = policy.protectedTiers.length ? policy.protectedTiers.map(tier => translate(modelTierKey(tier))).join(' / ') : translate('protectionNone');
      const summary = translate('protectionOverview', { levels, rescue: translate(policy.protectRescueRole ? 'on' : 'off') });
      const invalidProps = invalid ? { 'aria-invalid': 'true', 'aria-describedby': `${id}-error` } : {};
      return element('div', { className: 'swarm-system-group', 'data-swarm-system-policy': '' },
        element('div', { className: 'swarm-system-group-head' }, element('h5', null, translate('effortPolicy')),
          text('policy-help', translate('protectedEffortsHelp'))),
        invalid ? element('p', { className: 'swarm-system-field-error', id: `${id}-error`, role: 'alert' }, translate('invalidPolicy')) : null,
        element('p', { className: 'swarm-system-callout', 'data-tone': 'info', 'data-swarm-system-tier-vs-effort': '', role: 'note' },
          translate('tierVsEffort')),
        element('fieldset', { 'aria-describedby': `${id}-efforts` },
          element('legend', null, translate('protectedEfforts')),
          element('div', { className: 'swarm-system-choices' }, ...UI_EFFORT_TIERS.map(tier => {
            const checked = policy.protectedEfforts.includes(tier);
            return element('label', { key: tier },
              element('input', { type: 'checkbox', checked, ...invalidProps, onChange: event => toggleTier(tier, event.target.checked) }),
              `${translate(tierKey(tier))}${checked ? ` · ${translate('protectedTag')}` : ''}`);
          })),
          element('p', { className: 'swarm-system-muted', id: `${id}-efforts` }, translate('protectedEffortsHelp'))),
        element('fieldset', { 'aria-describedby': `${id}-model-tiers`, 'data-swarm-system-protected-tiers': '' },
          element('legend', null, translate('protectedModelTiers')),
          element('div', { className: 'swarm-system-choices' }, ...UI_MODEL_TIERS.map(tier => {
            const checked = policy.protectedTiers.includes(tier);
            return element('label', { key: tier },
              element('input', { type: 'checkbox', checked, ...invalidProps,
                'data-swarm-system-protected-tier': tier,
                'aria-label': `${translate('protectedModelTiers')}: ${translate(modelTierKey(tier))}`,
                onChange: event => toggleModelTier(tier, event.target.checked) }),
              `${translate(modelTierKey(tier))}${checked ? ` · ${translate('protectedTag')}` : ''}`);
          })),
          element('p', { className: 'swarm-system-muted', id: `${id}-model-tiers` }, translate('protectedModelTiersHelp'))),
        element('fieldset', { 'aria-describedby': `${id}-rescue` },
          element('div', { className: 'swarm-system-choices' },
            element('label', null,
              element('input', { type: 'checkbox', checked: policy.protectRescueRole, ...(invalid ? { 'aria-describedby': `${id}-error` } : {}),
                onChange: event => update({ protectRescueRole: event.target.checked }) }),
              translate('protectRescueRole'))),
          element('p', { className: 'swarm-system-muted', id: `${id}-rescue` }, translate('protectRescueRoleHelp')),
          element('p', { className: 'swarm-system-muted' }, translate('allowProtectedHelp'))),
        element('fieldset', { 'aria-describedby': `${id}-hetero` },
          element('div', { className: 'swarm-system-choices' },
            element('label', null,
              element('input', { type: 'checkbox', checked: policy.preferHeterogeneousReview, ...(invalid ? { 'aria-describedby': `${id}-error` } : {}),
                onChange: event => update({ preferHeterogeneousReview: event.target.checked }) }),
              translate('preferHeterogeneousReview'))),
          element('p', { className: 'swarm-system-muted', id: `${id}-hetero` }, translate('preferHeterogeneousReviewHelp'))),
        element('p', { className: 'swarm-system-muted', role: 'status' }, summary,
          element('span', { className: 'swarm-system-overview-more' }, translate('protectedModelTiersOverview', { tiers: tierLevels }))));
    }

    function ExpertRolesFields({ value, corrupt = false, configuredModels, configuredKeys, catalog, policy, change, savedRevision, translate }) {
      const scopeRef = useRef(null);
      const formId = useId();
      const roles = Array.isArray(value) ? value : rolesOf(value);
      const [editing, setEditing] = useState(null);
      const [form, setForm] = useState(null);
      const [confirmRestore, setConfirmRestore] = useState(false);
      // A reloaded or saved settings revision clears any half-open inline form so it cannot overwrite newer values.
      useEffect(() => { setEditing(null); setForm(null); setConfirmRestore(false); }, [savedRevision]);
      const errors = roles.map((role, index) => roleErrors(role, index, roles, configuredKeys));
      const draftIndex = editing === 'new' ? roles.length : editing;
      const draftList = form === null ? roles : editing === 'new' ? [...roles, form]
        : roles.map((role, index) => index === editing ? form : role);
      const draftErrors = form === null ? {} : roleErrors(form, draftIndex, draftList, configuredKeys);
      const write = list => change('expertRoles', { roles: list });
      const focusIn = selector => requestAnimationFrame(() => scopeRef.current?.querySelector(selector)?.focus());
      const focusEdit = index => focusIn(`[data-swarm-system-role-edit="${index}"]`);
      // Keyboard users keep their place: after a removal, focus the next row's remove button or the add button.
      const focusAfterRemoveRole = (index) => requestAnimationFrame(() => {
        const scope = scopeRef.current;
        const removes = scope?.querySelectorAll('[data-swarm-system-role-remove]') ?? [];
        (removes[Math.min(index, removes.length - 1)] ?? scope?.querySelector('[data-swarm-system-role-add]'))?.focus();
      });
      const startEdit = (index) => {
        const role = roles[index];
        setConfirmRestore(false); setEditing(index); setForm(isRoleObject(role) ? { ...role } : emptyRole());
      };
      const startAdd = () => { setConfirmRestore(false); setEditing('new'); setForm(emptyRole()); };
      const cancelEdit = () => {
        const index = editing;
        setEditing(null);
        setForm(null);
        if (typeof index === 'number') focusEdit(index); else focusIn('[data-swarm-system-role-add]');
      };
      const patchForm = fields => setForm(current => ({ ...current, ...fields }));
      const commitEdit = () => {
        if (form === null) return;
        if (Object.keys(draftErrors).length > 0) {
          requestAnimationFrame(() => scopeRef.current?.querySelector('.swarm-system-role-form [aria-invalid="true"]')?.focus());
          return;
        }
        const index = draftIndex;
        // Saving an untouched inline form must not turn the 'defaults' sentinel into an explicit array.
        if (editing !== 'new' && equal(form, roles[index])) {
          setEditing(null);
          setForm(null);
          focusEdit(index);
          return;
        }
        write(draftList);
        setEditing(null);
        setForm(null);
        focusEdit(index);
      };
      const removeRole = (index) => {
        write(roles.filter((_role, position) => position !== index));
        if (editing === index) { setEditing(null); setForm(null); }
        else if (typeof editing === 'number' && editing > index) setEditing(editing - 1);
        focusAfterRemoveRole(index);
      };
      const moveRole = (index, by) => {
        const target = index + by;
        if (target < 0 || target >= roles.length) return;
        write(reorder(roles, index, by));
        if (editing === index) setEditing(target);
        else if (editing === target) setEditing(index);
        requestAnimationFrame(() => scopeRef.current?.querySelector(`[data-swarm-system-role-${by < 0 ? 'up' : 'down'}="${target}"]`)?.focus());
      };
      const confirmDefaults = () => {
        change('expertRoles', 'defaults');
        setConfirmRestore(false);
        setEditing(null);
        setForm(null);
        focusIn('[data-swarm-system-role-restore]');
      };
      const bindingRows = (role) => {
        const rows = configuredModels.map(model => ({ ...pair(model), label: labelOf(model, catalog) }));
        // An already saved binding outside the configured list stays visible as a disabled error item.
        if (hasPair(role) && !configuredKeys.has(keyOf(role))) rows.push({ provider: role.provider, model: role.model, label: `${textOf(role.provider)}/${textOf(role.model)}`, stale: true });
        return rows;
      };
      const errorLine = (key, message) => message ? element('p', { className: 'swarm-system-field-error', id: `${formId}-${key}-error` }, translate(message)) : null;
      const invalidProps = key => draftErrors[key] ? { 'aria-invalid': 'true', 'aria-describedby': `${formId}-${key}-error` } : {};
      const groupLabel = group => translate(group === 'executors' ? 'roleGroupExecutors' : 'roleGroupExperts');
      const bindingLabel = role => hasPair(role) ? (configuredKeys.has(keyOf(role)) ? labelOf(role, catalog) : `${textOf(role.provider)}/${textOf(role.model)}`) : translate('roleNoBinding');
      const effortSummary = role => {
        const effort = textOf(role?.defaultEffort);
        if (effort === '') return translate('defaultEffort');
        return UI_EFFORT_TIERS.includes(effort) ? translate(tierKey(effort)) : effort;
      };
      const tierSummary = role => {
        const tier = textOf(role?.defaultTier);
        if (tier === '') return translate('roleTierInherit');
        return UI_MODEL_TIERS.includes(tier) ? translate(modelTierKey(tier)) : tier;
      };
      const roleForm = (isNew) => {
        const options = bindingRows(form);
        const bindingId = `${formId}-binding`;
        const bound = hasPair(form) ? catalog.get(keyOf(form)) : undefined;
        const formTier = typeof form.defaultTier === 'string' ? form.defaultTier : '';
        const formTierInvalid = formTier !== '' && !UI_MODEL_TIERS.includes(formTier);
        return element('div', { className: 'swarm-system-role-form' },
          element('label', { className: 'swarm-system-field' }, element('span', null, translate('roleId')),
            element('input', { id: `${formId}-id`, type: 'text', value: textOf(form.id), readOnly: !isNew, maxLength: 32, ...invalidProps('id'),
              onChange: event => patchForm({ id: event.target.value }) }),
            errorLine('id', draftErrors.id),
            errorLine('builtIn', draftErrors.builtIn)),
          element('label', { className: 'swarm-system-field' }, element('span', null, translate('roleName')),
            element('input', { id: `${formId}-name`, type: 'text', value: textOf(form.name), maxLength: 40, ...invalidProps('name'),
              onChange: event => patchForm({ name: event.target.value }) }),
            errorLine('name', draftErrors.name)),
          element('label', { className: 'swarm-system-field' }, element('span', null, translate('roleGroup')),
            element('select', { id: `${formId}-group`, value: textOf(form.defaultGroup) || 'experts', ...invalidProps('group'),
              onChange: event => patchForm({ defaultGroup: event.target.value }) },
              element('option', { value: 'executors' }, groupLabel('executors')),
              element('option', { value: 'experts' }, groupLabel('experts'))),
            errorLine('group', draftErrors.group)),
          element('label', { className: 'swarm-system-field' }, element('span', null, translate('roleDefaultTier')),
            element('select', { id: `${formId}-tier`, value: formTier, ...invalidProps('tier'),
              onChange: event => patchForm({ defaultTier: event.target.value }) },
              formTierInvalid ? element('option', { value: formTier, disabled: true }, translate('roleTierInvalid')) : null,
              element('option', { value: '' }, translate('roleTierInherit')),
              ...UI_MODEL_TIERS.map(tier => element('option', { key: tier, value: tier }, translate(modelTierKey(tier))))),
            errorLine('tier', draftErrors.tier),
            element('p', { className: 'swarm-system-muted' }, translate('roleDefaultTierHelp'))),
          element('label', { className: 'swarm-system-field' }, element('span', null, translate('roleBinding')),
            element('select', { id: bindingId, value: hasPair(form) ? keyOf(form) : '',
              ...invalidProps('binding'), 'aria-describedby': [draftErrors.binding ? `${bindingId}-error` : '', `${bindingId}-help`].filter(Boolean).join(' '),
              onChange: event => {
                if (event.target.value === '') { patchForm({ provider: '', model: '' }); return; }
                const picked = options.find(row => keyOf(row) === event.target.value);
                if (picked) patchForm({ provider: picked.provider, model: picked.model });
              } },
              element('option', { value: '' }, translate('roleNoBinding')),
              ...options.map(row => element('option', { key: keyOf(row), value: keyOf(row), disabled: Boolean(row.stale) },
                row.stale ? `${row.label} — ${translate('roleBindingUnavailable')}` : row.label))),
            errorLine('binding', draftErrors.binding),
            element('p', { className: 'swarm-system-muted', id: `${bindingId}-help` }, translate('roleBindingHelp'))),
          element('label', { className: 'swarm-system-field' }, element('span', null, translate('roleDefaultEffort')),
            element(EffortTier, { id: `${formId}-effort`, label: `${translate('roleDefaultEffort')}: ${textOf(form.name) || textOf(form.id)}`,
              value: textOf(form.defaultEffort), policy, known: Boolean(bound), efforts: bound?.efforts ?? [],
              ...invalidProps('effort'), translate, onChange: next => patchForm({ defaultEffort: next }) }),
            errorLine('effort', draftErrors.effort)),
          element('label', { className: 'swarm-system-field swarm-system-role-full' }, element('span', null, translate('roleDescription')),
            element('textarea', { id: `${formId}-description`, rows: 2, value: textOf(form.description), ...invalidProps('description'),
              onChange: event => patchForm({ description: event.target.value }) }),
            errorLine('description', draftErrors.description)),
          element('label', { className: 'swarm-system-field swarm-system-role-full' }, element('span', null, translate('rolePrompt')),
            element('textarea', { id: `${formId}-prompt`, rows: 3, value: textOf(form.promptTemplate), ...invalidProps('prompt'),
              onChange: event => patchForm({ promptTemplate: event.target.value }) }),
            errorLine('prompt', draftErrors.prompt)),
          element('div', { className: 'swarm-system-choices swarm-system-role-full' },
            element('label', null,
              element('input', { type: 'checkbox', checked: form.protected === true, ...invalidProps('protected'),
                onChange: event => patchForm({ protected: event.target.checked }) }),
              translate('roleProtected')),
            errorLine('protected', draftErrors.protected)),
          element('div', { className: 'swarm-system-role-actions swarm-system-role-full' },
            button(translate('saveRole'), commitEdit, false),
            button(translate('cancel'), cancelEdit, false)));
      };
      const roleRow = (rawRole, index) => {
        const role = isRoleObject(rawRole) ? rawRole : {};
        const rowError = Object.values(errors[index])[0];
        const name = textOf(role.name) || textOf(role.id);
        const open = editing === index;
        return element('li', { key: `${textOf(role.id) || 'role'}-${index}`, className: 'swarm-system-choice', 'data-swarm-system-role': textOf(role.id) },
          element('div', { className: 'swarm-system-choice-head' },
            element('span', { className: 'swarm-system-rank', 'aria-hidden': 'true' }, String(index + 1)),
            element('div', { className: 'swarm-system-choice-title' },
              element('span', { className: 'swarm-system-model-name' }, name),
              element('span', { className: 'swarm-system-muted' }, textOf(role.id)),
              element('span', { className: 'swarm-system-chip' }, translate(role.builtIn === true ? 'roleBuiltIn' : 'roleCustom')),
              role.protected === true ? element('span', { className: 'swarm-system-chip', 'data-tone': 'warning' }, translate('protectedTag')) : null),
            element('div', { className: 'swarm-system-row-actions' },
              button(translate('edit'), () => { if (open) { setEditing(null); setForm(null); focusEdit(index); } else startEdit(index); },
                undefined, `${translate('edit')}: ${name}`,
                { ...(rowError ? { 'data-swarm-system-invalid': '' } : {}), 'data-swarm-system-role-edit': String(index) }),
              // Boundary moves stay focusable (aria-disabled) so the focused arrow survives reaching an end.
              button('↑', () => { if (index > 0) moveRole(index, -1); }, undefined, `${translate('up')}: ${name}`,
                { className: 'swarm-system-icon-button', title: translate('up'), 'aria-disabled': index === 0 ? 'true' : undefined, 'data-swarm-system-role-up': String(index) }),
              button('↓', () => { if (index < roles.length - 1) moveRole(index, 1); }, undefined, `${translate('down')}: ${name}`,
                { className: 'swarm-system-icon-button', title: translate('down'), 'aria-disabled': index === roles.length - 1 ? 'true' : undefined, 'data-swarm-system-role-down': String(index) }),
              button(translate('remove'), () => removeRole(index), undefined, `${translate('remove')}: ${name}`,
                { className: 'swarm-system-quiet-button', 'data-swarm-system-role-remove': String(index) }))),
          element('p', { className: 'swarm-system-muted' },
            `${translate('roleGroup')}: ${groupLabel(textOf(role.defaultGroup) || 'experts')} · ${translate('roleDefaultTier')}: ${tierSummary(role)} · ${translate('roleDefaultEffort')}: ${effortSummary(role)} · ${translate('roleBinding')}: ${bindingLabel(role)}`),
          rowError && !open ? element('p', { className: 'swarm-system-field-error', 'data-swarm-system-invalid': '' }, translate(rowError)) : null,
          open ? roleForm(false) : null);
      };
      return element('div', { ref: scopeRef, className: 'swarm-system-group', 'data-swarm-system-roles': '' },
        element('div', { className: 'swarm-system-group-head' }, element('h5', null, translate('expertRoles')),
          text('roles-help', translate('expertRolesHelp'))),
        roles.length || editing === 'new'
          ? element('ol', { className: 'swarm-system-list' }, ...roles.map(roleRow),
            editing === 'new' ? element('li', { key: 'new-role', className: 'swarm-system-choice', 'data-swarm-system-role': 'new' },
              element('div', { className: 'swarm-system-choice-head' },
                element('span', { className: 'swarm-system-rank', 'aria-hidden': 'true' }, String(roles.length + 1)),
                element('div', { className: 'swarm-system-choice-title' },
                  element('span', { className: 'swarm-system-model-name' }, translate('roleCustom')))),
              roleForm(true)) : null)
          : element('p', { className: 'swarm-system-empty', 'data-tone': corrupt ? 'danger' : 'warning',
            'data-swarm-system-invalid': corrupt ? '' : undefined, tabIndex: corrupt ? -1 : undefined }, translate(corrupt ? 'rolesCorrupt' : 'rolesEmpty')),
        element('div', { className: 'swarm-system-role-actions' },
          button(translate('addRole'), startAdd, false, undefined, { 'data-swarm-system-role-add': '' }),
          confirmRestore
            ? element('div', { className: 'swarm-system-callout', 'data-tone': 'warning', role: 'status' },
              element('p', null, translate('restoreRolesConfirm')),
              button(translate('confirmRestore'), confirmDefaults, false, undefined, { 'data-swarm-system-role-confirm': '' }),
              button(translate('cancel'), () => { setConfirmRestore(false); focusIn('[data-swarm-system-role-restore]'); }, false))
            : button(translate('restoreDefaultRoles'), () => setConfirmRestore(true), false, undefined, { 'data-swarm-system-role-restore': '' })));
    }

    const CARD_MODE_KEYS = { serial: 'cardModeSerial', partial_parallel: 'cardModePartialParallel', parallel: 'cardModeParallel' };
    function TeamCardsFields({ value, roles, policy, translate }) {
      const state = teamCardsOf(value);
      const roleOf = roleId => Array.isArray(roles) ? roles.find(role => isRoleObject(role) && role.id === roleId) : undefined;
      const protectedTiers = Array.isArray(policy?.protectedTiers) ? policy.protectedTiers : UI_EFFORT_POLICY_DEFAULTS.protectedTiers;
      const slotView = (slot, index) => {
        if (!isRoleObject(slot)) return element('li', { key: `slot-${index}`, className: 'swarm-system-card-slot swarm-system-muted' }, translate('cardNoSlots'));
        const roleId = textOf(slot.role);
        const role = roleOf(roleId);
        const tier = role ? roleTierOf(roleId, roles) : undefined;
        const isProtected = role && (role.protected === true || roleId === 'rescue' || protectedTiers.includes(tier));
        const scopes = Array.isArray(slot.writeScopes) ? slot.writeScopes.filter(scope => typeof scope === 'string') : [];
        const blockedBy = Array.isArray(slot.blockedBy) ? slot.blockedBy.filter(item => typeof item === 'string') : [];
        const count = typeof slot.count === 'number' && Number.isFinite(slot.count) ? slot.count : 1;
        const hasRange = typeof slot.minCount === 'number' || typeof slot.maxCount === 'number';
        const range = hasRange ? translate('cardSlotRange', {
          min: typeof slot.minCount === 'number' ? slot.minCount : count,
          max: typeof slot.maxCount === 'number' ? slot.maxCount : count,
        }) : '';
        return element('li', { key: `slot-${textOf(slot.slotId) || index}-${index}`, className: 'swarm-system-card-slot',
          'data-swarm-system-card-slot': textOf(slot.slotId) || `slot-${index}`, 'aria-disabled': role ? undefined : true },
          element('div', { className: 'swarm-system-card-slot-head' },
            element('strong', null, textOf(slot.slotId) || `slot-${index}`),
            element('span', { className: 'swarm-system-muted' }, translate('cardSlotRole', { role: roleId || '—' })),
            role ? null : element('span', { className: 'swarm-system-chip', 'data-tone': 'warning' }, translate('cardSlotMissingRole')),
            isProtected ? element('span', { className: 'swarm-system-chip', 'data-tone': 'accent' }, translate('protectedTag')) : null),
          element('p', { className: 'swarm-system-muted' },
            `${translate('cardSlotCount')}: ${count}${range ? ` · ${range}` : ''} · ${translate(slot.when === 'blocked_and_authorized' ? 'cardSlotWhenBlocked' : 'cardSlotWhenAlways')}`),
          role ? element('p', { className: 'swarm-system-muted' },
            `${translate('cardTier')}: ${translate(modelTierKey(tier))}${isProtected ? ` · ${translate('protectedTag')}` : ''}`) : null,
          blockedBy.length ? element('p', { className: 'swarm-system-muted' }, translate('cardBlockedBy', { slots: blockedBy.join(', ') })) : null,
          scopes.length ? element('p', { className: 'swarm-system-muted' }, `${translate('cardWriteScopes')}: ${scopes.join(', ')}`) : null);
      };
      const cardView = (rawCard, index) => {
        const card = isRoleObject(rawCard) ? rawCard : {};
        const name = textOf(card.name) || translate('teamCardsCustom');
        const nameEn = textOf(card.nameEn);
        const mode = CARD_MODE_KEYS[card.mode] ? translate(CARD_MODE_KEYS[card.mode]) : textOf(card.mode) || '—';
        const slots = Array.isArray(card.slots) ? card.slots : [];
        const conflicts = detectWriteScopeConflicts(slots);
        return element('article', { key: `${textOf(card.id) || 'card'}-${index}`, className: 'swarm-system-card',
          'data-swarm-system-team-card': textOf(card.id) || `card-${index}`, 'data-swarm-system-card-mode': textOf(card.mode) },
          element('div', { className: 'swarm-system-card-head' },
            element('h5', null, name, nameEn ? element('span', { className: 'swarm-system-muted' }, ` · ${nameEn}`) : null),
            element('span', { className: 'swarm-system-chip' }, translate(card.builtIn === true ? 'teamCardsBuiltIn' : 'teamCardsCustom'))),
          textOf(card.description) ? element('p', { className: 'swarm-system-muted' }, textOf(card.description)) : null,
          element('p', { className: 'swarm-system-muted' }, `${translate('cardMode')}: ${mode}`),
          slots.length
            ? element('ol', { className: 'swarm-system-card-slots', 'aria-label': translate('cardSlots') }, ...slots.map(slotView))
            : element('p', { className: 'swarm-system-muted' }, translate('cardNoSlots')),
          conflicts.length
            ? element('ul', { className: 'swarm-system-card-conflicts', 'data-swarm-system-card-conflicts': '' },
              ...conflicts.map((conflict, conflictIndex) => element('li', { key: `${conflict.slotA}:${conflict.slotB}:${conflictIndex}`, className: 'swarm-system-field-error' },
                translate('cardWriteScopeConflict', {
                  slotA: conflict.slotA, slotB: conflict.slotB, pathA: conflict.paths[0], pathB: conflict.paths[1],
                }))))
            : element('p', { className: 'swarm-system-muted', 'data-swarm-system-card-conflicts': '' }, translate('cardWriteScopeNone')),
          element('p', { className: 'swarm-system-muted' }, translate('cardWriteScopeHint')));
      };
      return element('div', { className: 'swarm-system-group', 'data-swarm-system-team-cards': '' },
        element('div', { className: 'swarm-system-group-head' }, element('h5', null, translate('teamCards')),
          text('team-cards-help', translate('teamCardsHelp'))),
        element('p', { className: 'swarm-system-callout', 'data-tone': 'info', 'data-swarm-system-zero-activation': '', role: 'note' },
          translate('zeroActivationPreview'), element('br'), translate('zeroActivationPreviewHelp')),
        state.corrupt
          ? element('p', { className: 'swarm-system-callout', 'data-tone': 'danger', 'data-swarm-system-team-cards-corrupt': '',
            'data-swarm-system-invalid': '', tabIndex: -1, role: 'alert' }, translate('teamCardsCorrupt'))
          : element('div', { className: 'swarm-system-card-grid', 'data-swarm-system-team-cards-custom': state.custom ? '' : undefined },
            element('p', { className: 'swarm-system-muted' }, state.custom ? translate('teamCardsCustom') : translate('teamCardsDefaults')),
            ...state.cards.map((card, index) => cardView(card, index))));
    }

    function RoleAndEffortFields({ effortPolicy, policyInvalid, roles, rolesInvalid, rolesCorrupt, teamCards, configuredModels, configuredKeys, catalog, change, savedRevision, translate }) {
      return element('section', { className: 'swarm-system-section', 'aria-label': `${translate('expertRoles')} · ${translate('teamCards')} · ${translate('effortPolicy')}` },
        element(ExpertRolesFields, { value: roles, corrupt: rolesCorrupt, configuredModels, configuredKeys, catalog, policy: effortPolicy, change, savedRevision, translate }),
        element(TeamCardsFields, { value: teamCards, roles, policy: effortPolicy, translate }),
        element(EffortPolicyFields, { policy: effortPolicy, invalid: policyInvalid, change, translate }));
    }

    function NumberField({ title, field, value, minimum, maximum, step = 1, help, error, onChange }) {
      const id = useId();
      const described = [error ? `${id}-error` : '', help ? `${id}-help` : ''].filter(Boolean).join(' ');
      return element('div', { className: 'swarm-system-field' }, element('label', { htmlFor: id }, title),
        element('input', { id, type: 'number', inputMode: step === 1 ? 'numeric' : 'decimal',
          'data-swarm-system-number': field, min: minimum, max: maximum, step, required: true,
          'aria-invalid': error ? 'true' : undefined, 'aria-describedby': described || undefined,
          value: value ?? '', onChange: event => onChange(event.target.value) }),
        error ? element('p', { id: `${id}-error`, className: 'swarm-system-field-error' }, error) : null,
        help ? element('p', { id: `${id}-help`, className: 'swarm-system-muted' }, help) : null);
    }

    function graceMilliseconds(seconds) {
      const value = Number(seconds);
      const milliseconds = Math.round(value * 1000);
      return seconds !== '' && value === milliseconds / 1000 && milliseconds >= 1000 && milliseconds <= 600000
        ? milliseconds : seconds;
    }

    function MonitoringFields({ value, grouped, change, translate }) {
      const name = useId();
      const update = (patch) => change('watchdog', { ...value, ...patch });
      const shown = watchdogFields(value);
      const active = value.mode !== 'off';
      const error = (field, key) => invalidNumber(field, value[field]) ? translate(key) : undefined;
      return element('section', { className: 'swarm-system-section', 'aria-label': translate('watchdog') },
        element('div', { className: 'swarm-system-section-head' },
          element('h4', null, translate('watchdog'), element('span', { className: 'swarm-system-chip' }, translate('optional'))),
          text('watchdog-help', translate('watchdogHelp'))),
        element('fieldset', { className: 'swarm-system-modes', 'data-swarm-system-mode': value.mode },
          element('legend', null, translate('mode')),
          element('div', { className: 'swarm-system-mode-grid' }, ...Object.entries(modeLabels).map(([mode, label]) =>
            element('label', { key: mode, className: 'swarm-system-mode', 'data-checked': value.mode === mode ? '' : undefined },
              element('input', { type: 'radio', name, value: mode, checked: value.mode === mode, onChange: () => update({ mode }) }),
              element('span', { className: 'swarm-system-mode-text' },
                element('span', { className: 'swarm-system-mode-title' }, translate(label)),
                element('span', { className: 'swarm-system-muted' }, translate(`${label}Help`))))))),
        active || shown.size > 0 ? element('div', { className: 'swarm-system-rules' },
          active ? element('fieldset', null, element('legend', null, translate('tiers')),
            element('div', { className: 'swarm-system-choices' }, ...['executor', 'expert'].map(tier => element('label', { key: tier },
              element('input', { type: 'checkbox', checked: value.tiers.includes(tier),
                disabled: value.tiers.length === 1 && value.tiers.includes(tier),
                onChange: event => update({ tiers: event.target.checked ? [...value.tiers, tier] : value.tiers.filter(other => other !== tier) }) }),
              translate(`${tier}Tier`))))) : null,
          shown.has('warnTokens') ? element(NumberField, { field: 'usage', title: translate('warnTokens'), value: value.warnTokens,
            minimum: 1, maximum: Number.MAX_SAFE_INTEGER, help: translate('usageHelp'), error: error('warnTokens', 'invalidWarn'),
            onChange: val => update({ warnTokens: val }) }) : null,
          shown.has('graceMs') ? element(NumberField, { field: 'wait', title: translate('graceSeconds'), minimum: 1, maximum: 600, step: 0.001,
            value: typeof value.graceMs === 'number' ? value.graceMs / 1000 : value.graceMs,
            help: value.mode === 'stop' ? translate('manualStop') : undefined, error: error('graceMs', 'invalidGrace'),
            onChange: val => update({ graceMs: graceMilliseconds(val) }) }) : null,
          shown.has('maxRetries') ? element(NumberField, { field: 'switches', title: translate('maxRetries'), value: value.maxRetries,
            minimum: 0, maximum: 2, help: value.mode === 'retry' ? translate(grouped ? 'retryHelp' : 'legacyRetryHelp') : undefined,
            error: error('maxRetries', 'invalidRetries'), onChange: val => update({ maxRetries: val }) }) : null) : null);
    }

    function makeEditor({ form, authForm, mirror, generation, getRemote, catalogCall }) {
      const snapshotSource = sourceOf(form);
      const authSource = sourceOf(authForm);
      const mirrorSource = sourceOf(mirror);
      const generationSource = sourceOf(generation);
      return function Editor({ t: translate }) {
        const saved = useSyncExternalStore(snapshotSource.listen, snapshotSource.read);
        const authorization = useSyncExternalStore(authSource.listen, authSource.read);
        const mirrorState = useSyncExternalStore(mirrorSource.listen, mirrorSource.read);
        const epoch = useSyncExternalStore(generationSource.listen, generationSource.read);
        const [catalogState, setCatalogState] = useState({ status: 'loading' });
        const [catalogAttempt, setCatalogAttempt] = useState(0);
        const [draft, setDraft] = useState(null);
        const [feedback, setFeedback] = useState('');
        const [saving, setSaving] = useState(false);
        const active = useRef(false);
        const busy = useRef(false);
        useEffect(() => {
          active.current = true;
          return () => { active.current = false; };
        }, []);
        useEffect(() => {
          if (!epoch) { setCatalogState({ status: 'offline' }); return undefined; }
          let cancelled = false;
          const remote = getRemote();
          const refresh = () => {
            if (cancelled || generationSource.read() !== epoch) return;
            setCatalogState({ status: 'loading' });
            const accept = (result) => {
              if (cancelled || generationSource.read() !== epoch) return;
              setCatalogState(didLoad(result) ? { status: result.value.failures?.length ? 'partial' : 'ready', value: result.value }
                : { status: 'error' });
            };
            Promise.resolve().then(() => {
              const pending = catalogCall();
              if (pending === undefined) throw new Error('model catalog is unavailable');
              return withTimeout(pending, catalogTimeoutMs);
            })
              .then(accept, () => accept(undefined));
          };
          const off = remote.$on?.('llm/adapters-updated', refresh);
          let offModels;
          try { offModels = remote.$on?.('llm/models-updated', refresh); } catch {}
          refresh();
          return () => {
            cancelled = true;
            off?.();
            offModels?.();
          };
        }, [epoch, catalogAttempt]);
        // A success note pins the save bar so it stays in view; let it go once it has been read.
        useEffect(() => {
          if (feedback !== 'saved') return undefined;
          const timer = setTimeout(() => setFeedback(current => (current === 'saved' ? '' : current)), 4000);
          return () => clearTimeout(timer);
        }, [feedback]);

        // A newer connection does not invalidate the page: the settings mirror refreshes itself
        // and a draft is only held back until the user reviews it against the fresh values.
        const draftFromOlderConnection = draft !== null && draft.epoch !== epoch;
        const ready = isReady(saved);
        const isStale = ready && draft !== null && (saved.revision !== draft.revision || draftFromOlderConnection);
        const canEdit = ready && saved.writable && Boolean(epoch) && !mirrorState.error;
        const settings = { ...saved.value, ...draft?.changes };
        const models = directoryOf(catalogState.value);
        const catalog = new Map(models.map(model => [keyOf(model), model]));
        const allowed = isReady(authorization)
          ? new Set((authorization.value.enabled ? authorization.value.allowedModels ?? [] : []).map(keyOf)) : undefined;
        // Selecting a model IS the authorization. The host's subagent allowlist is written at the
        // same moment a model is added, again after a save for the saved set, and once when this
        // page opens for routes chosen before automatic authorization existed. A refused write
        // keeps the warning chip visible instead of pretending the model can be delegated to.
        const grantedSignature = useRef('');
        const grantGuard = useRef(null);
        if (grantGuard.current === null) grantGuard.current = makeGrantGuard();
        async function grant(rows) {
          return grantModels(rows, {
            readAuthorization: () => authSource.read(),
            mutate: typeof authForm?.mutate === 'function' ? authForm.mutate.bind(authForm) : undefined,
          });
        }
        // Repair routes chosen before this existed: opening the page once is enough, and the same
        // pair of revisions is never attempted again.
        useEffect(() => {
          if (!isReady(saved) || !isReady(authorization) || !saved.writable) return;
          const signature = `${saved.revision}:${authorization.revision}`;
          if (grantedSignature.current === signature) return;
          grantedSignature.current = signature;
          const guard = grantGuard.current;
          const ticket = guard.next();
          void grant(authorizationRows(saved.value)).then(granted => {
            if (!active.current || !guard.isCurrent(ticket)) return;
            if (granted === false) setFeedback('grantFailed');
          });
        }, [saved, authorization]);
        const reload = () => globalThis.location.reload();
        const reloadCatalog = () => setCatalogAttempt(previous => previous + 1);
        const changed = draft !== null && Object.keys(draft.changes).length > 0;

        function edit(field, value) {
          if (!canEdit || busy.current) return;
          grantGuard.current?.invalidate();
          if (feedback !== 'conflict') setFeedback('');
          setDraft(old => {
            const base = old ?? { revision: saved.revision, epoch, source: saved.value, changes: {} };
            const changes = { ...base.changes };
            let poolBase = base.poolBase;
            const editingPool = field === 'modelPool';
            // Other edits may predate this pool edit. Compare against the pool shown to the user.
            if (editingPool && !Object.hasOwn(changes, field)) poolBase = structuredClone(settings.modelPool);
            const unchanged = editingPool
              ? equal(normalizeField(field, value), normalizeField(field, poolBase))
              : equal(value, base.source[field]);
            if (unchanged) {
              delete changes[field];
              if (editingPool) poolBase = undefined;
            } else changes[field] = structuredClone(value);
            return Object.keys(changes).length > 0 ? { ...base, changes, poolBase } : null;
          });
        }

        function review() {
          const current = snapshotSource.read();
          if (draft === null || busy.current || !isReady(current) || !current.writable) return;
          grantGuard.current?.invalidate();
          const changes = { ...draft.changes };
          let overlap = false;
          if (changes.modelGroups) {
            const previous = importedGroups(draft.source);
            const savedGroups = importedGroups(current.value);
            const draftGroups = { ...changes.modelGroups };
            for (const group of ['executors', 'experts']) {
              if (equal(draftGroups[group], previous[group])) draftGroups[group] = savedGroups[group];
              else if (!equal(savedGroups[group], previous[group]) && !equal(savedGroups[group], draftGroups[group])) overlap = true;
            }
            changes.modelGroups = draftGroups;
            if (equal(draftGroups, current.value.modelGroups)) delete changes.modelGroups;
          }
          if (Object.hasOwn(changes, 'modelPool')) {
            const previous = normalizeField('modelPool', draft.poolBase);
            const remote = normalizeField('modelPool', current.value.modelPool);
            const local = normalizeField('modelPool', changes.modelPool);
            if (equal(local, previous) || equal(local, remote)) {
              delete changes.modelPool;
            } else if (!equal(previous, remote)) {
              // Saving replaces the entire ordered pool. Do not rebase competing pool edits onto
              // the new revision: that could overwrite the first save, even after a second review.
              setFeedback('poolReviewConflict');
              return;
            }
          }
          // Whole-value three-way for policy, roles and watchdog. expertRoles compares raw values so the
          // 'defaults' sentinel is never treated as the same thing as a stored array of the nine roles.
          for (const field of ['watchdog', 'effortPolicy', 'expertRoles', 'teamCards']) {
            if (!Object.hasOwn(changes, field)) continue;
            const remote = current.value[field];
            const local = changes[field];
            if (equal(local, draft.source[field])) { delete changes[field]; continue; }
            if (equal(local, remote)) { delete changes[field]; continue; }
            // Remote untouched since this draft's base: keep the local edit. Both sides changed: keep local and warn.
            if (!equal(normalizeField(field, draft.source[field]), normalizeField(field, remote))) overlap = true;
          }
          const changed = Object.keys(changes).length > 0;
          const poolBase = Object.hasOwn(changes, 'modelPool') ? structuredClone(current.value.modelPool) : undefined;
          setDraft(changed ? { ...draft, changes, poolBase, source: current.value, revision: current.revision, epoch } : null);
          setFeedback(changed ? (overlap ? 'reviewOverlap' : 'review') : 'noChanges');
        }

        async function save(event) {
          event.preventDefault();
          if (!canEdit || !changed || isStale || busy.current) return;
          const before = snapshotSource.read();
          if (before.revision !== draft.revision) { setFeedback('conflict'); return; }
          if (!isReady(before) || !before.writable) return;
          const patch = structuredClone(draft.changes);
          if (patch.watchdog) {
            for (const field of Object.keys(watchdogLimits)) {
              const raw = patch.watchdog[field];
              if (invalidNumber(field, raw)) {
                setFeedback('invalid');
                event.currentTarget.querySelector('[aria-invalid="true"]')?.focus();
                return;
              }
              patch.watchdog[field] = Number(raw);
            }
          }
          const policyBad = normalizePolicy(settings.effortPolicy) === undefined;
          const rolesBad = rolesCorrupt(settings.expertRoles)
            || roles.some((role, index) => Object.keys(roleErrors(role, index, roles, configuredKeys)).length > 0);
          const poolBad = !poolValid(settings.modelPool);
          const cardsBad = teamCardsOf(settings.teamCards).corrupt;
          if (policyBad || rolesBad || poolBad || cardsBad) {
            const badCount = [policyBad, rolesBad, poolBad, cardsBad].filter(Boolean).length;
            setFeedback(badCount > 1 ? 'invalid'
              : policyBad ? 'invalidPolicy' : rolesBad ? 'invalidRoles' : poolBad ? 'invalidPool' : 'invalidCards');
            event.currentTarget.querySelector('[aria-invalid="true"], [data-swarm-system-invalid]')?.focus();
            return;
          }
          if (Object.hasOwn(patch, 'effortPolicy')) patch.effortPolicy = normalizePolicy(patch.effortPolicy) ?? patch.effortPolicy;
          if (Object.hasOwn(patch, 'modelPool')) {
            const state = poolState(patch.modelPool);
            if (state.mode === 'pool' && state.valid) patch.modelPool = normalizePool(patch.modelPool);
          }
          if (Object.hasOwn(patch, 'teamCards') && patch.teamCards !== 'defaults' && isRoleObject(patch.teamCards) && Array.isArray(patch.teamCards.cards)) {
            patch.teamCards = { cards: patch.teamCards.cards };
          }
          const operations = fields.filter(field => Object.hasOwn(patch, field))
            .map(field => ({ op: 'set', path: [field], value: patch[field] }));
          const currentConnection = () => active.current;
          grantGuard.current?.invalidate();
          busy.current = true;
          setSaving(true);
          setFeedback('');
          try {
            const success = await form.mutate(operations, draft.revision);
            if (!currentConnection()) return;
            const after = snapshotSource.read();
            if (success && isReady(after) && operations.every(op => equal(normalizeField(op.path[0], after.value[op.path[0]]), normalizeField(op.path[0], op.value)))) {
              setDraft(null);
              setFeedback('saved');
              // The saved set is what the next delegation actually uses, so allow all of it too;
              // this also repairs a save made before automatic authorization existed.
              const guard = grantGuard.current;
              const ticket = guard.next();
              void grant(authorizationRows(after.value)).then(granted => {
                if (!active.current || !guard.isCurrent(ticket)) return;
                if (granted === false) setFeedback('grantFailed');
              });
            } else if (after.revision !== draft.revision) setFeedback('conflict');
            else setFeedback(mirrorSource.read().error ? 'transport' : 'saveFailed');
          } catch {
            if (currentConnection()) setFeedback('transport');
          } finally {
            busy.current = false;
            if (active.current) setSaving(false);
          }
        }

        const problem = !epoch ? (ready ? 'offline' : 'loading') : mirrorState.error ? 'loadFailed'
          : saved.status === 'unavailable' ? 'unavailable' : !ready ? 'loading' : !saved.writable ? 'readOnly' : '';
        const staleKind = feedback === 'poolReviewConflict' ? feedback : draftFromOlderConnection ? 'reconnect' : 'conflict';
        const status = problem || (saving ? 'saving' : isStale ? staleKind : feedback || (changed ? 'pending' : ''));
        // Problems and unreviewed drafts stay at the top of the page; the save bar is the second copy.
        // Before the first loaded snapshot the page renders its own state box, so no banner is needed.
        const banner = ready ? problem || (isStale && canEdit ? staleKind : '') : '';
        const availableModels = ['loading', 'error', 'offline'].includes(catalogState.status) ? [] : models;
        const groups = importedGroups(settings);
        const effortPolicy = readSavedEffortPolicy(settings.effortPolicy);
        const policyInvalid = normalizePolicy(settings.effortPolicy) === undefined;
        const roles = rolesOf(settings.expertRoles);
        const rolesCorruptNow = rolesCorrupt(settings.expertRoles);
        const configuredModels = unique([...groups.executors, ...groups.experts].filter(hasPair).map(pair));
        const configuredKeys = new Set(configuredModels.map(keyOf));
        const rolesInvalid = rolesCorruptNow || roles.some((role, index) => Object.keys(roleErrors(role, index, roles, configuredKeys)).length > 0);
        const numbersInvalid = Boolean(settings.watchdog)
          && Object.keys(watchdogLimits).some(field => invalidNumber(field, settings.watchdog[field]));
        const feedbackLine = element('p', { className: 'swarm-system-feedback', role: banner ? undefined : 'status',
          'data-tone': status && status !== banner ? statusTones[status] ?? 'neutral' : undefined },
          status && status !== banner ? translate(status) : '');
        const recovery = problem === 'loadFailed' || problem === 'transport'
          ? button(translate('retry'), reload, saving) : null;
        const staleAction = isStale && canEdit ? button(translate('retain'), review, saving) : null;
        const bannerLine = banner ? element('div', { className: 'swarm-system-banner', role: 'alert',
          'data-tone': statusTones[banner] ?? 'warning' },
          element('p', null, translate(banner)), banner === staleKind ? staleAction : recovery) : null;
        return element('section', { className: 'swarm-system-settings', 'data-swarm-system-settings': '' }, element('style', null, style),
          element('header', { className: 'swarm-system-header' },
            element('h3', null, translate('title')),
            element('p', { className: 'swarm-system-intro' }, translate('intro'))),
          ready ? element('form', { onSubmit: save, noValidate: true, 'aria-busy': saving },
            bannerLine,
            element('fieldset', { disabled: !canEdit || saving, className: 'swarm-system-models', 'data-locked': canEdit ? undefined : '' },
              element(Overview, { groups, mode: settings.watchdog?.mode ?? 'off', changed, stale: isStale, numbersInvalid,
                policy: effortPolicy, pool: poolState(settings.modelPool), roles, rolesInvalid, policyInvalid,
                catalogStatus: catalogState.status, catalog, translate, accessKnown: allowed !== undefined,
                accessEnabled: isReady(authorization) ? authorization.value.enabled === true : undefined,
                issues: readinessOf({ groups, catalog, catalogStatus: catalogState.status, allowed }) }),
              element(ModelFields, { settings, legacyLists: !saved.value.modelGroups?.executors &&
                (saved.value.fallbacks?.length > 0 || saved.value.watchdog?.mode === 'retry'),
                change: edit, models: availableModels, catalog, catalogStatus: catalogState.status, reloadCatalog, allowed, grant,
                policy: effortPolicy, translate }),
              element(RoleAndEffortFields, { effortPolicy, policyInvalid, roles, rolesInvalid, rolesCorrupt: rolesCorruptNow, teamCards: settings.teamCards,
                configuredModels, configuredKeys, catalog,
                change: edit, savedRevision: saved.revision, translate }),
              element(MonitoringFields, { value: settings.watchdog, grouped: Boolean(settings.modelGroups?.executors), change: edit, translate })),
            element('div', { className: 'swarm-system-savebar',
              'data-pinned': changed || saving || isStale || banner !== '' || feedback !== '' ? '' : undefined },
              feedbackLine,
              element('div', { className: 'swarm-system-savebar-actions' },
                recovery,
                staleAction,
                changed ? button(translate('discard'), () => { grantGuard.current?.invalidate(); setDraft(null); setFeedback(''); }, saving) : null,
                element('button', { type: 'submit', className: 'swarm-system-save', disabled: !canEdit || !changed || isStale || saving },
                  translate('save')))))
            : element('div', { className: 'swarm-system-state' }, feedbackLine, recovery));
      };
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(namespace, dictionaries));
        const listeners = new Set();
        let Editor;
        const readEditor = () => Editor;
        const subscribe = (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        };
        const updateEditor = (component) => {
          Editor = component;
          for (const listener of listeners) listener();
        };
        ctx.inject(['configForms', 'connection', 'remote', 'remote.session'], (bound) => {
          const forms = bound.configForms;
          const { generation } = bound.connection;
          // The generation is read by the editor itself: a replaced connection refreshes the
          // settings mirror in place, so the page keeps working instead of demanding a reload.
          updateEditor(makeEditor({
            form: forms.get('swarm-system'), authForm: forms.get('subagent-model-selection-settings'),
            mirror: forms.describe(), generation, getRemote: () => bound.remote,
            catalogCall: () => modelCatalogCall(bound),
          }));
          return () => {
            updateEditor(undefined);
          };
        });
        function Panel({ t: translate, view }) {
          const Settings = useSyncExternalStore(subscribe, readEditor);
          if (view !== 'page') return null;
          return Settings ? element(Settings, { t: translate }) : element('section', {
            className: 'swarm-system-settings', 'data-swarm-system-settings': '',
          }, element('h3', null, translate('title')), element('p', { role: 'status' }, translate('unavailable')));
        }
        function SidebarIcon(props) {
          const size = typeof props?.size === 'number' && props.size > 0 ? props.size : 16;
          return element('svg', {
            width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
            stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round',
            className: typeof props?.className === 'string' ? props.className : undefined,
            'aria-hidden': 'true',
          },
          element('circle', { cx: 6, cy: 6, r: 2.5 }),
          element('circle', { cx: 18, cy: 6, r: 2.5 }),
          element('circle', { cx: 12, cy: 18, r: 2.5 }),
          element('path', { d: 'M8.2 7.5 10.8 15.8M15.8 7.5 13.2 15.8M8.5 6h7' }));
        }
        function SidebarMainPanel({ t: translate }) {
          const Settings = useSyncExternalStore(subscribe, readEditor);
          return element('div', {
            className: 'swarm-system-main-page', 'data-swarm-system-main-page': '',
            style: { height: '100%', overflow: 'auto', padding: '24px', boxSizing: 'border-box' },
          }, element('div', {
            style: { maxWidth: '960px', margin: '0 auto' },
          }, Settings ? element(Settings, { t: translate }) : element('section', {
            className: 'swarm-system-settings', 'data-swarm-system-settings': '',
          }, element('h3', null, translate('title')), element('p', { role: 'status' }, translate('unavailable')))));
        }
        const sidebarLabel = () => {
          try {
            if (typeof ctx.locale?.t === 'function') {
              const text = ctx.locale.t(`${namespace}.title`);
              if (typeof text === 'string' && text !== '' && text !== `${namespace}.title`) return text;
            }
            if (typeof ctx.locale?.bind === 'function') {
              const text = ctx.locale.bind(namespace)('title');
              if (typeof text === 'string' && text !== '' && text !== 'title') return text;
            }
          } catch { /* fall back to default label */ }
          return typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '')
            ? '派活设置'
            : 'Delegation settings';
        };
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config', id: 'swarm-system-settings', key: 'dsh-swarm-system', locale: namespace,
        }, Panel));
        try {
          ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist', id: 'swarm-system-settings', order: 80, label: sidebarLabel, locale: namespace,
          }, SidebarIcon));
          ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main', key: 'swarm-system-settings', locale: namespace,
          }, SidebarMainPanel));
        } catch (error) {
          console.warn('dsh-swarm-system: failed to register sidebar/main slots', error);
        }
      },
    };
  },
});
