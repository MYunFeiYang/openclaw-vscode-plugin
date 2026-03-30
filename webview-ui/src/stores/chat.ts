import { defineStore } from 'pinia'
import { ref, nextTick } from 'vue'
import { Message, Session, ChatResponse, CodeBlock, type VSCodeMessage } from '../types'
import { sendMessage, onMessage } from '../utils/vscode'
import { notifyAssistantStreamEnded } from '../utils/chatMarkdown'
import { ElMessage } from '../utils/el-message-dismiss'
import { ElMessageBox } from 'element-plus'
import {
  extractFirstUserHintFromMessages,
  formatSessionListTitle,
  parseGatewayDateInput,
  sanitizeHintForSessionTitle,
  truncateHint
} from '../utils/sessionDisplay'
import { buildConversationSummaryLabel } from '../utils/sessionSummaryLabel'

export type MainTab = 'sessions' | 'chat' | 'settings'

/** 自底向上查找当前处于流式中的助手消息下标 */
function indexOfStreamingAssistant(messages: Message[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant' && messages[i].streaming) return i
  }
  return -1
}

function indexOfLastUserBefore(messages: Message[], beforeIndex: number): number {
  for (let i = beforeIndex - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return i
  }
  return -1
}

export const useChatStore = defineStore('chat', () => {
  const sessions = ref<Session[]>([])
  const currentSession = ref<Session | null>(null)
  const isLoading = ref(false)
  const workspaceFiles = ref<string[]>([])
  const activeMainTab = ref<MainTab>('chat')
  /** Gateway 已连接且拉取过列表（或空列表也算一次结果） */
  const gatewaySyncDone = ref(false)
  /** Plan 模式：发消息时注入「先计划、少执行」指令；关则为 Agent 对话（持久化在扩展 globalState） */
  const planMode = ref(false)
  /** Plan 回复结束后扩展已在主编辑区打开草稿（由 planEditorOpened / planEditorDismissed 同步） */
  const planInEditorPending = ref(false)
  /** 随下一条 sendMessage 注入的附加文件（扩展读取后回填） */
  const pendingAttachedFiles = ref<Array<{ path: string; content: string }>>([])
  /** 随下一条消息注入的「工作区搜索」system 片段 */
  const pendingSearchContextBlob = ref('')
  /** Gateway models.list（聊天条下拉） */
  const gatewayModels = ref<Array<{ id: string; name: string; provider: string }>>([])
  const gatewayModelsListError = ref<string | null>(null)
  const gatewayModelsLoading = ref(false)
  /** Gateway agents.list（会话列表「新建」旁智能体下拉） */
  const gatewayAgents = ref<Array<{ id: string; name: string; workspace?: string }>>([])
  const gatewayAgentsDefaultId = ref('')
  const gatewayAgentsListError = ref<string | null>(null)
  const gatewayAgentsLoading = ref(false)
  /** 扩展 globalState：下次点「新建」时 `sessions.create` 的 agentId（与当前聊天会话无关） */
  const nextNewSessionAgentId = ref('')
  /** 停止生成后回填输入框；由 ChatInput 消费后清空 */
  const pendingInputRestore = ref<string | null>(null)
  /** 本条发送是否会在流式结束后弹出计划预览 */
  let awaitingPlanReviewAfterReply = false
  /** 流式结束后写计划时是否覆盖当前待执行文件（尚未执行 = 修订同文件） */
  let nextPlanOpenReplacePending = false

  /** 用于 .openclawPlan 下新文件名的可读片段 */
  function buildPlanFileLabel(s: Session): string {
    for (let i = s.messages.length - 1; i >= 0; i--) {
      if (s.messages[i].role !== 'user') continue
      const cleaned = sanitizeHintForSessionTitle(s.messages[i].content)
      if (cleaned) return truncateHint(cleaned, 44)
      break
    }
    const hint = extractFirstUserHintFromMessages(s.messages)
    if (hint) return truncateHint(hint, 44)
    const ttl = sanitizeHintForSessionTitle(s.title || '')
    if (ttl) return truncateHint(ttl, 44)
    return ''
  }

  function setActiveMainTab(tab: MainTab) {
    activeMainTab.value = tab
  }

  function refreshSessionDisplayTitle(s: Session) {
    const hint = extractFirstUserHintFromMessages(s.messages)
    s.title = formatSessionListTitle({
      key: s.gatewaySessionKey,
      title: s.gatewayListTitle,
      updatedAt: s.updatedAt.toISOString(),
      preview: s.gatewayListPreview,
      contentHint: hint,
      persistedSummary: s.persistedSummary
    })
  }

  /** 根据当前消息生成总结并发扩展持久化（与扩展内算法一致） */
  function maybePersistSessionSummary(s: Session) {
    const label = buildConversationSummaryLabel(s.messages)
    if (!label) return
    if (label === s.persistedSummary) return
    sendMessage('persistSessionSummary', { gatewaySessionKey: s.gatewaySessionKey, label })
  }

  function sessionFromGatewayRow(row: {
    key: string
    title?: string
    updatedAt?: string
    canDelete?: boolean
    preview?: string
    persistedSummary?: string
    /** 扩展合并 Gateway list + memento；空串表示无模型 */
    model?: string
    agent?: string
  }): Session {
    const updatedAt = row.updatedAt ? new Date(row.updatedAt) : new Date()
    const modelTrim =
      typeof row.model === 'string' ? row.model.trim() : ''
    const agentTrim = typeof row.agent === 'string' ? row.agent.trim() : ''
    const sess: Session = {
      id: row.key,
      gatewaySessionKey: row.key,
      gatewayListTitle: row.title,
      gatewayListPreview: row.preview,
      persistedSummary: row.persistedSummary,
      title: '',
      messages: [],
      createdAt: new Date(),
      updatedAt,
      historyLoaded: false,
      canDelete: row.canDelete === true,
      ...(modelTrim ? { preferredModel: modelTrim } : {}),
      ...(agentTrim ? { preferredAgentId: agentTrim } : {})
    }
    sess.title = formatSessionListTitle({
      key: row.key,
      title: row.title,
      updatedAt: row.updatedAt,
      preview: row.preview,
      persistedSummary: row.persistedSummary
    })
    return sess
  }

  function applyGatewaySessionList(
    rows: Array<{
      key: string
      title?: string
      updatedAt?: string
      canDelete?: boolean
      preview?: string
      persistedSummary?: string
      model?: string
      agent?: string
    }>,
    preferKey?: string | null
  ) {
    let rowsIn = rows
    const want =
      preferKey != null && String(preferKey).length > 0 ? String(preferKey) : ''
    if (want && !rowsIn.some((r) => r.key === want)) {
      rowsIn = [
        {
          key: want,
          title: '新会话',
          updatedAt: new Date().toISOString(),
          canDelete: false,
          model: '',
          agent: ''
        },
        ...rowsIn
      ]
    }
    const mapped = rowsIn.map(sessionFromGatewayRow)
    sessions.value = mapped
    if (mapped.length === 0) {
      dismissPlanInEditor()
      currentSession.value = null
      return
    }
    let pick =
      want ? mapped.find((s) => s.gatewaySessionKey === want) : undefined
    if (!pick && !want && currentSession.value) {
      pick = mapped.find((s) => s.gatewaySessionKey === currentSession.value!.gatewaySessionKey)
    }
    const prevKey = currentSession.value?.gatewaySessionKey
    currentSession.value = pick ?? mapped[0]
    if (prevKey !== currentSession.value?.gatewaySessionKey) {
      dismissPlanInEditor()
    }
    void loadHistoryForCurrent()
    const sel = currentSession.value
    if (sel) {
      sendMessage('rememberGatewaySession', { gatewaySessionKey: sel.gatewaySessionKey })
    }
  }

  async function loadHistoryForCurrent() {
    const s = currentSession.value
    if (!s || s.historyLoaded) return
    sendMessage('loadGatewayHistory', { gatewaySessionKey: s.gatewaySessionKey })
  }

  function mergeHistory(
    gatewaySessionKey: string,
    items: Array<{ role: 'user' | 'assistant'; content: string; timestamp: string }>
  ) {
    const s = sessions.value.find((x) => x.gatewaySessionKey === gatewaySessionKey)
    if (!s) return
    s.messages = items.map((m, i) => ({
      id: `gw-${gatewaySessionKey}-${i}-${m.timestamp}`,
      role: m.role,
      content: m.content,
      timestamp: parseGatewayDateInput(m.timestamp) ?? new Date()
    }))
    s.historyLoaded = true
    refreshSessionDisplayTitle(s)
    maybePersistSessionSummary(s)
    if (currentSession.value?.gatewaySessionKey === gatewaySessionKey) {
      currentSession.value = s
    }
  }

  // 初始化
  function init() {
    onMessage((message) => {
      switch (message.type) {
        case 'response':
          handleResponse(message.data)
          break
        case 'error':
          handleError(message.message || 'Unknown error')
          break
        case 'workspaceFiles':
          workspaceFiles.value = message.files || []
          break
        case 'config':
          if (typeof message.planMode === 'boolean') {
            planMode.value = message.planMode
          }
          break
        case 'gatewayModelsList': {
          gatewayModelsLoading.value = false
          gatewayModels.value = Array.isArray(message.models)
            ? (message.models as Array<{ id: string; name: string; provider: string }>).filter(
                (x) => x && typeof x.id === 'string'
              )
            : []
          if (
            Object.prototype.hasOwnProperty.call(message, 'modelsListError') &&
            typeof message.modelsListError === 'string' &&
            message.modelsListError.trim()
          ) {
            gatewayModelsListError.value = message.modelsListError.trim()
          } else {
            gatewayModelsListError.value = null
          }
          break
        }
        case 'gatewayAgentsList': {
          gatewayAgentsLoading.value = false
          gatewayAgents.value = Array.isArray(message.agents)
            ? (message.agents as Array<{ id: string; name: string; workspace?: string }>).filter(
                (x) => x && typeof x.id === 'string'
              )
            : []
          gatewayAgentsDefaultId.value =
            typeof message.defaultAgentId === 'string' ? message.defaultAgentId.trim() : ''
          if (
            Object.prototype.hasOwnProperty.call(message, 'agentsListError') &&
            typeof message.agentsListError === 'string' &&
            message.agentsListError.trim()
          ) {
            gatewayAgentsListError.value = message.agentsListError.trim()
          } else {
            gatewayAgentsListError.value = null
          }
          break
        }
        case 'sessionModel': {
          const key =
            typeof message.gatewaySessionKey === 'string' ? message.gatewaySessionKey.trim() : ''
          const raw = typeof message.chatModel === 'string' ? message.chatModel : ''
          const val = raw.trim()
          if (!key) break
          for (const s of sessions.value) {
            if (s.gatewaySessionKey !== key) continue
            if (val) s.preferredModel = val
            else delete s.preferredModel
          }
          if (currentSession.value?.gatewaySessionKey === key) {
            const cur = currentSession.value
            if (val) cur.preferredModel = val
            else delete cur.preferredModel
          }
          break
        }
        case 'sessionAgent': {
          const key =
            typeof message.gatewaySessionKey === 'string' ? message.gatewaySessionKey.trim() : ''
          const raw = typeof message.agentId === 'string' ? message.agentId : ''
          const val = raw.trim()
          if (!key) break
          for (const s of sessions.value) {
            if (s.gatewaySessionKey !== key) continue
            if (val) s.preferredAgentId = val
            else delete s.preferredAgentId
          }
          if (currentSession.value?.gatewaySessionKey === key) {
            const cur = currentSession.value
            if (val) cur.preferredAgentId = val
            else delete cur.preferredAgentId
          }
          break
        }
        case 'nextSessionAgent': {
          const raw = typeof message.agentId === 'string' ? message.agentId : ''
          nextNewSessionAgentId.value = raw.trim()
          break
        }
        case 'extensionToast': {
          const text =
            typeof message.message === 'string' && message.message.trim()
              ? message.message.trim()
              : ''
          if (!text) break
          const level = message.level
          if (level === 'success') ElMessage.success(text)
          else if (level === 'warning') ElMessage.warning(text)
          else if (level === 'error') ElMessage.error(text)
          else ElMessage.info(text)
          break
        }
        case 'codeBlockApplyResult': {
          const ok = message.success === true
          const msg =
            typeof message.message === 'string' && message.message.trim()
              ? message.message.trim()
              : ok
                ? '已应用'
                : '应用失败'
          if (ok) ElMessage.success(msg)
          else ElMessage.error(msg)
          break
        }
        case 'attachedFilesPicked': {
          if (typeof message.error === 'string' && message.error.trim()) {
            ElMessage.error(message.error)
            break
          }
          const files = Array.isArray(message.files)
            ? (message.files as Array<{ path?: string; content?: string }>)
            : []
          for (const f of files) {
            const p = typeof f.path === 'string' ? f.path : ''
            const c = typeof f.content === 'string' ? f.content : ''
            if (!p && !c) continue
            const i = pendingAttachedFiles.value.findIndex((x) => x.path === p)
            if (i >= 0) pendingAttachedFiles.value.splice(i, 1, { path: p, content: c })
            else pendingAttachedFiles.value.push({ path: p, content: c })
          }
          if (files.length) ElMessage.success(`已附加 ${files.length} 个文件（随下一条消息发送）`)
          break
        }
        case 'workspaceSearchContextPicked': {
          if (typeof message.error === 'string' && message.error.trim()) {
            ElMessage.error(message.error)
            break
          }
          const blob = typeof message.text === 'string' ? message.text : ''
          if (blob.trim()) {
            pendingSearchContextBlob.value = blob
            ElMessage.success('已附加工作区搜索上下文到下一条消息')
          }
          break
        }
        case 'selectTab':
          if (message.tab === 'sessions' || message.tab === 'chat' || message.tab === 'settings') {
            setActiveMainTab(message.tab)
          }
          break
        case 'gatewaySessionsRestored': {
          gatewaySyncDone.value = true
          const err = message.error
          if (err) {
            ElMessage.warning(`同步 Gateway 会话失败: ${err}`)
          }
          const list = Array.isArray(message.sessions) ? message.sessions : []
          const hasExplicitPrefer =
            Object.prototype.hasOwnProperty.call(message, 'preferSessionKey') &&
            message.preferSessionKey != null &&
            String(message.preferSessionKey).length > 0
          const prefer = hasExplicitPrefer
            ? String(message.preferSessionKey)
            : currentSession.value?.gatewaySessionKey
          applyGatewaySessionList(list, prefer)
          break
        }
        case 'gatewayHistoryRestored': {
          const key = message.gatewaySessionKey ?? ''
          if (message.error) {
            ElMessage.warning(`加载历史失败: ${message.error}`)
          }
          const items = Array.isArray(message.messages) ? message.messages : []
          mergeHistory(key, items)
          break
        }
        case 'sessionPersistedLabel': {
          const key = typeof message.gatewaySessionKey === 'string' ? message.gatewaySessionKey : ''
          const label = typeof message.label === 'string' ? message.label : ''
          if (!key || !label) break
          const s = sessions.value.find((x) => x.gatewaySessionKey === key)
          if (s) {
            s.persistedSummary = label
            refreshSessionDisplayTitle(s)
            if (currentSession.value?.gatewaySessionKey === key) {
              currentSession.value = s
            }
          }
          break
        }
        case 'gatewaySessionCreated': {
          if (message.error) {
            ElMessage.error(`新建会话失败: ${message.error}`)
          }
          break
        }
        case 'gatewaySessionDeleted': {
          if (message.error) {
            ElMessage.error(`删除会话失败: ${message.error}`)
          }
          break
        }
        case 'gatewayDisconnected': {
          sessions.value = []
          currentSession.value = null
          gatewaySyncDone.value = false
          isLoading.value = false
          planInEditorPending.value = false
          awaitingPlanReviewAfterReply = false
          nextPlanOpenReplacePending = false
          gatewayModels.value = []
          gatewayModelsListError.value = null
          gatewayModelsLoading.value = false
          gatewayAgents.value = []
          gatewayAgentsDefaultId.value = ''
          gatewayAgentsListError.value = null
          gatewayAgentsLoading.value = false
          ElMessage.info('已断开 OpenClaw，会话列表已清空（Gateway 上数据仍在）。')
          break
        }
        case 'planEditorOpened': {
          planInEditorPending.value = true
          break
        }
        case 'planEditorDismissed': {
          planInEditorPending.value = false
          break
        }
        case 'planEditorExecute': {
          void handlePlanEditorExecute(message)
          break
        }
        case 'planEditorOpenFailed': {
          planInEditorPending.value = false
          const r = typeof message.reason === 'string' ? message.reason : 'unknown'
          if (r === 'noWorkspace') {
            ElMessage.warning(
              '请先打开包含项目的文件夹工作区，以便将计划保存到 .openclawPlan/ 目录。'
            )
          } else {
            ElMessage.error(`无法保存计划：${r}`)
          }
          break
        }
        case 'chatStreamDelta': {
          applyChatStreamDelta(typeof message.text === 'string' ? message.text : '')
          break
        }
        case 'chatStreamActivity': {
          const line = typeof message.line === 'string' ? message.line : ''
          const kind = typeof message.kind === 'string' ? message.kind : 'tool'
          const body = typeof message.body === 'string' && message.body.trim() ? message.body : undefined
          if (line) appendChatStreamActivity(kind, line, body)
          break
        }
        case 'chatStreamDone': {
          finalizeChatStream(
            typeof message.text === 'string' ? message.text : '',
            Array.isArray(message.codeBlocks) ? (message.codeBlocks as CodeBlock[]) : []
          )
          break
        }
        case 'chatStreamStopped':
          finalizeChatStreamStopped()
          break
        case 'extensionSubmittedChat': {
          const t = typeof message.text === 'string' ? message.text.trim() : ''
          if (t) void sendMessageToOpenClaw(t)
          break
        }
      }
    })

    sendMessage('syncGatewaySessions')
    sendMessage('getConfig')
    gatewayModelsLoading.value = true
    sendMessage('fetchGatewayModels')
    gatewayAgentsLoading.value = true
    sendMessage('fetchGatewayAgents')
    sendMessage('fetchNextSessionAgent')
  }

  function refreshGatewayModels() {
    gatewayModelsLoading.value = true
    gatewayModelsListError.value = null
    sendMessage('fetchGatewayModels')
  }

  function refreshGatewayAgents() {
    gatewayAgentsLoading.value = true
    gatewayAgentsListError.value = null
    sendMessage('fetchGatewayAgents')
  }

  function setCurrentSessionModel(modelId: string) {
    const s = currentSession.value
    if (!s) return
    const m = typeof modelId === 'string' ? modelId.trim() : ''
    if (m) s.preferredModel = m
    else delete s.preferredModel
    sendMessage('setSessionModel', { gatewaySessionKey: s.gatewaySessionKey, chatModel: m })
  }

  /** 侧栏「新建」旁智能体：写入扩展 globalState，下次 `sessions.create` 使用 */
  function setNextNewSessionAgent(agentId: string) {
    const a = typeof agentId === 'string' ? agentId.trim() : ''
    nextNewSessionAgentId.value = a
    sendMessage('setNextSessionAgent', { agentId: a })
  }

  function setPlanMode(on: boolean) {
    const v = Boolean(on)
    planMode.value = v
    sendMessage('setChatPlanMode', { value: v })
  }

  /** 新建 Gateway 会话：用「新建」旁所选智能体调用 `sessions.create` */
  function createNewSession() {
    const agentId = nextNewSessionAgentId.value.trim()
    sendMessage('createGatewaySession', {
      label: 'OpenClaw VS Code',
      ...(agentId ? { agentId } : {})
    })
  }

  function createNewSessionAndOpenChat() {
    createNewSession()
    setActiveMainTab('chat')
  }

  /** 替换整条 streaming 助手消息，避免 Pinia/Vue 深嵌套赋值不刷新 */
  function patchStreamingAssistant(patch: Partial<Message>) {
    const s = currentSession.value
    if (!s?.messages?.length) return
    const idx = indexOfStreamingAssistant(s.messages)
    if (idx < 0) return
    const cur = s.messages[idx]
    s.messages[idx] = { ...cur, ...patch }
  }

  function applyChatStreamDelta(text: string) {
    patchStreamingAssistant({ content: text })
  }

  const MAX_STREAM_ACTIVITY = 72
  function appendChatStreamActivity(kind: string, line: string, body?: string) {
    const s = currentSession.value
    if (!s?.messages?.length) return
    const idx = indexOfStreamingAssistant(s.messages)
    if (idx < 0) return
    const cur = s.messages[idx]
    const next = [
      ...(cur.streamActivity || []),
      { kind, line, at: Date.now(), ...(body ? { body } : {}) }
    ]
    if (next.length > MAX_STREAM_ACTIVITY) {
      next.splice(0, next.length - MAX_STREAM_ACTIVITY)
    }
    s.messages[idx] = { ...cur, streamActivity: next }
  }

  function finalizeChatStream(text: string, codeBlocks: CodeBlock[]) {
    isLoading.value = false
    if (!currentSession.value) return

    const s = currentSession.value
    const idx = indexOfStreamingAssistant(s.messages)
    if (idx >= 0) {
      const cur = s.messages[idx]
      const endedId = cur.id
      s.messages[idx] = {
        ...cur,
        content: text,
        codeBlocks: codeBlocks.length ? codeBlocks : undefined,
        streaming: false
      }
      notifyAssistantStreamEnded(endedId)
    } else {
      s.messages.push({
        id: `asst-${Date.now()}`,
        role: 'assistant',
        content: text,
        timestamp: new Date(),
        codeBlocks: codeBlocks.length ? codeBlocks : undefined
      })
    }
    s.updatedAt = new Date()
    refreshSessionDisplayTitle(s)
    maybePersistSessionSummary(s)

    const shouldOpenPlanReview = awaitingPlanReviewAfterReply
    awaitingPlanReviewAfterReply = false
    if (shouldOpenPlanReview && text.trim()) {
      const replacePending = nextPlanOpenReplacePending
      nextPlanOpenReplacePending = false
      const planLabel = buildPlanFileLabel(s)
      sendMessage('openPlanInEditor', {
        text,
        gatewaySessionKey: s.gatewaySessionKey,
        replacePending,
        planLabel
      })
    } else {
      nextPlanOpenReplacePending = false
    }
  }

  /**
   * 用户点击「停止」或 Gateway 以 aborted 终态结束：从侧栏会话中移除本轮（最后一条 user + 其后的 streaming assistant），
   * 将用户原文回填输入框以便修改后重发；更早消息不受影响。不打开计划编辑器。
   * 若无 stream 中助手（例如已先收到 chatStreamDone），则静默忽略，避免重复 toast。
   */
  function finalizeChatStreamStopped() {
    isLoading.value = false
    awaitingPlanReviewAfterReply = false
    nextPlanOpenReplacePending = false

    if (!currentSession.value) return

    const s = currentSession.value
    const idx = indexOfStreamingAssistant(s.messages)
    if (idx < 0) return

    const userIdx = indexOfLastUserBefore(s.messages, idx)
    const userText =
      userIdx >= 0 && typeof s.messages[userIdx].content === 'string'
        ? s.messages[userIdx].content
        : ''
    if (userIdx >= 0) {
      s.messages.splice(userIdx, idx - userIdx + 1)
    } else {
      s.messages.splice(idx, 1)
    }
    /** 等 isLoading→false 先渲染完，再填回显，避免 el-input 在 disabled 时丢弃 v-model 更新 */
    if (userText.trim()) {
      void nextTick(() => {
        pendingInputRestore.value = userText
      })
    }
    s.updatedAt = new Date()
    refreshSessionDisplayTitle(s)
    maybePersistSessionSummary(s)
    ElMessage.info('已停止生成')
  }

  function clearPendingInputRestore() {
    pendingInputRestore.value = null
  }

  function requestStopGeneration() {
    if (!isLoading.value) return
    sendMessage('stopChatGeneration')
  }

  /** 通知扩展关闭计划标签（用户取消 / 切会话 / 发新消息前会先关旧计划） */
  function dismissPlanInEditor() {
    planInEditorPending.value = false
    sendMessage('dismissPlanFromWebview')
  }

  async function continueWithPlanBody(body: string) {
    const t = body.trim()
    if (!t) {
      ElMessage.warning('计划内容为空。')
      return
    }
    await sendMessageToOpenClaw(
      `请按以下计划执行（以下为用户在编辑器中确认或编辑后的正文，请严格照此落实）：\n\n${t}`,
      { skipPlanInject: true, planExecutionPhase: true }
    )
  }

  async function handlePlanEditorExecute(message: VSCodeMessage) {
    const body = typeof message.body === 'string' ? message.body : ''
    const key = typeof message.gatewaySessionKey === 'string' ? message.gatewaySessionKey : ''
    planInEditorPending.value = false
    if (!currentSession.value || currentSession.value.gatewaySessionKey !== key) {
      ElMessage.warning('会话已切换，未发送执行请求。请在当前会话重新生成计划。')
      return
    }
    await continueWithPlanBody(body)
  }

  /** 侧栏按钮：请扩展从编辑区读入全文再回传 planEditorExecute */
  function requestExecutePlanFromSidebar() {
    sendMessage('executePlanFromWebview')
  }

  /** 侧栏「查看计划」：打开当前待执行计划（扩展端直接 reveal，多条历史时仍可能 QuickPick） */
  function revealPlanInEditor() {
    const key = currentSession.value?.gatewaySessionKey ?? ''
    sendMessage('revealPlanInEditor', { gatewaySessionKey: key })
  }

  async function sendMessageToOpenClaw(
    text: string,
    opts?: { skipPlanInject?: boolean; planExecutionPhase?: boolean }
  ) {
    if (!currentSession.value) {
      ElMessage.warning('请先选择或新建一个 Gateway 会话')
      return
    }

    const injectPlan = planMode.value && !opts?.skipPlanInject
    /** 有待执行且未点执行/取消 → 本条视为修订当前计划；执行后 pending 已清 → 新建文件 */
    const isPlanRevise = injectPlan && planInEditorPending.value

    if (!opts?.skipPlanInject) {
      if (!isPlanRevise) {
        planInEditorPending.value = false
        sendMessage('dismissPlanFromWebview')
      }
    }

    awaitingPlanReviewAfterReply = injectPlan
    nextPlanOpenReplacePending = isPlanRevise

    const userMessage: Message = {
      id: Date.now().toString(),
      role: 'user',
      content: text,
      timestamp: new Date()
    }
    currentSession.value.messages.push(userMessage)
    currentSession.value.messages.push({
      id: `asst-stream-${Date.now()}`,
      role: 'assistant',
      content: '',
      timestamp: new Date(),
      streaming: true,
      streamActivity: []
    })
    currentSession.value.updatedAt = new Date()
    refreshSessionDisplayTitle(currentSession.value)
    maybePersistSessionSummary(currentSession.value)

    isLoading.value = true

    const modelSend = (currentSession.value.preferredModel ?? '').trim()

    sendMessage('sendMessage', {
      text,
      gatewaySessionKey: currentSession.value.gatewaySessionKey,
      planMode: injectPlan,
      ...(injectPlan && isPlanRevise ? { planRevise: true } : {}),
      ...(opts?.planExecutionPhase ? { planExecutionPhase: true } : {}),
      ...(modelSend ? { chatModel: modelSend } : {}),
      ...(pendingAttachedFiles.value.length > 0
        ? {
            attachedFiles: pendingAttachedFiles.value.map((x) => ({
              path: x.path,
              content: x.content
            }))
          }
        : {}),
      ...(pendingSearchContextBlob.value.trim()
        ? { searchContextBlob: pendingSearchContextBlob.value }
        : {})
    })

    pendingAttachedFiles.value = []
    pendingSearchContextBlob.value = ''

    /** 执行计划后切回 Agent，避免下一条仍带「先计划」预期；扩展 globalState 与 UI 同步 */
    if (opts?.planExecutionPhase) {
      setPlanMode(false)
    }
  }

  function handleResponse(response: ChatResponse) {
    isLoading.value = false

    if (!currentSession.value) return

    const assistantMessage: Message = {
      id: (Date.now() + 1).toString(),
      role: 'assistant',
      content: response.text,
      timestamp: new Date(),
      codeBlocks: response.codeBlocks
    }

    currentSession.value.messages.push(assistantMessage)
    currentSession.value.updatedAt = new Date()
    refreshSessionDisplayTitle(currentSession.value)
    maybePersistSessionSummary(currentSession.value)

    const shouldOpen = awaitingPlanReviewAfterReply
    awaitingPlanReviewAfterReply = false
    if (shouldOpen && response.text?.trim()) {
      const replacePending = nextPlanOpenReplacePending
      nextPlanOpenReplacePending = false
      const planLabel = buildPlanFileLabel(currentSession.value)
      sendMessage('openPlanInEditor', {
        text: response.text,
        gatewaySessionKey: currentSession.value.gatewaySessionKey,
        replacePending,
        planLabel
      })
    } else {
      nextPlanOpenReplacePending = false
    }
  }

  function handleError(error: string) {
    isLoading.value = false
    awaitingPlanReviewAfterReply = false
    nextPlanOpenReplacePending = false

    const errText = typeof error === 'string' ? error.trim() : String(error)
    /** 错误提示由扩展主进程 `showErrorMessage` 弹出；此处只更新气泡，避免侧栏内 ElMessage 不可见 */

    if (!currentSession.value) return

    const s = currentSession.value
    const idx = indexOfStreamingAssistant(s.messages)
    if (idx >= 0) {
      const cur = s.messages[idx]
      const content =
        cur.content.trim().length > 0
          ? `${cur.content}\n\n---\n\n⚠️ ${errText}`
          : `抱歉，出现了错误: ${errText}`
      const endedId = cur.id
      s.messages[idx] = { ...cur, streaming: false, content }
      notifyAssistantStreamEnded(endedId)
      return
    }

    s.messages.push({
      id: (Date.now() + 1).toString(),
      role: 'assistant',
      content: `抱歉，出现了错误: ${errText}`,
      timestamp: new Date()
    })
  }

  async function deleteSession(sessionId: string) {
    const s = sessions.value.find((x) => x.id === sessionId)
    if (!s) return
    if (!s.canDelete) {
      ElMessage.warning('仅本扩展创建的会话可从侧栏删除（其它会话请在 Web / CLI 等端管理）。')
      return
    }
    sendMessage('deleteGatewaySession', { gatewaySessionKey: s.gatewaySessionKey })
  }

  function switchSession(sessionId: string) {
    const session = sessions.value.find((x) => x.id === sessionId)
    if (session) {
      dismissPlanInEditor()
      currentSession.value = session
      sendMessage('rememberGatewaySession', { gatewaySessionKey: session.gatewaySessionKey })
      void loadHistoryForCurrent()
    }
  }

  function pickAttachedFiles() {
    sendMessage('pickAttachedFiles')
  }

  function promptWorkspaceSearch() {
    void ElMessageBox.prompt(
      '在已扫描的源代码文件中查找字面量（大小写不敏感）',
      '附加工作区搜索上下文',
      {
        confirmButtonText: '搜索',
        cancelButtonText: '取消',
        inputPlaceholder: '关键词'
      }
    )
      .then((res) => {
        const q = typeof res.value === 'string' ? res.value : ''
        sendMessage('pickWorkspaceSearchContext', { query: q })
      })
      .catch(() => {})
  }

  function removePendingAttachment(path: string) {
    pendingAttachedFiles.value = pendingAttachedFiles.value.filter((x) => x.path !== path)
  }

  function clearPendingSearchContext() {
    pendingSearchContextBlob.value = ''
  }

  function requestHeuristicApplyLastAssistant() {
    const s = currentSession.value
    if (!s?.messages?.length) {
      ElMessage.warning('没有可解析的助手回复')
      return
    }
    const last = [...s.messages]
      .reverse()
      .find((m) => m.role === 'assistant' && !m.streaming && m.content?.trim())
    if (!last?.content?.trim()) {
      ElMessage.warning('没有已完成的助手回复可解析')
      return
    }
    sendMessage('applyHeuristicPatches', { text: last.content })
  }

  return {
    sessions,
    currentSession,
    isLoading,
    workspaceFiles,
    activeMainTab,
    gatewaySyncDone,
    planMode,
    planInEditorPending,
    pendingAttachedFiles,
    pendingSearchContextBlob,
    gatewayModels,
    gatewayModelsListError,
    gatewayModelsLoading,
    gatewayAgents,
    gatewayAgentsDefaultId,
    gatewayAgentsListError,
    gatewayAgentsLoading,
    nextNewSessionAgentId,
    pendingInputRestore,
    clearPendingInputRestore,
    refreshGatewayModels,
    refreshGatewayAgents,
    setCurrentSessionModel,
    setNextNewSessionAgent,
    setActiveMainTab,
    setPlanMode,
    dismissPlanInEditor,
    requestExecutePlanFromSidebar,
    revealPlanInEditor,
    init,
    createNewSession,
    createNewSessionAndOpenChat,
    sendMessageToOpenClaw,
    deleteSession,
    switchSession,
    requestSyncGatewaySessions: () => sendMessage('syncGatewaySessions'),
    requestStopGeneration,
    pickAttachedFiles,
    promptWorkspaceSearch,
    removePendingAttachment,
    clearPendingSearchContext,
    requestHeuristicApplyLastAssistant
  }
})
