<template>
  <div class="chat-interface">
    <div class="chat-header">
      <h3>{{ currentSession?.title || '新会话' }}</h3>
      <el-button-group>
        <el-button size="small" @click="clearCurrentSession">
          <el-icon><Delete /></el-icon>
          清空
        </el-button>
        <el-button size="small" @click="exportSession">
          <el-icon><Download /></el-icon>
          导出
        </el-button>
      </el-button-group>
    </div>

    <div class="chat-messages" ref="messagesContainer">
      <div
        v-for="message in currentSession?.messages"
        :key="message.id"
        :class="['message', message.role]"
      >
        <div class="message-header">
          <el-avatar :size="32" :class="message.role">
            {{ message.role === 'user' ? '👤' : '🤖' }}
          </el-avatar>
          <span class="message-time">{{ formatTime(message.timestamp) }}</span>
        </div>
        
        <div class="message-content">
          <div class="text-content" v-html="formatContent(message.content)"></div>
          
          <div v-if="message.codeBlocks && message.codeBlocks.length > 0" class="code-blocks">
            <div v-for="(block, index) in message.codeBlocks" :key="index" class="code-block">
              <div class="code-block-header">
                <span class="language">{{ block.language }}</span>
                <el-button-group size="small">
                  <el-button @click="copyCode(block.code)">
                    <el-icon><CopyDocument /></el-icon>
                  </el-button>
                  <el-button @click="applyCode(block.code, block.filePath)">
                    <el-icon><DocumentAdd /></el-icon>
                    应用
                  </el-button>
                </el-button-group>
              </div>
              <pre class="code-content"><code :class="`language-${block.language}`">{{ block.code }}</code></pre>
            </div>
          </div>
        </div>
      </div>

      <div v-if="isLoading" class="loading-message">
        <el-icon class="is-loading"><Loading /></el-icon>
        <span>OpenClaw 正在思考...</span>
      </div>
    </div>

    <div class="chat-input-container">
      <ChatInput @send="handleSendMessage" :disabled="isLoading" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, nextTick } from 'vue'
import { storeToRefs } from 'pinia'
import { useChatStore } from '../stores/chat'
import ChatInput from './ChatInput.vue'
import { ElMessage } from 'element-plus'
import Prism from 'prismjs'
import 'prismjs/themes/prism-tomorrow.css'

const chatStore = useChatStore()
const { currentSession, isLoading } = storeToRefs(chatStore)
const messagesContainer = ref<HTMLElement>()

// 监听消息变化，自动滚动到底部
watch(
  () => currentSession.value?.messages.length,
  async () => {
    await nextTick()
    if (messagesContainer.value) {
      messagesContainer.value.scrollTop = messagesContainer.value.scrollHeight
    }
    // 高亮代码块
    Prism.highlightAll()
  }
)

function handleSendMessage(text: string) {
  chatStore.sendMessageToOpenClaw(text)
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

function formatContent(content: string): string {
  // 简单的Markdown格式转换
  return content
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/`(.*?)`/g, '<code>$1</code>')
    .replace(/\n/g, '<br>')
}

function copyCode(code: string) {
  navigator.clipboard.writeText(code).then(() => {
    ElMessage.success('代码已复制到剪贴板')
  })
}

function applyCode(code: string, filePath?: string) {
  // 发送消息到VSCode扩展
  window.parent.postMessage({
    type: 'applyCode',
    code,
    filePath
  }, '*')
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
  display: flex;
  flex-direction: column;
}

.chat-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  border-bottom: 1px solid var(--vscode-panel-border);
  background: var(--vscode-editor-background);
}

.chat-header h3 {
  margin: 0;
  color: var(--vscode-editor-foreground);
}

.chat-messages {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
  background: var(--vscode-editor-background);
}

.message {
  margin-bottom: 20px;
  display: flex;
  flex-direction: column;
}

.message.user {
  align-items: flex-end;
}

.message.assistant {
  align-items: flex-start;
}

.message-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.message-time {
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
}

.message-content {
  max-width: 80%;
  background: var(--vscode-editor-inactiveSelectionBackground);
  border-radius: 8px;
  padding: 12px;
}

.message.user .message-content {
  background: var(--vscode-button-background);
  color: var(--vscode-button-foreground);
}

.text-content {
  line-height: 1.5;
  white-space: pre-wrap;
}

.code-blocks {
  margin-top: 12px;
}

.code-block {
  margin-top: 8px;
  border: 1px solid var(--vscode-panel-border);
  border-radius: 6px;
  overflow: hidden;
}

.code-block-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: var(--vscode-editor-selectionBackground);
  border-bottom: 1px solid var(--vscode-panel-border);
}

.language {
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
  text-transform: uppercase;
}

.code-content {
  margin: 0;
  padding: 12px;
  background: var(--vscode-editor-background);
  overflow-x: auto;
  font-family: var(--vscode-editor-font-family);
  font-size: var(--vscode-editor-font-size);
}

.loading-message {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px;
  color: var(--vscode-descriptionForeground);
}

.chat-input-container {
  border-top: 1px solid var(--vscode-panel-border);
  background: var(--vscode-editor-background);
}
</style>