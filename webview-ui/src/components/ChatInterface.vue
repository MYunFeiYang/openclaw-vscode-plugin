<template>
  <div class="chat-interface">
    <div class="chat-header">
      <h3 class="chat-title" :title="currentSession?.title || '新会话'">
        {{ currentSession?.title || '新会话' }}
      </h3>
      <el-button-group class="chat-header-actions" size="small">
        <el-button @click="clearCurrentSession" :disabled="!currentSession?.messages?.length">
          <el-icon><Delete /></el-icon>
          清空
        </el-button>
        <el-button @click="exportSession" :disabled="!currentSession?.messages?.length">
          <el-icon><Download /></el-icon>
          导出
        </el-button>
      </el-button-group>
    </div>

    <div class="chat-messages" ref="messagesContainer">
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
      </template>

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
  () => [currentSession.value?.messages.length, currentSession.value?.id],
  async () => {
    await nextTick()
    if (messagesContainer.value) {
      messagesContainer.value.scrollTop = messagesContainer.value.scrollHeight
    }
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
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.chat-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--vscode-panel-border);
  background: var(--vscode-sideBarSectionHeader-background, var(--vscode-editor-background));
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

.chat-header-actions {
  flex-shrink: 0;
}

.chat-messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 12px;
  background: var(--vscode-editor-background);
  scroll-behavior: smooth;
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
  max-width: min(100%, 560px);
  background: var(--vscode-textBlockQuote-background, var(--vscode-editor-inactiveSelectionBackground));
  border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
  border-radius: 8px;
  padding: 10px 12px;
}

.message.user .message-content {
  background: var(--vscode-input-background);
  color: var(--vscode-input-foreground);
  border-color: var(--vscode-input-border, var(--vscode-panel-border));
}

.text-content {
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 13px;
}

.code-blocks {
  margin-top: 10px;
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
  gap: 8px;
  flex-wrap: wrap;
  padding: 6px 10px;
  background: var(--vscode-editor-inactiveSelectionBackground);
  border-bottom: 1px solid var(--vscode-panel-border);
}

.language {
  font-size: 11px;
  color: var(--vscode-descriptionForeground);
  text-transform: uppercase;
  letter-spacing: 0.02em;
}

.code-content {
  margin: 0;
  padding: 10px 12px;
  background: var(--vscode-textCodeBlock-background, var(--vscode-editor-background));
  overflow-x: auto;
  overflow-y: auto;
  max-height: min(42vh, 320px);
  font-family: var(--vscode-editor-font-family);
  font-size: calc(var(--vscode-editor-font-size) * 0.95);
  line-height: 1.45;
}

.loading-message {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px;
  color: var(--vscode-descriptionForeground);
  font-size: 12px;
}

.chat-input-container {
  flex-shrink: 0;
  border-top: 1px solid var(--vscode-panel-border);
  background: var(--vscode-editor-background);
}
</style>