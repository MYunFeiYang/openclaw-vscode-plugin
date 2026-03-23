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
  background: var(--oc-chrome);
  color: var(--vscode-editor-foreground);
}

.openclaw-root-tabs {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.openclaw-root-tabs :deep(.el-tabs__header) {
  flex-shrink: 0;
}

.openclaw-root-tabs :deep(.el-tabs__content),
.openclaw-root-tabs :deep(.el-tabs__body) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--oc-chrome);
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

/* 与会话列表同属「导航」层，用 chrome 底 */
.tab-pane-body--sessions {
  background: var(--oc-chrome);
}

/* 聊天：中间阅读区用 editor 色块，由 ChatInterface 内消息列表承担 */
.tab-pane-body--chat {
  background: var(--oc-chrome);
  padding: 0;
}

.tab-pane-body--settings {
  background: var(--oc-surface);
  overflow: auto;
}
</style>
