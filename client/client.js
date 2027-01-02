/**
 * 格·记忆的客户端半侧：在 DSH 主界面左侧「插件」正下方的「格·记忆」入口里展示设置。
 *
 * 手写、不打包：DSH 的模块加载器按约定加载 `client.js`（package.json 的
 * `exports["./client"]`），内容就是 `window.__ModuleLoader__.load({ id, factory })`
 * 包一层 CJS 工厂；React 由宿主通过 `require('react')` 提供，不需要 node_modules。
 *
 * 数据全部走宿主同源的 `/dsh-personality/config`（服务端在 src/settings.js 里注册）：
 * GET 拿「生效配置 + 默认值 + 运行状态 + 重启项」，PUT 只提交改动过的键，
 * 宿主按层写配置（本机 5 键进 $DSH_HOME/personality.json，可移植键进 <dataDir>/config.json）后立刻热重载；
 * 标了「重启」的项下一轮 DSH 启动才生效。
 *
 * 布局（占满主区，保留与「插件」「自动化任务」一致的 960px 内容栏，移动端优先）：
 * - 顶部一条运行状态，收起时也知道这崽子现在什么阶段；
 * - 每个分组一张可折叠卡片，标题右边显示「改了几项」；
 * - 开关/短数字用紧凑行（说明在左、控件在右），长文本整行；
 * - 底部粘一条保存栏，随时能看到「有未保存的改动」。
 */
window.__ModuleLoader__.load({
  id: 'dsh-gezhi',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    const NS = 'dsh-gezhi'
    const API = '/dsh-personality/config'
    const SESSION_API = '/dsh-personality/session'
    const MEMORY_INDEX_API = '/dsh-personality/memory-index'

    // 配色全部吃宿主主题变量（--dsw-alias-*），深浅主题自动切换；fallback 只兜底老版本。
    // 玻璃底用当前文字色低透明度叠加，不依赖在透明/壁纸外观下会发虚的 bg-base。
    // 强调色用 DSH 的真蓝色 + 紫色，和格·记忆星球的蓝紫渐变呼应。
    const INK = 'var(--dsw-alias-label-primary, #1f2328)'
    const INK_2 = 'var(--dsw-alias-label-secondary, #5b6470)'
    const INK_3 = 'var(--dsw-alias-label-tertiary, #7a828d)'
    const BLEND = 'var(--dsw-alias-label-primary, #808080)'
    const ACCENT = 'var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6)'
    const ACCENT_2 = 'var(--dsw-alias-state-done-primary, #7c3aed)'
    const ON_ACCENT = 'var(--dsw-alias-label-on-color, #fff)'
    const SUCCESS = 'var(--dsw-alias-state-success-primary, #22c55e)'
    const WARN = 'var(--dsw-alias-state-warn-primary, #f59e0b)'
    const DANGER = 'var(--dsw-alias-state-error-primary, #e5484d)'
    const SUCCESS_TEXT = `color-mix(in srgb, ${SUCCESS} 68%, ${INK})`
    const WARN_TEXT = `color-mix(in srgb, ${WARN} 66%, ${INK})`
    const DANGER_TEXT = `color-mix(in srgb, ${DANGER} 88%, ${INK})`
    const alpha = (percent) => `color-mix(in srgb, ${BLEND} ${percent}%, transparent)`
    const BORDER = alpha(14)
    const HAIRLINE = alpha(8)
    const GLASS = alpha(4)
    const GLASS_STRONG = alpha(8)
    const ACCENT_GRADIENT = `linear-gradient(135deg, ${ACCENT}, ${ACCENT_2})`
    // 白字按钮/开关用更深的同色系渐变，避免深色主题里亮紫上的白字发虚。
    const CTA_GRADIENT = 'linear-gradient(135deg, var(--dsw-static-deepseek-600, #4868b2), var(--dsw-static-violet-600, #7c3aed))'
    const barFor = (varName, fallback) => {
      const color = `var(${varName}, ${fallback})`
      return `linear-gradient(90deg, color-mix(in srgb, ${color} 65%, transparent), ${color})`
    }
    const MOOD_COLORS = {
      // 默认主题跟随宿主语义色；选了配色模板时由 themeVars 注入 --dsh-geizhi-mood-*。
      v: barFor('--dsh-geizhi-mood-v', WARN),
      e: barFor('--dsh-geizhi-mood-e', SUCCESS),
      t: barFor('--dsh-geizhi-mood-t', ACCENT_2),
    }
    const TRAIT_AXES = [
      ['warmth', '温度'],
      ['initiative', '主动'],
      ['rigor', '严谨'],
      ['liveliness', '活泼'],
      ['directness', '直接'],
      ['attachment', '依恋'],
    ]
    const TRAIT_FALLBACKS = [WARN, ACCENT, ACCENT_2, SUCCESS, DANGER, '#14a6a0']
    const TRAIT_COLORS = Object.fromEntries(TRAIT_AXES.map(([axis], index) => [
      axis,
      barFor(`--dsh-geizhi-trait-${index}`, TRAIT_FALLBACKS[index]),
    ]))
    const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

    /** 设置页的配色模板：只覆盖当前页的强调色变量，不动宿主主题。 */
    const THEMES = [
      { id: 'default', label: '跟随宿主' },
      {
        id: 'ocean', label: '海盐蓝', accent: '#2f7dbd', accent2: '#2a9d8f',
        mood: ['#4a90e2', '#1fa6a0', '#e0a43a'],
        traits: ['#4a90e2', '#1fa6a0', '#8a6be0', '#57b566', '#e0a43a', '#d96c9c'],
      },
      {
        id: 'violet', label: '暮山紫', accent: '#7460d8', accent2: '#b05ccf',
        mood: ['#8a6be0', '#d96cab', '#e0a43a'],
        traits: ['#8a6be0', '#d96cab', '#4f8fe0', '#4faa7a', '#e0a43a', '#e0705a'],
      },
      {
        id: 'forest', label: '松林绿', accent: '#2e8b62', accent2: '#7a9a3a',
        mood: ['#3fa06a', '#4a8fd9', '#d9a441'],
        traits: ['#3fa06a', '#2a9d8f', '#4a8fd9', '#d9a441', '#c96a5a', '#9a6bd9'],
      },
      {
        id: 'sunset', label: '暖霞橙', accent: '#c2703d', accent2: '#c94f6d',
        mood: ['#d98246', '#c94f6d', '#9a6bd9'],
        traits: ['#d98246', '#d95a72', '#e0a43a', '#9a6bd9', '#2f9d94', '#4a8fd9'],
      },
    ]
    const themeVars = (id) => {
      const theme = THEMES.find((item) => item.id === id)
      if (!theme?.accent) return {}
      const vars = {
        '--dsw-alias-brand-primary-new-colorprimary-new-color': theme.accent,
        '--dsw-alias-state-done-primary': theme.accent2,
        '--dsw-static-deepseek-600': theme.accent,
        '--dsw-static-violet-600': theme.accent2,
      }
      if (Array.isArray(theme.mood)) {
        ;['v', 'e', 't'].forEach((axis, index) => { vars[`--dsh-geizhi-mood-${axis}`] = theme.mood[index] })
      }
      if (Array.isArray(theme.traits)) {
        theme.traits.forEach((color, index) => { vars[`--dsh-geizhi-trait-${index}`] = color })
      }
      return vars
    }

    /** 自定义补充的入门模板：只填进输入框，点保存后随 prompt.custom 进 config/config.json。 */
    const CUSTOM_TEMPLATES = [
      { label: '简洁直接', text: '回答先给结论，少铺垫；能用一句话说清就不写一段。需要展开时用短列表，最多三条。' },
      { label: '稳重严谨', text: '不确定就直说不确定，不编事实。给方案时先讲前提和取舍，再给结论。' },
      { label: '耐心讲解', text: '第一次出现的术语先用半句话解释；讲解步骤化，一次一个重点，必要时举例子。' },
      { label: '轻松一点', text: '语气自然一点，可以带一点幽默和温度；但正事要准确，不堆语气词。' },
    ]

    /** 字段表：一行一个可配项。`key` 与服务端 EDITABLE 白名单一一对应。 */
    const usageTasks = [
      { key: 'userReview.maxPerDay', label: '观察整理', max: 50 },
      { key: 'growthReview.maxPerDay', label: '性格成长', max: 10 },
      { key: 'distill.maxPerDay', label: '自动巩固', max: 10 },
      { key: 'basis.maxPerDay', label: '依据复核', max: 100 },
    ]
    const SECTIONS = [
      {
        id: 'background', title: '后台调用预算',
        rows: [
          { key: 'background.enabled', kind: 'switch', label: '允许后台自动调用模型', hint: '仅控制下列四类自动请求。手动整理仍可调用模型并产生用量，不占自动额度。' },
          { key: 'background.maxPerDay', kind: 'number', label: '每日自动请求总上限', hint: '本机每天共用，0 为禁止。发起即占额度，失败或未写入也计次；失败后该任务暂停自动调用 15 分钟。', unit: '次', min: 0, max: 100, step: 1 },
          ...usageTasks.map(({ key, label, max }) => ({
            key, kind: 'number', label: `${label}每日上限`, advanced: true,
            hint: '与每日总上限同时生效；0 为禁止此任务自动调用模型。', unit: '次', min: 0, max, step: 1,
          })),
        ],
      },
      {
        id: 'basic',
        title: '基本',
        hint: '总开关与排查日志。关掉再打开需要重启 DSH。',
        open: true,
        rows: [
          { key: 'enabled', kind: 'switch', label: '启用格·记忆', hint: '关掉后不再注入格·记忆，也不记事件', restart: true },
          { key: 'debug', kind: 'switch', label: '调试日志', hint: '把每条事件写进宿主日志，排查用', advanced: true },
        ],
      },
      {
        id: 'storage',
        title: '存储',
        hint: '存储仓库（格·记忆数据的根目录）可以自定义；换目录前请先备份或拷贝旧目录。',
        rows: [
          { key: 'dataDir', kind: 'text', label: '存储仓库', hint: '格·记忆仓库根目录：最外层是给人看的 PERSONA.md、USER.md，journal 真源、state 缓存、可移植设置 config/config.json 各自在文件夹里。支持 ~ 和环境变量（$VAR、${VAR}、%VAR%）；保存后重启 DSH 生效。新目录会自动创建；手动换目录不会搬旧数据，要保留记忆请先把旧目录整个拷过去。旧版默认 ~/.personality 升级后首次启动会自动改名迁到 ~/.gezhi。本机专用；不进仓库。', placeholder: '~/.gezhi', restart: true, local: true },
        ],
      },
      {
        id: 'journal',
        title: '记录与同步',
        hint: '事件流按设备分文件存在数据目录里，可选 git 自动提交和推送。',
        rows: [
          { key: 'journal.git', kind: 'switch', label: '用 git 记录', hint: '关闭后只写文件，不做提交', restart: true },
          { key: 'journal.push', kind: 'switch', label: '自动推送', hint: '提交后按下面的间隔推送远程' },
          { key: 'journal.remote', kind: 'text', label: '远程仓库', hint: '留空沿用数据目录里已有的 origin。本机专用；可能含凭据，不进仓库。', placeholder: 'https://github.com/your-name/dsh-gezhi-memory.git', local: true },
          { key: 'journal.commitDebounceMs', kind: 'number', label: '提交防抖', hint: '安静这么久再提交一次', unit: '毫秒', min: 0, max: 120000, step: 500, advanced: true },
          { key: 'journal.commitIntervalMinutes', kind: 'number', label: '最短提交间隔', hint: '只约束本机 journal 文件；配置、技能等共享文件有改动会及时提交。0 为不限', unit: '分钟', min: 0, max: 1440, step: 5, advanced: true },
          { key: 'journal.pushDebounceMs', kind: 'number', label: '推送防抖', hint: '连着聊几轮只推一次', unit: '毫秒', min: 0, max: 3600000, step: 5000, advanced: true },
          { key: 'journal.recordMessages', kind: 'switch', label: '记录对话内容', hint: '每条消息进 journal，供检索召回；敏感信息会过滤。关掉只留情绪和记忆事件', restart: true },
          { key: 'worklog.enabled', kind: 'switch', label: '工作记录', hint: '把一轮里改文件、跑命令这类动作自动汇总成当天的一条记忆（不记查询）', restart: true },
          { key: 'worklog.minActions', kind: 'number', label: '至少几步才记', hint: '少于这个数的当作查询或闲聊，不占记忆', unit: '步', min: 1, max: 12, step: 1 },
          { key: 'worklog.digestRetainDays', kind: 'number', label: '工作记录摘要保留天数', hint: '超期的「工作记录」整理页自动归档（软删，原文留在事件流）；0 表示不按时间归档', unit: '天', min: 0, max: 3650, step: 5 },
          { key: 'episode.enabled', kind: 'switch', label: '情节', hint: '把连续的一段对话归纳成一条摘要（切段看间隔和话题），只存摘要不存全文', restart: true },
          { key: 'episode.gapMinutes', kind: 'number', label: '隔多久算另一段', hint: '相邻两条消息超过这个间隔就封上一段', unit: '分钟', min: 1, max: 240, step: 1 },
          { key: 'journal.pullTimeoutMs', kind: 'number', label: '同步超时', hint: 'git 拉取最多等多久', unit: '毫秒', min: 1000, max: 300000, step: 1000, advanced: true },
        ],
      },
      {
        id: 'mood',
        title: '心情',
        hint: '心情是快变量：每轮浮动，随后慢慢回到性格基线。',
        rows: [
          { key: 'mood.halfLifeHours', kind: 'number', label: '回基线半衰期', hint: '越多小时，情绪退得越慢', unit: '小时', min: 1, max: 72, step: 0.5 },
          { key: 'mood.debounceMs', kind: 'number', label: '落盘防抖', hint: '状态写盘的安静间隔', unit: '毫秒', min: 0, max: 120000, step: 500, advanced: true },
        ],
      },
      {
        id: 'relationship',
        title: '关系',
        hint: '关系四级台阶：够轮次和天数就自动走近一级；有裂痕或到顶时不升。',
        rows: [
          { key: 'bond.autoGrow', kind: 'switch', label: '自动成长', hint: '每轮和启动时结算：达到门槛自动升一级；关掉后仍可手动记关系变化' },
          { key: 'bond.minTurnsPerLevel', kind: 'number', label: '升级轮次门槛', hint: '距上次升级至少聊这么多轮；0 表示不限', unit: '轮', min: 0, max: 1000, step: 1 },
          { key: 'bond.minDaysPerLevel', kind: 'number', label: '升级天数门槛', hint: '距上次升级至少过这么多天；0 表示不限', unit: '天', min: 0, max: 365, step: 0.5 },
        ],
      },
      {
        id: 'prompt',
        title: '注入',
        hint: '每轮塞进 system prompt 的那段格·记忆文本。',
        rows: [
          { key: 'prompt.maxChars', kind: 'number', label: '注入上限', hint: '格·记忆块每轮的总字数预算；超了先丢提醒和旧情节，再丢索引、召回和说话方式，最后才硬截底线与格。裁剪明细见「概览 → 当前提示词预览」。', unit: '字符', min: 200, max: 8000, step: 100, advanced: true },
          { key: 'prompt.custom', kind: 'textarea', rows: 4, maxLength: 500, label: '自定义补充', hint: '每轮附在格·记忆块最后，最多 500 字；超出 500 字末尾截断。单独预算，不占「注入上限」。写现有设置没覆盖的长期要求：语气、称呼、表达习惯等。', placeholder: '例：回答先给结论；别用语气词堆情绪；不确定就直说。', templates: CUSTOM_TEMPLATES },
        ],
      },
      {
        id: 'review',
        title: '用户模型整理',
        hint: '每 N 轮或空闲 M 分钟后，从最近对话里挑 0–3 条有用户原话的观察；第一次是低置信度，同一标签被不同原话再次支持才升级。每日上限见「模型与用量」。',
        rows: [
          { key: 'userReview.enabled', kind: 'switch', label: '自动整理观察', hint: '按轮次或空闲时间自动整理；关闭后仍可在上方「观察与关联记忆」卡片里点「整理一次」' },
          { key: 'userReview.everyTurns', kind: 'number', label: '每多少轮', hint: '距上次整理又聊了这么多轮就整理一次；0 表示不按轮次', unit: '轮', min: 0, max: 500, step: 1 },
          { key: 'userReview.idleMinutes', kind: 'number', label: '空闲多久后', hint: '至少有 5 条新增有效用户消息，且安静达到这个时长后才尝试整理；0 表示不按空闲', unit: '分钟', min: 0, max: 1440, step: 1 },
          { key: 'userReview.pruneEnabled', kind: 'switch', label: '自动清理观察', hint: '整理后顺手清掉重复和长期没有新原话支持的低置信度观察；较确定的不动，删除留事件可重放' },
          { key: 'userReview.pruneStaleDays', kind: 'number', label: '低置信度保留天数', hint: '低置信度观察多久没有新原话支持就清理；0 表示不按时间清理', unit: '天', min: 0, max: 3650, step: 1 },
        ],
      },
      {
        id: 'userModel',
        title: '用户模型',
        hint: '「对用户的观察」单独成块注入，有自己的一份字数预算，和格·记忆块分开算。',
        rows: [
          { key: 'prompt.userMaxChars', kind: 'number', label: '用户模型上限', hint: '观察与用户记忆的注入总长度；超出末尾硬截并加「…」；0 表示关掉', unit: '字符', min: 0, max: 4000, step: 50 },
        ],
      },
      {
        id: 'growth',
        title: '性格成长',
        hint: '后台每 N 轮或空闲 M 分钟后，用「后台模型」卡片选的模型（默认跟随会话模型、推理强度取最低）从最近对话里找「长期成立」的性格证据。每次每根轴最多一条 ±0.03、一次最多六条、每天每轴最多 0.06；证据必须能在用户原话里逐字找到，找不到就不写。',
        rows: [
          { key: 'growthReview.enabled', kind: 'switch', label: '自动梳理性格', hint: '开着才会按轮次/空闲自动找成长证据；关掉后仍可在对话里用 persona_grow 手动记慢成长、persona_shift 记重大突变，或让助手用 persona_growth_review 立刻跑一次' },
          { key: 'growthReview.everyTurns', kind: 'number', label: '每多少轮', hint: '距上次整理又聊了这么多轮就整理一次；0 表示不按轮次', unit: '轮', min: 0, max: 500, step: 1 },
          { key: 'growthReview.idleMinutes', kind: 'number', label: '空闲多久后', hint: '安静达到这个时长后检查新增证据和成长条件，符合时才调用模型；0 表示不按空闲', unit: '分钟', min: 0, max: 1440, step: 1 },
        ],
      },
      {
        id: 'index',
        title: '记忆索引',
        hint: '每轮只带一小段目录：按字数预算装，重要的常驻，不重要的自己淡出。',
        open: true,
        rows: [
          { key: 'memory.globalMaxChars', kind: 'number', label: '全局索引字数', hint: '全局目录总长度上限', unit: '字', min: 40, max: 4000, step: 20 },
          { key: 'memory.indexMaxChars', kind: 'number', label: '工作区索引字数', hint: '当前工作区目录总长度上限', unit: '字', min: 40, max: 4000, step: 20 },
          { key: 'memory.halfLifeDays', kind: 'number', label: '记忆半衰期', hint: '强度多久减半', unit: '天', min: 1, max: 365, step: 1, advanced: true },
          { key: 'memory.strongThreshold', kind: 'number', label: '常驻阈值', hint: '强度高于此值每轮都在索引里', unit: '0–1', min: 0.05, max: 1, step: 0.05, advanced: true },
          { key: 'memory.hideBelow', kind: 'number', label: '淡出阈值', hint: '低于此值退出索引，只能显式召回', unit: '0–1', min: 0, max: 0.99, step: 0.05, advanced: true },
          { key: 'memory.autoDefrag', kind: 'switch', label: '自动腾位', hint: '索引满、有记忆排不进来时，自动把同标签的冷记忆合成一条摘要（不调模型）' },
        ],
      },
      {
        id: 'fold',
        title: '整理旧记忆',
        hint: '旧记忆攒够了，就在注入末尾提醒模型调 persona_digest 压成一条。',
        rows: [
          { key: 'memory.foldAfterDays', kind: 'number', label: '多久没提', hint: '超过这些天没被召回才算旧', unit: '天', min: 0, max: 3650, step: 1 },
          { key: 'memory.foldMinGroup', kind: 'number', label: '成组条数', hint: '同一标签至少几条才提醒', unit: '条', min: 2, max: 50, step: 1 },
          { key: 'memory.foldEveryTurns', kind: 'number', label: '提醒间隔', hint: '每多少轮提一次；0 表示不提醒', unit: '轮', min: 0, max: 1000, step: 10 },
          { key: 'memory.foldBelowStrength', kind: 'number', label: '旧到什么程度', hint: '强度低于此值才进候选', unit: '0–1', min: 0.05, max: 1, step: 0.05, advanced: true },
          { key: 'memory.weakRecallHours', kind: 'number', label: '弱召回冷却', hint: '同一页多久内不重复记召回', unit: '小时', min: 0, max: 720, step: 1, advanced: true },
          { key: 'memory.loopEveryTurns', kind: 'number', label: '未闭环提醒', hint: '上次没接上的事，每多少轮提一次；0 表示不提', unit: '轮', min: 0, max: 1000, step: 5, advanced: true },
        ],
      },
      {
        id: 'nudge',
        title: '写记忆提醒',
        hint: '你说出「以后都这样」这类话时，下一轮轻提一句，别让它漏掉。',
        rows: [
          { key: 'memory.nudgeEnabled', kind: 'switch', label: '写记忆提醒', hint: '关掉后只在对话里体现，不再提醒' },
          { key: 'memory.autoObservation', kind: 'switch', label: '自动草稿', hint: '你说出偏好/习惯/约定时，自动记一条低置信度观察，可删' },
          { key: 'memory.gateEnabled', kind: 'switch', label: '写入门控', hint: '只记长期成立的事：一次性的事、猜测、模糊评价直接拦下' },
          { key: 'memory.gateMinConfidence', kind: 'number', min: 0, max: 1, step: 0.05, label: '观察最低置信度', advanced: true, hint: '低于这个值又没原话证据的观察不写' },
          { key: 'memory.autoLinkNeighbors', kind: 'number', label: '自动连边', hint: '同标签的页自动连成邻居，0 表示只认手写的 links', unit: '条', min: 0, max: 10, step: 1, advanced: true },
          { key: 'memory.nudgeCooldownMinutes', kind: 'number', label: '提醒冷却', hint: '两次提醒之间至少隔多久', unit: '分钟', min: 0, max: 1440, step: 5, advanced: true },
          { key: 'memory.nudgeRecentWriteHours', kind: 'number', label: '刚写完就不提', hint: '这么多小时内写过记忆，就不再提醒你记', unit: '小时', min: 0, max: 720, step: 1, advanced: true },
          { key: 'memory.nudgeMaxPerSession', kind: 'number', label: '写记忆提醒上限', hint: '每次会话最多提醒几次；0 表示不限，同类信号本身只提一次', unit: '次', min: 0, max: 50, step: 1 },
        ],
      },
      {
        id: 'distill',
        title: '自动巩固',
        hint: '安静下来后，把放冷了的旧记忆压成一条摘要（用的是「后台模型」卡片选的模型，会花一点额度）。',
        rows: [
          { key: 'distill.enabled', kind: 'switch', label: '自动巩固', hint: '安静下来后，把放冷了的旧记忆压成一条摘要（用的是「后台模型」卡片选的模型，会花一点额度）', restart: true },
          { key: 'distill.idleMinutes', kind: 'number', label: '安静多久才动手', hint: '候选充足并达到空闲时长才巩固；全局索引排队也会等待', unit: '分钟', min: 1, max: 240, step: 1 },
        ],
      },
      {
        id: 'basis',
        title: '依据核对',
        hint: '挂了代码位置的记忆，定时看看还成不成立。',
        rows: [
          { key: 'basis.enabled', kind: 'switch', label: '依据核对', hint: '挂了代码位置的记忆，定时看看还成不成立', restart: true },
          { key: 'basis.checkMinutes', kind: 'number', label: '多久查一次', hint: '从上次检查起算；0 表示每回合结束时在本机检查。关闭检查请用「依据核对」开关', unit: '分钟', min: 0, max: 1440, step: 30 },
          { key: 'basis.maxReviews', kind: 'number', label: '每次复核几条', hint: '查出来变了的，交给模型判留还是丢；0 表示只标记不复核', min: 0, max: 5, step: 1 },
        ],
      },
      {
        id: 'recall',
        title: '对话检索',
        hint: '把原话也存下来：每轮按你刚说的话，从以前的对话里捞 1–2 条相关片段。',
        rows: [
          { key: 'memory.recallEnabled', kind: 'switch', label: '检索历史对话', hint: '按字面从全量对话里找相关片段，挑 1–2 条注入；不是向量检索', restart: true },
          { key: 'memory.recallMaxLines', kind: 'number', label: '检索条数', hint: '每次最多注入几条相关片段；0 表示不注入', unit: '条', min: 0, max: 6, step: 1 },
          { key: 'memory.embedding.enabled', kind: 'switch', label: '向量检索', hint: '开启后对话原文会发给下面的 embedding 服务；关掉只用字面检索', restart: true },
          { key: 'memory.embedding.baseUrl', kind: 'text', label: 'Embedding 地址', hint: 'OpenAI 兼容，例如 https://api.siliconflow.cn/v1 或 http://127.0.0.1:11434/v1', placeholder: 'https://…/v1', restart: true },
          { key: 'memory.embedding.model', kind: 'text', label: 'Embedding 模型', hint: '如 BAAI/bge-m3；密钥用环境变量 DSH_PERSONALITY_EMBED_KEY', placeholder: 'BAAI/bge-m3', restart: true },
          { key: 'memory.embedding.dims', kind: 'number', label: '向量维度', hint: '0 表示以第一次返回为准；换模型时改了才重新对齐', unit: '维', min: 0, max: 4096, step: 1, advanced: true },
          { key: 'memory.embedding.timeoutMs', kind: 'number', label: '向量超时', hint: '单次 embedding 请求最多等多久', unit: '毫秒', min: 1000, max: 60000, step: 1000, advanced: true },
        ],
      },
      {
        id: 'proactive',
        title: '主动开口',
        hint: '对话安静下来后，自己想起一件事说一句。宁缺毋滥，挑不出合适的就不说话。',
        rows: [
          { key: 'proactive.enabled', kind: 'switch', label: '允许主动开口', hint: '关掉后只在你说话时才回应' },
          { key: 'proactive.timeWindow', kind: 'text', label: '启用时段', hint: '只在这些时段主动开口（本机时间）：HH:MM-HH:MM，多段用逗号隔开，可跨午夜；留空表示全天', placeholder: '09:00-23:00', validate: 'timeWindow' },
          { key: 'proactive.minMinutes', kind: 'number', label: '最短间隔', hint: '两次主动开口之间至少隔多久', unit: '分钟', min: 0, max: 1440, step: 5 },
          { key: 'proactive.maxMinutes', kind: 'number', label: '最长间隔', hint: '实际间隔在这两个值之间随机', unit: '分钟', min: 0, max: 1440, step: 5 },
          { key: 'proactive.quietMinutes', kind: 'number', label: '会话结束后等待', hint: '最后一条对话（你或助手说话）结束后至少安静这么久才允许主动开口；0 表示不额外等待', unit: '分钟', min: 0, max: 1440, step: 5 },
          { key: 'proactive.maxPerDay', kind: 'number', label: '每日主动开口上限', hint: '按本机自然日计算，默认 2 次；0 表示不限。主动开口使用主会话，不占后台整理额度', unit: '次', min: 0, max: 100, step: 1 },
          { key: 'proactive.maxPerSession', kind: 'number', label: '每会话主动开口上限', hint: '与每日上限同时生效；0 表示不限制单个会话', unit: '次', min: 0, max: 50, step: 1 },
          { key: 'proactive.cooldownSeconds', kind: 'number', label: '跨插件冷却', hint: '别的插件刚说过话就让一让', unit: '秒', min: 0, max: 3600, step: 30, advanced: true },
          { key: 'proactive.minStrength', kind: 'number', label: '最低记忆强度', hint: '太弱的旧事不主动提', unit: '0–1', min: 0, max: 1, step: 0.05, advanced: true },
          { key: 'proactive.rementionDays', kind: 'number', label: '重提间隔', hint: '同一条记忆隔多少天才能再主动提', unit: '天', min: 0, max: 365, step: 1 },
          { key: 'proactive.sessionTtlDays', kind: 'number', label: '会话开关保质期', hint: '会话级开关记多久；0 表示永不过期', unit: '天', min: 0, max: 365, step: 1, advanced: true },
        ],
      },
    ]

    /** 界面配色只在页头色板里改；仍留一份元数据给保存补丁与白名单检查用。 */
    const THEME_ROW = {
      key: 'ui.theme', kind: 'select', label: '界面配色',
      hint: '设置页的强调色模板；只影响这个页面的配色，保存在可移植的 config/config.json 里。',
      options: THEMES.map(({ id, label }) => ({ value: id, label })),
    }

    /** 格的名字与对用户的称呼挂在最上面的格名片里，不占用页签里的配置项。 */
    const PERSONA_ROWS = [
      { key: 'name', kind: 'text', label: '格的名字', hint: '配置文件里的名字；改名在名片上操作', placeholder: '名字' },
      {
        key: 'userName', kind: 'text', label: '对用户的称呼',
        hint: '对话里怎么称呼你；保存在配置文件里，跟仓库迁移',
        placeholder: '用户',
      },
    ]

    // 每个字段只归属一个功能；高级项跟着功能走。
    const budgetKeys = new Set(['prompt.maxChars', 'prompt.userMaxChars', 'memory.indexMaxChars', 'memory.globalMaxChars'])
    function groupOf(id, title, hint, sections, open = false) {
      const rows = sections.flatMap((key) => {
        const section = SECTIONS.find((item) => item.id === key)
        if (key === 'background') return section.rows.map(row => ({ ...row, section: section.title }))
        return section.rows.filter((row) => budgetKeys.has(row.key) === (id === 'models'))
          .map((row) => id === 'models'
            ? { ...row, advanced: false, section: key === 'index' ? '记忆索引预算' : '每轮注入预算' }
            : { ...row, section: key === 'prompt' ? '表达偏好' : key === 'review' ? '观察整理' : section.title })
      })
      return { id, title, hint, rows, open }
    }
    const GROUPS = [
      { id: 'overview', title: '概览', hint: '此刻的状态与积累。', rows: [], open: false },
      groupOf('basic', '关于格', '它是什么样子，又如何慢慢改变。', ['basic', 'growth', 'mood', 'relationship', 'prompt'], true),
      groupOf('userModel', '关于你', '它在相处中逐渐了解的你。', ['review']),
      groupOf('memory', '记忆', '那些值得留下和重新想起的事。', ['index', 'nudge', 'recall', 'fold', 'distill', 'basis']),
      groupOf('models', '模型与用量', '自动调用按请求次数限制。注入和索引按字符限制，不是计费 Token。', ['background', 'prompt', 'userModel', 'index']),
      groupOf('proactive', '主动开口', '什么时候，主动说些什么。主动开口会触发主会话回复。', ['proactive']),
      groupOf('journal', '数据与同步', '数据存在哪里，如何带走。', ['storage', 'journal']),
    ]

    const ROW_INDEX = new Map([...GROUPS.flatMap((group) => group.rows), ...PERSONA_ROWS, THEME_ROW].map((row) => [row.key, row]))

    const PHASE_LABEL = { seed: '等待出生', active: '相处中' }

    const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

    /** 嵌套配置 → 扁平 { 'a.b': value }；只收叶子。 */
    function flatten(object, prefix = '', out = {}) {
      if (!isPlain(object)) return out
      for (const [key, value] of Object.entries(object)) {
        const path = prefix ? `${prefix}.${key}` : key
        if (isPlain(value)) flatten(value, path, out)
        else out[path] = value
      }
      return out
    }

    function writePath(object, path, value) {
      const parts = path.split('.')
      let cursor = object
      for (const part of parts.slice(0, -1)) {
        if (!isPlain(cursor[part])) cursor[part] = {}
        cursor = cursor[part]
      }
      cursor[parts[parts.length - 1]] = value
      return object
    }

    const invalidNumber = (value) => !String(value ?? '').trim() || !Number.isFinite(Number(value))

    const validClockPoint = (text) => {
      const match = /^(\d{1,2}):(\d{2})$/.exec(text)
      return Boolean(match) && Number(match[1]) <= 23 && Number(match[2]) <= 59
    }

    /** 与宿主端 parseTimeWindow 同一口径：空=全天；否则 HH:MM-HH:MM，可多段。 */
    const invalidTimeWindow = (value) => {
      const raw = String(value ?? '').trim()
      if (!raw) return false
      return raw.split(/[,，;；\n]+/).map((item) => item.trim()).filter(Boolean).some((part) => {
        const pieces = part.split(/\s*[-~～–—]\s*/)
        return pieces.length !== 2 || !validClockPoint(pieces[0]) || !validClockPoint(pieces[1])
      })
    }

    /** 只把改动过的键拼成 patch：没动过的键不写进配置文件。 */
    function changesOf(base, draft) {
      const patch = {}
      let count = 0
      let error = ''
      for (const [key, value] of Object.entries(draft)) {
        if (String(value) === String(base[key])) continue
        const row = ROW_INDEX.get(key)
        if (!row) continue
        count += 1
        if (row.kind === 'number' && invalidNumber(value)) {
          error ||= `请为「${row.label}」填写有效数字`
          continue
        }
        if (row.kind === 'text' && row.validate === 'timeWindow' && invalidTimeWindow(value)) {
          error ||= `「${row.label}」格式不对：要写成 HH:MM-HH:MM，多段用逗号隔开`
          continue
        }
        writePath(patch, key, row.kind === 'number' ? Number(value) : value)
      }
      return error ? { patch: null, count, error } : { patch, count }
    }

    function saveStatus(count, savedAt) {
      if (count) return `${count} 项未保存`
      return savedAt ? `已保存 · ${savedAt.toLocaleTimeString()}` : '暂无改动'
    }

    // 保存请求发出后的编辑不应被响应覆盖。
    function mergeSavedDraft(flat, submitted, current) {
      const next = { ...flat }
      for (const key of ROW_INDEX.keys()) {
        if (current[key] !== submitted[key]) next[key] = current[key]
      }
      return next
    }

    // 优先使用插件启动时的快照；旧版接口回退到首次读取的配置。
    function restartNotice(keys, initial, base, draft) {
      if (!initial || !Array.isArray(keys)) return ''
      const saved = []
      const pending = []
      for (const key of keys) {
        const row = ROW_INDEX.get(key)
        if (!row) continue
        if (String(base[key]) !== String(initial[key])) saved.push(row.label)
        if (String(draft[key]) !== String(base[key]) && String(draft[key]) !== String(initial[key])) pending.push(row.label)
      }
      return [
        saved.length ? `已保存，需重启 DSH 生效：${saved.join('、')}` : '',
        pending.length ? `保存后需重启 DSH：${pending.join('、')}` : '',
      ].filter(Boolean).join('。')
    }

    const S = {
      page: {
        display: 'flex', flexDirection: 'column', width: '100%', height: '100%',
        minWidth: 0, minHeight: 0, overflow: 'hidden', boxSizing: 'border-box',
        color: INK, fontSize: 14, lineHeight: 1.6,
        backgroundImage: `radial-gradient(820px 320px at 8% -12%, color-mix(in srgb, ${ACCENT} 16%, transparent), transparent 72%)`,
      },
      pageScroll: { flex: '1 1 auto', minHeight: 0, overflow: 'auto', scrollbarWidth: 'thin', scrollbarColor: `${alpha(26)} transparent` },
      pageContent: {
        display: 'flex', flexDirection: 'column', boxSizing: 'border-box', minHeight: '100%',
        maxWidth: 'calc(960px + 2 * clamp(24px, 4vw, 48px))', margin: '0 auto',
        padding: '0 clamp(24px, 4vw, 48px) 40px',
      },
      pageHeading: {
        display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between',
        gap: 10, flexWrap: 'wrap', paddingTop: 28, marginBottom: 18,
      },
      pageHeadingText: { display: 'flex', flexDirection: 'column', gap: 6, flex: '1 1 220px', minWidth: 0 },
      pageTitle: { margin: 0, fontSize: 21, lineHeight: '30px', fontWeight: 600, letterSpacing: '-.01em' },
      pageHint: { margin: 0, fontSize: 12, lineHeight: 1.6, color: INK_2 },
      themeWrap: { position: 'relative', flex: '0 0 auto', marginTop: 2 },
      themeButton: {
        display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 8px', borderRadius: 999,
        border: `1px solid ${BORDER}`, background: GLASS, color: INK_2, font: 'inherit', fontSize: 11.5,
        lineHeight: '18px', cursor: 'pointer',
      },
      themeButtonOpen: { color: INK, borderColor: `color-mix(in srgb, ${ACCENT} 34%, transparent)` },
      themeMenu: {
        position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 20, minWidth: 124,
        display: 'flex', flexDirection: 'column', gap: 2, padding: 5, borderRadius: 12,
        border: `1px solid ${BORDER}`, background: 'var(--dsw-alias-bg-layer-2, #fff)',
        boxShadow: '0 8px 24px rgba(0,0,0,.18)',
      },
      themeMenuItem: {
        display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', borderRadius: 8,
        border: 0, background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 12,
        textAlign: 'left', cursor: 'pointer', whiteSpace: 'nowrap',
      },
      themeMenuItemActive: { background: `color-mix(in srgb, ${ACCENT} 14%, transparent)` },
      root: { display: 'flex', flexDirection: 'column', gap: 12, padding: '2px 2px 6px' },
      status: {
        display: 'flex', flexDirection: 'column', gap: 12, padding: '14px 16px',
        borderRadius: 16, backgroundColor: GLASS,
        backgroundImage: `linear-gradient(125deg, color-mix(in srgb, ${ACCENT} 24%, transparent), transparent 55%, color-mix(in srgb, ${ACCENT_2} 14%, transparent))`,
        border: `1px solid color-mix(in srgb, ${ACCENT} 30%, transparent)`,
        boxShadow: `0 10px 30px color-mix(in srgb, ${ACCENT} 10%, transparent)`,
        fontVariantNumeric: 'tabular-nums',
      },
      chips: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
      chip: {
        display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 9px',
        borderRadius: 999, fontSize: 12, border: `1px solid ${BORDER}`, background: GLASS, whiteSpace: 'nowrap',
      },
      path: { margin: 0, fontSize: 11.5, lineHeight: 1.5, color: INK_3, fontFamily: MONO, wordBreak: 'break-all' },

      card: { border: `1px solid ${BORDER}`, borderRadius: 16, overflow: 'hidden', background: GLASS },
      cardHeader: {
        display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '12px 14px',
        border: 0, background: 'transparent', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer',
      },
      cardText: { display: 'flex', flexDirection: 'column', gap: 3, flex: '1 1 auto', minWidth: 0 },
      cardTitle: { fontSize: 13.5, fontWeight: 700 },
      cardHint: { fontSize: 11.5, lineHeight: 1.5, color: INK_2 },
      cardCount: { fontSize: 11.5, color: ACCENT, whiteSpace: 'nowrap' },
      sectionLabel: {
        display: 'flex', alignItems: 'center', gap: 7, margin: '14px 0 2px',
        fontSize: 11.5, fontWeight: 600, letterSpacing: '.04em', color: INK_3,
      },
      sectionMark: { width: 3, height: 11, borderRadius: 999, background: CTA_GRADIENT, flex: '0 0 auto' },
      caret: { fontSize: 10, color: INK_3, transform: 'rotate(0deg)', transition: 'transform .15s ease' },
      caretOpen: { transform: 'rotate(90deg)' },

      body: { display: 'flex', flexDirection: 'column', borderTop: `1px solid ${HAIRLINE}` },
      row: {
        display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', flexWrap: 'wrap',
        borderTop: `1px solid ${HAIRLINE}`,
      },
      rowFirst: { borderTop: 0 },
      rowMain: { display: 'flex', flexDirection: 'column', gap: 2, flex: '1 1 220px', minWidth: 0 },
      label: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: 12.5, fontWeight: 600 },
      rowHint: { fontSize: 11.5, lineHeight: 1.5, color: INK_2 },
      restartBadge: {
        fontSize: 10, padding: '0 6px', borderRadius: 999, lineHeight: '16px',
        border: `1px solid color-mix(in srgb, ${WARN} 45%, transparent)`, color: WARN_TEXT,
        background: `color-mix(in srgb, ${WARN} 10%, transparent)`,
      },
      localBadge: {
        fontSize: 10, padding: '0 6px', borderRadius: 999, lineHeight: '16px',
        border: `1px solid ${BORDER}`, color: INK_3,
      },

      control: { flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto' },

      switch: {
        position: 'relative', width: 38, height: 22, borderRadius: 999, border: `1px solid ${BORDER}`,
        background: alpha(20), cursor: 'pointer', padding: 0, transition: 'background .15s ease',
      },
      switchOn: { background: CTA_GRADIENT, borderColor: 'transparent' },
      thumb: {
        position: 'absolute', top: 2, left: 2, width: 16, height: 16, borderRadius: '50%',
        background: '#fff', transition: 'transform .15s ease', boxShadow: '0 1px 3px rgba(0,0,0,.3)',
      },
      thumbOn: { transform: 'translateX(16px)' },

      input: {
        width: 96, padding: '5px 8px', borderRadius: 8, border: `1px solid ${BORDER}`,
        background: GLASS, color: 'inherit', font: 'inherit', fontSize: 12.5, textAlign: 'right',
      },
      callField: { display: 'inline-flex', alignItems: 'center', gap: 5, width: 'fit-content', marginTop: 1, fontSize: 11.5 },
      callInput: {
        width: 88, padding: '1px 5px', borderRadius: 6, border: `1px solid transparent`, background: 'transparent',
        color: 'inherit', font: 'inherit', fontSize: 11.5, textAlign: 'left', outline: 'none',
        borderBottomColor: BORDER,
      },
      inputWide: { width: '100%', textAlign: 'left' },
      textarea: {
        width: '100%', padding: '8px 10px', borderRadius: 10, border: `1px solid ${BORDER}`,
        background: GLASS, color: 'inherit', font: 'inherit', fontSize: 12.5, lineHeight: 1.6,
        boxSizing: 'border-box', resize: 'vertical', minHeight: 88,
      },
      miniButton: {
        padding: '3px 8px', borderRadius: 7, border: `1px solid ${BORDER}`, background: GLASS,
        color: 'inherit', font: 'inherit', fontSize: 11.5, cursor: 'pointer', whiteSpace: 'nowrap',
      },
      preview: {
        margin: 0, padding: '10px 12px', borderRadius: 10, border: `1px solid ${BORDER}`,
        background: alpha(5), fontFamily: MONO, fontSize: 12, lineHeight: 1.65,
        whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 320, overflow: 'auto',
      },
      unit: { fontSize: 11.5, color: INK_3, minWidth: 26 },

      notice: { margin: 0, fontSize: 11.5, lineHeight: 1.6, color: INK_2 },
      error: { margin: 0, fontSize: 12, color: DANGER, lineHeight: 1.6 },

      footer: {
        position: 'sticky', bottom: 0, zIndex: 2, display: 'flex', alignItems: 'center', gap: 10,
        padding: '10px 14px', margin: '4px 0 0', borderRadius: 14, boxSizing: 'border-box',
        background: GLASS_STRONG, backdropFilter: 'blur(18px) saturate(1.2)',
        border: `1px solid ${BORDER}`, flexWrap: 'wrap',
        boxShadow: `0 12px 28px color-mix(in srgb, #000 16%, transparent)`,
      },
      footerState: { flex: '1 1 auto', fontSize: 12, color: INK_2 },
      button: {
        padding: '7px 16px', borderRadius: 10, border: 0, background: CTA_GRADIENT, color: ON_ACCENT,
        font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
        boxShadow: `0 6px 18px color-mix(in srgb, ${ACCENT} 26%, transparent)`,
      },
      buttonGhost: {
        padding: '7px 12px', borderRadius: 10, border: `1px solid ${BORDER}`, background: GLASS,
        color: 'inherit', font: 'inherit', fontSize: 13, fontWeight: 500, cursor: 'pointer',
      },
      buttonDisabled: { opacity: 0.45, cursor: 'not-allowed' },
    }

    const themeSwatchStyle = (theme) => ({
      width: 14, height: 14, borderRadius: '50%', flex: '0 0 auto',
      background: theme.accent
        ? `linear-gradient(135deg, ${theme.accent}, ${theme.accent2})`
        : `linear-gradient(135deg, ${INK_3}, ${INK_2})`,
      boxShadow: 'inset 0 0 0 1px rgba(0,0,0,.12)',
    })

    function PaletteGlyph() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false', style: { display: 'block', flex: '0 0 auto' },
      },
        h('path', { d: 'M12 3a9 9 0 1 0 0 18h1.5a1.8 1.8 0 0 0 0-3.6H12a1.6 1.6 0 0 1 0-3.2h4.1A4.9 4.9 0 0 0 21 9.3 6.3 6.3 0 0 0 14.7 3Z' }),
        h('circle', { cx: 7.6, cy: 11.6, r: 1 }),
        h('circle', { cx: 10.2, cy: 7.6, r: 1 }),
        h('circle', { cx: 15, cy: 7.3, r: 1 }),
      )
    }

    /** 标题右侧的紧凑色板入口：画板图标 + 当前色点，点开后才出现五个模板。 */
    function ThemePicker({ value, onChange }) {
      const [open, setOpen] = React.useState(false)
      React.useEffect(() => {
        if (!open || typeof document === 'undefined') return undefined
        const close = () => setOpen(false)
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('mousedown', close)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('mousedown', close)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])
      const current = THEMES.find((theme) => theme.id === value) ?? THEMES[0]
      return h('div', { style: S.themeWrap, onMouseDown: (event) => event.stopPropagation() },
        h('button', {
          type: 'button',
          'aria-haspopup': 'menu',
          'aria-expanded': open,
          'aria-controls': 'personality-theme-menu',
          'aria-label': `界面配色：${current.label}`,
          title: `界面配色：${current.label}`,
          onClick: () => setOpen((wasOpen) => !wasOpen),
          style: { ...S.themeButton, ...(open ? S.themeButtonOpen : null) },
        },
          h(PaletteGlyph),
          h('span', { 'aria-hidden': 'true', style: themeSwatchStyle(current) }),
          h('span', { 'aria-hidden': 'true', style: { fontSize: 9, color: INK_3 } }, '▾'),
        ),
        open
          ? h('div', { id: 'personality-theme-menu', role: 'menu', 'aria-label': '界面配色', style: S.themeMenu },
              ...THEMES.map((theme) => {
                const active = theme.id === current.id
                return h('button', {
                  key: theme.id,
                  type: 'button',
                  role: 'menuitemradio',
                  'aria-checked': active,
                  onClick: () => {
                    onChange(theme.id)
                    setOpen(false)
                  },
                  style: { ...S.themeMenuItem, ...(active ? S.themeMenuItemActive : null) },
                },
                  h('span', { 'aria-hidden': 'true', style: themeSwatchStyle(theme) }),
                  h('span', { style: { flex: '1 1 auto' } }, theme.label),
                  h('span', { 'aria-hidden': 'true', style: { width: 12, textAlign: 'center', color: ACCENT } }, active ? '✓' : ''),
                )
              }),
            )
          : null,
      )
    }

    function Switch({ id, checked, onChange }) {
      return h(
        'button',
        {
          id, type: 'button', role: 'switch', 'aria-checked': checked,
          style: { ...S.switch, ...(checked ? S.switchOn : null) },
          onClick: () => onChange(!checked),
        },
        h('span', { style: { ...S.thumb, ...(checked ? S.thumbOn : null) } }),
      )
    }

    function Row({ row, value, onChange, compact = false, defaultValue }) {
      const id = `personality-${row.key.replace(/\./g, '-')}`
      const invalidNumberField = row.kind === 'number' && invalidNumber(value)
      const invalidTimeWindowField = row.kind === 'text' && row.validate === 'timeWindow' && invalidTimeWindow(value)
      const invalid = invalidNumberField || invalidTimeWindowField
      const unit = row.kind === 'number' && row.unit ? h('span', { style: S.unit }, row.unit) : null
      const control = row.kind === 'switch'
        ? h(Switch, { id, checked: Boolean(value), onChange })
        : row.kind === 'select'
          ? h('select', {
              id,
              value: value ?? '',
              style: { ...S.input, width: 116, textAlign: 'left' },
              onChange: (event) => onChange(event.target.value),
            }, (row.options ?? []).map((option) => h('option', { key: option.value, value: option.value }, option.label)))
        : row.kind === 'textarea'
          ? h('textarea', {
              id,
              rows: row.rows ?? 4,
              maxLength: row.maxLength,
              value: value ?? '',
              placeholder: row.placeholder ?? '',
              'aria-describedby': row.hint ? `${id}-hint` : undefined,
              style: S.textarea,
              onChange: (event) => onChange(event.target.value),
            })
        : h('input', {
            id,
            type: row.kind === 'number' ? 'number' : 'text',
            'aria-invalid': invalid,
            'aria-describedby': invalid ? `${id}-error` : undefined,
            value: value ?? '',
            min: row.min,
            max: row.max,
            step: row.step,
            placeholder: row.placeholder ?? '',
            style: { ...S.input, ...(row.kind === 'text' ? S.inputWide : null) },
            onChange: (event) => onChange(event.target.value),
          })
      const reset = row.kind === 'textarea' && defaultValue !== undefined && String(value ?? '') !== String(defaultValue)
        ? h('button', { type: 'button', style: S.miniButton, onClick: () => onChange(defaultValue) }, '恢复默认')
        : null
      const templates = Array.isArray(row.templates) && row.templates.length
        ? h(
            'div',
            { style: { ...S.chips, marginTop: 2 } },
            h('span', { style: S.rowHint }, '快速填入'),
            ...row.templates.map((template) => h(
              'button',
              { key: template.label, type: 'button', title: '用这个模板替换当前内容', style: S.miniButton, onClick: () => onChange(template.text) },
              template.label,
            )),
          )
        : null

      const error = invalid
        ? h('span', { id: `${id}-error`, style: S.error }, invalidTimeWindowField ? '要写成 HH:MM-HH:MM，多段用逗号隔开' : '请填写有效数字')
        : null
      if (row.kind === 'text' || row.kind === 'textarea' || compact) {
        return h(
          'div',
          { style: { ...S.row, flexDirection: 'column', alignItems: 'stretch', gap: 6 } },
          h('div', { style: { ...S.rowMain, flex: '0 0 auto' } }, h('label', { htmlFor: id, style: S.label }, row.label, row.restart ? h('span', { style: S.restartBadge }, '重启') : null, row.local ? h('span', { style: S.localBadge }, '仅本机') : null), row.hint ? h('span', { id: `${id}-hint`, style: S.rowHint }, row.hint) : null),
          h('div', { style: { ...S.control, marginLeft: 0, justifyContent: 'flex-end', ...(row.kind === 'textarea' ? { flexWrap: 'wrap' } : null) } }, control, unit, reset),
          ...(templates ? [templates] : []),
          error,
        )
      }

      return h(
        'div',
        { style: S.row },
        h(
          'div',
          { style: S.rowMain },
        h('label', { htmlFor: id, style: S.label }, row.label, row.restart ? h('span', { style: S.restartBadge }, '重启') : null, row.local ? h('span', { style: S.localBadge }, '仅本机') : null),
          row.hint ? h('span', { style: S.rowHint }, row.hint) : null,
          error,
        ),
        h('div', { style: S.control }, control, unit),
      )
    }

    const rowMatches = (row, needle) => {
      if (!needle) return true
      const haystack = `${row.label ?? ''} ${row.key ?? ''} ${row.hint ?? ''}`.toLowerCase()
      return haystack.includes(needle)
    }

    // 可操作的卡片放在对应设置项上方。
    const CARDS_FIRST = new Set(['basic', 'userModel', 'memory', 'models'])

    /**
     * 标签聚类布局（纯函数，供 GraphCard 与单测共用）：
     * 每个节点归到它最「大众」的标签下，标签按人数占纬度带；带内再按环排开。
     */
    const layoutNodes = (source) => {
    const nodes = source ?? []
    if (nodes.length === 0) return []
    const tagCount = new Map()
    for (const node of nodes) {
      for (const tag of node.tags ?? []) tagCount.set(tag, (tagCount.get(tag) ?? 0) + 1)
    }
    const bandOf = (node) => {
      let best = null
      let bestCount = 0
      for (const tag of node.tags ?? []) {
        const count = tagCount.get(tag) ?? 0
        if (count > bestCount || (count === bestCount && best !== null && tag < best)) {
          best = tag
          bestCount = count
        }
    }
    return best ?? `subject:${node.subject ?? 'self'}`
  }
  const bands = new Map()
  for (const node of nodes) {
    const key = bandOf(node)
    if (!bands.has(key)) bands.set(key, [])
    bands.get(key).push(node)
  }
  const ordered = [...bands.entries()].sort((a, b) => {
    if (b[1].length !== a[1].length) return b[1].length - a[1].length
    return a[0].localeCompare(b[0])
  })
  const gap = 0.06
  const usable = Math.max(0.2, 2 - gap * Math.max(0, ordered.length - 1))
  const result = []
  let cursor = 1
  ordered.forEach(([key, members], bandIndex) => {
    const height = (members.length / nodes.length) * usable
    const center = cursor - height / 2
    cursor -= height + gap
    members.sort((a, b) => String(a.id).localeCompare(String(b.id)))
    const perRow = 12
    const rows = Math.max(1, Math.ceil(members.length / perRow))
    for (let row = 0; row < rows; row += 1) {
      const slice = members.slice(row * perRow, (row + 1) * perRow)
      const y = rows === 1 ? center : center + ((row + 0.5) / rows - 0.5) * height
      const ring = Math.sqrt(Math.max(0.02, 1 - y * y))
      slice.forEach((node, index) => {
        const angle = (index / Math.max(1, slice.length)) * Math.PI * 2 + row * 0.7 + bandIndex * 0.9
        result.push({ node, band: key, x: Math.cos(angle) * ring, y, z: Math.sin(angle) * ring })
      })
    }
  })
  return result
    }

    /** 3D 投影：把旋转后的球坐标落到画布像素上（radius 由画布尺寸推）。 */
    const projectPoint = (point, view, width, height) => {
      const radius = Math.min(width, height) * 0.4
      const focal = 900
      const camera = radius * 2.4
      const cy = Math.cos(view.yaw)
      const sy = Math.sin(view.yaw)
      const cp = Math.cos(view.pitch)
      const sp = Math.sin(view.pitch)
      const x1 = point.x * cy - point.z * sy
      const z1 = point.x * sy + point.z * cy
      const y2 = point.y * cp - z1 * sp
      const z2 = point.y * sp + z1 * cp
      const scale = (focal / Math.max(60, focal + z2 * radius + camera)) * view.zoom
      return {
        id: point.node.id,
        x: width / 2 + x1 * radius * scale,
        y: height / 2 + y2 * radius * scale,
        z: z2,
        scale,
      }
    }

    /** 把某个节点转到正对镜头需要的 yaw/pitch。 */
    const flyAngles = (point) => ({
      yaw: Math.atan2(point.x, point.z),
      pitch: Math.atan2(-point.y, -Math.hypot(point.x, point.z)),
    })

    function matchingGroups(needle) {
      if (!needle) return GROUPS
      return GROUPS.map((group) => ({
        ...group,
        showModelCard: group.id === 'models' && '后台模型 推理强度 模型与用量 辅助模型'.includes(needle),
        showUsage: group.id === 'models' && '今日后台用量 输入 token 输出 token 模型与用量 整理状态 待处理 上次整理 跳过原因 近七日趋势 近7天 分日明细 预留'.includes(needle),
        rows: group.rows.filter((row) => rowMatches(row, needle)),
      })).filter((group) => group.rows.length || group.showModelCard || group.showUsage)
    }

    function AdvancedBar({ groupId, section, rows, changed, children, expandAll = false }) {
      const storageKey = `dsh-personality:advanced:${groupId}:${section}`
      const [individualOpen, setOpen] = React.useState(() => {
        try { return window.localStorage?.getItem(storageKey) === '1' } catch { return false }
      })
      const open = expandAll || individualOpen
      const [hover, setHover] = React.useState(false)
      const summary = rows.map(row => row.label).join('、')
      const toggle = () => {
        setOpen(!open)
        try { window.localStorage?.setItem(storageKey, open ? '0' : '1') } catch { /* 无存储权限仍可展开 */ }
      }
      return h('div', { style: {
        minWidth: 0, margin: '6px 12px 10px', borderRadius: 11,
        border: `1px solid ${hover || open ? `color-mix(in srgb, ${ACCENT} 38%, ${BORDER})` : BORDER}`,
      } },
        h('button', {
          type: 'button', disabled: expandAll, 'aria-expanded': open,
          title: expandAll ? '关闭「展开高级选项」后可单独折叠' : summary,
          'aria-label': `${section}高级选项，${rows.length} 项${changed ? `，${changed} 项未保存` : ''}`,
          onClick: toggle, onMouseEnter: () => setHover(true), onMouseLeave: () => setHover(false),
          style: {
            ...S.cardHeader, boxSizing: 'border-box', padding: '10px 12px', gap: 9,
            ...(expandAll ? { cursor: 'default', opacity: 1 } : {}),
            borderRadius: open ? '10px 10px 0 0' : 10, transition: 'background-color .15s ease',
            backgroundColor: `color-mix(in srgb, ${ACCENT} ${hover ? 12 : open ? 8 : 5}%, ${alpha(3)})`,
          },
        },
          h('span', { style: { display: 'flex', color: ACCENT } }, h(PersonalityNavIcon, { size: 16 })),
          h('span', { style: { ...S.cardText, flex: '1 1 0' } },
            h('span', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '2px 9px' } },
              h('span', { style: { fontSize: 13, fontWeight: 600 } }, '高级选项'),
              changed ? h('span', { style: { ...S.cardCount, color: WARN_TEXT } }, `${changed} 项未保存`) : null),
            !open ? h('span', { style: { ...S.cardHint, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, summary) : null),
          h('span', { style: { ...S.cardCount, color: INK_2, background: alpha(6), borderRadius: 99, padding: '1px 8px' } }, `${rows.length} 项`),
          !expandAll && h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true,
            style: { ...S.caret, color: INK_2, flexShrink: 0, ...(open ? S.caretOpen : {}) } },
            h('path', { d: 'M6 3.5 10.5 8 6 12.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }))),
        open ? children : null)
    }

    function Card({ group, draft, changedCount, onToggle, filter = '', openSignal = 0, registerRef, alwaysOpen = false, wide = true, defaults = {}, expandAll = false }) {
      const changed = changedCount(group)
      const [open, setOpen] = React.useState(() => {
        try {
          const saved = window.localStorage?.getItem(`dsh-personality:card:${group.id}`)
          if (saved === '1') return true
          if (saved === '0') return false
        } catch {
          /* 隐私模式下 localStorage 可能不可用 */
        }
        return Boolean(group.open)
      })
      const needle = String(filter ?? '').trim().toLowerCase()
      const rows = group.rows

      React.useEffect(() => {
        if (openSignal) setOpen(true)
      }, [openSignal])

      const toggle = () => {
        const next = !open
        setOpen(next)
        try {
          window.localStorage?.setItem(`dsh-personality:card:${group.id}`, next ? '1' : '0')
        } catch {
          /* 忽略 */
        }
      }
      if (needle && rows.length === 0) return null
      const forceOpen = alwaysOpen || Boolean(needle) || (expandAll && rows.some(row => row.advanced))
      const expanded = forceOpen || open
      const sections = new Map()
      for (const row of rows) {
        if (!sections.has(row.section)) sections.set(row.section, { common: [], advanced: [] })
        sections.get(row.section)[row.advanced && !needle ? 'advanced' : 'common'].push(row)
      }
      const renderRow = row => h(Row, { key: row.key, row, value: draft[row.key], onChange: (value) => onToggle(row.key, value), compact: !wide, defaultValue: defaults[row.key] })

      return h(
        'section',
        { id: `dsh-personality-group-${group.id}`, ref: registerRef, style: S.card },
        forceOpen
          ? h(
              'div',
              { style: S.cardHeader },
              h(
                'span',
                { style: S.cardText },
                h('span', { style: S.cardTitle }, group.title),
                h('span', { style: S.cardHint }, group.hint),
              ),
              changed > 0 ? h('span', { style: S.cardCount }, `改 ${changed} 项`) : null,
            )
          : h(
          'button',
          { type: 'button', style: S.cardHeader, onClick: toggle, 'aria-expanded': expanded },
          h('span', { style: { ...S.caret, ...(expanded ? S.caretOpen : null) } }, '▶'),
          h(
            'span',
            { style: S.cardText },
            h('span', { style: S.cardTitle }, group.title),
            h('span', { style: S.cardHint }, group.hint),
          ),
          changed > 0 ? h('span', { style: S.cardCount }, `改 ${changed} 项`) : null,
        ),
        expanded
          ? h(
              'div',
              { style: S.body },
              Array.from(sections, ([section, { common, advanced }]) => h(React.Fragment, { key: section },
                section !== group.title
                  ? h('h4', { style: S.sectionLabel },
                      h('span', { 'aria-hidden': true, style: S.sectionMark }),
                      section) : null,
                ...common.map(renderRow),
                advanced.length ? h(AdvancedBar, {
                  groupId: group.id, section, rows: advanced, changed: changedCount({ rows: advanced }), expandAll,
                }, advanced.map(renderRow)) : null,
              )),
            )
          : null,
      )
    }

    const GRAPH_API = '/dsh-personality/graph'

    /**
     * 记忆图谱：一张零依赖的 3D 球（canvas，不引任何库）。
     * 节点按 subject 排成两条带（自己 / 用户），连线就是页之间的 links；
     * 拖动旋转、滚轮缩放、点节点看详情。数据每次点「刷新」现算，不吃缓存。
     */
    function GraphCard() {
      const [graph, setGraph] = React.useState(null)
      const [error, setError] = React.useState('')
      const [loading, setLoading] = React.useState(false)
      const [selected, setSelected] = React.useState(null)
      const [open, setOpen] = React.useState(false)
      const [query, setQuery] = React.useState('')
      const canvasRef = React.useRef(null)
      const viewRef = React.useRef({ yaw: 0.45, pitch: 0.2, zoom: 1 })
      const pointsRef = React.useRef([])
      const dragRef = React.useRef(null)
      const flyRef = React.useRef(0)

      const load = React.useCallback(async () => {
        setLoading(true)
        setError('')
        try {
          const response = await fetch(GRAPH_API)
          const body = await response.json()
          if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`)
          setGraph(body)
        } catch (err) {
          setError(String(err?.message ?? err))
        } finally {
          setLoading(false)
        }
      }, [])

      React.useEffect(() => {
        void load()
      }, [load])

      // 标签聚类：每个节点归到它最「大众」的标签下（实现在 layoutNodes，纯函数好测）
      const positions = React.useMemo(() => layoutNodes(graph?.nodes ?? []), [graph])

      const matches = React.useMemo(() => {
        const needle = query.trim().toLowerCase()
        if (!needle) return []
        return (graph?.nodes ?? [])
          .filter((node) =>
            node.id.toLowerCase().includes(needle)
            || String(node.title ?? '').toLowerCase().includes(needle)
            || (node.tags ?? []).some((tag) => String(tag).toLowerCase().includes(needle)))
          .slice(0, 8)
      }, [graph, query])

      const draw = React.useCallback(() => {
        const canvas = canvasRef.current
        if (!canvas) return
        const width = canvas.clientWidth || 520
        const height = canvas.clientHeight || 340
        const dpr = window.devicePixelRatio || 1
        if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
          canvas.width = Math.round(width * dpr)
          canvas.height = Math.round(height * dpr)
        }
        const ctx = canvas.getContext('2d')
        if (!ctx) return
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.clearRect(0, 0, width, height)
        const ink = getComputedStyle(canvas).color || '#888'
        const view = viewRef.current
        const project = (point) => projectPoint(point, view, width, height)
        const projected = positions.map(project)
        const byId = new Map(projected.map((point) => [point.id, point]))
        pointsRef.current = projected

        for (const edge of graph?.edges ?? []) {
          const from = byId.get(edge.source)
          const to = byId.get(edge.target)
          if (!from || !to) continue
          const depth = Math.max(0, Math.min(1, (2 - (from.z + to.z)) / 4))
          ctx.globalAlpha = 0.08 + depth * 0.32
          ctx.strokeStyle = ink
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.moveTo(from.x, from.y)
          ctx.lineTo(to.x, to.y)
          ctx.stroke()
        }
        ctx.globalAlpha = 1

        const nodeById = new Map(positions.map((item) => [item.node.id, item.node]))
        const matchIds = new Set(matches.map((node) => node.id))
        const ordered = [...projected].sort((a, b) => a.z - b.z)
        for (const point of ordered) {
          const node = nodeById.get(point.id)
          if (!node) continue
          const depth = Math.max(0, Math.min(1, (1 - point.z) / 2))
          const r = (3.4 + Math.min(6, Math.sqrt(node.degree ?? 0) * 2.4)) * point.scale
          const matched = matchIds.has(node.id)
          const dimmed = matchIds.size > 0 && !matched
          ctx.globalAlpha = (0.3 + depth * 0.7) * (dimmed ? 0.22 : 1)
          ctx.fillStyle = node.subject === 'user' ? '#f59e0b' : '#5686fe'
          ctx.beginPath()
          ctx.arc(point.x, point.y, r, 0, Math.PI * 2)
          ctx.fill()
          if (matched && !dimmed) {
            ctx.globalAlpha = 0.95
            ctx.strokeStyle = '#a78bfa'
            ctx.lineWidth = 1.8
            ctx.beginPath()
            ctx.arc(point.x, point.y, r + 4, 0, Math.PI * 2)
            ctx.stroke()
          }
          if (selected === node.id) {
            ctx.globalAlpha = 1
            ctx.strokeStyle = ink
            ctx.lineWidth = 1.6
            ctx.beginPath()
            ctx.arc(point.x, point.y, r + 3.5, 0, Math.PI * 2)
            ctx.stroke()
          }
          if (selected === node.id || matched || (node.degree ?? 0) >= 2) {
            ctx.globalAlpha = 0.35 + depth * 0.5
            ctx.fillStyle = ink
            ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
            const label = node.title.length > 14 ? `${node.title.slice(0, 13)}…` : node.title
            ctx.fillText(label, point.x + r + 4, point.y + 3.5)
          }
        }
        // 带名：取每条带里最左边、且朝前的那个点，把标签挂在它左边。
        const bandById = new Map(positions.map((item) => [item.node.id, item.band]))
        const bandBest = new Map()
        for (const point of projected) {
          const band = bandById.get(point.id)
          if (!band) continue
          const best = bandBest.get(band)
          if (!best || point.x < best.x) bandBest.set(band, point)
        }
        ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
        for (const [band, point] of bandBest) {
          if (point.z > 0.15) continue
          const label = band.startsWith('subject:')
            ? (band === 'subject:user' ? '观察页' : '格·记忆')
            : `#${band}`
          const depth = Math.max(0, Math.min(1, (1 - point.z) / 2))
          ctx.globalAlpha = 0.3 + depth * 0.45
          ctx.fillStyle = ink
          const left = point.x - 6
          ctx.textAlign = left > 8 ? 'right' : 'left'
          ctx.fillText(label, left > 8 ? left : 8, point.y + 3)
        }
        ctx.textAlign = 'start'
        ctx.globalAlpha = 1

        if (!graph || (graph.nodes ?? []).length === 0) {
          ctx.fillStyle = ink
          ctx.globalAlpha = 0.55
          ctx.font = '12px system-ui, -apple-system, sans-serif'
          ctx.textAlign = 'center'
          ctx.fillText('还没有记忆页。先记两页，再回来看它们连起来。', width / 2, height / 2)
          ctx.textAlign = 'start'
          ctx.globalAlpha = 1
        }
      }, [graph, positions, selected, matches])

      React.useEffect(() => {
        if (open) draw()
      }, [draw, open])

      React.useEffect(() => {
        const canvas = canvasRef.current
        if (!canvas) return undefined
        const onWheel = (event) => {
          event.preventDefault()
          const view = viewRef.current
          view.zoom = Math.min(2.6, Math.max(0.55, view.zoom * Math.exp(-event.deltaY * 0.0012)))
          draw()
        }
        canvas.addEventListener('wheel', onWheel, { passive: false })
        return () => canvas.removeEventListener('wheel', onWheel)
      }, [draw])

      const onPointerDown = (event) => {
        const view = viewRef.current
        dragRef.current = { x: event.clientX, y: event.clientY, yaw: view.yaw, pitch: view.pitch, moved: 0 }
        event.currentTarget.setPointerCapture?.(event.pointerId)
      }

      const onPointerMove = (event) => {
        const drag = dragRef.current
        if (!drag) return
        const dx = event.clientX - drag.x
        const dy = event.clientY - drag.y
        const view = viewRef.current
        view.yaw = drag.yaw + dx * 0.007
        view.pitch = Math.max(-1.25, Math.min(1.25, drag.pitch + dy * 0.007))
        drag.moved = Math.abs(dx) + Math.abs(dy)
        draw()
      }

      const onPointerUp = (event) => {
        const drag = dragRef.current
        dragRef.current = null
        if (!drag || drag.moved > 6) return
        const rect = event.currentTarget.getBoundingClientRect()
        const x = event.clientX - rect.left
        const y = event.clientY - rect.top
        const hit = [...pointsRef.current]
          .sort((a, b) => b.z - a.z)
          .find((point) => Math.hypot(point.x - x, point.y - y) <= 8 + 6 * point.scale)
        setSelected(hit ? hit.id : null)
      }

      // 把某个节点转到正对镜头：yaw 先把它转到 z 轴，pitch 再抬到球心高度。
      const flyTo = (id) => {
        const item = positions.find((point) => point.node.id === id)
        if (!item) return
        const target = flyAngles(item)
        const view = viewRef.current
        let delta = target.yaw - view.yaw
        delta = Math.atan2(Math.sin(delta), Math.cos(delta))
        const fromYaw = view.yaw
        const fromPitch = view.pitch
        const started = performance.now()
        const token = (flyRef.current += 1)
        const step = (now) => {
          if (flyRef.current !== token) return
          const t = Math.min(1, (now - started) / 480)
          const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
          view.yaw = fromYaw + delta * ease
          view.pitch = fromPitch + (target.pitch - fromPitch) * ease
          draw()
          if (t < 1) requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
        setSelected(id)
      }

      const node = selected ? (graph?.nodes ?? []).find((item) => item.id === selected) : null
      const stats = graph?.stats ?? {}

      return h(
        'div',
        { style: S.card },
        h(
          'button',
          { type: 'button', style: S.cardHeader, onClick: () => setOpen((value) => !value) },
          h(
            'span',
            { style: S.cardText },
            h('span', { style: S.cardTitle }, '记忆图谱'),
            h('span', { style: S.cardHint }, '同一标签的页聚成一条带；拖动旋转、滚轮缩放、搜到哪就飞到哪。'),
          ),
          h('span', { style: S.cardCount }, `${stats.shown ?? 0}/${stats.pages ?? 0} 页 · ${stats.links ?? 0} 条关系`),
          h('span', { style: { ...S.caret, ...(open ? S.caretOpen : null) } }, '▶'),
        ),
        open
          ? h(
              'div',
              { style: S.body },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px' } },
                h('input', {
                  type: 'search',
                  value: query,
                  placeholder: '搜标题 / 路径 / 标签，回车飞过去',
                  onChange: (event) => setQuery(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter' && matches.length) flyTo(matches[0].id)
                  },
                  style: { ...S.input, flex: '1 1 auto', width: 'auto', textAlign: 'left', padding: '6px 10px' },
                }),
                h(
                  'button',
                  { type: 'button', style: S.buttonGhost, onClick: () => void load(), disabled: loading },
                  loading ? '刷新中…' : '刷新',
                ),
              ),
              matches.length
                ? h(
                    'div',
                    { style: { display: 'flex', gap: 6, flexWrap: 'wrap', padding: '0 14px 8px' } },
                    matches.map((match) => h(
                      'button',
                      {
                        key: match.id,
                        type: 'button',
                        onClick: () => flyTo(match.id),
                        style: { ...S.chip, cursor: 'pointer', borderColor: `color-mix(in srgb, ${ACCENT_2} 55%, transparent)` },
                      },
                      match.title,
                    )),
                  )
                : null,
              h('canvas', {
                ref: canvasRef,
                style: {
                  display: 'block',
                  width: '100%',
                  height: 340,
                  cursor: 'grab',
                  touchAction: 'none',
                  background: GLASS_STRONG,
                },
                onPointerDown,
                onPointerMove,
                onPointerUp,
                onPointerCancel: () => {
                  dragRef.current = null
                },
              }),
              node
                ? h(
                    'div',
                    {
                      style: {
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                        padding: '10px 14px',
                        borderTop: `1px solid ${BORDER}`,
                      },
                    },
                    h('span', { style: S.label }, node.title),
                    h('span', { style: S.path }, `${node.id} · 强度 ${node.strength.toFixed(2)} · ${node.degree} 条关系`),
                    node.gist ? h('span', { style: S.rowHint }, node.gist) : null,
                    node.tags.length ? h('span', { style: S.path }, node.tags.map((tag) => `#${tag}`).join(' ')) : null,
                  )
                : null,
              error ? h('p', { style: { ...S.error, padding: '0 14px 10px' } }, `图谱读不出来：${error}`) : null,
            )
          : null,
      )
    }

    const HEALTH_BUCKETS = [
      ['today', '今天'],
      ['week', '7 天'],
      ['month', '30 天'],
      ['quarter', '90 天'],
      ['older', '更早'],
      ['never', '没日期'],
    ]

    const INDEX_VIA_LABEL = { fixed: '常驻', strong: '稳固', hit: '召回', manual: '自选' }

    /**
     * 记忆健康：分数和体检项吃配置接口里的 `status.health`；
     * 展开后再拉一次 `/dsh-personality/memory-index`，把全局和各工作区
     * 真正进入索引的行摊开看，并允许按范围手动整理（写事件流，不直接改文件）。
     */
    function HealthCard({ health, onChanged }) {
      const [open, setOpen] = React.useState(false)
      const [view, setView] = React.useState(null)
      const [viewError, setViewError] = React.useState('')
      const [loading, setLoading] = React.useState(false)
      const [organizing, setOrganizing] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [actionError, setActionError] = React.useState('')
      const [editing, setEditing] = React.useState('')
      const [draftPaths, setDraftPaths] = React.useState([])
      const [saving, setSaving] = React.useState(false)
      const [confirming, setConfirming] = React.useState('')
      const [indexOpen, setIndexOpen] = React.useState(true)

      const loadView = React.useCallback(async () => {
        setLoading(true)
        try {
          const response = await fetch(MEMORY_INDEX_API, { headers: { accept: 'application/json' } })
          const body = await response.json().catch(() => null)
          if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`)
          setView(body)
          setViewError('')
        } catch (err) {
          setViewError(String(err?.message ?? err))
        } finally {
          setLoading(false)
        }
      }, [])

      React.useEffect(() => {
        if (open) void loadView()
      }, [open, loadView])

      const postAction = async (payload) => {
        const response = await fetch(MEMORY_INDEX_API, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const body = await response.json().catch(() => null)
        if (body?.scopes) setView(body)
        if (!response.ok) throw new Error(body?.error ?? body?.message ?? `HTTP ${response.status}`)
        if (body?.message) setNotice(body.message)
        if (typeof onChanged === 'function') void onChanged()
      }

      const organize = async (item) => {
        if (organizing || saving) return
        setOrganizing(item.key)
        setNotice('')
        setActionError('')
        try {
          const payload = item.scope === 'global'
            ? { action: 'organize', scope: 'global' }
            : { action: 'organize', scope: 'workspace', workspace: item.workspace }
          await postAction(payload)
        } catch (err) {
          setActionError(String(err?.message ?? err))
        } finally {
          setOrganizing('')
        }
      }

      const saveIndex = async (item, paths, manual = true) => {
        if (organizing || saving) return
        setSaving(true)
        setNotice('')
        setActionError('')
        try {
          const payload = {
            action: 'set-index',
            scope: item.scope,
            ...(item.scope === 'workspace' ? { workspace: item.workspace } : null),
            paths,
            ...(manual ? { manual: true } : null),
          }
          await postAction(payload)
          setEditing('')
          setDraftPaths([])
          setConfirming('')
        } catch (err) {
          setActionError(String(err?.message ?? err))
        } finally {
          setSaving(false)
        }
      }

      const forgetScope = async (item) => {
        if (organizing || saving) return
        setSaving(true)
        setNotice('')
        setActionError('')
        try {
          await postAction({ action: 'forget-scope', scope: 'workspace', workspace: item.workspace })
          setConfirming('')
          setEditing('')
          setDraftPaths([])
        } catch (err) {
          setActionError(String(err?.message ?? err))
        } finally {
          setSaving(false)
        }
      }

      const startEdit = (item) => {
        setEditing(item.key)
        setConfirming('')
        setNotice('')
        setActionError('')
        setDraftPaths((item.pickedPaths ?? (item.entries ?? []).map((entry) => entry.path)).filter(Boolean))
      }

      const toggleDraft = (path) => {
        setDraftPaths((current) => (current.includes(path)
          ? current.filter((value) => value !== path)
          : [...current, path]))
      }

      if (!health) return null
      const score = health.score ?? 0
      const tone = score >= 85 ? SUCCESS : score >= 70 ? WARN : DANGER
      const toneText = `color-mix(in srgb, ${tone} 68%, ${INK})`
      const buckets = HEALTH_BUCKETS.filter(([key]) => (health.freshness?.[key] ?? 0) > 0)
      const bad = (health.checks ?? []).filter((check) => !check.ok).length
      const scopes = view?.scopes ?? []
      const total = view?.total ?? {}

      const scopeRow = (item) => {
        const entries = item.entries ?? []
        const budget = item.budget ?? {}
        const usedChars = item.usedChars ?? entries.reduce((sum, entry) => sum + String(entry.text ?? '').length, 0)
        const active = organizing === item.key
        const noPages = (item.pages ?? 0) === 0
        const busy = Boolean(organizing) || saving
        const editingThis = editing === item.key
        const confirmingThis = confirming === item.key
        const choices = item.choices ?? []
        return h(
          'div',
          {
            key: item.key,
            style: {
              display: 'flex', flexDirection: 'column', gap: 5, padding: '9px 11px',
              border: `1px solid ${HAIRLINE}`, borderRadius: 12, background: alpha(3),
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 12.5, fontWeight: 650, minWidth: 0, overflowWrap: 'anywhere' } }, item.label),
            h('span', { style: { ...S.rowHint, color: INK_3 } }, `${item.pages ?? 0} 页`),
            item.legacy
              ? h('span', {
                  title: '老记忆按目录名推断的工作区，新记忆按工作区 id 归属',
                  style: { ...S.chip, fontSize: 10, padding: '0 6px', color: INK_3, background: 'transparent' },
                }, '旧目录名')
              : null,
            item.manual
              ? h('span', {
                  title: '这个范围用的是你勾选的自选索引，不再自动挑',
                  style: { ...S.chip, fontSize: 10, padding: '0 6px', color: INK_2, background: 'transparent' },
                }, '自选')
              : null,
            h('span', { style: { flex: '1 1 auto' } }),
            h(
              'span',
              {
                style: {
                  fontSize: 11, color: (item.omitted ?? 0) > 0 ? WARN_TEXT : INK_3,
                  fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap',
                },
              },
              `${entries.length} 条 · ${usedChars}/${budget.chars ?? 0} 字${item.omitted ? ` · 排队 ${item.omitted}` : ''}`,
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => void organize(item),
                disabled: busy || noPages,
                style: { ...S.miniButton, ...(busy || noPages ? S.buttonDisabled : null) },
              },
              active ? '整理中…' : '整理',
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => (editingThis ? (setEditing(''), setDraftPaths([])) : startEdit(item)),
                disabled: busy || noPages,
                style: { ...S.miniButton, ...(busy || noPages ? S.buttonDisabled : null) },
              },
              editingThis ? '收起' : '自选',
            ),
            item.scope === 'workspace'
              ? h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => { setConfirming(item.key); setEditing(''); setNotice(''); setActionError('') },
                    disabled: busy || noPages,
                    style: { ...S.miniButton, color: DANGER_TEXT, ...(busy || noPages ? S.buttonDisabled : null) },
                  },
                  '删除',
                )
              : null,
          ),
          confirmingThis
            ? h(
                'div',
                {
                  style: {
                    display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '7px 9px',
                    border: `1px solid color-mix(in srgb, ${DANGER} 26%, transparent)`, borderRadius: 10,
                  },
                },
                h('span', { style: { ...S.rowHint, color: INK_2, flex: '1 1 200px' } },
                  `删除「${item.label}」的 ${item.pages ?? 0} 页记忆？之后这个工作区不再有这些记忆。`),
                h('button', {
                  type: 'button',
                  onClick: () => void forgetScope(item),
                  disabled: busy,
                  style: { ...S.miniButton, color: DANGER_TEXT, ...(busy ? S.buttonDisabled : null) },
                }, saving ? '删除中…' : '确认删除'),
                h('button', {
                  type: 'button',
                  onClick: () => setConfirming(''),
                  disabled: busy,
                  style: { ...S.miniButton, ...(busy ? S.buttonDisabled : null) },
                }, '取消'),
              )
            : null,
          editingThis
            ? h(
                'div',
                {
                  style: {
                    display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 9px',
                    border: `1px solid ${HAIRLINE}`, borderRadius: 10,
                  },
                },
                h('span', { style: S.rowHint },
                  item.manual
                    ? '正在编辑自选索引：取消勾选再保存，就把那条移出索引（不会删原记忆）；全不勾保存等于清空索引。'
                    : '已勾上当前索引里的页：取消勾选再保存，就把那条移出索引；全不勾保存等于清空索引（记忆还在），随时可恢复自动。'),
                choices.length
                  ? h(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', maxHeight: 280, overflowY: 'auto' } },
                      ...choices.map((choice) => h(
                        'label',
                        {
                          key: choice.path,
                          title: choice.path,
                          style: { display: 'flex', alignItems: 'flex-start', gap: 7, padding: '4px 0', cursor: 'pointer' },
                        },
                        h('input', {
                          type: 'checkbox',
                          checked: draftPaths.includes(choice.path),
                          onChange: () => toggleDraft(choice.path),
                          style: { margin: '3px 0 0', flex: '0 0 auto' },
                        }),
                        h(
                          'span',
                          { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
                          h('span', { style: { fontSize: 11.5, lineHeight: 1.5, color: INK } }, choice.title || choice.path),
                          choice.gist
                            ? h('span', { style: { fontSize: 10.5, lineHeight: 1.5, color: INK_3, overflowWrap: 'anywhere' } }, choice.gist)
                            : null,
                        ),
                      )),
                    )
                  : h('span', { style: { ...S.rowHint, color: INK_3 } }, '这个范围没有可选的页。'),
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' } },
                  h('button', {
                    type: 'button',
                    onClick: () => void saveIndex(item, draftPaths),
                    disabled: busy,
                    style: { ...S.miniButton, ...(busy ? S.buttonDisabled : null) },
                  }, saving ? '保存中…' : draftPaths.length ? '保存自选' : '清空索引'),
                  item.manual
                    ? h('button', {
                        type: 'button',
                        onClick: () => void saveIndex(item, [], false),
                        disabled: busy,
                        style: { ...S.miniButton, ...(busy ? S.buttonDisabled : null) },
                      }, '恢复自动')
                    : null,
                  h('span', { style: { ...S.rowHint, color: INK_3 } }, `已选 ${draftPaths.length} / ${choices.length} 页`),
                ),
              )
            : null,
          entries.length
            ? h(
                'div',
                { style: { display: 'flex', flexDirection: 'column' } },
                ...entries.map((entry, index) => h(
                  'div',
                  {
                    key: entry.path ?? index,
                    title: entry.path ?? '',
                    style: {
                      display: 'flex', alignItems: 'baseline', gap: 7, padding: '3px 0',
                      borderTop: index === 0 ? 'none' : `1px solid ${HAIRLINE}`,
                    },
                  },
                  h('span', { style: { flex: '0 0 auto', minWidth: 24, fontSize: 10, color: INK_3 } }, INDEX_VIA_LABEL[entry.via] ?? ''),
                  h('span', { style: { minWidth: 0, fontSize: 11.5, lineHeight: 1.55, color: INK_2, wordBreak: 'break-word' } }, entry.text),
                )),
              )
            : h('span', { style: { ...S.rowHint, color: INK_3 } },
                item.manual && (item.pickedPaths ?? []).length === 0
                  ? '索引已清空，记忆页还在。点「自选」重新勾选，或「恢复自动」。'
                  : (item.candidates ?? 0) > 0
                  ? `有 ${item.candidates} 条够格，但预算连一条都放不下。`
                  : '这个范围还没有够格的页进索引：太弱或被折叠的页不占位。'),
        )
      }

      return h(
        'div',
        { style: S.card },
        h(
          'button',
          { type: 'button', style: S.cardHeader, onClick: () => setOpen((value) => !value), 'aria-expanded': open },
          h('span', { style: { ...S.caret, ...(open ? S.caretOpen : null) } }, '▶'),
          h(
            'span',
            { style: S.cardText },
            h('span', { style: S.cardTitle }, '记忆健康'),
            h('span', { style: S.cardHint }, bad ? `${bad} 项可以修` : '索引、关系、新鲜度都还行。'),
          ),
          h('span', { style: { ...S.cardCount, color: toneText } }, `${score} 分 · ${health.grade ?? ''}`),
        ),
        open
          ? h(
              'div',
              { style: S.body },
              h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 14px' } },
                h(
                  'div',
                  { style: { height: 6, borderRadius: 999, background: alpha(14), overflow: 'hidden' } },
                  h('div', { style: { width: `${score}%`, height: '100%', background: tone, borderRadius: 999 } }),
                ),
                h(
                  'div',
                  { style: S.chips },
                  ...buckets.map(([key, label]) => h('span', { key, style: S.chip }, `${label} ${health.freshness[key]}`)),
                  h(
                    'span',
                    { style: S.chip },
                    `${health.size?.pages ?? 0} 页 · ${health.size?.observations ?? 0} 条观察 · ${health.size?.chars ?? 0} 字`,
                  ),
                ),

                h(
                  'div',
                  {
                    style: {
                      display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4, paddingTop: 12,
                      borderTop: `1px solid ${HAIRLINE}`,
                    },
                  },
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                    h(
                      'button',
                      {
                        type: 'button',
                        onClick: () => setIndexOpen((value) => !value),
                        'aria-expanded': indexOpen,
                        'aria-controls': 'dsh-gezhi-memory-index',
                        title: indexOpen ? '收起记忆索引' : '展开记忆索引',
                        style: { ...S.cardHeader, padding: 0, width: 'auto', flex: '1 1 240px', gap: 8 },
                      },
                      h('span', { style: { ...S.caret, ...(indexOpen ? S.caretOpen : null) }, 'aria-hidden': 'true' }, '▶'),
                      h(
                        'span',
                        { style: S.cardText },
                        h('span', { style: { fontSize: 12.5, fontWeight: 600 } }, '记忆索引'),
                        h('span', { style: S.rowHint }, '每轮只注入「全局 + 当前工作区」，各自一份字数预算；可「自选」替换自动索引，也可只「整理」一个范围。'),
                      ),
                    ),
                    h('span', { style: { flex: '1 1 auto' } }),
                    h(
                      'button',
                      {
                        type: 'button',
                        onClick: () => void loadView(),
                        disabled: loading || Boolean(organizing) || saving,
                        style: { ...S.miniButton, ...(loading || organizing || saving ? S.buttonDisabled : null) },
                      },
                      loading ? '读取中…' : '刷新索引',
                    ),
                  ),
                  indexOpen
                    ? h(
                        'div',
                        {
                          id: 'dsh-gezhi-memory-index',
                          style: { display: 'flex', flexDirection: 'column', gap: 8 },
                        },
                        viewError ? h('p', { style: S.error }, `读不到记忆索引：${viewError}`) : null,
                        view
                          ? h(
                              'span',
                              { style: { ...S.rowHint, color: INK_3 } },
                              `共 ${total.scopes ?? scopes.length} 个范围 · ${total.pages ?? 0} 页 · 已进索引 ${total.lines ?? 0} 行 · ${total.candidates ?? 0} 条够格${total.omitted ? ` · ${total.omitted} 条排队` : ''}`,
                            )
                          : null,
                        notice ? h('p', { style: S.notice, role: 'status' }, notice) : null,
                        actionError ? h('p', { style: S.error }, `操作失败：${actionError}`) : null,
                        ...scopes.map(scopeRow),
                      )
                    : null,
                ),

                ...(health.checks ?? []).map((check) => h(
                  'div',
                  { key: check.id, style: { display: 'flex', gap: 8, alignItems: 'baseline' } },
                  h('span', { style: { fontSize: 11, width: 12, color: check.ok ? SUCCESS_TEXT : DANGER } }, check.ok ? '✓' : '!'),
                  h('span', { style: S.rowHint }, `${check.label}：${check.detail}`),
                )),
                health.stale?.length
                  ? h('span', { style: S.rowHint }, `可以重读或整理：${health.stale.map((item) => item.title).join('、')}`)
                  : null,
              ),
            )
          : null,
      )
    }

    /**
     * 只读提示词预览：后端按当前已保存的配置和状态拼一份同样的块，
     * 方便用户改完提示词直接看效果（不含每轮按会话动态召回的内容）。
     */
    function PromptPreviewCard({ preview, defaultOpen = false }) {
      const [open, setOpen] = React.useState(Boolean(defaultOpen))
      const persona = String(preview?.persona ?? '')
      const user = String(preview?.user ?? '')
      const budget = preview?.budget
      const personaBudget = budget?.persona
      const userBudget = budget?.user
      const parts = Array.isArray(personaBudget?.parts) ? personaBudget.parts : []
      const dropped = parts.filter((part) => !part.kept)
      const custom = personaBudget?.custom
      const hasPartText = parts.some((part) => typeof part.text === 'string')
      const block = (label, text, note, dim = false) => h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: S.label }, label),
          note ? h('span', { style: S.rowHint }, note) : null,
        ),
        h('pre', { style: dim ? { ...S.preview, opacity: 0.55 } : S.preview }, text || '（当前不会注入）'),
      )
      const partBlock = (part) => {
        const kept = part.kept !== false
        const shown = kept ? (part.keptText ?? part.text ?? '') : (part.text ?? '')
        const stat = !kept
          ? `${part.chars} 字 · 已裁`
          : personaBudget.hardTruncated && part.key === 'core'
            ? `保留 ${part.keptChars ?? shown.length} / ${part.chars} 字 · 已硬截`
            : `${part.chars} 字`
        return block(part.label, shown, stat, !kept)
      }
      const budgetPanel = personaBudget && userBudget ? h(
        'div',
        {
          style: {
            display: 'flex', flexDirection: 'column', gap: 7, padding: '10px 14px',
            borderBottom: `1px solid ${HAIRLINE}`,
          },
        },
        h(
          'span',
          { style: { fontSize: 12.5, fontWeight: 600 } },
          '注入预算',
        ),
        h(
          'div',
          { style: S.chips },
          h('span', { style: S.chip }, `格·记忆块 ${personaBudget.used} / ${personaBudget.maxChars > 0 ? personaBudget.maxChars : '不设上限'} 字`),
          h('span', { style: S.chip }, userBudget.maxChars > 0
            ? `用户模型 ${userBudget.used} / ${userBudget.maxChars} 字${userBudget.truncated ? ' · 已截断' : ''}`
            : '用户模型 已关'),
          h('span', { style: S.chip }, `用户补充 ${custom?.used ?? 0} / ${custom?.maxChars ?? 500} 字${custom?.truncated ? ' · 已截断' : ''}`),
        ),
        personaBudget.hardTruncated
          ? h('span', { style: { ...S.rowHint, color: DANGER_TEXT } },
              `超过上限：已把「底线与格」硬截到 ${personaBudget.used} 字（末尾加「…」）。`)
          : dropped.length
            ? h('span', { style: { ...S.rowHint, color: WARN_TEXT } },
                `超过上限：这份预览会整块裁掉 ${dropped.map((part) => `${part.label} ${part.chars} 字`).join('、')}。`)
            : h('span', { style: S.rowHint }, personaBudget.maxChars > 0
                ? `未触发裁剪，余量 ${Math.max(0, personaBudget.maxChars - personaBudget.used)} 字。`
                : '没有设置上限，不会裁剪。'),
        h('span', { style: S.rowHint },
          '超限时先整块丢：提醒 → 旧情节 → 记忆索引 / 历史召回 / 写记忆准则 → 说话方式；还不够时，才把「底线与格」硬截到上限以内并在末尾加「…」。'),
        h('span', { style: S.rowHint },
          '预览拼的是「全局 + 全部工作区」的索引，不含每轮动态加入的历史召回、旧情节和提醒；这些也会和格·记忆块抢同一份上限，所以这里的字数不等于本轮实际用量。'),
      ) : null
      const content = []
      if (budgetPanel) content.push(budgetPanel)
      const blocks = []
      if (hasPartText) {
        for (const part of parts) blocks.push(partBlock(part))
        if (custom) blocks.push(block('用户补充', custom.text ?? '', `${custom.used} / ${custom.maxChars} 字${custom.truncated ? ' · 已截断' : ''}`))
      } else {
        blocks.push(block('格·记忆块（每轮注入）', persona))
      }
      blocks.push(block(
        '用户模型块（关于用户）',
        user,
        userBudget && (userBudget.maxChars > 0
          ? `${userBudget.used} / ${userBudget.maxChars} 字${userBudget.truncated ? ' · 已截断' : ''}`
          : '已关'),
      ))
      content.push(h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 10, padding: '10px 14px' } },
        ...blocks,
      ))
      return h(
        'section',
        { style: S.card },
        h(
          'button',
          { type: 'button', style: S.cardHeader, 'aria-expanded': open, onClick: () => setOpen((value) => !value) },
          h('span', { style: { ...S.caret, ...(open ? S.caretOpen : null) } }, '▶'),
          h(
            'span',
            { style: S.cardText },
            h('span', { style: S.cardTitle }, '当前提示词预览'),
            h('span', { style: S.cardHint }, '保存后刷新：格·记忆块与用户模型块实际拼出来的文本、各自预算与裁剪明细；不含每轮按会话动态加入的回忆、情节和提醒。'),
          ),
        ),
        open ? h(
          'div',
          { style: S.body },
          ...content,
        ) : null,
      )
    }

    /**
     * 后台整理用的模型：读写的还是 DSH 的 auxiliary-model-gezhi-background 偏好行，
     * 只是把入口放到「格·记忆」页自己的概览里，别让用户跑去 DSH 的插件页改。
     */
    const BACKGROUND_MODEL_API = '/dsh-personality/background-model'

    function modelChoiceKey(current, routeOptions) {
      if (current === 'auxiliary') return 'auxiliary'
      if (!current || current === 'primary') return 'primary'
      if (typeof current === 'object') {
        const index = routeOptions.findIndex((item) => item.provider === current.provider && item.model === current.model)
        if (index >= 0) return `route:${index}`
      }
      return 'primary'
    }

    /**
     * 主题化下拉菜单：原生 <select> 的弹层由系统画，深色主题下会变成白底蓝条，也和页面圆角不搭；
     * 这里用页面自己的卡片样式画列表（分组、可搜索、可滚动、点外面或 Esc 关闭）。
     */
    function InlineMenu({ value, label, options, onChange, searchable = false, ariaLabel }) {
      const [open, setOpen] = React.useState(false)
      const [needle, setNeedle] = React.useState('')
      const [hover, setHover] = React.useState('')
      React.useEffect(() => {
        if (!open || typeof document === 'undefined') return undefined
        const close = () => setOpen(false)
        const onKeyDown = (event) => { if (event.key === 'Escape') setOpen(false) }
        document.addEventListener('mousedown', close)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('mousedown', close)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])
      const query = needle.trim().toLowerCase()
      const shown = query
        ? options.filter((item) => `${item.label} ${item.group ?? ''}`.toLowerCase().includes(query))
        : options
      const groups = []
      for (const item of shown) {
        const key = item.group ?? ''
        let group = groups[groups.length - 1]
        if (!group || group.key !== key) {
          group = { key, label: key, items: [] }
          groups.push(group)
        }
        group.items.push(item)
      }
      const current = options.find((item) => item.value === value)
      const close = () => { setOpen(false); setNeedle(''); setHover('') }
      return h('div', { style: { position: 'relative', width: '100%', minWidth: 0 }, onMouseDown: (event) => event.stopPropagation() },
        h('button', {
          type: 'button',
          'aria-haspopup': 'listbox', 'aria-expanded': open, 'aria-label': ariaLabel,
          onClick: () => (open ? close() : setOpen(true)),
          style: {
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
            width: '100%', boxSizing: 'border-box', padding: '6px 8px', borderRadius: 8,
            border: `1px solid ${open ? `color-mix(in srgb, ${ACCENT} 45%, transparent)` : BORDER}`,
            background: GLASS, color: 'inherit', font: 'inherit', fontSize: 12.5,
            lineHeight: 1.5, textAlign: 'left', cursor: 'pointer', minWidth: 0,
          },
        },
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 } }, label ?? current?.label ?? value),
          h('span', { 'aria-hidden': 'true', style: { flex: '0 0 auto', fontSize: 10, color: INK_3 } }, '▾'),
        ),
        open ? h('div', {
          role: 'listbox', 'aria-label': ariaLabel,
          style: {
            position: 'absolute', top: 'calc(100% + 6px)', left: 0, right: 0, zIndex: 60,
            minWidth: 240, maxWidth: 'min(420px, 86vw)', boxSizing: 'border-box',
            display: 'flex', flexDirection: 'column', gap: 4, padding: 6, borderRadius: 12,
            border: `1px solid ${BORDER}`, background: 'var(--dsw-alias-bg-layer-2, #fff)',
            boxShadow: '0 10px 28px rgba(0,0,0,.22)', color: 'var(--dsw-alias-label-primary, inherit)',
          },
        },
          searchable ? h('input', {
            type: 'search', value: needle, placeholder: '搜模型或提供方…',
            'aria-label': '筛选模型', autoFocus: true,
            onChange: (event) => setNeedle(event.target.value),
            style: { width: '100%', boxSizing: 'border-box', padding: '5px 8px', borderRadius: 8, border: `1px solid ${BORDER}`, background: GLASS, color: 'inherit', font: 'inherit', fontSize: 12, textAlign: 'left' },
          }) : null,
          h('div', { style: { maxHeight: 280, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1, paddingRight: 2 } },
            shown.length === 0
              ? h('div', { style: { padding: '8px', fontSize: 11.5, color: INK_3 } }, '没有匹配的模型')
              : null,
            ...groups.flatMap((group) => [
              group.label ? h('div', { key: `h:${group.key}`, style: { padding: '6px 8px 2px', fontSize: 10.5, fontWeight: 600, letterSpacing: '.04em', color: INK_3 } }, group.label) : null,
              ...group.items.map((item) => {
                const active = item.value === value
                return h('button', {
                  key: item.value,
                  type: 'button', role: 'option', 'aria-selected': active,
                  onMouseEnter: () => setHover(item.value),
                  onMouseLeave: () => setHover(''),
                  onClick: () => { onChange(item.value); close() },
                  style: {
                    display: 'flex', alignItems: 'center', gap: 6, width: '100%', padding: '5px 8px',
                    borderRadius: 7, border: 'none', textAlign: 'left', font: 'inherit', fontSize: 12,
                    lineHeight: 1.5, cursor: 'pointer', color: 'inherit',
                    background: active
                      ? `color-mix(in srgb, ${ACCENT} 16%, transparent)`
                      : (hover === item.value ? alpha(10) : 'transparent'),
                    fontWeight: active ? 600 : 400,
                  },
                },
                  h('span', { 'aria-hidden': 'true', style: { width: 12, flex: '0 0 auto', color: ACCENT } }, active ? '✓' : ''),
                  h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.label),
                )
              }),
            ]),
          ),
        ) : null,
      )
    }

    function BackgroundModelCard({ defaultOpen = false }) {
      const [open, setOpen] = React.useState(defaultOpen)
      const [data, setData] = React.useState(null)
      const [choice, setChoice] = React.useState('primary')
      const [effort, setEffort] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const [notice, setNotice] = React.useState('')

      const routeOptions = []
      for (const provider of data?.providers ?? []) {
        for (const model of provider.models ?? []) {
          routeOptions.push({
            provider: provider.id,
            model: model.id,
            efforts: model.efforts ?? [],
            group: provider.name || provider.id,
            label: model.name && model.name !== model.id ? `${model.name} · ${model.id}` : model.id,
          })
        }
      }
      const modelOptions = [
        { value: 'primary', label: '跟随会话模型（默认）' },
        { value: 'auxiliary', label: '跟随共用辅助模型' },
        ...routeOptions.map((item, index) => ({ value: `route:${index}`, label: item.label, group: item.group })),
      ]

      const apply = React.useCallback((payload) => {
        setData(payload)
        const routes = []
        for (const provider of payload?.providers ?? []) {
          for (const model of provider.models ?? []) routes.push({ provider: provider.id, model: model.id })
        }
        setChoice(modelChoiceKey(payload?.current?.model, routes))
        setEffort(payload?.current?.reasoningEffort ?? '')
      }, [])

      const load = React.useCallback(() => {
        fetch(BACKGROUND_MODEL_API, { headers: { accept: 'application/json' } })
          .then(async (response) => {
            const body = await response.json().catch(() => null)
            if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`)
            apply(body)
            setError('')
          })
          .catch((err) => setError(String(err?.message ?? err)))
      }, [apply])

      React.useEffect(() => { load() }, [load])

      const picked = choice.startsWith('route:') ? routeOptions[Number(choice.slice(6))] : null
      const savedChoice = modelChoiceKey(data?.current?.model, routeOptions)
      const efforts = choice === 'primary' || choice === 'auxiliary'
        ? (data?.effortByChoice?.[choice] ?? (choice === savedChoice ? data?.efforts ?? [] : []))
        : (picked?.efforts ?? [])
      const effectiveEffort = efforts.some((item) => item.id === effort) ? effort : ''
      const dirty = Boolean(data) && (choice !== savedChoice || effectiveEffort !== (data?.current?.reasoningEffort ?? ''))
      const selectedModelLabel = modelOptions.find((item) => item.value === choice)?.label
      const effortOptions = [
        { value: '', label: efforts.length ? `默认（最低：${efforts[0]?.name ?? efforts[0]?.id}）` : '默认（不设）' },
        ...efforts.map((item) => ({ value: item.id, label: item.name })),
      ]

      const save = async () => {
        if (busy || !data?.editable || !dirty) return
        setBusy(true)
        setError('')
        setNotice('')
        try {
          const model = choice === 'primary' || choice === 'auxiliary'
            ? choice
            : (picked ? { provider: picked.provider, model: picked.model } : 'primary')
          const response = await fetch(BACKGROUND_MODEL_API, {
            method: 'POST',
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: JSON.stringify({ model, ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {}) }),
          })
          const body = await response.json().catch(() => null)
          if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`)
          apply(body)
          setNotice('已保存，下一次后台调用生效。')
        } catch (err) {
          setError(String(err?.message ?? err))
        } finally {
          setBusy(false)
        }
      }

      const summary = data?.current
        ? (data.current.model === 'primary' ? '跟随会话模型' : data.current.model === 'auxiliary' ? '跟随辅助模型' : `${data.current.model.provider}/${data.current.model.model}`)
        : ''

      return h('div', { style: { ...S.card, overflow: 'visible' } },
        h('button', {
          type: 'button', style: S.cardHeader, onClick: () => setOpen((value) => !value), 'aria-expanded': open,
        },
          h('span', { style: S.cardText },
            h('span', { style: S.cardTitle }, '后台模型'),
            h('span', { style: S.cardHint }, '用户模型整理、性格成长整理、自动巩固、依据核对共用；默认跟随会话模型，推理强度取最低。'),
          ),
          summary ? h('span', { style: S.cardCount }, summary) : null,
          h('span', { style: { ...S.caret, ...(open ? S.caretOpen : null) } }, '▶'),
        ),
        open ? h('div', { style: { ...S.body, padding: '10px 14px 14px', gap: 10 } },
          !data && !error ? h('p', { style: S.notice }, '正在读取当前模型与可用列表…') : null,
          data && !data.editable ? h('p', { style: S.notice }, data.reason || '当前 DSH 不支持单独选择后台模型，后台整理跟随会话模型。') : null,
          data && data.editable ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' } },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: INK_2, flex: '1 1 220px', minWidth: 0 } },
              '模型',
              h(InlineMenu, {
                value: choice, label: selectedModelLabel, options: modelOptions, searchable: true, ariaLabel: '后台模型',
                onChange: (next) => {
                  if (next !== choice) setEffort(next === savedChoice ? data.current?.reasoningEffort ?? '' : '')
                  setChoice(next)
                  setNotice('')
                },
              }),
            ),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: INK_2, flex: '0 1 180px', minWidth: 140 } },
              '推理强度',
              h(InlineMenu, {
                value: effectiveEffort, options: effortOptions, ariaLabel: '后台模型推理强度',
                onChange: (next) => { setEffort(next); setNotice('') },
              }),
            ),
            h('button', {
              type: 'button', disabled: busy || !dirty, onClick: () => void save(),
              style: { ...S.button, ...(!dirty || busy ? S.buttonDisabled : null) },
            }, busy ? '保存中…' : '保存模型'),
          ) : null,
          choice === 'primary' && data?.primary ? h('p', { style: S.notice }, `「跟随会话模型」实际用当前会话选中的模型；预览的推理等级按默认主模型 ${data.primary.provider}/${data.primary.model} 列出。`) : null,
          error ? h('p', { style: S.error, role: 'alert' }, error) : null,
          notice ? h('p', { style: S.notice, role: 'status' }, notice) : null,
        ) : null,
      )
    }

    function usageTokens(item, key) {
      if (!item.auto && !item.manual) return '—'
      const missing = key === 'input' ? item.missingInput : item.missingOutput
      if (missing && missing >= item.auto + item.manual) return '未知'
      const known = item[key].toLocaleString('zh-CN')
      return missing ? `${known}（另 ${missing} 次未知）` : known
    }

    function usageTime(value) {
      const at = value ? new Date(value) : null
      return at && Number.isFinite(at.getTime())
        ? at.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '—'
    }

    function usageStatus(status, lastEffectiveAt) {
      if (!status) return null
      return h('div', { style: { ...S.rowHint, overflowWrap: 'anywhere' } },
        h('div', { style: { color: INK, fontWeight: 500 } }, status.reason || '状态未知'),
        `待处理 ${Number.isSafeInteger(status.pending) ? status.pending : '—'} 条 · 上次整理 ${usageTime(status.lastAt)}`,
        status.pending && status.oldestAt ? h('div', null, `最早待处理 ${usageTime(status.oldestAt)}`) : null,
        h('div', null, `上次有效整理 ${usageTime(lastEffectiveAt)}`))
    }

    function usageTrend(trend, meteredSince) {
      if (!Array.isArray(trend) || !trend.length) return null
      const days = trend.slice(-7).filter(day => typeof day?.date === 'string' &&
        ['auto', 'manual', 'failed', 'input', 'output', 'missingInput', 'missingOutput'].every(k => Number.isSafeInteger(day[k]) && day[k] >= 0))
      if (!days.length) return null
      const peak = Math.max(1, ...days.map(d => d.auto + d.manual))
      const tracked = days.reduce((sum, d) => sum + (d.tracked ?? 0), 0)
      const effective = days.reduce((sum, d) => sum + (d.effective ?? 0), 0)
      const unmetered = d => meteredSince === null || d.date < meteredSince
      return h('div', { style: { ...S.body, padding: '12px 14px', gap: 10, fontVariantNumeric: 'tabular-nums' } },
        h('div', { style: S.cardTitle }, '近七日趋势 · 请求次数'),
        h('div', { style: S.rowHint }, meteredSince ? `首次计量 ${meteredSince} · 此前未计量` : '暂无计量起始记录'),
        h('div', { style: S.cardTitle }, `近七日有效整理率：${tracked ? `${(100 * effective / tracked).toFixed(1)}%（${effective}/${tracked}）` : '暂无样本'}`),
        h('div', { style: S.rowHint }, '有效写入或有效复核的请求数 / 已跟踪结果的请求数，含手动和失败，不含旧版未跟踪记录。'),
        h('div', { style: { display: 'grid', gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))`, gap: 3 } },
          ...days.map(d => {
            const count = d.auto + d.manual
            return h('div', { key: d.date, title: unmetered(d) ? `${d.date} · 未计量` : `${d.date} · 自动 ${d.auto} · 手动 ${d.manual} · 失败 ${d.failed}`,
              style: { ...S.rowHint, textAlign: 'center', fontSize: 11 } },
              h('strong', { style: { color: INK } }, unmetered(d) ? '—' : count),
              h('div', { style: { height: 40, display: 'flex', alignItems: 'end', justifyContent: 'center', margin: '3px 0', borderBottom: `1px solid ${HAIRLINE}` } },
                h('div', { style: { background: CTA_GRADIENT, width: '55%', maxWidth: 32, height: `${100 * count / peak}%`, minHeight: count ? 2 : 0, borderRadius: '4px 4px 0 0' } })),
              d.date.slice(5).replace('-', '/'))
          })),
        h('details', null,
          h('summary', { style: { ...S.rowHint, cursor: 'pointer', color: INK, padding: '4px 0' } }, '分日明细 · 请求与 Token'),
          ...days.slice().reverse().map(d => unmetered(d) ? h('div', { key: d.date, style: S.rowHint }, `${d.date} · 未计量`) : h('div', { key: d.date, style: { ...S.row, ...S.rowHint, justifyContent: 'space-between', padding: '8px 0', gap: 5 } },
            h('div', null, h('strong', { style: { color: INK } }, d.date), ` · 自动 ${d.auto} · 手动 ${d.manual} · 失败 ${d.failed}`),
            h('div', { style: { overflowWrap: 'anywhere' } }, `输入 ${usageTokens(d, 'input')} · 输出 ${usageTokens(d, 'output')}`)))))
    }

    function UsageCard({ usage, compact = false, onChanged }) {
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(false)
      const refresh = async () => {
        setBusy(true)
        try { setError(await onChanged() === false) } catch { setError(true) } finally { setBusy(false) }
      }
      const header = h('div', { style: { ...S.cardHeader, width: 'auto', boxSizing: 'border-box', cursor: 'default' } },
        h('div', { style: { flex: '1 1 0', minWidth: 0, display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '2px 10px' } },
          h('span', { style: S.cardTitle }, '今日后台用量'),
          h('span', { style: { ...S.cardHint, whiteSpace: 'nowrap' } }, usage?.date),
          error ? h('span', { role: 'alert', style: { ...S.cardHint, color: WARN_TEXT } }, '刷新失败') : null),
        onChanged ? h('button', { type: 'button', 'aria-label': '刷新今日后台用量', style: { ...S.miniButton, flex: '0 0 auto' }, onClick: refresh, disabled: busy }, busy ? '刷新中…' : '刷新') : null)
      const rows = usageTasks.map(({ key, label }) => {
        const id = key.split('.')[0]
        return { id, label, item: usage?.tasks?.[id] }
      })
      const total = { auto: 0, manual: 0, failed: 0, input: 0, output: 0, missingInput: 0, missingOutput: 0 }
      for (const { item } of rows) {
        for (const key of Object.keys(total)) {
          if (!Number.isSafeInteger(item?.[key])) return h('section', { style: S.card }, header,
            h('div', { style: { ...S.row, ...S.cardHint } }, '暂时无法读取本机用量。'))
          total[key] += item[key]
        }
      }
      const state = !usage.enabled || !usage.limit ? '自动调用已关闭' : total.auto >= usage.limit ? '自动额度已用完' : ''
      const metrics = [
        ['后台请求', `${total.auto + total.manual} 次`], ['自动 / 上限', `${total.auto} / ${usage.limit}`],
        ['输入 Token', usageTokens(total, 'input')], ['输出 Token', usageTokens(total, 'output')],
      ]
      return h('section', { style: S.card }, header,
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 128px), 1fr))', gap: 8, padding: '0 14px 10px' } },
          ...metrics.map(([label, value]) => h('div', { key: label, style: { background: alpha(4), borderRadius: 10, padding: '7px 10px' } },
            h('div', { style: S.cardHint }, label),
            h('strong', { style: { fontSize: 15, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' } }, value)))),
        h('div', { style: { ...S.chips, ...S.rowHint, padding: '0 14px 10px' } },
          `手动 ${total.manual} 次 · 失败 ${total.failed} 次`,
          state ? h('span', { style: { ...S.chip, color: WARN_TEXT } }, state) : usage.reserved
            ? h('span', { style: S.chip }, '最后 1 次自动额度预留给巩固或依据复核') : null,
          compact ? h('span', null, '明细见「模型与用量」') : null),
        !total.auto && !total.manual ? h('div', { style: { ...S.rowHint, padding: '0 14px 12px' } },
          '今天尚未记录到后台请求。只统计启用计量后的后台整理，不含普通对话，也不补算之前的用量。') : null,
        !compact && usage.status && h('div', { style: { ...S.cardTitle, padding: '5px 14px 8px' } }, '整理状态'),
        !compact && rows.map(({ id, label, item }) => h('div', { key: id, style: { ...S.row, gap: 6 } },
          h('div', { style: S.rowMain },
            h('strong', { style: { fontSize: 13 } }, label),
            usageStatus(usage.status?.[id], usage.lastEffectiveAt?.[id]),
            h('span', { style: S.rowHint }, `自动 ${item.auto} / ${item.limit} · 手动 ${item.manual} · 失败 ${item.failed}`),
            item.cooldownUntil > Date.now() ? h('span', { style: { ...S.rowHint, color: WARN_TEXT } },
              `自动调用暂停至 ${new Date(item.cooldownUntil).toLocaleTimeString('zh-CN')}`) : null),
          h('div', { style: { ...S.rowHint, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' } },
            h('div', null, `输入 Token：${usageTokens(item, 'input')}`),
            h('div', null, `输出 Token：${usageTokens(item, 'output')}`)))),
        !compact && usageTrend(usage.trend, usage.meteredSince),
        !compact && h('div', { style: { ...S.row, ...S.rowHint } },
          '按本机自然日统计，限额以已保存设置为准。不含主会话、主动开口和向量检索。输入含缓存，输出不重复计入推理；模型未回报的部分标为未知。'))
    }

    function GroupCards({ groupId, snapshot, onChanged, wide = false, search }) {
      if (groupId === 'overview') {
        return h(React.Fragment, null,
          h(UsageCard, { usage: snapshot?.usage, compact: true, onChanged }),
          h(PromptPreviewCard, { preview: snapshot?.preview, defaultOpen: wide }),
          h(GraphCard))
      }
      if (groupId === 'models') return h(React.Fragment, null,
        (!search || search.showModelCard) && h(BackgroundModelCard, { defaultOpen: true }),
        (!search || search.showUsage) && h(UsageCard, { usage: snapshot?.usage, onChanged }))
      if (groupId === 'basic') return h(TraitsCard, { status: snapshot?.status, wide, onChanged })
      if (groupId === 'userModel') return h(UserModelCard, { onChanged })
      if (groupId === 'memory') {
        return h(HealthCard, { health: snapshot?.status?.health, onChanged })
      }
      return null
    }

    /**
     * 性格卡：和心情一样用整行进度条展示六轴，放在「关于格」页签的设置上方。
     * 宽屏默认展开，窄屏默认折叠，别挡住下面的设置项。
     * 每轴右侧一个「固定 / 解固」按钮，走 /dsh-personality/traits，落 pin 事件。
     */
    const TRAITS_API = '/dsh-personality/traits'

    /** 锁图标：未固定是开锁，固定后是闭锁；用 SVG 跟界面主题走，不依赖 emoji 字体。 */
    function lockGlyph(locked) {
      return h('svg', {
        width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false', style: { display: 'block', flex: '0 0 auto' },
      },
        h('rect', { x: 4, y: 11, width: 16, height: 10, rx: 2 }),
        h('path', { d: locked ? 'M8 11V7a4 4 0 0 1 8 0v4' : 'M8 11V7a4 4 0 0 1 7.5-1.9' }))
    }

    function TraitsCard({ status, wide = true, defaultOpen, onChanged }) {
      const [open, setOpen] = React.useState(defaultOpen ?? wide)
      const [busy, setBusy] = React.useState('')
      const [error, setError] = React.useState('')
      if (!status || status.phase !== 'active' || !status.traits) return null
      const traits = status.traits
      const growthCount = TRAIT_AXES.reduce((sum, [axis]) => sum + (Number(traits[axis]?.n) || 0), 0)
      const lockedCount = TRAIT_AXES.filter(([axis]) => traits[axis]?.pinned).length
      const headerCount = `${growthCount ? `已成长 ${growthCount} 次` : '尚未成长'}${lockedCount ? ` · 已锁 ${lockedCount} 根` : ''}`
      const togglePin = async (axis, pinned) => {
        if (busy) return
        setBusy(axis)
        setError('')
        try {
          const response = await fetch(TRAITS_API, {
            method: 'POST',
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'pin', axis, pinned }),
          })
          const body = await response.json().catch(() => null)
          if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`)
          if (typeof onChanged === 'function') await onChanged()
        } catch (err) {
          setError(String(err?.message ?? err))
        } finally {
          setBusy('')
        }
      }
      return h(
        'div',
        { style: S.card },
        h(
          'button',
          { type: 'button', style: S.cardHeader, onClick: () => setOpen((value) => !value), 'aria-expanded': open },
          h(
            'span',
            { style: S.cardText },
            h('span', { style: S.cardTitle }, '性格'),
            h('span', { style: S.cardHint }, '六轴慢变量：有原话证据才小步变；点右侧锁图标固定一根轴，锁住后不再成长或突变。'),
          ),
          h('span', { style: S.cardCount }, headerCount),
          h('span', { style: { ...S.caret, ...(open ? S.caretOpen : null) } }, '▶'),
        ),
        open ? h(
          'div',
          { style: { ...S.body, padding: '10px 14px 14px' } },
          h('div', { style: { display: 'grid', gap: 7 } },
            ...TRAIT_AXES.map(([axis, label]) => {
              const slot = traits[axis] ?? {}
              const locked = Boolean(slot.pinned)
              const pct = moodPercent(slot.v)
              const note = locked
                ? `${label}：已固定（不再成长或突变）`
                : `${label}：观察 ${Number(slot.n) || 0} 次`
              return h('div', {
                key: axis,
                title: note,
                'data-locked': locked ? 'true' : 'false',
                style: {
                  display: 'grid', gridTemplateColumns: '3em minmax(0, 1fr) 4ch 92px', alignItems: 'center', gap: 12, fontSize: 12,
                  padding: '5px 8px 5px 7px', borderRadius: 8,
                  borderLeft: `2px solid ${locked ? ACCENT : 'transparent'}`,
                  background: locked ? `color-mix(in srgb, ${ACCENT} 11%, transparent)` : 'transparent',
                  transition: 'background .2s ease',
                },
              },
                h('span', { style: { fontWeight: locked ? 600 : 400 } }, label),
                h('div', { 'aria-hidden': true, style: { height: 6, borderRadius: 6, background: alpha(14), opacity: locked ? 0.55 : 1, transition: 'opacity .2s ease' } },
                  h('div', { style: { height: '100%', borderRadius: 6, background: TRAIT_COLORS[axis], width: `${pct ?? 0}%`, transition: 'width .25s ease' } })),
                h('span', { style: { textAlign: 'right', color: INK_2, opacity: locked ? 0.55 : 1, fontVariantNumeric: 'tabular-nums' } }, pct === null ? '—' : `${pct}%`),
                h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, minWidth: 0 } },
                  locked ? h('span', {
                    style: {
                      fontSize: 10.5, lineHeight: 1.4, padding: '2px 6px', borderRadius: 999, whiteSpace: 'nowrap',
                      color: ACCENT, background: `color-mix(in srgb, ${ACCENT} 14%, transparent)`,
                      border: `1px solid color-mix(in srgb, ${ACCENT} 32%, transparent)`, fontWeight: 600,
                    },
                  }, '已锁定') : null,
                  h('button', {
                    type: 'button',
                    style: {
                      ...S.miniButton, padding: '4px 6px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                      ...(locked ? {
                        background: ACCENT, borderColor: ACCENT, color: ON_ACCENT,
                        boxShadow: `0 2px 8px color-mix(in srgb, ${ACCENT} 30%, transparent)`,
                      } : null),
                      ...(busy === axis ? S.buttonDisabled : null),
                    },
                    disabled: Boolean(busy),
                    'aria-pressed': locked,
                    'aria-label': `${locked ? '解固' : '固定'}${label}`,
                    title: locked ? `解固「${label}」：允许它继续慢慢变` : `固定「${label}」：不再成长或突变`,
                    onClick: () => void togglePin(axis, !locked),
                  }, lockGlyph(locked))))
            })),
          error ? h('p', { style: { ...S.error, marginTop: 8 } }, `没改成：${error}`) : null) : null,
      )
    }

    const USER_MODEL_API = '/dsh-personality/user-model'

    /**
     * 用户模型：把「关于用户」的东西摊开看、能删。
     * 删除走宿主的事件接口（不是直接改文件），所以 journal 里留痕、重放能重建。
     */
    function UserModelCard({ onChanged } = {}) {
      const [model, setModel] = React.useState(null)
      const [error, setError] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [busy, setBusy] = React.useState('')
      const [open, setOpen] = React.useState(false)
      const [query, setQuery] = React.useState('')
      const [pending, setPending] = React.useState('')

      const load = React.useCallback(async () => {
        try {
          const response = await fetch(USER_MODEL_API)
          const body = await response.json().catch(() => null)
          if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`)
          setModel(body)
          setError('')
        } catch (err) {
          setError(String(err?.message ?? err))
        }
      }, [])

      React.useEffect(() => {
        void load()
      }, [load])

      const post = async (payload, mark) => {
        setBusy(mark)
        setError('')
        setNotice('')
        try {
          const response = await fetch(USER_MODEL_API, {
            method: 'POST',
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          const body = await response.json().catch(() => null)
          if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`)
          setModel(body)
          if (body?.message) setNotice(body.message)
          setPending('')
        } catch (err) {
          setError(String(err?.message ?? err))
        } finally {
          setBusy('')
          // 请求失败也可能已经消耗额度；更新共享快照而不影响设置草稿。
          if (mark === 'review') void onChanged?.()
        }
      }

      const counts = model?.counts ?? {}
      const observations = model?.observations ?? []
      const pages = model?.pages ?? []
      const needle = query.trim().toLowerCase()
      const shown = needle
        ? observations.filter((item) => `${item.key} ${item.value} ${item.evidence ?? ''}`.toLowerCase().includes(needle))
        : observations

      const actionButton = (label, onClick, options = {}) => h(
        'button',
        {
          type: 'button',
          onClick,
          disabled: Boolean(options.disabled),
          style: {
            padding: '5px 11px', borderRadius: 9, lineHeight: 1.5, whiteSpace: 'nowrap',
            border: `1px solid ${options.danger ? `color-mix(in srgb, ${DANGER} 34%, transparent)` : BORDER}`,
            background: 'transparent', color: options.danger ? DANGER_TEXT : 'inherit',
            font: 'inherit', fontSize: 12, cursor: options.disabled ? 'not-allowed' : 'pointer',
            ...(options.disabled ? { opacity: 0.42 } : null),
          },
        },
        label,
      )

      const statTile = (label, value, note) => h(
        'div',
        {
          style: {
            display: 'flex', alignItems: 'baseline', gap: 5, minWidth: 0, padding: '8px 10px',
            border: `1px solid ${HAIRLINE}`, borderRadius: 12, background: 'transparent',
          },
        },
        h('span', { style: { fontSize: 18, fontWeight: 650, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' } }, String(value)),
        h('span', { style: { fontSize: 11.5, color: INK_2 } }, label),
        note ? h('span', { style: { fontSize: 11, color: INK_3, marginLeft: 'auto' } }, note) : null,
      )

      const groupLabel = (text, note) => h(
        'div',
        { style: { display: 'flex', alignItems: 'baseline', gap: 6, margin: '3px 2px 0' } },
        h('span', { style: { fontSize: 12, fontWeight: 600, color: INK_2 } }, text),
        note ? h('span', { style: { ...S.rowHint, color: INK_3 } }, note) : null,
      )

      // 单条删除改成两段：先「删除」、再「确认删除」，避免误点直接丢。
      const actions = (id, run) => (
        pending === id
          ? [actionButton('确认删除', run, { disabled: Boolean(busy), danger: true }), actionButton('取消', () => setPending(''))]
          : [actionButton('删除', () => setPending(id), { disabled: Boolean(busy), danger: true })]
      )

      return h(
        'div',
        { style: S.card },
        h(
          'button',
          { type: 'button', style: S.cardHeader, onClick: () => setOpen((value) => !value), 'aria-expanded': open },
          h(
            'span',
            { style: S.cardText },
            h('span', { style: S.cardTitle }, '观察与关联记忆'),
            h('span', { style: S.cardHint }, '它眼里的你：观察必须带原话，删掉的留一条事件，重放能重建。'),
          ),
          h('span', { style: S.cardCount }, `${counts.observations ?? 0} 条观察 · ${counts.confident ?? 0} 条较确定 · ${counts.pages ?? 0} 条页`),
          h('span', { style: { ...S.caret, ...(open ? S.caretOpen : null) } }, '▶'),
        ),
        open ? h(
          'div',
          { style: { ...S.body } },
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 9, padding: '10px 14px 14px' } },
            h(
              'div',
              { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(112px, 1fr))', gap: 8 } },
              statTile('条观察', observations.length, null),
              statTile('条较确定', counts.confident ?? 0, observations.length ? `${Math.round((counts.confident ?? 0) / observations.length * 100)}%` : null),
              statTile('条记忆页', pages.length, null),
            ),
            h(
              'div',
              { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
              actionButton(busy === 'review' ? '整理中…' : '整理一次', () => void post({ action: 'review' }, 'review'), { disabled: Boolean(busy) }),
              actionButton('刷新', () => void load(), { disabled: Boolean(busy) }),
              observations.length > 5 ? h('input', {
                type: 'search',
                value: query,
                placeholder: '搜观察：标签 / 内容 / 原话',
                onChange: (event) => setQuery(event.target.value),
                style: { ...S.input, flex: '1 1 150px', minWidth: 0, textAlign: 'left', padding: '4px 8px', fontSize: 12 },
              }) : null,
              h('span', { style: { flex: '1 1 auto' } }),
              pending === 'clear'
                ? actionButton('确认清空', () => void post({ action: 'clear-observations' }, 'clear'), { disabled: Boolean(busy), danger: true })
                : actionButton('清空观察', () => setPending('clear'), { disabled: observations.length === 0 || Boolean(busy) }),
              pending === 'clear' ? actionButton('取消', () => setPending(''), {}) : null,
            ),

            groupLabel('观察', '它从对话里记下的关于你的事，必须带原话。'),
            shown.length
              ? h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 7 } },
                  ...shown.map((item) => {
                    const firm = Number(item.confidence ?? 0) >= 0.5
                    return h(
                      'article',
                      {
                        key: item.key,
                        style: {
                          display: 'flex', flexDirection: 'column', gap: 6, padding: '9px 11px',
                          border: `1px solid ${HAIRLINE}`, borderRadius: 12, background: alpha(3),
                        },
                      },
                      h(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' } },
                        h('span', { style: { fontSize: 12.5, fontWeight: 650, overflowWrap: 'anywhere' } }, item.key),
                        h(
                          'span',
                          {
                            style: {
                              fontSize: 10.5, lineHeight: '18px', padding: '0 7px', borderRadius: 999,
                              border: `1px solid ${firm ? `color-mix(in srgb, ${SUCCESS} 28%, transparent)` : `color-mix(in srgb, ${WARN} 38%, transparent)`}`,
                              color: firm ? SUCCESS_TEXT : WARN_TEXT, background: 'transparent',
                            },
                          },
                          firm ? '较确定' : '待确认',
                        ),
                        h('span', { style: { flex: '1 1 auto' } }),
                        ...actions(`obs:${item.key}`, () => void post({ action: 'drop-observation', key: item.key }, `drop-${item.key}`)),
                      ),
                      h('p', { style: { margin: 0, fontSize: 13, lineHeight: 1.65, wordBreak: 'break-word' } }, item.value),
                      item.evidence
                        ? h('p', {
                            style: {
                              margin: 0, padding: '1px 0 1px 9px', borderLeft: `2px solid ${alpha(22)}`,
                              fontSize: 11.5, lineHeight: 1.6, color: INK_2, wordBreak: 'break-word',
                            },
                          }, `原话：“${item.evidence}”`)
                        : h('p', { style: { margin: 0, fontSize: 11.5, color: INK_3 } }, '没有留下原话'),
                      h(
                        'div',
                        { style: { display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', fontSize: 11, color: INK_3 } },
                        h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, `置信度 ${Number(item.confidence ?? 0).toFixed(2)}`),
                        item.count ? h('span', null, `记过 ${item.count} 次`) : null,
                        item.history?.length
                          ? h('span', { title: `旧值：${item.history.map((entry) => entry.value).join(' / ')}` }, `更新过 ${item.history.length} 次`)
                          : null,
                      ),
                    )
                  }),
                )
              : h('span', { style: S.rowHint }, observations.length ? '没有匹配的观察。' : '还没有观察。聊天里说过的话，可以让它用 persona_observe 记下来（必须带原话）。'),

            pages.length ? groupLabel('关联记忆页', `${pages.length} 条`) : null,
            pages.length
              ? h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                  ...pages.map((page) => h(
                    'div',
                    {
                      key: page.path,
                      style: {
                        display: 'flex', alignItems: 'flex-start', gap: 8, padding: '8px 11px',
                        border: `1px solid ${HAIRLINE}`, borderRadius: 12,
                      },
                    },
                    h(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', gap: 2, flex: '1 1 auto', minWidth: 0 } },
                      h('span', { style: { fontSize: 12.5, fontWeight: 600 } }, page.title),
                      page.gist ? h('span', { style: S.rowHint }, page.gist) : null,
                      h('span', { style: S.path }, page.path),
                    ),
                    ...actions(`page:${page.path}`, () => void post({ action: 'forget-page', path: page.path }, `page-${page.path}`)),
                  )),
                )
              : null,

            error ? h('p', { style: S.error }, `用户模型请求失败：${error}`) : null,
            notice ? h('p', { style: S.notice, role: 'status' }, notice) : null,
          ),
        ) : null,
      )
    }

    function moodPercent(value) {
      return Number.isFinite(value) ? Math.round(Math.max(0, Math.min(1, value)) * 100) : null
    }

    function nameError(value) {
      if (!value.trim() || [...value.trim()].length > 32) return '格的名字限 1 到 32 个字符'
      return /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) ? '名称不能包含换行或控制字符' : ''
    }

    async function renamePersona(name) {
      const response = await fetch('/dsh-personality/rename', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: name.trim() }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok || !result?.name) throw new Error(result?.error || '无法确认改名结果，请重新读取设置')
      return result
    }

    // 宿主直接加载客户端脚本，内嵌图标以免依赖安装目录或额外的资源路由。
    const PLANET_ICON = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`
      <svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36" role="img" aria-label="记忆星球">
        <defs>
          <linearGradient id="persona-orbit" x1="0" y1="0" x2=".8" y2="1">
            <stop offset="0" stop-color="#65c8ff"/>
            <stop offset=".55" stop-color="#6679ef"/>
            <stop offset="1" stop-color="#8650d9"/>
          </linearGradient>
        </defs>
        <circle cx="18" cy="18" r="10.3" fill="url(#persona-orbit)"/>
        <g transform="rotate(-27 18 18)" fill="none" stroke-width="1.65" stroke-linecap="round">
          <path d="M8.3 14.5 C-3 16.6 1.8 22.6 18 22.6 S39 16.6 27.7 14.5" stroke="#9295fa"/>
          <path d="M8.7 21.8 Q18 23.5 27.3 21.8" stroke="#eef4ff"/>
        </g>
        <path fill="white" d="M15 10.5 Q15.5 14 18.7 14.4 Q15.5 15 15 18.2 Q14.3 15 11.2 14.4 Q14.4 14 15 10.5"/>
        <circle cx="29" cy="7.2" r="1.8" fill="#bb8af7"/>
      </svg>`.trim())

    function PersonaCard({ status, file, saving, renaming, setRenaming, draftName, setDraftName, onRenamed, userName = '', setUserName = () => {} }) {
      const [details, setDetails] = React.useState(false)
      const [error, setError] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const editing = draftName !== null
      const invalid = editing ? nameError(draftName) : ''
      const disabled = saving || renaming || !!invalid || draftName?.trim() === status.name
      const cancel = () => { setDraftName(null); setError('') }
      const submit = async (event) => {
        event.preventDefault()
        if (disabled) return
        setRenaming(true)
        setError('')
        try {
          onRenamed(await renamePersona(draftName))
          setDraftName(null)
          setNotice('已改名，下一轮对话生效')
        } catch (err) {
          setError(err.message)
        } finally {
          setRenaming(false)
        }
      }
      const action = { background: 'none', border: 0, color: 'inherit', font: 'inherit', fontSize: 12, cursor: 'pointer', padding: '5px 4px' }
      const mood = status.mood
      return h('section', { style: S.status, 'aria-label': '格的名片' },
        h('div', { style: { ...S.chips, gap: 10 } },
          h('img', { src: PLANET_ICON, alt: '', width: 60, height: 60, style: { flexShrink: 0 } }),
          h('div', { style: { flex: '1 1 110px', minWidth: 0 } },
            h('div', { style: S.chips },
              h('strong', { style: { fontSize: 17, overflowWrap: 'anywhere' } }, status.name || '还没起名字'),
              status.phase === 'active' && !editing ? h('button', {
                type: 'button', style: action, 'aria-label': '修改格的名字', title: '修改格的名字',
                onClick: () => { setNotice(''); setDraftName(status.name || '') },
              }, '✎ 改名') : null),
            h('p', { style: S.notice }, status.phase === 'seed' ? '请先在对话中给格取名' : [PHASE_LABEL[status.phase], mood?.label].filter(Boolean).join(' · '))),
            h('label', { htmlFor: 'personality-userName', style: S.callField, title: '对话里怎么称呼你；以配置文件为准' },
              h('span', { style: { color: INK_3 } }, '称呼你'),
              h('input', {
                id: 'personality-userName', type: 'text', maxLength: 40, value: userName ?? '', placeholder: '用户',
                'aria-label': '对用户的称呼', title: '对话里怎么称呼你；以配置文件为准',
                style: S.callInput,
                onChange: (event) => setUserName(event.target.value),
              })),
          h('button', { type: 'button', style: action, 'aria-expanded': details, onClick: () => setDetails(!details) }, details ? '收起详情 ▴' : '运行详情 ▾')),
        details ? h('div', { style: { display: 'grid', gap: 4 } },
          ...[['事件总数', status.events], ['设备 ID', status.deviceId], ['数据目录', status.dataDir], ['配置文件', file]].map(([key, value]) =>
            h('p', { key, style: S.path }, `${key}：${value ?? '—'}`))) : null,
        editing ? h('form', { onSubmit: submit, style: S.chips },
          h('input', { autoFocus: true, 'aria-label': '格的名字', 'aria-invalid': !!invalid, value: draftName, disabled: renaming,
            style: { ...S.input, ...S.inputWide, flex: '1 1 140px', minWidth: 0 },
            onChange: (e) => { setDraftName(e.target.value); setError('') },
            onKeyDown: (e) => { if (e.key === 'Escape' && !renaming && !e.nativeEvent.isComposing) { e.stopPropagation(); cancel() } },
          }),
          h('button', { type: 'submit', disabled, style: { ...S.button, ...(disabled ? S.buttonDisabled : {}) } }, renaming ? '改名中…' : '确认改名'),
          h('button', { type: 'button', disabled: renaming, onClick: cancel, style: action }, '取消'),
          h('p', { role: 'status', style: { ...(invalid || error ? S.error : S.notice), flexBasis: '100%' } }, invalid || error || '点「确认改名」单独保存名称，不影响记忆、性格和关系。')) : null,
        notice ? h('p', { role: 'status', style: S.notice }, notice) : null,
        mood && status.phase === 'active' ? h('div', { style: { display: 'grid', gap: 7 } },
          ...[['v', '愉悦'], ['e', '精力'], ['t', '紧绷']].map(([axis, label]) => {
            const pct = moodPercent(mood[axis])
            return h('div', { key: axis, style: { display: 'grid', gridTemplateColumns: 'auto 1fr 4ch', alignItems: 'center', gap: 12, fontSize: 12 } },
              h('span', null, label),
              h('div', { 'aria-hidden': true, style: { height: 6, borderRadius: 6, background: alpha(14) } },
                h('div', { style: { height: '100%', borderRadius: 6, background: MOOD_COLORS[axis], width: `${pct ?? 0}%`, transition: 'width .25s ease' } })),
              h('span', { style: { textAlign: 'right', color: INK_2, fontVariantNumeric: 'tabular-nums' } }, pct === null ? '—' : `${pct}%`))
          })) : null,
        h('div', { style: { ...S.chips, justifyContent: 'space-around', borderTop: `1px solid ${BORDER}`, paddingTop: 10, fontSize: 12 } },
          ...[[status.turns, '轮对话'], [status.memories, '条记忆'], [(status.observations ?? 0) + (status.userMemories ?? 0), '条观察']].map(([count, label]) =>
            h('span', { key: label }, h('strong', null, (count ?? 0).toLocaleString()), ` ${label}`))))
    }

    function Section() {
      const [loading, setLoading] = React.useState(true)
      const [loadError, setLoadError] = React.useState(null)
      const [snapshot, setSnapshot] = React.useState(null)
      const [draft, setDraft] = React.useState({})
      const [base, setBase] = React.useState({})
      const [saving, setSaving] = React.useState(false)
      const [renaming, setRenaming] = React.useState(false)
      const [draftName, setDraftName] = React.useState(null)
      const [saveError, setSaveError] = React.useState(null)
      const [savedAt, setSavedAt] = React.useState(null)
      const [filter, setFilter] = React.useState('')
      const [expandAll, setExpandAll] = React.useState(() => {
        try { return window.localStorage?.getItem('dsh-personality:expand-all') === '1' } catch { return false }
      })
      const [jump, setJump] = React.useState({ id: null, n: 0 })
      const [active, setActive] = React.useState(GROUPS[0].id)
      const initialConfig = React.useRef(null)
      const [wide, setWide] = React.useState(() => {
        try {
          return window.innerWidth >= 760
        } catch {
          return true
        }
      })
      const cardsRef = React.useRef({})

      React.useEffect(() => {
        const onResize = () => {
          try {
            setWide(window.innerWidth >= 760)
          } catch {
            /* 忽略 */
          }
        }
        window.addEventListener?.('resize', onResize)
        return () => window.removeEventListener?.('resize', onResize)
      }, [])

      const load = React.useCallback(async () => {
        setLoading(true)
        setLoadError(null)
        try {
          const response = await fetch(API, { headers: { accept: 'application/json' } })
          const payload = await response.json().catch(() => null)
          if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`)
          const flat = flatten(payload?.config ?? {})
          initialConfig.current ??= flat
          setSnapshot(payload)
          setBase(flat)
          setDraft(flat)
          setSaveError(null)
          setSavedAt(null)
        } catch (error) {
          setLoadError(String(error?.message ?? error))
        } finally {
          setLoading(false)
        }
      }, [])

      React.useEffect(() => {
        void load()
      }, [load])

      // 记忆索引整理完只刷新体检/状态，不动 base/draft，免得冲掉正在改的配置。
      const refreshStatus = React.useCallback(async () => {
        try {
          const response = await fetch(API, { headers: { accept: 'application/json' } })
          const payload = await response.json().catch(() => null)
          if (!response.ok || !payload) return false
          setSnapshot((prev) => (prev ? { ...prev, status: payload.status ?? prev.status, usage: payload.usage } : prev))
          return true
        } catch {
          return false
        }
      }, [])

      const { patch, count, error: inputError } = React.useMemo(() => changesOf(base, draft), [base, draft])
      const canSave = count > 0 && !saving && !renaming && !inputError

      const change = (key, value) => {
        setDraft((current) => ({ ...current, [key]: value }))
        setSaveError(null)
      }

      const save = async () => {
        if (!canSave) return
        setSaving(true)
        setSaveError(null)
        try {
          const response = await fetch(API, {
            method: 'PUT',
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: JSON.stringify(patch),
          })
          const payload = await response.json().catch(() => null)
          if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`)
          const flat = flatten(payload?.config ?? {})
          setSnapshot(payload)
          setBase(flat)
          setDraft((current) => mergeSavedDraft(flat, draft, current))
          setSavedAt(new Date())
        } catch (error) {
          setSaveError(String(error?.message ?? error))
        } finally {
          setSaving(false)
        }
      }

      const restart = restartNotice(snapshot?.restart, snapshot?.restartBaseline ?? initialConfig.current, base, draft)

      const needle = filter.trim().toLowerCase()
      const visibleGroups = matchingGroups(needle)
      const changedCount = (group) => group.rows.filter(({ key }) => String(draft[key]) !== String(base[key])).length

      const activeGroupId = visibleGroups.some((group) => group.id === active) ? active : visibleGroups[0]?.id

      const jumpTo = (id) => {
        setJump((prev) => ({ id, n: prev.n + 1 }))
        // 等这一帧把卡片展开后再滚，位置才准。
        window.setTimeout(() => {
          cardsRef.current[id]?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
        }, 0)
      }

      const status = snapshot?.status ?? {}
      const overridden = Array.isArray(snapshot?.overridden) ? snapshot.overridden : []
      const statusLine = saveStatus(count, savedAt)
      const flatDefaults = flatten(snapshot?.defaults ?? {})

      return h(
        'div',
        { style: { ...S.root, ...themeVars(draft['ui.theme']) } },
        h('header', { style: S.pageHeading },
          h('div', { style: S.pageHeadingText },
            h('h1', { style: S.pageTitle }, '格·记忆'),
            h('p', { style: S.pageHint }, '在相处中认识你，也慢慢认识自己。'),
          ),
          h(ThemePicker, { value: draft['ui.theme'], onChange: (value) => change('ui.theme', value) }),
        ),
        loadError ? h('p', { style: S.error }, `读不到配置：${loadError}`)
          : loading ? h('p', { style: S.notice }, '正在读取配置…')
          : h(PersonaCard, { status, file: snapshot?.file, saving, renaming, setRenaming, draftName, setDraftName,
              userName: draft.userName ?? '', setUserName: (value) => change('userName', value),
              onRenamed: ({ name: nextName, events }) => {
                // 名字现在是可移植配置的一部分：改名成功后同步快照，避免下一次保存把旧名字写回去。
                setSnapshot(prev => ({
                  ...prev,
                  config: { ...(prev?.config ?? {}), name: nextName },
                  status: { ...prev.status, name: nextName, events: events ?? prev.status.events },
                }))
                setBase(prev => ({ ...prev, name: nextName }))
                setDraft(prev => ({ ...prev, name: nextName }))
              },
            }),

        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
          h('input', {
            type: 'search',
            value: filter,
            placeholder: '搜配置项：标签 / 键名 / 说明',
            onChange: (event) => setFilter(event.target.value),
            style: { ...S.input, flex: '1 1 210px', minWidth: 0, textAlign: 'left', padding: '7px 10px', boxSizing: 'border-box' },
          }),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginLeft: 'auto' },
            title: '展开所有页签的高级选项，关闭后恢复各分组原来的状态' },
            h('label', { htmlFor: 'gezhi-expand-all', style: { fontSize: 13, cursor: 'pointer' } }, '展开高级选项'),
            h(Switch, { id: 'gezhi-expand-all', checked: expandAll, onChange: next => {
              setExpandAll(next)
              try { window.localStorage?.setItem('dsh-personality:expand-all', next ? '1' : '0') } catch { /* 仅本次生效 */ }
            } })),
        ),

        wide ? null : h(
          'div',
          { style: { ...S.chips, gap: 6 } },
          visibleGroups.map((group) => h(
            'button',
            {
              key: group.id,
              type: 'button',
              onClick: () => jumpTo(group.id),
              style: { ...S.chip, cursor: 'pointer', background: 'transparent', color: 'inherit', font: 'inherit' },
            },
            group.title,
          )),
        ),

        !loading && !loadError
          ? wide && !needle
            ? h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                h(
                  'nav',
                  {
                    style: {
                      position: 'sticky',
                      top: 8,
                      zIndex: 1,
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 6,
                      padding: 6,
                      borderRadius: 16,
                      background: GLASS_STRONG,
                      backdropFilter: 'blur(18px) saturate(1.15)',
                      border: `1px solid ${HAIRLINE}`,
                    },
                  },
                  ...visibleGroups.map((group) => {
                    const isActive = group.id === activeGroupId
                    const groupChanged = changedCount(group)
                    return h(
                      'button',
                      {
                        key: group.id,
                        type: 'button',
                        onClick: () => setActive(group.id),
                        style: {
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '6px 13px',
                          borderRadius: 999,
                          border: '1px solid transparent',
                          background: isActive ? CTA_GRADIENT : 'transparent',
                          color: isActive ? ON_ACCENT : INK_2,
                          boxShadow: isActive ? `0 4px 14px color-mix(in srgb, ${ACCENT} 28%, transparent)` : 'none',
                          font: 'inherit',
                          fontSize: 12,
                          fontWeight: isActive ? 600 : 500,
                          textAlign: 'left',
                          cursor: 'pointer',
                        },
                      },
                      h('span', null, group.title),
                      groupChanged
                        ? h('span', {
                            style: {
                              ...S.cardCount,
                              fontSize: 10,
                              ...(isActive ? { color: ON_ACCENT, background: 'rgba(255,255,255,.22)', borderRadius: 999, padding: '0 5px' } : null),
                            },
                          }, String(groupChanged))
                        : null,
                    )
                  }),
                ),
                h(
                  'div',
                  { style: { flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 12 } },
                  visibleGroups
                    .filter((group) => group.id === activeGroupId)
                    .map((group) => {
                      const cards = h(GroupCards, { groupId: group.id, snapshot, onChanged: refreshStatus, wide })
                      const cardsFirst = CARDS_FIRST.has(group.id)
                      return h(React.Fragment, { key: group.id },
                        cardsFirst ? cards : null,
                        group.rows.length
                          ? h(Card, {
                              group,
                              draft,
                              defaults: flatDefaults,
                              filter,
                              wide,
                              alwaysOpen: true,
                              registerRef: (node) => {
                                if (node) cardsRef.current[group.id] = node
                                else delete cardsRef.current[group.id]
                              },
                              changedCount,
                              expandAll,
                              onToggle: change,
                            })
                          : null,
                        cardsFirst ? null : cards,
                      )
                    }),
                ),
              )
            : visibleGroups.map((group) => {
                const cards = needle && !group.showModelCard && !group.showUsage ? null : h(GroupCards, { groupId: group.id, snapshot, onChanged: refreshStatus, wide, search: needle ? group : null })
                const cardsFirst = CARDS_FIRST.has(group.id)
                return h(React.Fragment, { key: group.id },
                  cardsFirst ? cards : null,
                  group.rows.length
                    ? h(Card, {
                        group,
                        draft,
                        defaults: flatDefaults,
                        filter,
                        wide,
                        openSignal: jump.id === group.id ? jump.n : 0,
                        registerRef: (node) => {
                          if (node) cardsRef.current[group.id] = node
                          else delete cardsRef.current[group.id]
                        },
                        changedCount,
                        expandAll,
                        onToggle: change,
                      })
                    : null,
                  // 窄屏没有页签：用户模型、记忆的卡片在设置上方，其余卡片跟随所属分组；搜索时只留匹配的设置项。
                  cardsFirst ? null : cards,
                )
              })
          : null,

        !loading && !loadError && needle && visibleGroups.length === 0
          ? h('p', { style: S.notice }, `没有匹配「${filter.trim()}」的配置项。`)
          : null,

        saveError ? h('p', { style: S.error }, `保存失败：${saveError}`) : null,
        overridden.length
          ? h('p', { style: S.notice }, `这些键在插件配置里被行内 config 覆盖，改文件不会生效：${overridden.join('、')}`)
          : null,
        restart ? h('p', { style: S.notice, role: 'status' }, restart) : null,

        h(
          'div',
          { style: S.footer },
          h('span', { style: S.footerState, role: 'status' }, inputError || (draftName !== null ? `${count ? `${count} 项设置未保存 · ` : ''}改名请在名片中确认` : statusLine)),
          h(
            'div',
            { style: { display: 'flex', gap: 8 } },
            h('button', { type: 'button', style: S.buttonGhost, onClick: () => void load(), disabled: saving || draftName !== null }, '重新读取'),
            h('button', { type: 'button', style: S.buttonGhost, onClick: () => setDraft(base), disabled: !count || saving }, '撤销'),
            h(
              'button',
              {
                type: 'button',
                style: { ...S.button, ...(!canSave ? S.buttonDisabled : null) },
                disabled: !canSave,
                onClick: () => void save(),
              },
              saving ? '保存中…' : '保存设置',
            ),
          ),
        ),
      )
    }

    /** 左侧导航里的「格·记忆」图标：三条滑杆，跟随当前文字色。 */
    function PersonalityNavIcon({ size = 16, active = false } = {}) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: active ? 1.9 : 1.6,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
      },
        h('path', { d: 'M4 6h9M19 6h1M4 12h1M11 12h9M4 18h6M16 18h4' }),
        h('circle', { cx: 16, cy: 6, r: 2.2 }),
        h('circle', { cx: 8, cy: 12, r: 2.2 }),
        h('circle', { cx: 13, cy: 18, r: 2.2 }),
      )
    }

    /** 左侧「插件」下方的独立「格·记忆」页；main 槽没有自己的滚动容器，页面自己撑满并滚动。 */
    function SettingsPage() {
      return h('section', { 'aria-label': '格·记忆', 'data-testid': 'personality-settings-page', style: S.page },
        h('div', { style: S.pageScroll },
          h('div', { style: S.pageContent },
            h(Section),
          ),
        ),
      )
    }

    // ---------------- 会话内开关（composer 工具行左侧） ----------------
    // 与内置 Plan 开关同构：状态来自宿主 /dsh-personality/session，点击展开下拉，
    // 分别设置「本会话」与「此工作区默认」。宿主拒绝时把原因显示在菜单底部。
    const CHIP_BTN = (enabled) => ({
      display: 'inline-flex',
      alignItems: 'center',
      gap: 5,
      padding: '4px 8px',
      fontSize: 13,
      lineHeight: '18px',
      borderRadius: 6,
      border: 'none',
      background: 'transparent',
      color: 'var(--dsw-alias-label-secondary, #888)',
      cursor: 'pointer',
      whiteSpace: 'nowrap',
      opacity: enabled ? 1 : 0.55,
    })
    const CHIP_MENU = {
      position: 'absolute',
      bottom: 'calc(100% + 6px)',
      left: 0,
      zIndex: 40,
      minWidth: 156,
      padding: 6,
      borderRadius: 8,
      border: `1px solid ${BORDER}`,
      background: 'var(--dsw-alias-bg-layer-2, #fff)',
      boxShadow: '0 6px 20px rgba(0,0,0,.12)',
      display: 'flex',
      flexDirection: 'column',
      gap: 2,
    }
    const CHIP_HEAD = { padding: '4px 8px 2px', fontSize: 11, color: 'var(--dsw-alias-label-secondary, #888)' }
    const CHIP_ITEM = (active) => ({
      display: 'flex',
      alignItems: 'center',
      gap: 6,
      padding: '5px 8px',
      fontSize: 12,
      lineHeight: '16px',
      borderRadius: 5,
      border: 'none',
      textAlign: 'left',
      background: active ? 'var(--dsw-alias-bg-layer-3, rgba(128,128,128,.12))' : 'transparent',
      color: 'var(--dsw-alias-label-primary, inherit)',
      cursor: 'pointer',
    })

    function SessionChip(props) {
      const sessionId = props?.sessionId
      const [state, setState] = React.useState(undefined)
      const [open, setOpen] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')

      const read = React.useCallback(() => {
        if (typeof sessionId !== 'string' || sessionId.length === 0) return
        fetch(`${SESSION_API}?sessionId=${encodeURIComponent(sessionId)}`)
          .then((response) => response.json())
          .then((value) => setState(value))
          .catch(() => setError('读不到开关状态'))
      }, [sessionId])

      React.useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
        read()
        const timer = setInterval(read, 10000)
        return () => clearInterval(timer)
      }, [sessionId, read])

      React.useEffect(() => {
        if (!open || typeof document === 'undefined') return undefined
        const close = () => setOpen(false)
        document.addEventListener('mousedown', close)
        return () => document.removeEventListener('mousedown', close)
      }, [open])

      if (typeof sessionId !== 'string' || sessionId.length === 0) return null
      const effective = state === undefined ? true : state.ok !== false && state.effective !== false
      const workspaceDisabled = state?.workspaceDisabled === true

      const act = (action) => {
        setBusy(true)
        setError('')
        fetch(SESSION_API, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action, sessionId }),
        })
          .then(async (response) => {
            const body = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
            if (body.ok === false) throw new Error('这个会话已经不在运行了')
            setState(body)
            setOpen(false)
          })
          .catch((err) => setError(String(err?.message ?? err)))
          .finally(() => setBusy(false))
      }

      const item = (label, action, active) => h('button', {
        type: 'button',
        role: 'menuitemradio',
        'aria-checked': active,
        disabled: busy,
        onClick: (event) => {
          event.stopPropagation()
          act(action)
        },
        style: CHIP_ITEM(active),
      }, active ? `\u2713 ${label}` : `  ${label}`)

      const menu = open
        ? h('div', { role: 'menu', style: CHIP_MENU, onMouseDown: (event) => event.stopPropagation() },
            h('div', { style: CHIP_HEAD }, '本会话'),
            item('开', 'on', effective),
            item('关', 'off', !effective),
            h('div', { style: { height: 1, margin: '4px 6px', background: BORDER } }),
            h('div', { style: CHIP_HEAD }, '此工作区默认'),
            item('开', 'workspace-on', !workspaceDisabled),
            item('关', 'workspace-off', workspaceDisabled),
            error ? h('div', { role: 'alert', style: { padding: '4px 8px', fontSize: 11, color: 'var(--dsw-alias-state-error-primary, #e5484d)' } }, error) : null,
          )
        : null

      return h('span', { style: { position: 'relative', display: 'inline-flex' } },
        h('button', {
          type: 'button',
          title: '格·记忆：本会话 / 此工作区的主动开口开关',
          'aria-label': '格·记忆主动开口开关',
          'aria-haspopup': 'menu',
          'aria-expanded': open,
          disabled: busy,
          onClick: () => setOpen((value) => !value),
          style: CHIP_BTN(effective),
        }, `\u25cf 格·记忆${effective ? '' : ' · 关'}`),
        menu,
      )
    }

    const name = 'dsh-gezhi'
    // 侧栏入口 id 必须与 main 面板的 key 相同，宿主用它来选中主区页面。
    // order 0.5：内置「插件」是 0，现有其他入口从 1 起，所以正好排在「插件」正下方。
    const PANEL_ID = 'personality'
    const NAV_ORDER = 0.5
    const inject = ['slots', 'locale']

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, {
        zh: { nav: '格·记忆' },
        en: { nav: 'Ge · Memory' },
      }), `${NS}: dictionaries`)
      const t = ctx.locale.bind(NS)

      // 主界面左侧「插件」正下方的独立入口；不再挂进插件详情页或 DSH「设置」页。
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
        { name: 'sidebar.panellist', id: PANEL_ID, order: NAV_ORDER, label: () => t('nav'), locale: NS },
        PersonalityNavIcon,
      ))
      ctx.slots.inject('main', () => ctx.slots.register(
        { name: 'main', key: PANEL_ID, locale: NS },
        SettingsPage,
      ))
      // 会话内开关（composer 工具行左侧）。旧宿主可能不声明该 slot：
      // 注册失败只影响 chip，/personality 命令与独立设置页仍然可用。
      try {
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register(
          {
            name: 'conversation.input.left',
            id: `${NS}-session-toggle`,
            order: 100,
            locale: NS,
          },
          SessionChip,
        ))
      } catch {
        // 没有 composer slot 就算了
      }
    }

    // 纯逻辑给单测用；运行时形态不变（客户端拿不到本地模块，只能这样暴露）
    const __test = {
      AdvancedBar, Card, UsageCard,
      PersonaCard, PersonalityNavIcon, SettingsPage, moodPercent, nameError, renamePersona, Row, rowMatches, PromptPreviewCard, UserModelCard, GraphCard, HealthCard, TraitsCard, BackgroundModelCard, InlineMenu, GroupCards, layoutNodes, projectPoint, flyAngles, matchingGroups, changesOf, saveStatus, mergeSavedDraft, restartNotice,
      THEMES, themeVars, MOOD_COLORS, TRAIT_COLORS, CUSTOM_TEMPLATES, ThemePicker,
      groupOrder: () => GROUPS.map((group) => group.id),
      cardsGoFirst: (groupId) => CARDS_FIRST.has(groupId),
      advancedKeys: () => GROUPS.flatMap((group) => group.rows.filter((row) => row.advanced).map((row) => row.key)),
      rowKeys: () => [...ROW_INDEX.keys()],
    }

    return { name, inject, apply, __test }
  },
})
