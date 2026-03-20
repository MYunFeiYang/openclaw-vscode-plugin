/**
 * 侧栏会话标题：时间 + key 尾缀，便于多条「新会话」区分。
 */

function formatShortTime(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  if (sameDay) return `${hh}:${mm}`
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`
}

/** 用于列表一行的展示文案（非持久化，每次同步重算即可） */
export function formatSessionListTitle(row: { key: string; title?: string; updatedAt?: string }): string {
  const key = String(row.key).trim()
  const rawTitle = row.title?.trim()
  const timePart = formatShortTime(row.updatedAt)
  const keyTail = key.length > 8 ? key.slice(-8) : key

  if (key.toLowerCase() === 'main') {
    const label = rawTitle && rawTitle.toLowerCase() !== 'main' ? rawTitle : '主会话'
    return timePart ? `${label} · ${timePart}` : `${label} (main)`
  }

  if (/^openclaw-vscode-[0-9a-f]{16}$/i.test(key)) {
    const hex = key.slice(-8)
    return timePart ? `插件会话 · ${timePart} · …${hex}` : `插件会话 · …${hex}`
  }

  if (rawTitle && rawTitle !== key) {
    return timePart ? `${rawTitle} · ${timePart} · …${keyTail}` : `${rawTitle} · …${keyTail}`
  }

  return timePart ? `会话 · ${timePart} · …${keyTail}` : `会话 · …${keyTail}`
}
