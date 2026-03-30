/**
 * 侧栏会话标题：优先展示「内容摘要」（首条用户话 / Gateway preview / 有意义的 displayName），
 * 辅以时间；无摘要时再退回 key 尾缀等区分方式。
 */

/** Gateway / 历史同步常见：ISO、Unix 毫秒/秒的纯数字字符串（直接 `new Date(s)` 会得到 Invalid Date） */
export function parseGatewayDateInput(input: string | Date | undefined | null): Date | null {
  if (input == null) return null
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input
  const s = String(input).trim()
  if (!s) return null
  if (/^\d+$/.test(s)) {
    const n = Number(s)
    if (!Number.isFinite(n)) return null
    const ms = n < 1e12 ? n * 1000 : n
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

/**
 * 统一显示本地日期时间（24 小时制）。
 */
export function formatDateTimeDisplay(d: Date | null | undefined): string {
  if (!d || Number.isNaN(d.getTime())) return ''
  const y = d.getFullYear()
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${y}-${mo}-${day} ${hh}:${mm}`
}

/**
 * 气泡、导出、任意 Gateway 时间字段 → `YYYY-MM-DD HH:mm`。
 * @param fallback 无效时（会话列表标题用 `''`，气泡用 `—`）
 */
export function formatTimestampLabel(
  input: Date | string | null | undefined,
  fallback = '—'
): string {
  const d =
    input instanceof Date
      ? Number.isNaN(input.getTime())
        ? null
        : input
      : parseGatewayDateInput(input)
  if (!d) return fallback
  return formatDateTimeDisplay(d) || fallback
}

function formatShortTime(iso?: string): string {
  return formatTimestampLabel(iso, '')
}

const MAX_HINT = 44

/** 从聊天正文抽一行可读摘要（去代码块、多余空白） */
export function sanitizeHintForSessionTitle(content: string): string {
  let s = content.replace(/\r\n/g, '\n')
  s = s.replace(/```[\s\S]*?```/gi, ' ')
  s = s.replace(/`[^`\n]+`/g, ' ')
  s = s.replace(/[#>*_\[\]()]/g, ' ')
  s = s.replace(/\s+/g, ' ').trim()
  return s
}

export function truncateHint(s: string, max = MAX_HINT): string {
  const t = s.trim()
  if (t.length <= max) return t
  return t.slice(0, Math.max(1, max - 1)) + '…'
}

const GENERIC_GATEWAY_TITLES = /^(新会话|OpenClaw VS Code|主会话)$/i

/** Gateway / 通道标题或 key：含通道前缀、UUID、长 hex 等，不宜直接整条展示 */
export function isMachineOrientedSessionLabel(text: string | undefined): boolean {
  if (text == null) return false
  const t = text.trim()
  if (!t) return false
  if (
    /^(cron|wecom|wechat|discord|slack|telegram|whatsapp|webchat|web|tui|cli|hook|matrix|im|line):/i.test(
      t
    )
  ) {
    return true
  }
  if (/^agent:[^:]+:/i.test(t)) return true
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)) return true
  if (/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(t)) return true
  if (/^[a-z][a-z0-9_]*:[0-9a-f-]{20,}$/i.test(t)) return true
  return false
}

/** 从「cron:uuid 股票分析」类标题里取出人话尾部 */
export function extractReadableTailFromMachineTitle(title: string): string | undefined {
  const t = title.trim()
  if (!t || !isMachineOrientedSessionLabel(t)) return undefined
  let rest = t.replace(/^([a-z_][a-z0-9_]*):(\S+)\s*/i, '').trim()
  if (rest === t) {
    rest = t
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ' ')
      .replace(/^[^:]+:\s*/, '')
      .trim()
  }
  if (!rest || rest.length < 2) return undefined
  if (isMachineOrientedSessionLabel(rest)) return undefined
  const cleaned = sanitizeHintForSessionTitle(rest)
  if (!cleaned || cleaned.length < 2) return undefined
  return truncateHint(cleaned)
}

function friendlySessionKindFromKey(key: string): string {
  const k = key.trim()
  const colon = k.indexOf(':')
  if (colon > 0) {
    const prefix = k.slice(0, colon).toLowerCase()
    const map: Record<string, string> = {
      cron: '定时任务',
      wecom: '企业微信',
      wechat: '微信',
      discord: 'Discord',
      slack: 'Slack',
      telegram: 'Telegram',
      whatsapp: 'WhatsApp',
      webchat: '网页会话',
      web: '网页会话',
      tui: '终端会话',
      cli: 'CLI 会话',
      hook: 'Hook 会话',
      matrix: 'Matrix',
      im: '即时消息',
      line: 'Line',
      agent: 'Agent 会话'
    }
    if (map[prefix]) return map[prefix]
  }
  if (/^agent:[^:]+:/i.test(k)) return 'Agent 会话'
  return '会话'
}

/** 在同类多条会话间区分：UUID 取末 4 位；wecom:xxx 取冒号后可读段 */
function disambigHintFromKey(key: string): string {
  const k = key.trim()
  const uuid = k.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)
  if (uuid) return uuid[1].slice(-4)
  const colon = k.lastIndexOf(':')
  if (colon >= 0 && colon < k.length - 1) {
    const tail = k.slice(colon + 1).trim()
    if (tail && !/^[0-9a-f-]{20,}$/i.test(tail) && tail.length <= 28) return tail
  }
  return k.length > 8 ? k.slice(-6) : k
}

export function isGenericGatewayTitle(raw: string | undefined, sessionKey: string): boolean {
  if (!raw?.trim()) return true
  const t = raw.trim()
  if (t === sessionKey) return true
  if (GENERIC_GATEWAY_TITLES.test(t)) return true
  if (isMachineOrientedSessionLabel(t)) return true
  return false
}

/** 从已加载的消息中取首条非空用户内容，作侧栏摘要 */
export function extractFirstUserHintFromMessages(
  messages: Array<{ role: string; content: string }>
): string | undefined {
  for (const m of messages) {
    if (m.role !== 'user') continue
    const raw = typeof m.content === 'string' ? m.content : ''
    const cleaned = sanitizeHintForSessionTitle(raw)
    if (!cleaned) continue
    return truncateHint(cleaned)
  }
  return undefined
}

function pickSemanticLine(row: {
  key: string
  title?: string
  preview?: string
  contentHint?: string
  persistedSummary?: string
}): string | undefined {
  const persisted = row.persistedSummary?.trim()
  if (persisted && !isMachineOrientedSessionLabel(persisted)) {
    return truncateHint(sanitizeHintForSessionTitle(persisted))
  }

  const fromUser = row.contentHint?.trim()
  if (fromUser) return truncateHint(sanitizeHintForSessionTitle(fromUser))

  const fromPreview = row.preview?.trim()
  if (fromPreview && !isMachineOrientedSessionLabel(fromPreview)) {
    return truncateHint(sanitizeHintForSessionTitle(fromPreview))
  }

  const rawTitle = row.title?.trim()
  if (rawTitle) {
    const tail = extractReadableTailFromMachineTitle(rawTitle)
    if (tail) return tail
  }

  if (
    rawTitle &&
    !isGenericGatewayTitle(rawTitle, row.key) &&
    rawTitle.toLowerCase() !== row.key.toLowerCase()
  ) {
    return truncateHint(sanitizeHintForSessionTitle(rawTitle))
  }
  return undefined
}

export type SessionListTitleRow = {
  key: string
  title?: string
  updatedAt?: string
  preview?: string
  /** 首条用户消息等本地推导的摘要（优先于 preview） */
  contentHint?: string
  /** 扩展持久化 + 同步 Gateway 的总结标题（最高优先级） */
  persistedSummary?: string
}

/** 用于列表一行的展示文案（非持久化在 Gateway，每次同步/拉历史可重算） */
export function formatSessionListTitle(row: SessionListTitleRow): string {
  const key = String(row.key).trim()
  const timePart = formatShortTime(row.updatedAt)
  const keyTail = key.length > 8 ? key.slice(-8) : key
  const semantic = pickSemanticLine(row)

  if (semantic) {
    // 已有持久化/内容总结时仍以时间结尾，便于排序感知；总结本身已含信息量
    return timePart ? `${semantic} · ${timePart}` : semantic
  }

  if (key.toLowerCase() === 'main') {
    const rawTitle = row.title?.trim()
    const label =
      rawTitle &&
      !isGenericGatewayTitle(rawTitle, key) &&
      rawTitle.toLowerCase() !== 'main'
        ? truncateHint(sanitizeHintForSessionTitle(rawTitle))
        : '主会话'
    return timePart ? `${label} · ${timePart}` : `${label} (main)`
  }

  if (/^openclaw-vscode-[0-9a-f]{16}$/i.test(key)) {
    const hex = key.slice(-8)
    return timePart ? `插件会话 · ${timePart} · …${hex}` : `插件会话 · …${hex}`
  }

  if (isMachineOrientedSessionLabel(key)) {
    const kind = friendlySessionKindFromKey(key)
    const hint = disambigHintFromKey(key)
    const dis = hint && hint !== key ? ` · …${hint}` : ''
    return timePart ? `${kind} · ${timePart}${dis}` : `${kind}${dis}`
  }

  return timePart ? `会话 · ${timePart} · …${keyTail}` : `会话 · …${keyTail}`
}

/** Gateway `agents.list` 下拉：`name (id)` + 可选 workspace */
export function formatGatewayAgentOptionLabel(a: {
  id: string
  name: string
  workspace?: string
}): string {
  const w = a.workspace ? ` · ${a.workspace}` : ''
  return `${a.name} (${a.id})${w}`
}

/** Element Plus `el-select` 的 `update:model-value` → 纯 string */
export function coerceElSelectString(v: string | number | boolean | undefined | null): string {
  return typeof v === 'string' ? v : v != null ? String(v) : ''
}
