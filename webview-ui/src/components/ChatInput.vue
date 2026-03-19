<template>
  <div class="chat-input">
    <div class="input-toolbar">
      <el-button size="small" @click="insertSelectedCode" :disabled="!hasSelectedCode">
        <el-icon><Document /></el-icon>
        插入选中代码
      </el-button>
      <el-button size="small" @click="clearInput">
        <el-icon><Delete /></el-icon>
        清空
      </el-button>
    </div>
    
    <el-input
      v-model="inputText"
      type="textarea"
      :autosize="{ minRows: 2, maxRows: 8 }"
      placeholder="输入消息，Enter 发送，Shift+Enter 换行"
      resize="none"
      @keydown="handleKeydown"
      :disabled="disabled"
    />
    
    <div class="input-actions">
      <span class="input-hint">Enter 发送 • Shift+Enter 换行</span>
      <el-button 
        type="primary" 
        @click="sendMessage" 
        :disabled="!inputText.trim() || disabled"
        :loading="disabled"
      >
        <el-icon><Position /></el-icon>
        发送
      </el-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useVSCodeAPI } from '../utils/vscode'

const props = defineProps<{
  disabled?: boolean
}>()

const emit = defineEmits<{
  send: [text: string]
}>()

const inputText = ref('')
const hasSelectedCode = ref(false)
const vscode = useVSCodeAPI()

onMounted(() => {
  // 检查是否有选中的代码
  vscode.postMessage({ type: 'getSelectedCode' })
})

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    sendMessage()
  }
}

function sendMessage() {
  const text = inputText.value.trim()
  if (!text || props.disabled) return
  
  emit('send', text)
  inputText.value = ''
}

function insertSelectedCode() {
  vscode.postMessage({ type: 'getSelectedCode' })
}

function clearInput() {
  inputText.value = ''
}

// 监听VSCode消息
window.addEventListener('message', (event) => {
  const message = event.data
  switch (message.type) {
    case 'selectedCode':
      if (message.code) {
        hasSelectedCode.value = true
        if (inputText.value && !inputText.value.endsWith('\n')) {
          inputText.value += '\n'
        }
        inputText.value += `\`\`\`${message.filePath?.split('.').pop() || ''}\n${message.code}\n\`\`\`\n`
      }
      break
  }
})
</script>

<style scoped>
.chat-input {
  padding: 10px 12px 12px;
  background: var(--vscode-editor-background);
}

.input-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}

.input-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.input-hint {
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
}

:deep(.el-textarea__inner) {
  background: var(--vscode-input-background);
  color: var(--vscode-input-foreground);
  border-color: var(--vscode-input-border);
}

:deep(.el-textarea__inner:focus) {
  border-color: var(--vscode-focusBorder);
}
</style>