<template>
  <div class="chat-input">
    <el-input
      v-model="inputText"
      type="textarea"
      :autosize="{ minRows: 1, maxRows: 6 }"
      placeholder="输入消息 — Enter 发送，Shift+Enter 换行"
      resize="none"
      @keydown="handleKeydown"
      :disabled="disabled"
    />

    <div class="input-actions">
      <el-button size="small" text @click="clearInput" :disabled="disabled">
        <el-icon><Delete /></el-icon>
        清空
      </el-button>
      <el-button
        type="primary"
        size="small"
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
import { ref } from 'vue'

const props = defineProps<{
  disabled?: boolean
}>()

const emit = defineEmits<{
  send: [text: string]
}>()

const inputText = ref('')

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

function clearInput() {
  inputText.value = ''
}
</script>

<style scoped>
.chat-input {
  padding: 6px 10px 8px;
  background: transparent;
}

.input-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}

:deep(.el-textarea__inner) {
  background: var(--vscode-input-background);
  color: var(--vscode-input-foreground);
  border-color: var(--vscode-input-border);
  font-size: 13px;
  line-height: 1.45;
  min-height: 36px !important;
  padding: 6px 10px;
}

:deep(.el-textarea__inner:focus) {
  border-color: var(--vscode-focusBorder);
}
</style>
