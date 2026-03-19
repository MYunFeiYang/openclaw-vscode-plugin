export interface Message {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: Date
  codeBlocks?: CodeBlock[]
}

export interface CodeBlock {
  language: string
  code: string
  filePath?: string
}

export interface Session {
  id: string
  title: string
  messages: Message[]
  createdAt: Date
  updatedAt: Date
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
  tab?: 'sessions' | 'chat'
}