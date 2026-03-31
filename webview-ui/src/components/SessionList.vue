<template>
  <div class="session-list">
    <div class="session-list-header">
      <span class="session-list-title">会话</span>
      <div class="session-list-header-actions">
        <el-tooltip
          placement="bottom"
          :show-after="280"
          :max-width="280"
        >
          <template #content>
            <div style="margin: 0; font-size: 12px; line-height: 1.45; max-width: 268px">
              下次点击<strong>新建</strong>时用此智能体调用 <code>sessions.create</code>。已打开会话的绑定请在 Gateway / 其它端管理。
            </div>
          </template>
          <el-select
            :model-value="nextNewSessionAgentId"
            class="session-new-agent-select"
            size="small"
            filterable
            clearable
            placeholder="默认"
            @update:model-value="onNextAgentChange"
          >
            <el-option
              v-for="a in gatewayAgents"
              :key="a.id"
              :label="formatGatewayAgentOptionLabel(a)"
              :value="a.id"
            />
          </el-select>
        </el-tooltip>
        <el-tooltip
          placement="bottom"
          :show-after="200"
          :content="
            gatewayAgentsLoading ? '正在拉取 agents.list…' : '重新从 Gateway 拉取 Agent 列表'
          "
        >
          <el-button
            class="session-list-agent-refresh"
            size="small"
            text
            :loading="gatewayAgentsLoading"
            :disabled="gatewayAgentsLoading"
            @click="chatStore.refreshGatewayAgents()"
          >
            <el-icon><Refresh /></el-icon>
          </el-button>
        </el-tooltip>
        <el-tooltip
          v-if="gatewayAgentsListError"
          placement="bottom"
          :content="gatewayAgentsListError"
        >
          <span class="session-agent-err-dot" aria-label="Agent 列表不可用">!</span>
        </el-tooltip>
        <el-button
          size="small"
          type="primary"
          text
          title="使用上方所选智能体创建新会话（sessions.create）"
          @click="chatStore.createNewSessionAndOpenChat()"
        >
          <el-icon><Plus /></el-icon>
          新建
        </el-button>
      </div>
    </div>
    <el-scrollbar class="session-items">
      <p v-if="sessions.length === 0" class="session-empty-hint">
        仅显示<strong>当前工作区</strong>在插件里用过或新建的会话（与 Gateway 列表求交）。请先
        <strong>Connect</strong>，再点「新建」或等待同步；其它项目/其它端的会话不会出现在此列表。
      </p>
      <p v-else-if="filteredSessions.length === 0" class="session-empty-hint">
        当前智能体筛选下没有会话。可清空筛选查看全部，或直接点「新建」创建该智能体会话。
      </p>
      <div
        v-for="s in filteredSessions"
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
import { computed } from 'vue'
import { Delete, Plus, Refresh } from '@element-plus/icons-vue'
import { storeToRefs } from 'pinia'
import { useChatStore } from '../stores/chat'
import { coerceElSelectString, formatGatewayAgentOptionLabel } from '../utils/sessionDisplay'

const chatStore = useChatStore()
const {
  sessions,
  currentSession,
  gatewayAgents,
  gatewayAgentsLoading,
  gatewayAgentsListError,
  nextNewSessionAgentId
} = storeToRefs(chatStore)

const filteredSessions = computed(() => {
  const selected = nextNewSessionAgentId.value.trim()
  if (!selected) return sessions.value
  return sessions.value.filter((s) => (s.preferredAgentId || '').trim() === selected)
})

function onNextAgentChange(v: string | number | boolean | undefined | null) {
  chatStore.setNextNewSessionAgent(coerceElSelectString(v))
}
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
  gap: 8px;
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
.session-list-title {
  flex-shrink: 0;
}
.session-list-header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex: 1;
  justify-content: flex-end;
}
.session-new-agent-select {
  max-width: min(160px, 42vw);
  min-width: 72px;
}
.session-list-agent-refresh {
  flex-shrink: 0;
  padding: 4px;
}
.session-agent-err-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  border-radius: 50%;
  font-size: 11px;
  font-weight: 800;
  color: var(--vscode-errorForeground, #f14c4c);
  background: color-mix(in srgb, var(--vscode-errorForeground, #f14c4c) 18%, transparent);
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
