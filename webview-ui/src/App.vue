<template>
  <div id="app" :class="{ 'vscode-dark': isDarkTheme }">
    <el-container class="chat-container">
      <el-aside width="250px" class="sidebar">
        <SessionList />
      </el-aside>
      <el-main class="main-content">
        <ChatInterface />
      </el-main>
    </el-container>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import SessionList from './components/SessionList.vue'
import ChatInterface from './components/ChatInterface.vue'
import { useVSCodeAPI } from './utils/vscode'
import { useChatStore } from './stores/chat'

const isDarkTheme = ref(false)
const vscode = useVSCodeAPI()

onMounted(() => {
  useChatStore().init()
  const vscodeTheme = document.body.classList.contains('vscode-dark') ||
    document.body.classList.contains('vscode-high-contrast')
  isDarkTheme.value = vscodeTheme
  vscode.postMessage({ type: 'getWorkspaceFiles' })
})
</script>

<style scoped>
.chat-container {
  height: 100vh;
  background: var(--vscode-editor-background);
  color: var(--vscode-editor-foreground);
}

.sidebar {
  background: var(--vscode-sideBar-background);
  border-right: 1px solid var(--vscode-panel-border);
}

.main-content {
  padding: 0;
  background: var(--vscode-editor-background);
}
</style>