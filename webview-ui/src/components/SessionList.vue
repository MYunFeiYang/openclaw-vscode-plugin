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
        仅显示<strong>当前工作区</strong>在插件里用过或新建的会话（与 Gateway 列表求交）。请先
        <strong>Connect</strong>，再点「新建」或等待同步；其它项目/其它端的会话不会出现在此列表。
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
  background: transparent;
}
.session-list-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-shrink: 0;
  padding: var(--oc-pad-y, 10px) var(--oc-pad-x, 12px);
  border-bottom: var(--oc-border, 1px solid var(--vscode-panel-border));
  background: var(
    --oc-chrome-header,
    var(--vscode-sideBarSectionHeader-background, var(--vscode-sideBar-background))
  );
  color: var(--vscode-sideBarTitle-foreground, var(--vscode-editor-foreground));
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}
.session-items {
  flex: 1;
  min-height: 0;
  padding: 8px 0 10px;
}
.session-items :deep(.el-scrollbar__wrap) {
  overflow-x: hidden;
}
.session-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 36px;
  padding: 8px 12px 8px 10px;
  margin: 0 8px 4px;
  border-radius: 6px;
  border-left: 3px solid transparent;
  cursor: pointer;
  color: var(--vscode-editor-foreground);
  transition: background 0.12s ease, border-color 0.12s ease;
}
.session-item:hover {
  background: var(--vscode-list-hoverBackground);
}
.session-item.active {
  background: var(--vscode-list-activeSelectionBackground);
  color: var(--vscode-list-activeSelectionForeground, var(--vscode-editor-foreground));
  border-left-color: var(--vscode-focusBorder, var(--vscode-textLink-foreground));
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
