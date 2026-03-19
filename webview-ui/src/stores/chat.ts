import { defineStore } from 'pinia'
import { ref } from 'vue'
import { Message, Session, ChatResponse } from '../types'
import { sendMessage, onMessage } from '../utils/vscode'

export type MainTab = 'sessions' | 'chat'

export const useChatStore = defineStore('chat', () => {
  const sessions = ref<Session[]>([])
  const currentSession = ref<Session | null>(null)
  const isLoading = ref(false)
  const workspaceFiles = ref<string[]>([])
  /** 与扩展命令「Focus Chat」同步：顶栏「会话 | 聊天」 */
  const activeMainTab = ref<MainTab>('chat')

  function setActiveMainTab(tab: MainTab) {
    activeMainTab.value = tab
  }

  // 初始化
  function init() {
    // 监听VSCode消息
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
        case 'selectTab':
          if (message.tab === 'sessions' || message.tab === 'chat') {
            setActiveMainTab(message.tab)
          }
          break
      }
    })

    // 创建默认会话
    createNewSession()
  }

  // 创建新会话
  function createNewSession() {
    const newSession: Session = {
      id: Date.now().toString(),
      title: '新会话',
      messages: [],
      createdAt: new Date(),
      updatedAt: new Date()
    }
    sessions.value.push(newSession)
    currentSession.value = newSession
    return newSession
  }

  // 发送消息
  async function sendMessageToOpenClaw(text: string) {
    if (!currentSession.value) return

    // 添加用户消息
    const userMessage: Message = {
      id: Date.now().toString(),
      role: 'user',
      content: text,
      timestamp: new Date()
    }
    currentSession.value.messages.push(userMessage)
    currentSession.value.updatedAt = new Date()

    isLoading.value = true

    // 发送到VSCode扩展
    sendMessage('sendMessage', { text })
  }

  // 处理响应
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

    // 更新会话标题（如果是第一条消息）
    if (currentSession.value.messages.length === 2) {
      currentSession.value.title = currentSession.value.messages[0].content.slice(0, 30) + '...'
    }
  }

  // 处理错误
  function handleError(error: string) {
    isLoading.value = false
    
    if (!currentSession.value) return

    const errorMessage: Message = {
      id: (Date.now() + 1).toString(),
      role: 'assistant',
      content: `抱歉，出现了错误: ${error}`,
      timestamp: new Date()
    }

    currentSession.value.messages.push(errorMessage)
  }

  // 删除会话
  function deleteSession(sessionId: string) {
    const index = sessions.value.findIndex((s: Session) => s.id === sessionId)
    if (index > -1) {
      sessions.value.splice(index, 1)
      if (currentSession.value?.id === sessionId) {
        currentSession.value = sessions.value[0] || null
      }
    }
  }

  // 切换会话
  function switchSession(sessionId: string) {
    const session = sessions.value.find((s: Session) => s.id === sessionId)
    if (session) {
      currentSession.value = session
    }
  }

  return {
    sessions,
    currentSession,
    isLoading,
    workspaceFiles,
    activeMainTab,
    setActiveMainTab,
    init,
    createNewSession,
    sendMessageToOpenClaw,
    deleteSession,
    switchSession
  }
})