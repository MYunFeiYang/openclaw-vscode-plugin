<template>
  <div id="app" :class="{ 'vscode-dark': isDarkTheme }" class="openclaw-app">
    <el-tabs v-model="activeTab" class="openclaw-root-tabs" stretch>
      <el-tab-pane label="会话" name="sessions">
        <div class="tab-pane-body">
          <SessionList />
        </div>
      </el-tab-pane>
      <el-tab-pane label="聊天" name="chat">
        <div class="tab-pane-body tab-pane-body--chat">
          <ChatInterface />
        </div>
      </el-tab-pane>
      <el-tab-pane label="设置" name="settings">
        <div class="tab-pane-body tab-pane-body--settings">
          <SettingsPanel />
        </div>
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import SessionList from './components/SessionList.vue'
import ChatInterface from './components/ChatInterface.vue'
import SettingsPanel from './components/SettingsPanel.vue'
import { useVSCodeAPI } from './utils/vscode'
import { useChatStore, type MainTab } from './stores/chat'

const isDarkTheme = ref(false)
const vscode = useVSCodeAPI()
const chatStore = useChatStore()

const activeTab = computed({
  get: () => chatStore.activeMainTab,
  set: (v: string) => chatStore.setActiveMainTab(v as MainTab)
})

onMounted(() => {
  chatStore.init()
  const vscodeTheme =
    document.body.classList.contains('vscode-dark') ||
    document.body.classList.contains('vscode-high-contrast')
  isDarkTheme.value = vscodeTheme
  vscode.postMessage({ type: 'getWorkspaceFiles' })
})
</script>

<style scoped>
.openclaw-app {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  box-sizing: border-box;
  background: var(--vscode-editor-background);
  color: var(--vscode-editor-foreground);
}

.openclaw-root-tabs {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.openclaw-root-tabs :deep(.el-tabs__header) {
  margin: 0;
  flex-shrink: 0;
}

.openclaw-root-tabs :deep(.el-tabs__nav-wrap)::after {
  height: 1px;
  background-color: var(--vscode-panel-border);
}

.openclaw-root-tabs :deep(.el-tabs__content),
.openclaw-root-tabs :deep(.el-tabs__body) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.openclaw-root-tabs :deep(.el-tab-pane) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.tab-pane-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  height: 100%;
}

.tab-pane-body--chat {
  background: var(--vscode-editor-background);
}

.tab-pane-body--settings {
  background: var(--vscode-editor-background);
  overflow: auto;
}
</style>
