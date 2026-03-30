<template>
  <div class="chat-interface">
    <div class="chat-header">
      <h3 class="chat-title" :title="currentSession?.title || '新会话'">
        {{ currentSession?.title || '新会话' }}
      </h3>
      <div class="chat-header-right">
      <el-dropdown
        class="chat-header-dropdown"
        trigger="click"
        :disabled="!currentSession"
        @command="handleHeaderCommand"
      >
        <el-button
          size="small"
          text
          class="chat-header-menu-btn"
          :disabled="!currentSession"
          title="会话操作"
        >
          <el-icon><MoreFilled /></el-icon>
        </el-button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item
              command="clear"
              :disabled="!currentSession?.messages?.length"
            >
              <el-icon class="dropdown-item-icon"><Delete /></el-icon>
              清空当前对话
            </el-dropdown-item>
            <el-dropdown-item command="export" :disabled="!currentSession?.messages?.length" divided>
              <el-icon class="dropdown-item-icon"><Download /></el-icon>
              导出为文本…
            </el-dropdown-item>
            <el-dropdown-item command="heuristicApply" :disabled="!currentSession?.messages?.length">
              <el-icon class="dropdown-item-icon"><Document /></el-icon>
              解析最近回复并应用文件…
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
      </div>
    </div>

    <div
      class="chat-messages"
      ref="messagesContainer"
      @scroll.passive="onMessagesScroll"
    >
      <div v-if="!currentSession" class="chat-empty">
        <p class="chat-empty-title">未选择会话</p>
        <p class="chat-empty-desc">在「会话」里选一个会话或新建，再回来聊天。</p>
      </div>
      <template v-else-if="!currentSession.messages.length && !isLoading">
        <div class="chat-empty chat-empty--muted">
          <p class="chat-empty-title">开始对话</p>
          <p class="chat-empty-desc">当前编辑器中的文件与选区会在发送时一并作为上下文。</p>
        </div>
      </template>
      <template v-else>
        <div
          v-for="message in currentSession.messages"
          :key="message.id"
          :class="['message', message.role]"
        >
          <div class="message-header">
            <el-avatar :size="28" :class="['msg-avatar', message.role]">
              {{ message.role === 'user' ? '我' : 'AI' }}
            </el-avatar>
            <span class="message-time">{{ formatTime(message.timestamp) }}</span>
          </div>

          <div
            :class="[
              'message-content',
              { 'message-content--streaming': message.role === 'assistant' && message.streaming }
            ]"
          >
            <p
              v-if="
                message.role === 'assistant' &&
                message.streaming &&
                !message.content?.trim() &&
                !(message.streamActivity?.length)
              "
              class="stream-wait-hint"
            >
              已发送至 Gateway，等待首段输出…
            </p>

            <details
              v-if="message.streamActivity?.length"
              class="stream-activity"
              :open="shouldExpandProcess(message)"
            >
              <summary class="stream-activity-summary">
                <span class="stream-activity-chevron" aria-hidden="true" />
                <span class="stream-activity-label">过程</span>
                <span class="stream-activity-count">{{ message.streamActivity.length }}</span>
                <span v-if="!message.streaming" class="stream-activity-hint">详情</span>
              </summary>
              <ol class="stream-activity-list">
                <li
                  v-for="(row, idx) in message.streamActivity"
                  :key="`${message.id}-sa-${idx}-${row.at}`"
                  class="stream-activity-item"
                >
                  <div class="stream-activity-line">{{ row.line }}</div>
                  <div
                    v-if="row.body"
                    class="stream-activity-rich"
                    v-html="formatActivityMarkdown(row.body)"
                  />
                </li>
              </ol>
            </details>

            <details
              v-if="foldAssistantReply(message)"
              class="assistant-reply-fold"
            >
              <summary class="assistant-reply-fold__summary">
                <span class="assistant-reply-fold__chevron" aria-hidden="true" />
                <span class="assistant-reply-fold__title">长回复</span>
                <span class="assistant-reply-fold__meta">约 {{ message.content.length }} 字 · 展开全文</span>
              </summary>
              <div class="assistant-reply-fold__body">
                <div
                  class="text-content"
                  v-html="messageHtml(message)"
                  @click="onFenceActionClick($event, message)"
                />
              </div>
            </details>
            <div
              v-else
              class="text-content"
              v-html="messageHtml(message)"
              @click="onFenceActionClick($event, message)"
            />
            <span
              v-if="message.role === 'assistant' && message.streaming"
              class="stream-cursor"
              aria-hidden="true"
            />
          </div>
        </div>
      </template>

      <div v-if="showGlobalLoading" class="loading-message">
        <el-icon class="is-loading"><Loading /></el-icon>
        <span>{{ globalLoadingLabel }}</span>
        <el-button
          size="small"
          text
          type="danger"
          class="loading-message-stop"
          @click="chatStore.requestStopGeneration()"
        >
          停止
        </el-button>
      </div>
    </div>

    <div v-if="planInEditorPending" class="plan-view-launch">
      <div class="plan-view-launch__row">
        <el-button
          size="small"
          type="primary"
          :disabled="isLoading"
          title="读取当前计划文件全文，发回会话让模型按正文执行（无需先打开文件）"
          @click="chatStore.requestExecutePlanFromSidebar()"
        >
          执行计划
        </el-button>
        <el-button
          size="small"
          type="primary"
          plain
          :disabled="isLoading"
          @click="chatStore.revealPlanInEditor()"
        >
          查看计划
        </el-button>
        <el-button
          size="small"
          text
          :disabled="isLoading"
          :title="PLAN_DISMISS_TITLE"
          @click="chatStore.dismissPlanInEditor()"
        >
          放弃计划
        </el-button>
      </div>
      <p class="plan-view-launch__hint">
        计划保存在 <code>.openclawPlan/</code>。「执行计划」可随时点击；若要在主编辑区修改正文，用「查看计划」。亦可用侧栏标题栏运行图标或命令「OpenClaw: 执行计划」。
      </p>
    </div>

    <div class="chat-input-container">
      <div
        v-if="pendingAttachedFiles.length || pendingSearchContextBlob"
        class="pending-context-bar"
      >
        <span class="pending-context-label">待发送上下文</span>
        <el-tag
          v-for="f in pendingAttachedFiles"
          :key="f.path"
          size="small"
          closable
          class="pending-tag"
          @close="chatStore.removePendingAttachment(f.path)"
        >
          {{ f.path || '(file)' }}
        </el-tag>
        <el-tag
          v-if="pendingSearchContextBlob"
          size="small"
          type="info"
          closable
          class="pending-tag"
          @close="chatStore.clearPendingSearchContext()"
        >
          工作区搜索
        </el-tag>
      </div>
      <div class="composer-surface">
        <div class="composer-options-row">
          <el-tooltip
            placement="top"
            :show-after="400"
            content="Agent：直接对话执行任务。Plan：有待执行时可随时「执行计划」或先「查看计划」编辑；执行后会自动切回 Agent 并带「落实计划」指令。「放弃计划」= 不执行并结束待办。有待执行时发消息=自动修订同文件；执行或放弃后再发=新建计划文件。模式会记住。"
          >
            <div
              class="composer-mode-switch"
              role="tablist"
              aria-label="Agent / Plan 模式"
              @click.stop
            >
              <button
                type="button"
                role="tab"
                :aria-selected="!planMode"
                class="mode-pill"
                :class="{ active: !planMode }"
                :disabled="isLoading"
                @click="chatStore.setPlanMode(false)"
              >
                Agent
              </button>
              <button
                type="button"
                role="tab"
                :aria-selected="planMode"
                class="mode-pill mode-pill--plan"
                :class="{ active: planMode }"
                :disabled="isLoading"
                @click="chatStore.setPlanMode(true)"
              >
                Plan
              </button>
            </div>
          </el-tooltip>
          <div v-if="currentSession" class="composer-model-controls">
            <span
              class="composer-field-label"
              title="本会话使用的模型；与 Gateway sessions.patch 同步"
              >模型</span
            >
            <el-select
              :model-value="sessionModelId"
              class="chat-model-select"
              size="small"
              filterable
              clearable
              allow-create
              default-first-option
              placeholder="默认（由 Gateway 决定）"
              :disabled="isLoading"
              @update:model-value="onSessionModelChange"
            >
              <el-option
                v-for="m in gatewayModels"
                :key="m.id"
                :label="modelOptionLabel(m)"
                :value="m.id"
              />
            </el-select>
            <el-tooltip
              placement="top"
              :show-after="300"
              :content="
                gatewayModelsLoading ? '正在拉取 models.list…' : '重新从 Gateway 拉取模型列表'
              "
            >
              <el-button
                class="composer-icon-btn"
                size="small"
                text
                :loading="gatewayModelsLoading"
                :disabled="gatewayModelsLoading"
                @click="chatStore.refreshGatewayModels()"
              >
                <el-icon><Refresh /></el-icon>
              </el-button>
            </el-tooltip>
            <el-tooltip
              v-if="gatewayModelsListError"
              placement="top"
              :content="gatewayModelsListError"
            >
              <span class="chat-model-err-dot" aria-label="模型列表不可用">!</span>
            </el-tooltip>
          </div>
        </div>
        <div class="chat-input-toolbar">
          <el-button
            size="small"
            text
            class="toolbar-link-btn"
            :disabled="isLoading"
            @click="chatStore.pickAttachedFiles()"
          >
            <el-icon class="toolbar-link-icon"><Paperclip /></el-icon>
            附加文件
          </el-button>
          <el-button
            size="small"
            text
            class="toolbar-link-btn"
            :disabled="isLoading"
            @click="chatStore.promptWorkspaceSearch()"
          >
            <el-icon class="toolbar-link-icon"><Search /></el-icon>
            工作区搜索
          </el-button>
        </div>
        <ChatInput
          :composer-mode="planMode ? 'plan' : 'agent'"
          :plan-revise="planMode && planInEditorPending"
          :streaming="isLoading"
          :pending-restore-text="pendingInputRestore"
          @send="handleSendMessage"
          @stop="chatStore.requestStopGeneration()"
          @restore-consumed="chatStore.clearPendingInputRestore()"
          :disabled="isLoading"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, nextTick, computed } from 'vue'
import { storeToRefs } from 'pinia'
import { useChatStore } from '../stores/chat'
import type { CodeBlock, Message } from '../types'
import ChatInput from './ChatInput.vue'
import { ElMessage } from '../utils/el-message-dismiss'
import { sendMessage } from '../utils/vscode'
import Prism from 'prismjs'
import 'prismjs/themes/prism-tomorrow.css'

const chatStore = useChatStore()
const {
  currentSession,
  isLoading,
  planMode,
  planInEditorPending,
  pendingAttachedFiles,
  pendingSearchContextBlob,
  pendingInputRestore,
  gatewayModels,
  gatewayModelsLoading,
  gatewayModelsListError
} = storeToRefs(chatStore)

const sessionModelId = computed(() => currentSession.value?.preferredModel ?? '')

function onSessionModelChange(v: string | number | boolean | undefined | null) {
  const s = typeof v === 'string' ? v : v != null ? String(v) : ''
  chatStore.setCurrentSessionModel(s)
}

function modelOptionLabel(m: { id: string; name: string; provider: string }) {
  const p = m.provider ? ` · ${m.provider}` : ''
  return `${m.name}${p}`
}
const messagesContainer = ref<HTMLElement>()

/** 悬停说明：「放弃计划」与侧栏「取消计划编辑」一致 */
const PLAN_DISMISS_TITLE =
  '不执行本次计划：关闭待办并收起计划标签；下次发 Plan 会新建文件（与侧栏「取消计划编辑」相同）'

const globalLoadingLabel = computed(() => {
  if (!planMode.value) return 'OpenClaw 正在思考…'
  if (planInEditorPending.value) return '正在修订计划…'
  return '正在生成计划…'
})

/** 流式进行时自动展开「过程」；结束后默认收起，避免长报告占满首屏 */
function shouldExpandProcess(message: Message): boolean {
  return message.role === 'assistant' && Boolean(message.streaming)
}

/** 已完成且超长助手回复折叠，减轻侧栏压迫感 */
const ASSISTANT_REPLY_FOLD_CHARS = 2200
function foldAssistantReply(message: Message): boolean {
  return (
    message.role === 'assistant' &&
    !message.streaming &&
    (message.content?.length ?? 0) >= ASSISTANT_REPLY_FOLD_CHARS
  )
}

function handleHeaderCommand(cmd: string) {
  if (cmd === 'clear') clearCurrentSession()
  else if (cmd === 'export') exportSession()
  else if (cmd === 'heuristicApply') chatStore.requestHeuristicApplyLastAssistant()
}

/** 距底部小于此值视为「在底部」，流式输出时才自动滚到底 */
const SCROLL_TAIL_THRESHOLD_PX = 80

function distanceFromBottom(el: HTMLElement): number {
  return el.scrollHeight - el.scrollTop - el.clientHeight
}

function isNearBottom(el: HTMLElement): boolean {
  return distanceFromBottom(el) <= SCROLL_TAIL_THRESHOLD_PX
}

/**
 * 用户是否在跟随最新内容：手动把滚动条往上拖后为 false，再滚回底部后为 true。
 * 程序设 scrollTop 也会触发 scroll，会重新变为 true。
 */
const stickToBottom = ref(true)

function onMessagesScroll() {
  const el = messagesContainer.value
  if (!el) return
  stickToBottom.value = isNearBottom(el)
}

/**
 * 只要已有「流式占位」助手气泡，就不再显示底部「正在思考」条，
 * 避免首条过程/正文到达时整条消失导致布局上下跳（抖动）。
 */
const showGlobalLoading = computed(() => {
  if (!isLoading.value) return false
  const msgs = currentSession.value?.messages
  if (msgs?.some((m) => m.role === 'assistant' && m.streaming)) return false
  return true
})

const streamScrollKey = computed(() => {
  const msgs = currentSession.value?.messages
  const s = msgs && [...msgs].reverse().find((m) => m.role === 'assistant' && m.streaming)
  if (!s) return ''
  const bodyLen =
    s.streamActivity?.reduce((acc, r) => acc + (r.body?.length ?? 0), 0) ?? 0
  return `${s.content?.length ?? 0}:${s.streamActivity?.length ?? 0}:${bodyLen}`
})

/** 流式阶段合并滚动：仅在用户仍「贴底」时跟随 */
let streamScrollTimer: ReturnType<typeof setTimeout> | null = null
function scrollStreamToBottom() {
  if (streamScrollTimer != null) clearTimeout(streamScrollTimer)
  streamScrollTimer = setTimeout(() => {
    streamScrollTimer = null
    void nextTick(() => {
      const el = messagesContainer.value
      if (!el || !stickToBottom.value) return
      el.scrollTop = el.scrollHeight
    })
  }, 140)
}

/** 本地刚点发送：强制跟到底部（不受此前 stick 状态影响） */
let pendingScrollAfterSend = false

// 新消息 / 换会话：高亮；仅贴底、换会话或刚发送时滚到底
watch(
  () => [currentSession.value?.messages.length, currentSession.value?.id] as const,
  async (newVal, oldVal) => {
    await nextTick()
    const el = messagesContainer.value
    if (el) {
      const idChanged = oldVal != null && newVal[1] !== oldVal[1]
      if (pendingScrollAfterSend || idChanged || stickToBottom.value) {
        el.scrollTop = el.scrollHeight
      }
      pendingScrollAfterSend = false
    }
    Prism.highlightAll()
  }
)

watch(streamScrollKey, () => {
  scrollStreamToBottom()
})

watch(isLoading, async (loading, wasLoading) => {
  if (wasLoading && !loading) {
    await nextTick()
    const el = messagesContainer.value
    if (el && stickToBottom.value) {
      el.scrollTop = el.scrollHeight
    }
    Prism.highlightAll()
  }
})

function handleSendMessage(text: string) {
  const t = text?.trim()
  if (!t) return
  pendingScrollAfterSend = true
  stickToBottom.value = true
  chatStore.sendMessageToOpenClaw(t)
}

function formatTime(timestamp: Date): string {
  const now = new Date()
  const diff = now.getTime() - timestamp.getTime()
  const minutes = Math.floor(diff / 60000)
  
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes}分钟前`
  if (minutes < 1440) return `${Math.floor(minutes / 60)}小时前`
  return timestamp.toLocaleDateString()
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

type MarkdownFencePiece =
  | { kind: 'text'; text: string }
  | { kind: 'fence'; lang: string; code: string }

/** 与扩展端 parseCodeBlocksFromContent 顺序一致：按正文中的 ``` 围栏切分 */
function parseMarkdownFences(raw: string): MarkdownFencePiece[] {
  if (!raw) return []
  const pieces: MarkdownFencePiece[] = []
  let last = 0
  const fence = /```([\w-]*)\s*\n([\s\S]*?)```/g
  let m: RegExpExecArray | null
  while ((m = fence.exec(raw)) !== null) {
    const before = raw.slice(last, m.index)
    if (before.trim()) pieces.push({ kind: 'text', text: before })
    const lang = (m[1] || 'text').replace(/\W/g, '') || 'text'
    pieces.push({ kind: 'fence', lang, code: m[2].replace(/\n$/, '') })
    last = m.index + m[0].length
  }
  const rest = raw.slice(last)
  if (rest.trim()) pieces.push({ kind: 'text', text: rest })
  return pieces
}

function messageHtml(message: Message): string {
  if (message.role === 'assistant') {
    return formatAssistantMarkdown(message.content, message.codeBlocks)
  }
  return formatActivityMarkdown(message.content)
}

/**
 * 助手消息：正文内只渲染一次围栏；在块末提供「复制」（与原先独立 codeBlocks 卡片等价，避免重复占屏）。
 */
function formatAssistantMarkdown(raw: string, codeBlocks?: CodeBlock[]): string {
  let fenceIdx = 0
  return parseMarkdownFences(raw)
    .map((p) => {
      if (p.kind === 'text') {
        return formatActivityMarkdownSegment(p.text)
      }
      const code = escapeHtml(p.code)
      const pre = `<pre class="stream-activity-pre"><code class="language-${p.lang}">${code}</code></pre>`
      const block = codeBlocks?.[fenceIdx]
      const idx = fenceIdx
      fenceIdx += 1
      if (!block) return pre
      const label = escapeHtml((block.language || p.lang || 'text').toUpperCase())
      const actions = `<div class="md-fence-actions" role="toolbar" aria-label="代码块操作"><span class="md-fence-lang">${label}</span><button type="button" class="md-fence-btn" data-code-action="copy" data-fence-idx="${idx}">复制</button><button type="button" class="md-fence-btn" data-code-action="insert" data-fence-idx="${idx}">插入光标</button><button type="button" class="md-fence-btn" data-code-action="replace" data-fence-idx="${idx}">替换选区</button></div>`
      return pre + actions
    })
    .join('')
}

/** 过程条 / 用户消息 Markdown：围栏代码块 + 与历史类似的行内强调（先抽代码块再 escape 正文） */
function formatActivityMarkdown(raw: string): string {
  return parseMarkdownFences(raw)
    .map((p) =>
      p.kind === 'text'
        ? formatActivityMarkdownSegment(p.text)
        : `<pre class="stream-activity-pre"><code class="language-${p.lang}">${escapeHtml(p.code)}</code></pre>`
    )
    .join('')
}

function formatActivityMarkdownSegment(s: string): string {
  let t = escapeHtml(s)
  t = t.replace(/^### (.+)$/gm, '<strong class="activity-md-h3">$1</strong>')
  t = t.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  t = t.replace(/\*(.+?)\*/g, '<em>$1</em>')
  t = t.replace(/`([^`]+)`/g, '<code>$1</code>')
  t = t.replace(/\n/g, '<br>')
  return t
}

function copyCode(code: string) {
  navigator.clipboard.writeText(code).then(() => {
    ElMessage.success('代码已复制到剪贴板')
  })
}

function onFenceActionClick(ev: MouseEvent, message: Message) {
  if (message.role !== 'assistant') return
  const target = ev.target as HTMLElement | null
  const btn = target?.closest?.('[data-code-action]') as HTMLElement | null
  if (!btn) return
  ev.preventDefault()
  const action = btn.getAttribute('data-code-action')
  const idx = Number(btn.getAttribute('data-fence-idx'))
  const block = message.codeBlocks?.[idx]
  if (!block || Number.isNaN(idx)) return
  if (action === 'copy') {
    copyCode(block.code)
    return
  }
  if (action === 'insert' || action === 'replace') {
    sendMessage('applyCodeBlock', { action, code: block.code })
  }
}

function clearCurrentSession() {
  if (currentSession.value) {
    currentSession.value.messages = []
  }
}

function exportSession() {
  if (!currentSession.value) return
  
  const content = currentSession.value.messages
    .map((msg: { role: string; timestamp: Date; content: string }) => `${msg.role === 'user' ? '用户' : '助手'} (${msg.timestamp.toLocaleString()}):\n${msg.content}`)
    .join('\n\n---\n\n')
  
  const blob = new Blob([content], { type: 'text/plain' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `openclaw-session-${currentSession.value.id}.txt`
  a.click()
  URL.revokeObjectURL(url)
}
</script>

<style scoped>
.chat-interface {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  padding: 0 var(--oc-pad-x, 12px) 12px;
}

.chat-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  margin: 0 calc(-1 * var(--oc-pad-x, 12px));
  padding: var(--oc-pad-y, 10px) var(--oc-pad-x, 12px);
  border-bottom: var(--oc-border, 1px solid var(--vscode-panel-border));
  background: var(
    --oc-chrome-header,
    var(--vscode-sideBarSectionHeader-background, var(--vscode-sideBar-background))
  );
}

.chat-title {
  margin: 0;
  min-width: 0;
  flex: 1;
  font-size: 13px;
  font-weight: 600;
  color: var(--vscode-editor-foreground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-header-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* 参考 Cursor Composer：Agent / Plan 分段切换 */
.composer-mode-switch {
  display: inline-flex;
  align-items: stretch;
  padding: 2px;
  border-radius: 6px;
  background: var(--vscode-input-background);
  border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
  gap: 2px;
}

.mode-pill {
  border: none;
  margin: 0;
  background: transparent;
  padding: 3px 10px;
  font-size: 11px;
  font-weight: 600;
  font-family: inherit;
  line-height: 1.3;
  border-radius: 4px;
  color: var(--vscode-descriptionForeground);
  cursor: pointer;
  transition: color 0.12s ease, background 0.12s ease;
}

.mode-pill:hover:not(:disabled) {
  color: var(--vscode-foreground);
}

.mode-pill:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.mode-pill.active {
  background: var(--vscode-toolbar-hoverBackground);
  color: var(--vscode-foreground);
}

.mode-pill--plan.active {
  color: var(--vscode-textLink-foreground);
}

.chat-header-dropdown {
  flex-shrink: 0;
}

.chat-header-menu-btn {
  padding: 4px 8px;
}

:deep(.dropdown-item-icon) {
  margin-right: 8px;
  vertical-align: middle;
}

.chat-messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  margin-top: var(--oc-gap, 8px);
  padding: 12px 14px;
  background: var(--oc-surface, var(--vscode-editor-background));
  border: var(--oc-border, 1px solid var(--vscode-panel-border));
  border-radius: var(--oc-radius, 8px);
  scroll-behavior: auto;
}

.chat-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 24px 16px;
  min-height: 120px;
  color: var(--vscode-descriptionForeground);
}

.chat-empty--muted {
  min-height: 80px;
}

.chat-empty-title {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--vscode-foreground);
}

.chat-empty-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  max-width: 260px;
}

.message {
  margin-bottom: 16px;
  display: flex;
  flex-direction: column;
  max-width: 100%;
  /* 窄侧栏 + flex：避免子项 min-width:auto 撑出整页横向滚动/裁切异常 */
  min-width: 0;
}

.message.user {
  align-items: flex-end;
}

.message.user .message-header {
  flex-direction: row-reverse;
}

.message.assistant {
  align-items: flex-start;
}

.message-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.msg-avatar {
  font-size: 11px !important;
  flex-shrink: 0;
  background: var(--vscode-badge-background) !important;
  color: var(--vscode-badge-foreground) !important;
}

.message.user .msg-avatar {
  background: var(--vscode-button-secondaryBackground, var(--vscode-button-background)) !important;
  color: var(--vscode-button-secondaryForeground, var(--vscode-button-foreground)) !important;
}

.message-time {
  font-size: 11px;
  color: var(--vscode-descriptionForeground);
}

.message-content {
  box-sizing: border-box;
  background: var(--vscode-textBlockQuote-background, var(--vscode-editor-inactiveSelectionBackground));
  border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
  border-radius: 8px;
  padding: 10px 12px;
  min-width: 0;
  /* 长行（含中文、无空格 URL 等）限制在气泡内，必要时横向滚动，避免绘到气泡外 */
  overflow-x: auto;
  overflow-y: visible;
}

.message.assistant .message-content {
  max-width: 100%;
  width: 100%;
}

.message.user .message-content {
  max-width: min(520px, 92%);
  width: auto;
}

.message-content--streaming {
  border-color: var(--vscode-focusBorder, var(--vscode-panel-border));
  /* 避免外层 box-shadow 每帧重绘加重「闪烁感」 */
}

.stream-wait-hint {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--vscode-descriptionForeground);
}

.stream-activity {
  margin: 0 0 10px;
  border-radius: 6px;
  background: var(--vscode-editor-inactiveSelectionBackground);
  border: 1px solid var(--vscode-panel-border);
  overflow: hidden;
}

.stream-activity-summary {
  cursor: pointer;
  list-style: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  font-size: 11px;
  color: var(--vscode-descriptionForeground);
  user-select: none;
}

.stream-activity-summary::-webkit-details-marker {
  display: none;
}

.stream-activity-chevron {
  display: inline-block;
  width: 0;
  height: 0;
  border-top: 5px solid transparent;
  border-bottom: 5px solid transparent;
  border-left: 6px solid var(--vscode-descriptionForeground);
  opacity: 0.85;
  transform: rotate(0deg);
  transition: transform 0.15s ease;
  flex-shrink: 0;
}

details.stream-activity[open] > .stream-activity-summary .stream-activity-chevron {
  transform: rotate(90deg);
}

.stream-activity-hint {
  margin-left: auto;
  font-size: 10px;
  opacity: 0.75;
  font-weight: 400;
}

.stream-activity-label {
  font-weight: 600;
  color: var(--vscode-foreground);
}

.stream-activity-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  font-size: 10px;
  background: var(--vscode-badge-background);
  color: var(--vscode-badge-foreground);
}

.stream-activity-list {
  margin: 0;
  padding: 0 10px 8px 26px;
  font-size: 11px;
  line-height: 1.45;
  color: var(--vscode-descriptionForeground);
  font-family: var(--vscode-editor-font-family);
}

.stream-activity-list li {
  margin: 2px 0;
}

.stream-activity-item {
  margin: 8px 0 12px;
}

.stream-activity-line {
  font-weight: 600;
  color: var(--vscode-foreground);
  margin-bottom: 4px;
}

.stream-activity-rich {
  font-size: 11px;
  line-height: 1.5;
  color: var(--vscode-editor-foreground);
}

.stream-activity-rich :deep(.activity-md-h3) {
  display: block;
  margin: 0 0 6px;
  font-size: 12px;
  font-weight: 600;
}

.stream-activity-rich :deep(code) {
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--vscode-textCodeBlock-background, rgba(127, 127, 127, 0.15));
  font-size: 10px;
}

.stream-activity-pre {
  margin: 6px 0 8px;
  padding: 8px 10px;
  overflow-x: auto;
  max-height: 280px;
  overflow-y: auto;
  border-radius: 4px;
  background: var(--vscode-textCodeBlock-background, var(--vscode-editor-inactiveSelectionBackground));
  border: 1px solid var(--vscode-panel-border);
  font-size: 10px;
  line-height: 1.4;
  max-width: 100%;
  box-sizing: border-box;
  /* 长行在块内横向滚动，不把整条消息撑出侧栏 */
}

.stream-activity-pre code {
  font-family: var(--vscode-editor-font-family);
  white-space: pre;
  /* 勿继承 .text-content 的 break-word，避免代码中间被硬断行 */
  word-break: normal;
  overflow-wrap: normal;
}

.stream-cursor {
  display: inline-block;
  width: 4px;
  height: 0.85em;
  margin-left: 3px;
  vertical-align: text-bottom;
  background: var(--vscode-textLink-foreground);
  border-radius: 1px;
  flex-shrink: 0;
  /* 仅光标自身做 opacity，减少整页合成层抖动 */
  animation: stream-cursor-blink 1.2s ease-in-out infinite;
  will-change: opacity;
}

@keyframes stream-cursor-blink {
  0%,
  45% {
    opacity: 1;
  }
  50%,
  95% {
    opacity: 0.25;
  }
  100% {
    opacity: 1;
  }
}

.message.user .message-content {
  background: var(--vscode-input-background);
  color: var(--vscode-input-foreground);
  border-color: var(--vscode-input-border, var(--vscode-panel-border));
}

.text-content {
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: normal;
  overflow-wrap: anywhere;
  line-break: auto;
  font-size: 13px;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}

/* 行内 code：避免整段撑出气泡；围栏内 pre code 保持不换行，由 .stream-activity-pre 横向滚动 */
.text-content :deep(code) {
  overflow-wrap: anywhere;
  word-break: break-all;
}

.text-content :deep(pre code) {
  word-break: normal;
  overflow-wrap: normal;
}

/* 超长已完成回复：默认折叠，侧栏先看到标题与后续消息 */
.assistant-reply-fold {
  margin: 0 0 4px;
  border-radius: 6px;
  border: 1px dashed var(--vscode-panel-border);
  background: var(--vscode-editor-background);
  overflow: hidden;
}

.assistant-reply-fold__summary {
  cursor: pointer;
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  padding: 8px 10px;
  font-size: 12px;
  user-select: none;
  color: var(--vscode-descriptionForeground);
}

.assistant-reply-fold__summary::-webkit-details-marker {
  display: none;
}

.assistant-reply-fold__chevron {
  display: inline-block;
  width: 0;
  height: 0;
  border-top: 5px solid transparent;
  border-bottom: 5px solid transparent;
  border-left: 6px solid var(--vscode-textLink-foreground);
  flex-shrink: 0;
  transition: transform 0.15s ease;
}

details.assistant-reply-fold[open] > .assistant-reply-fold__summary .assistant-reply-fold__chevron {
  transform: rotate(90deg);
}

.assistant-reply-fold__title {
  font-weight: 600;
  color: var(--vscode-foreground);
}

.assistant-reply-fold__meta {
  font-size: 11px;
  opacity: 0.9;
}

.assistant-reply-fold__body {
  padding: 0 10px 12px;
  max-height: min(65vh, 520px);
  overflow: auto;
  border-top: 1px solid var(--vscode-panel-border);
  background: var(--vscode-editor-background);
}

.assistant-reply-fold__body .text-content {
  padding-top: 10px;
}

/* v-html 注入的助手围栏操作条（复制），需 :deep */
.text-content :deep(.md-fence-actions) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 4px 0 10px;
  padding: 6px 10px;
  border-radius: 4px;
  border: 1px solid var(--vscode-panel-border);
  background: var(--vscode-editor-inactiveSelectionBackground);
}

.text-content :deep(.md-fence-lang) {
  font-size: 10px;
  font-weight: 600;
  color: var(--vscode-descriptionForeground);
  letter-spacing: 0.04em;
  margin-right: auto;
}

.text-content :deep(.md-fence-btn) {
  font-size: 11px;
  padding: 2px 10px;
  border-radius: 4px;
  border: 1px solid var(--vscode-button-secondaryBorder, var(--vscode-panel-border));
  background: var(--vscode-button-secondaryBackground, var(--vscode-editor-background));
  color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
  cursor: pointer;
}

.text-content :deep(.md-fence-btn:hover) {
  background: var(--vscode-list-hoverBackground, rgba(127, 127, 127, 0.2));
}

.loading-message {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  color: var(--vscode-descriptionForeground);
  font-size: 11px;
  flex-wrap: wrap;
}

.loading-message-stop {
  margin-left: auto;
}

/* 有待执行计划：输入框上方快捷操作（与视图标题栏「执行计划」命令等价） */
.plan-view-launch {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  margin-top: var(--oc-gap, 8px);
  padding: 10px 12px;
  border: var(--oc-border, 1px solid var(--vscode-panel-border));
  border-radius: var(--oc-radius, 8px);
  background: var(--oc-surface, var(--vscode-editor-background));
}

.plan-view-launch__row {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 8px;
}

.plan-view-launch__hint {
  margin: 0;
  padding: 0 4px;
  font-size: 11px;
  line-height: 1.45;
  color: var(--vscode-descriptionForeground);
  text-align: center;
}

.plan-view-launch__hint code {
  font-size: 10px;
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--vscode-textCodeBlock-background, rgba(127, 127, 127, 0.15));
}

.pending-context-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  font-size: 11px;
  color: var(--vscode-descriptionForeground);
  border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
  background: var(--oc-chrome, var(--vscode-sideBar-background));
}

.pending-context-label {
  flex-shrink: 0;
  font-weight: 600;
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  opacity: 0.85;
}

.pending-tag {
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.composer-surface {
  padding: 10px 12px 12px;
  background: var(--oc-chrome, var(--vscode-sideBar-background));
}

.composer-options-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}

.composer-model-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
}

.composer-field-label {
  flex-shrink: 0;
  width: 2.25em;
  font-size: 11px;
  font-weight: 600;
  color: var(--vscode-descriptionForeground);
  user-select: none;
}

.chat-model-select {
  min-width: 0;
  flex: 1 1 140px;
  max-width: min(100%, 320px);
}

.chat-model-select :deep(.el-input__wrapper) {
  background-color: var(--vscode-input-background) !important;
  box-shadow: 0 0 0 1px var(--vscode-input-border, var(--vscode-panel-border)) inset !important;
}

.chat-model-select :deep(.el-input__wrapper:hover) {
  box-shadow: 0 0 0 1px var(--vscode-focusBorder, var(--vscode-input-border)) inset !important;
}

.chat-model-select :deep(.el-input__inner) {
  color: var(--vscode-input-foreground);
}

.composer-icon-btn {
  flex-shrink: 0;
  padding: 4px !important;
  min-height: 28px;
}

.chat-model-err-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border-radius: 50%;
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
  cursor: default;
  color: #fff;
  background: var(--vscode-errorForeground, #f14c4c);
}

.chat-input-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  margin-bottom: 6px;
  padding-bottom: 2px;
  border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
}

.toolbar-link-btn {
  padding: 2px 8px !important;
  font-size: 12px;
}

.toolbar-link-icon {
  margin-right: 4px;
  font-size: 14px;
  vertical-align: -2px;
}

.chat-input-container {
  flex-shrink: 0;
  margin-top: var(--oc-gap, 8px);
  border: var(--oc-border, 1px solid var(--vscode-panel-border));
  border-radius: var(--oc-radius, 8px);
  background: var(--oc-chrome, var(--vscode-sideBar-background));
  overflow: hidden;
}
</style>