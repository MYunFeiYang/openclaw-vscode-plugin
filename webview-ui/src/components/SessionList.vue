<template>
  <div class="session-list">
    <div class="session-list-header">
      <span>会话</span>
      <el-button
        size="small"
        type="primary"
        text
        @click="
          chatStore.createNewSession();
          chatStore.setActiveMainTab('chat');
        "
      >
        <el-icon><Plus /></el-icon>
        新建
      </el-button>
    </div>
    <el-scrollbar class="session-items">
      <p v-if="chatStore.sessions.length === 0" class="session-empty-hint">
        会话来自 OpenClaw Gateway。请先 <strong>Connect</strong>，再点「新建」或等待列表同步。
      </p>
      <div
        v-for="s in chatStore.sessions"
        :key="s.id"
        :class="['session-item', { active: currentSession?.id === s.id }]"
        @click="
          chatStore.switchSession(s.id);
          chatStore.setActiveMainTab('chat');
        "
      >
        <span class="session-title">{{ s.title || '新会话' }}</span>
        <el-button
          v-if="s.canDelete === true"
          size="small"
          text
          type="danger"
          @click.stop="chatStore.deleteSession(s.id)"
        >
          <el-icon><Delete /></el-icon>
        </el-button>
      </div>
    </el-scrollbar>
  </div>
</template>

<script setup lang="ts">
import { Delete } from '@element-plus/icons-vue'
import { storeToRefs } from 'pinia'
import { useChatStore } from '../stores/chat'

const chatStore = useChatStore()
const { currentSession } = storeToRefs(chatStore)
</script>

<style scoped>
.session-list {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--vscode-sideBar-background);
}
.session-list-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-shrink: 0;
  padding: 8px 12px;
  border-bottom: 1px solid var(--vscode-panel-border);
  color: var(--vscode-editor-foreground);
  font-size: 13px;
  font-weight: 600;
}
.session-items {
  flex: 1;
  min-height: 0;
  padding: 6px 0;
}
.session-items :deep(.el-scrollbar__wrap) {
  overflow-x: hidden;
}
.session-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  margin: 0 8px 4px;
  border-radius: 6px;
  cursor: pointer;
  color: var(--vscode-editor-foreground);
}
.session-item:hover {
  background: var(--vscode-list-hoverBackground);
}
.session-item.active {
  background: var(--vscode-list-activeSelectionBackground);
}
.session-empty-hint {
  margin: 12px 16px;
  padding: 10px 12px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--vscode-descriptionForeground);
  background: var(--vscode-textBlockQuote-background);
  border-radius: 6px;
  border-left: 3px solid var(--vscode-textLink-foreground);
}
.session-title {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}
</style>
