<template>
  <div class="settings-panel">
    <div class="settings-panel__inner">
    <h3 class="settings-title">连接与测试</h3>
    <p class="settings-lead">
      默认指向本机 Gateway（<code>127.0.0.1:18789</code>）。修改后可先<strong>测试</strong>再<strong>保存</strong>；保存写入 VS Code
      用户设置。已连接时请先<strong>断开</strong>再<strong>连接</strong>。
    </p>
    <el-form label-position="top" class="settings-form">
      <el-form-item label="Host">
        <el-input v-model="config.host" placeholder="127.0.0.1 或 localhost" clearable />
      </el-form-item>
      <el-form-item label="Port">
        <el-input-number v-model="config.port" :min="1" :max="65535" :controls="true" class="port-input" />
      </el-form-item>
      <el-form-item label="Token（与 Gateway connect 一致）">
        <el-input v-model="config.apiKey" type="password" show-password placeholder="与设置中 openclaw.apiKey 一致，可在此修改后保存" clearable />
      </el-form-item>
      <el-form-item class="settings-actions">
        <el-button type="primary" :loading="testing" @click="runTest">
          {{ testing ? '测试中…' : '测试连接' }}
        </el-button>
        <el-button type="success" plain :loading="saving" @click="runSave">
          {{ saving ? '保存中…' : '保存到设置' }}
        </el-button>
      </el-form-item>
      <el-alert
        v-if="testDetail"
        :title="lastTestOk ? '探测结果' : '探测失败'"
        :type="lastTestOk ? 'success' : 'error'"
        :closable="true"
        @close="testDetail = null"
        class="test-alert"
      >
        <p class="test-alert-body">{{ testDetail }}</p>
      </el-alert>
    </el-form>
    <p class="hint">
      「测试连接」与侧栏「连接」走<strong>同一套</strong> WebSocket 握手（challenge → connect → hello-ok），使用当前输入框中的地址与
      Token，不占已有连接。
    </p>
    <p class="hint">
      模型在<strong>聊天</strong>页按会话选择（<code>models.list</code>）；上下文条数、选区长度等见 VS Code 设置里
      <code>openclaw.*</code>。
    </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, onMounted, onUnmounted } from 'vue'
import { sendMessage } from '../utils/vscode'
import type { VSCodeMessage } from '../types'
import { ElMessage } from '../utils/el-message-dismiss'

const testing = ref(false)
const saving = ref(false)
const testDetail = ref<string | null>(null)
const lastTestOk = ref(false)

const config = reactive({
  host: '127.0.0.1',
  port: 18789,
  apiKey: ''
})

function onVsMessage(event: MessageEvent) {
  const msg = event.data as VSCodeMessage
  if (!msg || typeof msg !== 'object') return

  if (msg.type === 'config') {
    if (typeof msg.host === 'string' && msg.host) config.host = msg.host
    if (msg.port != null && !Number.isNaN(Number(msg.port))) config.port = Number(msg.port)
    if (typeof msg.apiKey === 'string') config.apiKey = msg.apiKey
    return
  }

  if (msg.type === 'connectionTest') {
    testing.value = false
    lastTestOk.value = msg.success === true
    const text =
      typeof msg.message === 'string' && msg.message
        ? msg.message
        : msg.success
          ? '成功'
          : '失败'
    testDetail.value = text
    return
  }

  if (msg.type === 'configSaveResult') {
    saving.value = false
    ElMessage({
      message: typeof msg.message === 'string' ? msg.message : msg.success ? '已保存' : '保存失败',
      type: msg.success ? 'success' : 'error'
    })
  }
}

onMounted(() => {
  window.addEventListener('message', onVsMessage)
  sendMessage('getConfig')
})

onUnmounted(() => {
  window.removeEventListener('message', onVsMessage)
})

function runTest() {
  testing.value = true
  testDetail.value = null
  sendMessage('testConnection', {
    host: config.host.trim(),
    port: config.port,
    apiKey: config.apiKey
  })
}

function runSave() {
  saving.value = true
  sendMessage('saveOpenclawConfig', {
    host: config.host.trim(),
    port: config.port,
    apiKey: config.apiKey
  })
}
</script>

<style scoped>
.settings-panel {
  min-height: 100%;
  color: var(--vscode-editor-foreground);
  overflow: auto;
  box-sizing: border-box;
}

.settings-panel__inner {
  max-width: 520px;
  margin: 0 auto;
  padding: var(--oc-pad-y, 10px) var(--oc-pad-x, 12px) 28px;
  box-sizing: border-box;
}

.settings-title {
  margin: 0 0 10px;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.settings-lead {
  margin: 0 0 16px;
  font-size: 12px;
  line-height: 1.55;
  color: var(--vscode-descriptionForeground);
}

.settings-lead code {
  font-size: 11px;
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--vscode-textCodeBlock-background, rgba(127, 127, 127, 0.12));
}

.settings-form {
  max-width: 100%;
  padding: 14px 16px 16px;
  border: var(--oc-border, 1px solid var(--vscode-panel-border));
  border-radius: var(--oc-radius, 8px);
  background: var(--vscode-editor-background);
  box-sizing: border-box;
}

.port-input {
  width: 100%;
}

.port-input :deep(.el-input__wrapper) {
  width: 100%;
}

.settings-actions {
  margin-bottom: 8px;
}

.settings-actions :deep(.el-button) {
  margin-right: 8px;
}

.test-alert {
  margin-top: 4px;
}

.test-alert-body {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}

.hint {
  font-size: 11px;
  line-height: 1.55;
  color: var(--vscode-descriptionForeground);
  margin-top: 14px;
  max-width: 100%;
}

.hint code {
  font-size: 10px;
}
</style>
