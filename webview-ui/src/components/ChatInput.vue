<template>
  <div
    class="chat-input"
    :class="{
      'chat-input--plan': composerMode === 'plan',
      'chat-input--busy': disabled
    }"
  >
    <el-input
      v-model="inputText"
      type="textarea"
      :autosize="{ minRows: 1, maxRows: 6 }"
      :placeholder="inputPlaceholder"
      resize="none"
      @keydown="handleKeydown"
      :disabled="disabled"
    />

    <div class="input-actions">
      <el-button size="small" text @click="clearInput" :disabled="disabled">
        <el-icon><Delete /></el-icon>
        清空
      </el-button>
      <div class="input-actions-right">
        <el-button
          v-if="streaming"
          size="small"
          type="danger"
          plain
          @click="emit('stop')"
        >
          停止
        </el-button>
        <el-button
          type="primary"
          size="small"
          class="input-send-btn"
          @click="sendMessage"
          :disabled="!inputText.trim() || disabled"
          :loading="disabled"
        >
          <el-icon><Position /></el-icon>
          {{
            composerMode === 'plan' ? (planRevise ? '提交修订' : '生成计划') : '发送'
          }}
        </el-button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick } from 'vue'

const props = defineProps<{
  disabled?: boolean
  /** 与 Cursor Composer 类似：agent 普通对话，plan 先出计划 */
  composerMode?: 'agent' | 'plan'
  /** Plan 且已有待确认计划时：对当前草案提修改意见（与「新建计划」区分） */
  planRevise?: boolean
  /** 正在等待助手回复：显示「停止」 */
  streaming?: boolean
  /** 停止生成后由 store 填入，回填后请配合 @restore-consumed 清空 */
  pendingRestoreText?: string | null
}>()

const inputPlaceholder = computed(() => {
  if (props.composerMode === 'plan') {
    return props.planRevise
      ? '说明要改哪里、补充或纠正什么 — Enter 提交修订，Shift+Enter 换行'
      : '描述要做什么 — Enter 生成计划，Shift+Enter 换行'
  }
  return '输入消息 — Enter 发送，Shift+Enter 换行'
})

const emit = defineEmits<{
  send: [text: string]
  stop: []
  /** 已将 pendingRestoreText 写入输入框，父级应清空 store 中的待恢复文案 */
  restoreConsumed: []
}>()

const inputText = ref('')

watch(
  () => props.pendingRestoreText,
  (v) => {
    if (typeof v !== 'string' || v.length === 0) return
    void nextTick(() => {
      inputText.value = v
      emit('restoreConsumed')
    })
  },
  { flush: 'post' }
)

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
  padding: 2px 0 6px;
  background: transparent;
  border-radius: 6px;
}

/** 等待回复时顶部细条 + 轻微呼吸，不带动整框闪烁 */
.chat-input--busy {
  position: relative;
  padding-top: 8px;
}

.chat-input--busy::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 3px;
  border-radius: 2px;
  background: var(--vscode-progressBar-background, var(--vscode-textLink-foreground));
  animation: chat-input-busy-pulse 1.4s ease-in-out infinite;
}

@keyframes chat-input-busy-pulse {
  0%,
  100% {
    opacity: 0.75;
  }
  50% {
    opacity: 1;
  }
}

.input-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}

.input-actions-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

:deep(.el-textarea__inner) {
  background: var(--vscode-input-background);
  color: var(--vscode-input-foreground);
  border-color: var(--vscode-input-border);
  font-size: 13px;
  line-height: 1.5;
  min-height: 40px !important;
  padding: 8px 10px;
  border-radius: 6px;
}

:deep(.el-textarea__inner:focus) {
  border-color: var(--vscode-focusBorder);
}

.chat-input--plan :deep(.el-textarea__inner:focus) {
  border-color: var(--vscode-textLink-foreground);
}
</style>
