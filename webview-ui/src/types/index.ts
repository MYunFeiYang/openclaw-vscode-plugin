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
  sessions?: Array<{ key: string; title?: string; updatedAt?: string; canDelete?: boolean }>
  error?: string
  preferSessionKey?: string | null
  gatewaySessionKey?: string
  messages?: Array<{ role: 'user' | 'assistant'; content: string; timestamp: string }>
  key?: string
  kind?: string
  /** 流式「过程」条目的 Markdown 正文 */
  body?: string
  codeBlocks?: CodeBlock[]
}