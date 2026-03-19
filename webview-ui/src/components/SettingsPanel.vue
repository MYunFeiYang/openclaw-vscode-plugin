<template>
  <div class="settings-panel">
    <h3>OpenClaw 连接设置</h3>
    <el-form label-position="top" class="settings-form">
      <el-form-item label="Host">
        <el-input v-model="config.host" placeholder="200.200.15.19" />
      </el-form-item>
      <el-form-item label="Port">
        <el-input-number v-model="config.port" :min="1" :max="65535" />
      </el-form-item>
      <el-form-item label="Token">
        <el-input v-model="config.apiKey" type="password" show-password placeholder="Gateway token" />
      </el-form-item>
      <el-form-item>
        <el-button type="primary" :loading="testing" @click="testConnection">
          {{ testing ? '测试中...' : '测试连接' }}
        </el-button>
        <span v-if="testResult !== null" :class="['test-result', testResult ? 'success' : 'fail']">
          {{ testResult ? '连接成功' : '连接失败' }}
        </span>
      </el-form-item>
    </el-form>
    <p class="hint">配置保存到 VSCode 设置。修改后请重新连接。</p>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, onMounted } from 'vue'
import { sendMessage, onMessage } from '../utils/vscode'

const testing = ref(false)
const testResult = ref<boolean | null>(null)

const config = reactive({
  host: '200.200.15.19',
  port: 18789,
  apiKey: ''
})

onMounted(() => {
  sendMessage('getConfig')
  onMessage((msg) => {
    if (msg.type === 'config') {
      if (msg.host) config.host = msg.host
      if (msg.port != null) config.port = msg.port
      if (msg.apiKey != null) config.apiKey = msg.apiKey
    }
    if (msg.type === 'connectionTest') {
      testing.value = false
      testResult.value = msg.success === true
    }
  })
})

function testConnection() {
  testing.value = true
  testResult.value = null
  sendMessage('testConnection')
}
</script>

<style scoped>
.settings-panel {
  padding: 20px;
  color: var(--vscode-editor-foreground);
}
.settings-panel h3 {
  margin-top: 0;
}
.settings-form {
  max-width: 400px;
}
.test-result {
  margin-left: 12px;
  font-size: 13px;
}
.test-result.success { color: var(--vscode-testing-iconPassed); }
.test-result.fail { color: var(--vscode-errorForeground); }
.hint {
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
  margin-top: 16px;
}
</style>
