export interface StreamActivityItem {
  kind: string
  line: string
  /** Markdown：与历史正文同级（###、列表、代码块） */
  body?: string
  at: number
}

export interface Message {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: Date
  codeBlocks?: CodeBlock[]
  /** 等待 Gateway 终态时占位 */
  streaming?: boolean
  /** 工具调用等过程（时间轴） */
  streamActivity?: StreamActivityItem[]
}

export interface CodeBlock {
  language: string
  code: string
  filePath?: string
}

export interface Session {
  id: string
  /** OpenClaw Gateway session key（与 id 相同，用于 chat.send） */
  gatewaySessionKey: string
  title: string
  messages: Message[]
  createdAt: Date
  updatedAt: Date
  /** 是否已从 Gateway 拉过 chat.history */
  historyLoaded?: boolean
  /** 仅扩展创建或白名单内的会话可从侧栏删除（由扩展下发） */
  canDelete?: boolean
  /** sessions.list 中的标题/displayName（用于与首条用户消息合并成侧栏文案） */
  gatewayListTitle?: string
  /** sessions.list 中的 preview/snippet 等（若 Gateway 提供） */
  gatewayListPreview?: string
  /** 扩展持久化的内容总结标题（优先展示） */
  persistedSummary?: string
  /** 本会话在侧栏选的模型 id（globalState；空则 chat.send 不传 model） */
  preferredModel?: string
  /** 本会话绑定的 Agent id（sessions.list / memento；新建会话时 sessions.create 传入） */
  preferredAgentId?: string
}

export interface ChatRequest {
  prompt: string
  context: {
    selectedCode: string
    filePath: string
    workspaceFiles: string[]
    sessionHistory: Array<{role: 'user' | 'assistant', content: string}>
  }
  modelParams: {
    temperature: number
    maxContextLength: number
    codeLanguage: string
  }
}

export interface ChatResponse {
  codeBlocks: CodeBlock[]
  text: string
  error?: string
}

export interface VSCodeMessage {
  type: string
  data?: any
  text?: string
  code?: string
  filePath?: string
  files?: string[]
  success?: boolean
  message?: string
  /** Extension → webview: switch main UI tab */
  tab?: 'sessions' | 'chat' | 'settings'
  /** Gateway sync: session rows */
  sessions?: Array<{
    key: string
    title?: string
    updatedAt?: string
    canDelete?: boolean
    preview?: string
    persistedSummary?: string
  }>
  error?: string
  preferSessionKey?: string | null
  /** sessionPersistedLabel / history / chat */
  gatewaySessionKey?: string
  /** sessionPersistedLabel */
  label?: string
  messages?: Array<{ role: 'user' | 'assistant'; content: string; timestamp: string }>
  key?: string
  kind?: string
  /** 流式「过程」条目的 Markdown 正文 */
  body?: string
  codeBlocks?: CodeBlock[]
  /** 扩展 → Webview：与侧栏内 ElMessage 同位置展示 */
  level?: 'success' | 'info' | 'warning' | 'error'
  /** config：侧栏 Plan 模式默认开关（关 = Agent） */
  planMode?: boolean
  /** config（已弃用模型字段）或 sessionModel 回传 */
  chatModel?: string
  /** attachedFilesPicked：带 path/content 的对象列表 */
  files?: Array<{ path?: string; content?: string }>
  /** workspaceSearchContextPicked */
  query?: string
  /** Webview → 扩展：执行计划跟进的 chat.send，注入执行阶段 system 指令 */
  planExecutionPhase?: boolean
  /** planEditorOpenFailed / planEditorDismissed 等 */
  reason?: string
  host?: string
  port?: number
  apiKey?: string
  /** gatewayModelsList */
  models?: Array<{ id: string; name: string; provider: string }>
  modelsListError?: string
  /** gatewayAgentsList */
  agents?: Array<{ id: string; name: string; workspace?: string }>
  defaultAgentId?: string
  agentsListError?: string
  /** sessionAgent / nextSessionAgent（新建会话旁智能体） */
  agentId?: string
}