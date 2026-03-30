import DOMPurify from 'dompurify'
import { marked, Renderer } from 'marked'
import type { Tokens } from 'marked'
import type { CodeBlock, Message } from '../types'

/** 流式助手气泡：两次完整 marked 解析之间的最小间隔（ms），减轻主线程压力 */
const STREAM_MD_THROTTLE_MS = 72

function escapeHtmlAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeCodeBody(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 解析失败时的兜底（极少：极短半截围栏等） */
function escapeHtmlText(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function buildFenceRenderer(role: 'assistant' | 'user', codeBlocks?: CodeBlock[]): Renderer {
  let fenceIdx = 0
  const renderer = new Renderer()
  const origLink = renderer.link.bind(renderer)

  renderer.code = (token: Tokens.Code) => {
    const langClean = String(token.lang || 'text').replace(/\W/g, '') || 'text'
    const body = token.escaped ? token.text : escapeCodeBody(token.text)
    const pre = `<pre class="stream-activity-pre"><code class="language-${langClean}">${body}</code></pre>`
    if (role !== 'assistant' || !codeBlocks?.length) {
      return pre
    }
    const idx = fenceIdx++
    const block = codeBlocks[idx]
    if (!block) return pre
    const label = escapeHtmlAttr((block.language || langClean || 'text').toUpperCase())
    const actions =
      `<div class="md-fence-actions" role="toolbar" aria-label="代码块操作">` +
      `<span class="md-fence-lang">${label}</span>` +
      `<button type="button" class="md-fence-btn" data-code-action="copy" data-fence-idx="${idx}">复制</button>` +
      `<button type="button" class="md-fence-btn" data-code-action="insert" data-fence-idx="${idx}">插入光标</button>` +
      `<button type="button" class="md-fence-btn" data-code-action="replace" data-fence-idx="${idx}">替换选区</button>` +
      `</div>`
    return pre + actions
  }

  renderer.link = (token: Tokens.Link) => {
    const html = origLink(token)
    if (html.startsWith('<a ')) {
      return html.replace('<a ', '<a target="_blank" rel="noopener noreferrer" ')
    }
    return html
  }

  return renderer
}

/**
 * 与 OpenClaw Web UI 对齐：GFM + 安全 HTML（流式 / 完成态同一套，优先阅读体验）。
 */
export function renderChatMarkdownToHtml(
  raw: string,
  role: 'assistant' | 'user',
  codeBlocks?: CodeBlock[]
): string {
  const t = typeof raw === 'string' ? raw : ''
  if (!t.trim()) return ''

  const renderer = buildFenceRenderer(role, codeBlocks)
  try {
    const dirty = marked.parse(t, {
      gfm: true,
      breaks: true,
      async: false,
      renderer
    }) as string

    return DOMPurify.sanitize(dirty, {
      USE_PROFILES: { html: true },
      ADD_ATTR: ['target', 'rel', 'align', 'start']
    })
  } catch {
    const fallback = `<p>${escapeHtmlText(t).replace(/\n/g, '<br>')}</p>`
    return DOMPurify.sanitize(fallback, { USE_PROFILES: { html: true } })
  }
}

function hashStr(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

const HTML_CACHE = new Map<string, string>()
const HTML_CACHE_MAX = 128

/** 流式：每条助手消息最近一次解析时间与结果 */
const streamMdThrottle = new Map<string, { lastAt: number; html: string }>()

/** 停流后首帧：跳过 HTML 缓存，强制与最终 content 对齐（避免节流尾帧与缓存边界竞态） */
const forceNextAssistantHtmlParse = new Set<string>()

/** 在写入最终助手消息（streaming→false）后调用，清节流/缓存并强制下一帧完整解析 */
export function notifyAssistantStreamEnded(messageId: string): void {
  if (!messageId) return
  streamMdThrottle.delete(messageId)
  forceNextAssistantHtmlParse.add(messageId)
  for (const key of [...HTML_CACHE.keys()]) {
    if (key.startsWith(`${messageId}\x00`)) HTML_CACHE.delete(key)
  }
}

function cacheKeyForMessage(m: Message): string {
  const blocks = m.codeBlocks ?? []
  const sig = blocks.map((b) => `${b.language}:${b.code.length}`).join('\x1e')
  return `${m.id}\x00${m.role}\x00${(m.content ?? '').length}\x00${hashStr(m.content ?? '')}\x00${hashStr(sig)}`
}

function renderAssistantStreamingThrottled(message: Message): string {
  const id = message.id
  const now = Date.now()
  const prev = streamMdThrottle.get(id)
  const raw = message.content ?? ''
  const hasText = raw.trim().length > 0
  /** 首帧常为空串解析结果；若在节流窗口内已有正文，不可再返回空 HTML，否则实时区会一直空白 */
  if (
    prev !== undefined &&
    now - prev.lastAt < STREAM_MD_THROTTLE_MS &&
    !(hasText && prev.html === '')
  ) {
    return prev.html
  }
  const html = renderChatMarkdownToHtml(raw, 'assistant', message.codeBlocks)
  streamMdThrottle.set(id, { lastAt: now, html })
  return html
}

/**
 * 气泡正文：流式助手走节流完整 MD；完成后走缓存。
 */
export function renderMessageHtml(message: Message): string {
  const streaming = message.role === 'assistant' && message.streaming

  if (!streaming) {
    streamMdThrottle.delete(message.id)
    const key = cacheKeyForMessage(message)
    const bypassCache =
      message.role === 'assistant' && forceNextAssistantHtmlParse.delete(message.id)
    if (!bypassCache) {
      const hit = HTML_CACHE.get(key)
      if (hit !== undefined) return hit
    }

    const html = renderChatMarkdownToHtml(
      message.content ?? '',
      message.role === 'assistant' ? 'assistant' : 'user',
      message.role === 'assistant' ? message.codeBlocks : undefined
    )

    if (HTML_CACHE.size >= HTML_CACHE_MAX) {
      const first = HTML_CACHE.keys().next().value
      if (first !== undefined) HTML_CACHE.delete(first)
    }
    HTML_CACHE.set(key, html)
    return html
  }

  return renderAssistantStreamingThrottled(message)
}

export function clearMessageHtmlCache(): void {
  HTML_CACHE.clear()
  streamMdThrottle.clear()
  forceNextAssistantHtmlParse.clear()
}
