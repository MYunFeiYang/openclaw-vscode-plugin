import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import type WebSocket from 'ws';
import { ConfigManager } from '../utils/configManager';
import {
    extractSessionCreateKey,
    isGatewayMethodMissingMessage,
    normalizeChatHistoryPayload,
    normalizeSessionsListPayload,
    sortGatewaySessionsByRecency,
    type GatewayHistoryMessage,
    type GatewaySessionSummary,
    type NormalizedSessionsList
} from '../utils/gatewaySessions';
import {
    buildConversationSummaryLabel,
    SESSION_SUMMARY_LABEL_MAX
} from '../utils/sessionSummaryLabel';

export type { GatewayHistoryMessage, GatewaySessionSummary };

/** Same as `WebSocket.OPEN` from `ws` — use constant so we do not `require('ws')` at extension load time. */
const WS_OPEN = 1;

/** 注入 `Project rules` 的上限；超出截断，减少单条请求的 token 占用 */
const PROJECT_RULES_MAX_CHARS = 28_000;

function normalizeUserPromptForGateway(prompt: string): string {
    return prompt.replace(/\r\n/g, '\n').trim();
}

/** 在仍指向同一文件的前提下，用相对路径缩短 Current file 与附件头 */
function displayPathForChatContext(filePath: string, workspaceRoot?: string): string {
    const fp = (filePath || '').trim();
    const wr = (workspaceRoot || '').trim();
    if (!fp || !wr) return fp;
    if (!path.isAbsolute(fp)) return fp;
    try {
        const rel = path.relative(wr, fp);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return fp;
        return rel;
    } catch {
        return fp;
    }
}

/**
 * OpenClaw `GATEWAY_CLIENT_CAPS.TOOL_EVENTS`（`src/gateway/protocol/client-info.ts`）。
 * 未声明时，`chat.send` 不会在 `onAgentRunStart` 里 `registerToolEventRecipient`，
 * 工具帧只走 `broadcastToConnIds`，侧栏收不到具体工具步骤（仅有 lifecycle / session.tool 镜像）。
 */
const GATEWAY_CONNECT_CAPS_TOOL_EVENTS = 'tool-events';

export interface ChatRequest {
    prompt: string;
    /** When set, chat.send uses this Gateway session key (OpenClaw 为会话源时必传). */
    gatewaySessionKey?: string;
    /** 为 true 时在最终 user 消息前注入「先计划、少执行」的 system 指令 */
    planMode?: boolean;
    /** 为 true 且 planMode 时注入「修订当前计划」指令（用户对已有草案提修改意见），与新建计划区分 */
    planRevise?: boolean;
    /** 用户已点「执行计划」：注入「立即落实」指令，且不应再注入 planMode 计划向 system */
    planExecutionPhase?: boolean;
    context: {
        selectedCode: string;
        filePath: string;
        /** Absolute path of `vscode.workspace.workspaceFolders[0]` when a folder is open; unset if no workspace folder. */
        workspaceRoot?: string;
        workspaceFiles: string[];
        sessionHistory: Array<{role: 'user' | 'assistant', content: string}>;
        /** User-picked files (relative path + truncated UTF-8 content) for this message only */
        attachedFiles?: Array<{ path: string; content: string }>;
        /** Appended to [Context] system block (e.g. workspace search snippets) */
        extraSystemAppend?: string;
        /**
         * 为 true 时在 system 块中附带「工作区根路径 + 文件路径样本」；
         * 扩展在「新建会话后首轮发送」置 true，其余轮次为 false，避免每轮塞长列表。
         */
        includeWorkspaceDiscoveryInPrompt?: boolean;
    };
    modelParams: {
        temperature: number;
        maxContextLength: number;
        codeLanguage: string;
    };
    /** 本会话所选模型 id（侧栏已通过 sessions.patch 同步；勿写入 chat.send，Gateway schema 不接受根级 model） */
    chatModel?: string;
}

export interface ChatResponse {
    codeBlocks: Array<{
        language: string;
        code: string;
        filePath?: string;
    }>;
    text: string;
    error?: string;
}

/** OpenClaw Gateway `models.list` 返回项（见官方 `ModelsListResultSchema`） */
export interface GatewayModelChoice {
    id: string;
    name: string;
    provider: string;
}

/** OpenClaw Gateway `agents.list` 返回项（见官方 `AgentSummarySchema`） */
export interface GatewayAgentChoice {
    id: string;
    name: string;
    /** 工作区路径（若有） */
    workspace?: string;
}

export interface AutocompleteRequest {
    currentCode: string;
    cursorPosition: number;
    fileType: string;
    timeout: number;
}

export interface AutocompleteResponse {
    completionText: string;
    confidence: number;
    isTruncated: boolean;
    error?: string;
}

/** workspaceState：本工作区插件绑定的默认 session key */
const PLUGIN_SESSION_KEY_STATE = 'openclaw.pluginSessionKey';
/** workspaceState：侧栏上次选中的 Gateway 会话 */
const LAST_UI_GATEWAY_SESSION_KEY = 'openclaw.lastUiGatewaySessionKey';
/** workspaceState：已选过会话或完成首次同步；为 false/缺省时首次同步会新建会话（不抢 Gateway 其它端 active） */
const WORKSPACE_CHAT_BOOTSTRAPPED_KEY = 'openclaw.workspaceChatBootstrapped';
/**
 * workspaceState：本工作区在插件里用过/新建过的 Gateway session key；侧栏列表仅展示此集合与 Gateway 的交集，
 * 避免同一 Gateway 上其它项目或其它端的会话混在一起。
 */
const WORKSPACE_KNOWN_SESSION_KEYS_STATE = 'openclaw.workspaceKnownSessionKeys';
const WORKSPACE_KNOWN_SESSION_KEYS_MAX = 200;
/** 由本扩展 `allocatePluginSessionKey` 分配过的 session key（可侧栏删除）；非此集合且非本地 fallback 的会话不可删 */
const EXTENSION_CREATED_SESSION_KEYS_STATE = 'openclaw.extensionCreatedSessionKeys';
const EXTENSION_CREATED_SESSION_KEYS_MAX = 200;
/** 侧栏会话「总结」标题：持久化 + 尝试同步到 Gateway `sessions.patch.label` */
const SESSION_SUMMARY_LABELS_STATE = 'openclaw.sessionSummaryLabels';
const SESSION_SUMMARY_LABELS_MAX_KEYS = 250;
/** 侧栏「Plan 模式」开关（globalState；关 = Agent 对话模式） */
const CHAT_PLAN_MODE_STATE = 'openclaw.chatPlanMode';
/** gatewaySessionKey → 用户在该会话选的模型 id（globalState） */
const SESSION_MODELS_STATE = 'openclaw.sessionModels';
const SESSION_MODELS_MAX_KEYS = 250;
/** gatewaySessionKey → 用户为该会话选的 Agent id（globalState；`sessions.create` 时写入 Gateway） */
const SESSION_AGENTS_STATE = 'openclaw.sessionAgents';
const SESSION_AGENTS_MAX_KEYS = 250;
/** 侧栏「新建」会话时使用的 Agent id（与当前选中会话解耦；globalState） */
const NEXT_NEW_SESSION_AGENT_STATE = 'openclaw.nextNewSessionAgent';

/**
 * 随本条 user 消息注入的 system 提示：引导模型先出计划、少主动执行工具（依赖模型遵循）。
 */
const CHAT_PLAN_MODE_DIRECTIVE = `[Plan mode / 计划模式]
The user enabled Plan mode for this message. Reply with a clear numbered plan first (goal, steps, dependencies, risks). Prefer analysis and design in this turn; do not run tools or change files unless the user explicitly asks to execute now.
用户开启了计划模式：请先输出结构化计划（目标、步骤、依赖与风险）。本回合以规划与讨论为主，不要主动调用工具或修改文件，除非用户明确要求立即执行。`;

/** 用户对「当前待确认的计划草案」提修改 / 补充 / 纠错时使用（与全新立项区分）。 */
const CHAT_PLAN_REVISE_DIRECTIVE = `[Plan mode — 修订当前计划 / Revise existing plan]
The user is iterating on an existing plan draft already shown in this conversation (and likely saved under .openclawPlan in the workspace). Their latest message is feedback: changes, additions, corrections, or constraints — NOT a brand-new unrelated task unless they clearly say so.
Output ONE updated full plan in Markdown (structured, numbered). Merge their feedback into the prior plan; keep what still applies. Only rewrite from scratch if they explicitly ask for a completely new approach.
用户在对**已有计划草案**提修改意见或补充。请输出**一份整合后的完整修订版计划**（Markdown，结构清晰），在上一轮计划基础上吸收本条意见；除非用户明确要求「完全重写 / 全新方案」，否则不要无故推翻重来。
本回合仍以规划为主，不要主动执行工具或改文件，除非用户明确要求立即执行。`;

/** 用户从侧栏「执行计划」发回正文：覆盖会话里易残留的「先计划」惯性 */
const CHAT_PLAN_EXECUTION_PHASE_DIRECTIVE = `[Execution phase / 执行阶段 — VS Code plugin]
The user clicked **Execute plan** in the IDE. They want implementation NOW, not another planning-only reply.
The next [User] block is the approved plan body (possibly edited in .openclawPlan). Follow it: use tools, edit files, run commands as needed. Deliver concrete changes; avoid responding with only a new high-level plan document. If something is blocked, say so briefly and do what you can.
用户在 IDE 中已确认**执行本计划**。下一条 [User] 为计划正文（可能已在 .openclawPlan 中编辑）。请**立即落实**：可调用工具、改文件、执行命令；以交付结果为主，不要只再输出一份「计划书」。若确有阻碍可简短说明并尽量推进。`;

/** 用户点击侧栏「停止」：reject 与真实错误区分 */
export const OPENCLAW_USER_ABORT_MESSAGE = 'OPENCLAW_USER_ABORT';

export type ChatStreamActivity = {
    kind: 'tool' | 'lifecycle' | 'chat' | 'session.tool';
    line: string;
    /** Markdown 片段（与历史气泡同级：标题、列表、``` 代码块），由 Gateway `data` 归纳 */
    body?: string;
};

/** WebSocket 聊天流式回调（对齐 Gateway `server-chat.ts`：`chat.state=delta` 与工具事件） */
export type ChatStreamCallbacks = {
    onDelta?: (text: string) => void;
    onActivity?: (ev: ChatStreamActivity) => void;
};

/** 与 `connect()` 共用握手；`ephemeral` 时不占 `this.ws`，成功后立即关连接（设置页「测试连接」） */
export type OpenClawConnectOptions = {
    wsUrl?: string;
    token?: string;
    ephemeral?: boolean;
    timeoutMs?: number;
};

type PendingChatEntry = {
    resolve: (text: string) => void;
    reject: (err: Error) => void;
    chunks: string[];
    /** 本条 `chat.send` 的 `params.message`；若 Gateway 将其回显进助手流，展示时剥掉此前缀 */
    sentMessageForEchoStrip?: string;
    /** 本条中纯用户正文（`[User]` 后、与 `sendChatRequestOverWs` 的 user 拼接一致）；用于剥掉「只回显用户一行」的助手流前缀 */
    sentUserLineForEchoStrip?: string;
    /** 本条 chat.send 的会话，供 `chat.abort` */
    sessionKey: string;
    /** Gateway / agent 侧 runId（ack 或事件里出现后记下，abort 时更准） */
    serverRunId?: string;
    /** Reset idle timeout when Gateway sends streaming / in-progress frames */
    bumpChatTimeout?: () => void;
    onDelta?: (text: string) => void;
    onActivity?: (ev: ChatStreamActivity) => void;
    /** 用于 agent assistant 回退：只推更长的累计正文，避免短 chunk 覆盖 */
    lastStreamTextLen?: number;
    /** 侧栏已展示的累计正文（已 echo-strip）；终态帧若不带正文时用于收尾，避免 Promise 以空串结束而历史里仍有全文 */
    streamingDisplayAccumulator?: string;
    /** chat.send 首次 ack 时发一条过程，避免长时间空白 */
    seenChatAck?: boolean;
};

export class OpenClawService {
    private ws: WebSocket | null = null;
    private wsUrl = '';
    private isConnected = false;
    /** Pending chat requests by req id: resolve/reject and optional streaming chunks */
    private pendingChat = new Map<string, PendingChatEntry>();
    /** Generic RPC (sessions.create, etc.) awaiting type "res" */
    private pendingRpc = new Map<string, { resolve: (payload: unknown) => void; reject: (err: Error) => void; timeoutId: ReturnType<typeof setTimeout> }>();
    /** Dedicated Gateway session for this plugin (not `main`)；随当前工作区 workspaceState 刷新 */
    private pluginSessionKey: string | null = null;
    /** 将 globalState 中的旧 lastUi/plugin 一次性迁入当前工作区（升级兼容） */
    private workspaceLegacyMigratePromise: Promise<void> | null = null;
    /**
     * Gateway `sessions.subscribe`：把本连接加入 session 事件订阅者，才能收到镜像的 `session.tool`
     *（见 openclaw `server-chat.ts`：`broadcastToConnIds("session.tool", …, sessionEventSubscribers.getAll())`）。
     */
    private sessionEventsSubscribed = false;
    /** 用户点击「断开」时为 true，避免 `close` 时再当意外断线通知 UI */
    private expectCloseFromUser = false;
    /** WebSocket 非预期关闭时（网络/Gateway 踢线），用于同步侧栏状态 */
    private onConnectionLost?: () => void;
    /** 本扩展创建的会话 key（持久化），与 `isLocalFallbackSessionKey` 一并决定侧栏是否可删 */
    private extensionCreatedSessionKeys: string[] = [];
    /** sessionKey → 侧栏总结标题（VS Code globalState，同步 Gateway label） */
    private sessionSummaryLabels = new Map<string, string>();
    /** 工作区规则文件 `.openclaw/rules.md` / `OPENCLAW.md` 按路径缓存 mtime */
    private workspaceRulesCache = new Map<string, { mtime: number; text: string }>();
    /** 会话级模型选择（与侧栏 session key 对齐） */
    private sessionModels = new Map<string, string>();
    /** 会话级 Agent 选择（新建会话时 `sessions.create` 传 `agentId`；官方 `sessions.patch` 无 agent 字段） */
    private sessionAgents = new Map<string, string>();
    /** 会话列表「新建」时使用的智能体（与具体会话 key 无关） */
    private nextNewSessionAgent = '';
    /** `allocatePluginSessionKey` 新建 key：下一轮 chat.send 附带一次工作区发现块，随后清除 */
    private sessionKeysNeedingInitialWorkspaceFileList = new Set<string>();

    /** 由 extension 注册：意外断线时清空侧栏连接态 */
    setOnConnectionLost(cb: () => void): void {
        this.onConnectionLost = cb;
    }

    constructor(private configManager: ConfigManager) {
        const stored = this.configManager.getGlobalState<unknown>(EXTENSION_CREATED_SESSION_KEYS_STATE);
        if (Array.isArray(stored)) {
            this.extensionCreatedSessionKeys = stored.filter(
                (x): x is string => typeof x === 'string' && x.trim().length > 0
            );
        }
        const sumRaw = this.configManager.getGlobalState<unknown>(SESSION_SUMMARY_LABELS_STATE);
        if (sumRaw && typeof sumRaw === 'object' && !Array.isArray(sumRaw)) {
            for (const [k, v] of Object.entries(sumRaw as Record<string, unknown>)) {
                if (typeof v === 'string' && v.trim().length > 0) {
                    this.sessionSummaryLabels.set(k.trim(), v.trim());
                }
            }
        }
        const smRaw = this.configManager.getGlobalState<unknown>(SESSION_MODELS_STATE);
        if (smRaw && typeof smRaw === 'object' && !Array.isArray(smRaw)) {
            for (const [k, v] of Object.entries(smRaw as Record<string, unknown>)) {
                if (typeof v === 'string' && v.trim().length > 0) {
                    this.sessionModels.set(k.trim(), v.trim());
                }
            }
        }
        const saRaw = this.configManager.getGlobalState<unknown>(SESSION_AGENTS_STATE);
        if (saRaw && typeof saRaw === 'object' && !Array.isArray(saRaw)) {
            for (const [k, v] of Object.entries(saRaw as Record<string, unknown>)) {
                if (typeof v === 'string' && v.trim().length > 0) {
                    this.sessionAgents.set(k.trim(), v.trim());
                }
            }
        }
        const nna = this.configManager.getGlobalState<string>(NEXT_NEW_SESSION_AGENT_STATE);
        if (typeof nna === 'string' && nna.trim()) {
            this.nextNewSessionAgent = nna.trim();
        }
        this.updateUrls();
        this.configManager.onConfigChanged(() => this.updateUrls());
        void this.ensureWorkspaceSessionStorageReady();
    }

    /**
     * 升级：globalState → workspaceState；并刷新内存中的 pluginSessionKey。
     * 在每次依赖工作区会话状态的 RPC 前调用（如 sessions.list）。
     */
    async ensureWorkspaceSessionStorageReady(): Promise<void> {
        await this.migrateLegacyGlobalSessionKeysToWorkspace();
        this.reloadWorkspaceSessionFromStorage();
        await this.seedWorkspaceKnownSessionKeysFromMementoIfEmpty();
    }

    private getWorkspaceKnownSessionKeys(): string[] {
        const raw = this.configManager.getWorkspaceState<unknown>(WORKSPACE_KNOWN_SESSION_KEYS_STATE);
        if (!Array.isArray(raw)) return [];
        return raw
            .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim());
    }

    private getWorkspaceKnownSessionKeySet(): Set<string> {
        return new Set(this.getWorkspaceKnownSessionKeys());
    }

    private async persistWorkspaceKnownSessionKeys(keys: string[]): Promise<void> {
        const seen = new Set<string>();
        const dedup: string[] = [];
        for (const k of keys) {
            const t = String(k).trim();
            if (!t || seen.has(t)) continue;
            seen.add(t);
            dedup.push(t);
        }
        while (dedup.length > WORKSPACE_KNOWN_SESSION_KEYS_MAX) {
            dedup.shift();
        }
        await this.configManager.setWorkspaceState(WORKSPACE_KNOWN_SESSION_KEYS_STATE, dedup);
    }

    /** 本会话 key 记入当前工作区；侧栏列表仅展示已登记过的会话（与同 Gateway 其它工作区隔离）。 */
    async registerWorkspaceSessionKey(sessionKey: string): Promise<void> {
        const k = String(sessionKey).trim();
        if (!k) return;
        const cur = this.getWorkspaceKnownSessionKeys();
        if (cur.includes(k)) return;
        await this.persistWorkspaceKnownSessionKeys([...cur, k]);
    }

    private async unregisterWorkspaceSessionKey(sessionKey: string): Promise<void> {
        const k = String(sessionKey).trim();
        if (!k) return;
        const cur = this.getWorkspaceKnownSessionKeys();
        const next = cur.filter((x) => x !== k);
        if (next.length === cur.length) return;
        await this.persistWorkspaceKnownSessionKeys(next);
    }

    /** 升级或首次：若尚未有登记集合，用当前 workspace 的 plugin / lastUi 种子填充，避免丢已有选中会话。 */
    private async seedWorkspaceKnownSessionKeysFromMementoIfEmpty(): Promise<void> {
        if (this.getWorkspaceKnownSessionKeys().length > 0) return;
        const plug = this.configManager.getWorkspaceState<string>(PLUGIN_SESSION_KEY_STATE)?.trim();
        const last = this.configManager.getWorkspaceState<string>(LAST_UI_GATEWAY_SESSION_KEY)?.trim();
        const add: string[] = [];
        if (plug) add.push(plug);
        if (last && last !== plug) add.push(last);
        if (add.length === 0) return;
        await this.persistWorkspaceKnownSessionKeys(add);
    }

    /** 工作区切换后由 extension 调用：从 workspaceState 重载 plugin 指针 */
    reloadWorkspaceSessionFromStorage(): void {
        const p = this.configManager.getWorkspaceState<string>(PLUGIN_SESSION_KEY_STATE)?.trim();
        this.pluginSessionKey = p || null;
    }

    private async migrateLegacyGlobalSessionKeysToWorkspace(): Promise<void> {
        if (this.workspaceLegacyMigratePromise) {
            await this.workspaceLegacyMigratePromise;
            return;
        }
        this.workspaceLegacyMigratePromise = (async () => {
            const wLast = this.configManager.getWorkspaceState<string>(LAST_UI_GATEWAY_SESSION_KEY)?.trim();
            const wPlug = this.configManager.getWorkspaceState<string>(PLUGIN_SESSION_KEY_STATE)?.trim();
            if (wLast || wPlug) {
                return;
            }
            const gLast = this.configManager.getGlobalState<string>(LAST_UI_GATEWAY_SESSION_KEY)?.trim();
            const gPlug = this.configManager.getGlobalState<string>(PLUGIN_SESSION_KEY_STATE)?.trim();
            if (gLast) {
                await this.configManager.setWorkspaceState(LAST_UI_GATEWAY_SESSION_KEY, gLast);
            }
            if (gPlug) {
                await this.configManager.setWorkspaceState(PLUGIN_SESSION_KEY_STATE, gPlug);
                this.pluginSessionKey = gPlug;
            }
            if (gLast || gPlug) {
                await this.configManager.deleteGlobalState(LAST_UI_GATEWAY_SESSION_KEY);
                await this.configManager.deleteGlobalState(PLUGIN_SESSION_KEY_STATE);
                await this.configManager.setWorkspaceState(WORKSPACE_CHAT_BOOTSTRAPPED_KEY, true);
            }
        })();
        await this.workspaceLegacyMigratePromise;
    }

    isWorkspaceChatBootstrapped(): boolean {
        return this.configManager.getWorkspaceState<boolean>(WORKSPACE_CHAT_BOOTSTRAPPED_KEY) === true;
    }

    async markWorkspaceChatBootstrapped(): Promise<void> {
        await this.configManager.setWorkspaceState(WORKSPACE_CHAT_BOOTSTRAPPED_KEY, true);
    }

    /** 命令「重载 OpenClaw 规则」：清空规则文件缓存 */
    clearWorkspaceRulesCache(): void {
        this.workspaceRulesCache.clear();
    }

    /**
     * 读取工作区根下 `.openclaw/rules.md` 或 `OPENCLAW.md`（先命中者），带 mtime 缓存。
     */
    private async loadWorkspaceRulesSnippet(workspaceRoot: string | undefined): Promise<string> {
        if (!workspaceRoot?.trim()) return '';
        const rootUri = vscode.Uri.file(workspaceRoot);
        const candidates = ['.openclaw/rules.md', 'OPENCLAW.md'];
        for (const rel of candidates) {
            const u = vscode.Uri.joinPath(rootUri, ...rel.split('/'));
            const key = u.fsPath;
            try {
                const stat = await vscode.workspace.fs.stat(u);
                const cached = this.workspaceRulesCache.get(key);
                if (cached && cached.mtime === stat.mtime) {
                    let t = cached.text;
                    if (t && t.length > PROJECT_RULES_MAX_CHARS) {
                        t = `${t.slice(0, PROJECT_RULES_MAX_CHARS)}\n\n[...truncated]`;
                    }
                    return t ? `Project rules (${rel}):\n${t}\n\n` : '';
                }
                const buf = await vscode.workspace.fs.readFile(u);
                let text = Buffer.from(buf).toString('utf8').trim();
                if (text.length > PROJECT_RULES_MAX_CHARS) {
                    text = `${text.slice(0, PROJECT_RULES_MAX_CHARS)}\n\n[...truncated]`;
                }
                this.workspaceRulesCache.set(key, { mtime: stat.mtime, text });
                return text ? `Project rules (${rel}):\n${text}\n\n` : '';
            } catch {
                this.workspaceRulesCache.delete(key);
            }
        }
        return '';
    }

    /** 持久化的会话总结标题（侧栏优先展示） */
    getPersistedSessionLabel(sessionKey: string): string | undefined {
        const k = String(sessionKey).trim();
        if (!k) return undefined;
        return this.sessionSummaryLabels.get(k);
    }

    /**
     * Webview 根据当前消息算出的总结；写入 globalState 并尽力 `sessions.patch`。
     * @returns 规范化后的 label（未写入则 undefined）
     */
    async applySessionSummaryFromClient(
        sessionKey: string | undefined,
        label: string | undefined
    ): Promise<string | undefined> {
        const k = typeof sessionKey === 'string' ? sessionKey.trim() : '';
        let L = typeof label === 'string' ? label.trim() : '';
        if (!k || !L) return undefined;
        if (L.length > SESSION_SUMMARY_LABEL_MAX) {
            L = `${L.slice(0, SESSION_SUMMARY_LABEL_MAX - 1)}…`;
        }
        if (this.sessionSummaryLabels.get(k) === L) return undefined;
        await this.persistSessionSummaryForKey(k, L);
        return L;
    }

    /**
     * 根据 Gateway 历史生成总结并持久化（与 Webview 算法一致）。
     * @returns 新写入的 label；未变化或无内容则 undefined
     */
    async maybeUpdateSessionSummaryFromHistory(
        sessionKey: string,
        messages: GatewayHistoryMessage[]
    ): Promise<string | undefined> {
        const k = String(sessionKey).trim();
        if (!k) return undefined;
        const label = buildConversationSummaryLabel(
            messages.map((m) => ({ role: m.role, content: m.content }))
        );
        if (!label) return undefined;
        if (this.sessionSummaryLabels.get(k) === label) return undefined;
        await this.persistSessionSummaryForKey(k, label);
        return label;
    }

    private async persistSessionSummaryForKey(sessionKey: string, label: string): Promise<void> {
        const k = sessionKey.trim();
        let L = label.trim();
        if (!k || !L) return;
        if (L.length > SESSION_SUMMARY_LABEL_MAX) {
            L = `${L.slice(0, SESSION_SUMMARY_LABEL_MAX - 1)}…`;
        }
        this.sessionSummaryLabels.set(k, L);
        while (this.sessionSummaryLabels.size > SESSION_SUMMARY_LABELS_MAX_KEYS) {
            const first = this.sessionSummaryLabels.keys().next().value as string | undefined;
            if (!first) break;
            this.sessionSummaryLabels.delete(first);
        }
        await this.configManager.setGlobalState(
            SESSION_SUMMARY_LABELS_STATE,
            Object.fromEntries(this.sessionSummaryLabels)
        );
        void this.tryGatewayPatchSessionLabel(k, L);
    }

    private async tryGatewayPatchSessionLabel(sessionKey: string, label: string): Promise<void> {
        if (!this.ws || !this.isConnected) return;
        const attempts = [{ key: sessionKey, label }, { sessionKey, label }];
        for (const params of attempts) {
            try {
                await this.sendGatewayRpc('sessions.patch', params as Record<string, unknown>);
                console.log('OpenClaw: sessions.patch label ok:', sessionKey);
                return;
            } catch (e) {
                const msg = (e instanceof Error ? e.message : String(e)).toLowerCase();
                if (
                    msg.includes('unknown method') ||
                    msg.includes('not found') ||
                    msg.includes('unsupported')
                ) {
                    return;
                }
                console.debug('OpenClaw: sessions.patch label retry/fail:', e);
            }
        }
    }

    /**
     * 合并「list 中的 model」与扩展 memento，供 Webview 下拉展示（与 Gateway 一致优先）。
     */
    mergedSessionModelForWebview(s: GatewaySessionSummary): string {
        if ('listModel' in s) {
            return s.listModel ?? '';
        }
        return this.getSessionModel(s.key);
    }

    /**
     * 合并 sessions.list 中的 `agentId` 与本地 memento，供侧栏展示与新建会话默认值。
     */
    mergedSessionAgentForWebview(s: GatewaySessionSummary): string {
        if ('listAgentId' in s) {
            return s.listAgentId ?? '';
        }
        return this.getSessionAgent(s.key);
    }

    async removePersistedSessionLabel(sessionKey: string): Promise<void> {
        const k = String(sessionKey).trim();
        if (!k || !this.sessionSummaryLabels.has(k)) return;
        this.sessionSummaryLabels.delete(k);
        await this.configManager.setGlobalState(
            SESSION_SUMMARY_LABELS_STATE,
            Object.fromEntries(this.sessionSummaryLabels)
        );
    }

    /**
     * 侧栏是否显示删除：仅本扩展分配过的 key，或本地 fallback `openclaw-vscode-*`。
     * 来自 Gateway 其它端 / 默认 `main` 等不在此列则不可删。
     */
    canDeleteSessionFromSidebar(sessionKey: string): boolean {
        const k = String(sessionKey).trim();
        if (!k) return false;
        if (this.isLocalFallbackSessionKey(k)) return true;
        return this.extensionCreatedSessionKeys.includes(k);
    }

    private async rememberExtensionCreatedSession(sessionKey: string): Promise<void> {
        const k = String(sessionKey).trim();
        if (!k) return;
        if (this.extensionCreatedSessionKeys.includes(k)) return;
        this.extensionCreatedSessionKeys.push(k);
        while (this.extensionCreatedSessionKeys.length > EXTENSION_CREATED_SESSION_KEYS_MAX) {
            this.extensionCreatedSessionKeys.shift();
        }
        await this.configManager.setGlobalState(EXTENSION_CREATED_SESSION_KEYS_STATE, this.extensionCreatedSessionKeys);
    }

    private async forgetExtensionCreatedSession(sessionKey: string): Promise<void> {
        const k = String(sessionKey).trim();
        if (!k) return;
        const next = this.extensionCreatedSessionKeys.filter((x) => x !== k);
        if (next.length === this.extensionCreatedSessionKeys.length) return;
        this.extensionCreatedSessionKeys = next;
        await this.configManager.setGlobalState(EXTENSION_CREATED_SESSION_KEYS_STATE, this.extensionCreatedSessionKeys);
    }

    private updateUrls() {
        const host = this.configManager.get('host');
        const port = this.configManager.get('port');
        this.wsUrl = `ws://${host}:${port}`;
    }

    /** Remove all map keys that reference the same pending chat entry (req id + server runId aliases). */
    private removePendingChatEntry(entry: PendingChatEntry): boolean {
        let removed = false;
        for (const [k, v] of [...this.pendingChat.entries()]) {
            if (v === entry) {
                this.pendingChat.delete(k);
                removed = true;
            }
        }
        return removed;
    }

    private resolvePendingChatEntry(entry: PendingChatEntry, text: string): void {
        this.removePendingChatEntry(entry);
        const stripped = this.stripGatewayEchoFromAssistantStream(text, entry);
        const use =
            stripped.trim().length > 0
                ? stripped
                : (entry.streamingDisplayAccumulator?.trim() ?? '');
        entry.resolve(use);
    }

    /**
     * 部分 Gateway 会把本条 `chat.send` 的正文回显进助手流，侧栏否则会像「助手气泡里全是自己发的话」。
     * - 整段 `params.message` 前缀：剥掉。
     * - 仅回显 `[User]` 后一行（不含 `[Context]` 前缀）：也需剥掉，否则短句会与用户输入逐字相同（见 strip 内注释）。
     */
    private stripGatewayEchoFromAssistantStream(raw: string, entry: PendingChatEntry): string {
        const sent = entry.sentMessageForEchoStrip;
        const userLine = entry.sentUserLineForEchoStrip;
        const norm = (s: string) => s.replace(/\r\n/g, '\n');
        const a = norm(raw);
        if (sent != null && sent.length > 0) {
            const b = norm(sent);
            if (b.startsWith(a)) {
                return '';
            }
            if (a.startsWith(b)) {
                return a.slice(b.length).replace(/^\s+/, '');
            }
        }
        if (
            userLine &&
            userLine.trim().length > 0 &&
            sent != null &&
            sent.includes('[User]\n') &&
            a.trim() === norm(userLine).trim()
        ) {
            return '';
        }
        return raw;
    }

    private emitAssistantStreamDelta(entry: PendingChatEntry, raw: string): void {
        if (!entry.onDelta) return;
        const shown = this.stripGatewayEchoFromAssistantStream(raw, entry);
        entry.streamingDisplayAccumulator = shown;
        entry.onDelta(shown);
    }

    private rejectPendingChatEntry(entry: PendingChatEntry, err: Error): void {
        this.removePendingChatEntry(entry);
        entry.reject(err);
    }

    private pendingChatHasEntry(entry: PendingChatEntry): boolean {
        for (const v of this.pendingChat.values()) {
            if (v === entry) return true;
        }
        return false;
    }

    /**
     * 中止当前进行中的 chat.send：先尽力调用 Gateway **`chat.abort`**（OpenClaw `ChatAbortParamsSchema`：`sessionKey` + 可选 `runId`），再本地 reject。
     * 旧版 Gateway 若无此方法会打日志并仍做本地取消。
     */
    async cancelPendingChatGeneration(): Promise<boolean> {
        const unique = [...new Set(this.pendingChat.values())];
        if (unique.length === 0) {
            return false;
        }
        for (const entry of unique) {
            try {
                if (this.ws && this.isConnected && entry.sessionKey?.trim()) {
                    const params: Record<string, unknown> = { sessionKey: entry.sessionKey.trim() };
                    const rid = entry.serverRunId?.trim();
                    if (rid) {
                        params.runId = rid;
                    }
                    await this.sendGatewayRpc('chat.abort', params);
                }
            } catch (e) {
                console.warn('OpenClaw: chat.abort failed (local stop still applied):', e);
            }
            if (this.pendingChatHasEntry(entry)) {
                this.rejectPendingChatEntry(entry, new Error(OPENCLAW_USER_ABORT_MESSAGE));
            }
        }
        return true;
    }

    /** Gateway may use state "final" or other terminal labels. */
    private isTerminalChatState(state: unknown): boolean {
        if (typeof state !== 'string') return false;
        const s = state.toLowerCase();
        return (
            s === 'final' ||
            s === 'complete' ||
            s === 'completed' ||
            s === 'done' ||
            s === 'success' ||
            s === 'aborted'
        );
    }

    /** 用户中止 / Gateway 取消本轮：应走 reject → 侧栏 chatStreamStopped（回滚 UI），不可 resolve 成 chatStreamDone */
    private isUserCancelledChatTerminal(stateOrStatus: unknown): boolean {
        if (typeof stateOrStatus !== 'string') return false;
        const s = stateOrStatus.toLowerCase();
        return s === 'aborted' || s === 'cancelled' || s === 'canceled' || s === 'stopped';
    }

    private clampActivityString(s: string, max: number): string {
        const t = s.replace(/\r\n/g, '\n').trim();
        if (t.length <= max) return t;
        return `${t.slice(0, Math.max(0, max - 1))}…`;
    }

    private stringifyForToolBody(val: unknown, max: number): string {
        if (val == null) return '';
        if (typeof val === 'string') return this.clampActivityString(val, max);
        if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'bigint') {
            return String(val);
        }
        try {
            return this.clampActivityString(JSON.stringify(val, null, 2), max);
        } catch {
            return this.clampActivityString(String(val), max);
        }
    }

    /**
     * 与侧栏历史气泡同级：Markdown（### 标题、- 列表、多行 ``` 代码块），便于展示参数/结果。
     */
    private formatToolStreamBodyMarkdown(name: string, phase: string, data: Record<string, unknown>): string {
        const skip = new Set(['name', 'toolName', 'phase']);
        const lines: string[] = [];
        lines.push(`### ${name} · \`${phase || '—'}\``);
        lines.push('');

        const seen = new Set<string>();
        const emitField = (key: string, val: unknown) => {
            if (val == null || skip.has(key)) return;
            const str = this.stringifyForToolBody(val, 24_000);
            if (!str.trim()) return;
            seen.add(key);
            lines.push(`- **${key}**`);
            lines.push('');
            if (str.includes('\n') || str.length > 160) {
                lines.push('```text');
                lines.push(this.clampActivityString(str, 12_000));
                lines.push('```');
            } else {
                lines.push(`  \`${str.replace(/`/g, "'")}\``);
            }
            lines.push('');
        };

        const priority = [
            'command',
            'cmd',
            'shell',
            'cwd',
            'path',
            'filePath',
            'file',
            'uri',
            'url',
            'pattern',
            'query',
            'glob',
            'target',
            'toolCallId',
            'callId',
            'id',
            'sessionKey',
            'args',
            'input',
            'arguments',
            'params',
            'parameters',
            'payload',
            'description',
            'message',
            'title',
            'result',
            'partialResult',
            'output',
            'stdout',
            'stderr',
            'error'
        ];
        for (const k of priority) {
            if (data[k] !== undefined) emitField(k, data[k]);
        }
        for (const [k, v] of Object.entries(data)) {
            if (skip.has(k) || seen.has(k)) continue;
            if (['seq', 'ts', 'delta'].includes(k)) continue;
            emitField(k, v);
        }

        return lines.join('\n').trim();
    }

    private formatLifecycleBodyMarkdown(phase: string, data: Record<string, unknown>): string {
        const lines: string[] = [`### 运行 · \`${phase}\``, ''];
        const keys = ['stopReason', 'error', 'model', 'provider', 'agentId', 'subagent'];
        for (const k of keys) {
            const v = data[k];
            if (typeof v !== 'string' || !v.trim()) continue;
            const str = this.clampActivityString(v, 8_000);
            lines.push(`- **${k}**`);
            lines.push('');
            if (str.includes('\n') || str.length > 160) {
                lines.push('```text');
                lines.push(str);
                lines.push('```');
            } else {
                lines.push(`  \`${str.replace(/`/g, "'")}\``);
            }
            lines.push('');
        }
        return lines.join('\n').trim();
    }

    private buildToolStreamActivity(
        data: Record<string, unknown>,
        kind: 'tool' | 'session.tool'
    ): ChatStreamActivity | null {
        const phase = typeof data.phase === 'string' ? data.phase : '';
        const name =
            typeof data.name === 'string'
                ? data.name
                : typeof data.toolName === 'string'
                  ? data.toolName
                  : typeof data.id === 'string'
                    ? data.id
                    : 'tool';
        const line = phase ? `${name} · ${phase}` : name !== 'tool' ? name : 'tool';
        const body = this.formatToolStreamBodyMarkdown(name, phase, data);
        const dataKeys = Object.keys(data).filter(
            k => !['name', 'toolName', 'phase', 'seq', 'ts', 'delta'].includes(k)
        );
        if (line === 'tool' && !phase && dataKeys.length === 0) {
            return null;
        }
        return {
            kind,
            line,
            ...(body.length > 0 ? { body } : {})
        };
    }

    /** Register server runId / job id as alias so event frames can match pending chat. */
    private aliasPendingChatKeys(entry: PendingChatEntry, ...ids: unknown[]): void {
        for (const id of ids) {
            if (id == null) continue;
            const s = typeof id === 'string' ? id : typeof id === 'number' || typeof id === 'bigint' ? String(id) : '';
            if (s.length > 0 && !this.pendingChat.has(s)) {
                this.pendingChat.set(s, entry);
            }
        }
    }

    private notePendingServerRunId(entry: PendingChatEntry, runId: unknown): void {
        if (runId == null) return;
        const s = typeof runId === 'string' ? runId.trim() : String(runId).trim();
        if (s.length > 0) {
            entry.serverRunId = s;
        }
    }

    /** Match a chat/agent event payload to the pending chat entry (by runId or single pending). */
    private findPendingForChatPayload(payload: Record<string, unknown> | undefined): PendingChatEntry | undefined {
        if (!payload || this.pendingChat.size === 0) return undefined;
        const runId = payload.runId;
        let pending = runId != null ? this.pendingChat.get(String(runId)) : undefined;
        if (!pending && this.pendingChat.size === 1) {
            pending = this.pendingChat.entries().next().value?.[1];
        }
        return pending;
    }

    private getChatResponseTimeoutMs(): number {
        const sec = this.configManager.get('chatResponseTimeoutSeconds');
        const s = typeof sec === 'number' && sec >= 60 ? sec : 600;
        return s * 1000;
    }

    async connect(options?: OpenClawConnectOptions): Promise<void> {
        const ephemeral = options?.ephemeral === true;
        if (!ephemeral && this.ws && this.isConnected) {
            return;
        }

        const wsUrl = options?.wsUrl ?? this.wsUrl;
        const tokenRaw = options?.token ?? this.configManager.get('apiKey');
        const token = tokenRaw != null ? String(tokenRaw) : '';
        if (!token.trim()) {
            throw new Error(
                ephemeral
                    ? 'Token 不能为空（与侧栏「连接」相同，用于 Gateway connect）'
                    : 'OpenClaw Gateway token not configured (openclaw.apiKey)'
            );
        }

        // Dynamic import: packaged VSIX may omit or relocate `node_modules`; loading `ws` only here lets
        // `activate()` run so the sidebar tree registers. If `ws` is missing, connect fails with a clear error.
        const { default: WebSocketCtor } = await import('ws');

        const timeoutMs = ephemeral ? (options?.timeoutMs ?? 15000) : (options?.timeoutMs ?? 10000);

        return new Promise((resolve, reject) => {
            const ws = new WebSocketCtor(wsUrl);
            if (!ephemeral) {
                this.ws = ws;
            }
            let resolved = false;
            let connectReqId: string | null = null;
            const connectTimeout = setTimeout(() => {
                if (resolved) return;
                resolved = true;
                ws.close();
                if (!ephemeral) {
                    this.ws = null;
                    this.isConnected = false;
                }
                reject(new Error('Connection timeout (no hello-ok from Gateway)'));
            }, timeoutMs);

            const finishConnectAfterHelloOk = async () => {
                if (resolved) return;
                clearTimeout(connectTimeout);
                if (ephemeral) {
                    resolved = true;
                    ws.close();
                    resolve();
                    return;
                }
                try {
                    await this.ensureWorkspaceSessionStorageReady();
                    await this.ensurePluginSessionKey();
                    await this.subscribeGatewaySessionEvents();
                    if (resolved) return;
                    resolved = true;
                    this.isConnected = true;
                    console.log('WebSocket connected to OpenClaw Gateway');
                    resolve();
                } catch (e) {
                    if (!resolved) {
                        resolved = true;
                        this.isConnected = false;
                        reject(e instanceof Error ? e : new Error(String(e)));
                    }
                    ws.close();
                    this.ws = null;
                }
            };

            const doReject = (err: Error) => {
                if (resolved) return;
                resolved = true;
                clearTimeout(connectTimeout);
                if (!ephemeral) {
                    this.isConnected = false;
                }
                try {
                    ws.close();
                } catch {
                    /* noop */
                }
                reject(err);
            };

            ws.on('open', () => {
                // Wait for connect.challenge; do not set isConnected yet
            });

            ws.on('message', async (data: Buffer | string) => {
                const raw = data.toString();
                try {
                    const msg = JSON.parse(raw);
                    if (msg.type === 'event' && msg.event === 'connect.challenge') {
                        const payload = msg.payload || {};
                        const nonce = payload.nonce || '';
                        const ts = payload.ts ?? 0;
                        const { deviceId, publicKey, signatureB64, signedAt } = await this.signChallenge(nonce, ts, token);
                        const reqId = `vscode-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
                        connectReqId = reqId;
                        ws.send(JSON.stringify({
                            type: 'req',
                            id: reqId,
                            method: 'connect',
                            params: {
                                minProtocol: 3,
                                maxProtocol: 3,
                                client: { id: 'cli', version: '0.1.0', platform: 'macos', mode: 'cli' },
                                role: 'operator',
                                scopes: ['operator.read', 'operator.write', 'operator.admin'],
                                caps: [GATEWAY_CONNECT_CAPS_TOOL_EVENTS],
                                commands: [],
                                permissions: {},
                                auth: { token },
                                locale: 'en-US',
                                userAgent: 'openclaw-cli/0.1.0',
                                device: {
                                    id: deviceId,
                                    publicKey,
                                    signature: signatureB64,
                                    signedAt,
                                    nonce
                                }
                            }
                        }));
                        return;
                    }
                    if (msg.type === 'res' && msg.id && this.pendingRpc.has(msg.id)) {
                        const entry = this.pendingRpc.get(msg.id)!;
                        this.pendingRpc.delete(msg.id);
                        clearTimeout(entry.timeoutId);
                        if (msg.ok === true) {
                            entry.resolve(msg.payload);
                        } else {
                            const errMsg = msg.error?.message || msg.error?.code || JSON.stringify(msg.error ?? 'RPC failed');
                            entry.reject(new Error(errMsg));
                        }
                        return;
                    }
                    if (msg.type === 'res' && msg.id && connectReqId !== null && msg.id === connectReqId) {
                        if (msg.ok === true && msg.payload?.type === 'hello-ok') {
                            void finishConnectAfterHelloOk();
                            return;
                        }
                        if (msg.ok === false) {
                            const errMsg = msg.error?.message || msg.error?.code || JSON.stringify(msg.error);
                            doReject(new Error(`Gateway rejected connect: ${errMsg}`));
                            return;
                        }
                    }
                    // Chat: res for chat.send id — may be ack only (wait for event) or immediate body
                    if (msg.type === 'res' && msg.id) {
                        const pending = this.pendingChat.get(msg.id);
                        if (pending) {
                            if (msg.ok === false) {
                                const errMsg = msg.error?.message || msg.error?.code || String(msg.error ?? 'Chat failed');
                                this.rejectPendingChatEntry(pending, new Error(errMsg));
                                return;
                            }
                            if (msg.ok === true) {
                                const pl = (msg.payload ?? {}) as Record<string, unknown>;
                                const st = String(pl.status ?? '').toLowerCase();
                                const inProgress = ['started', 'pending', 'running', 'streaming', 'queued', 'processing'].includes(st);
                                if (inProgress) {
                                    this.aliasPendingChatKeys(pending, pl.runId, pl.jobId, pl.id);
                                    this.notePendingServerRunId(pending, pl.runId);
                                    pending.bumpChatTimeout?.();
                                    if (!pending.seenChatAck) {
                                        pending.seenChatAck = true;
                                    }
                                    /** 不向侧栏「过程」推送 chat.send 占位行（如 Gateway · started），避免与加载态重复 */
                                    return;
                                }
                                if (this.isUserCancelledChatTerminal(st)) {
                                    this.rejectPendingChatEntry(
                                        pending,
                                        new Error(OPENCLAW_USER_ABORT_MESSAGE)
                                    );
                                    return;
                                }
                                const nested = pl.message ?? pl.text ?? pl.content ?? pl.response ?? null;
                                const direct = this.extractChatMessageText(nested ?? pl);
                                if (direct.length > 0) {
                                    this.resolvePendingChatEntry(pending, direct);
                                    return;
                                }
                                // Ack-style ok with no body yet — keep waiting (avoid resolve('') so UI stays correct)
                                if (pl.runId != null || pl.jobId != null || Object.keys(pl).length === 0) {
                                    this.aliasPendingChatKeys(pending, pl.runId, pl.jobId, pl.id);
                                    this.notePendingServerRunId(pending, pl.runId);
                                    pending.bumpChatTimeout?.();
                                    if (!pending.seenChatAck) {
                                        pending.seenChatAck = true;
                                    }
                                    /** 同上：不推送「等待事件流」占位，减少无信息过程条 */
                                    return;
                                }
                                // 无 runId 且无正文的 ok：不要空串收尾，继续等 chat/agent 终态或流式（否则侧栏空白而 history 有全文）
                                return;
                            }
                        }
                    }
                    if (this.pendingChat.size > 0 && msg.type === 'event' && (msg.event === 'chat' || msg.event === 'agent')) {
                        const p = msg.payload as Record<string, unknown> | undefined;
                        const pending = this.findPendingForChatPayload(p);
                        if (pending && p?.runId != null) {
                            this.notePendingServerRunId(pending, p.runId);
                        }
                        const stRaw = p?.state;
                        const st = typeof stRaw === 'string' ? stRaw.toLowerCase() : '';
                        const isErr = st === 'error' || st === 'failed';
                        const isTerm = this.isTerminalChatState(stRaw);
                        if (pending?.bumpChatTimeout && !isTerm && !isErr) {
                            pending.bumpChatTimeout();
                        }
                        if (pending?.onDelta && msg.event === 'chat' && st === 'delta' && !isErr && p) {
                            const m = p.message ?? p;
                            const text = this.extractChatMessageText(m);
                            if (text.length > 0) {
                                pending.lastStreamTextLen = Math.max(
                                    pending.lastStreamTextLen ?? 0,
                                    text.length
                                );
                                this.emitAssistantStreamDelta(pending, text);
                            }
                        }
                    }
                    if (this.pendingChat.size > 0 && msg.type === 'event' && msg.event === 'agent') {
                        const p = msg.payload as Record<string, unknown> | undefined;
                        const pending = this.findPendingForChatPayload(p);
                        if (pending && p?.runId != null) {
                            this.notePendingServerRunId(pending, p.runId);
                        }
                        const stream = typeof p?.stream === 'string' ? p.stream : '';
                        const data = p?.data as Record<string, unknown> | undefined;

                        if (stream === 'tool' && pending?.onActivity && data && typeof data === 'object') {
                            const ev = this.buildToolStreamActivity(data, 'tool');
                            if (ev) pending.onActivity(ev);
                        }

                        /** 部分部署里 chat.delta 被 dropIfSlow 丢帧，agent.assistant 仍带累计/片段 text */
                        if (stream === 'assistant' && pending?.onDelta && data && typeof data === 'object') {
                            const rawText =
                                typeof data.text === 'string'
                                    ? data.text
                                    : this.extractChatMessageText({ content: data.content });
                            if (rawText.length > 0) {
                                const prev = pending.lastStreamTextLen ?? 0;
                                if (rawText.length >= prev) {
                                    pending.lastStreamTextLen = rawText.length;
                                    this.emitAssistantStreamDelta(pending, rawText);
                                }
                            }
                        }

                        if (stream === 'lifecycle' && pending?.onActivity && data && typeof data === 'object') {
                            const phase = typeof data.phase === 'string' ? data.phase : '';
                            /** 跳过 start/started 等纯占位阶段，与 Gateway 握手信息重复、信息量低 */
                            const trivial = /^(start|started)$/i.test(phase.trim());
                            if (phase && !trivial) {
                                const body = this.formatLifecycleBodyMarkdown(phase, data);
                                pending.onActivity({
                                    kind: 'lifecycle',
                                    line: `运行 · ${phase}`,
                                    ...(body.length > 36 ? { body } : {})
                                });
                            }
                        }
                    }
                    /** 与 Web UI 一致：按 session 订阅时工具镜像在 session.tool */
                    if (this.pendingChat.size > 0 && msg.type === 'event' && msg.event === 'session.tool') {
                        const p = msg.payload as Record<string, unknown> | undefined;
                        const pending = this.findPendingForChatPayload(p);
                        const data = p?.data as Record<string, unknown> | undefined;
                        if (pending?.onActivity && data && typeof data === 'object') {
                            const ev = this.buildToolStreamActivity(data, 'session.tool');
                            if (ev) pending.onActivity(ev);
                        }
                    }
                    if (this.pendingChat.size > 0 && msg.type === 'event' && (msg.event === 'chat' || msg.event === 'agent' || msg.event === 'session.message')) {
                        console.debug(
                            '[OpenClaw] event:',
                            msg.event,
                            'state:',
                            (msg.payload as Record<string, unknown> | undefined)?.state,
                            'runId:',
                            (msg.payload as Record<string, unknown> | undefined)?.runId
                        );
                    }
                    // Gateway: event "chat" / "agent" terminal state carries the assistant message
                    const chatPayload = msg.type === 'event' && (msg.event === 'chat' || msg.event === 'agent') ? (msg.payload as Record<string, unknown> | undefined) : undefined;
                    const isChatFinal =
                        chatPayload != null && this.isTerminalChatState(chatPayload.state);
                    if (isChatFinal && (msg.event === 'chat' || msg.event === 'agent')) {
                        const runId = chatPayload.runId;
                        let pending = runId ? this.pendingChat.get(String(runId)) : undefined;
                        if (!pending && this.pendingChat.size === 1) {
                            const only = this.pendingChat.entries().next().value as [string, PendingChatEntry] | undefined;
                            pending = only?.[1];
                        }
                        if (pending) {
                            const st = chatPayload.state;
                            if (this.isUserCancelledChatTerminal(st)) {
                                this.rejectPendingChatEntry(
                                    pending,
                                    new Error(OPENCLAW_USER_ABORT_MESSAGE)
                                );
                                return;
                            }
                            const m = chatPayload.message ?? chatPayload;
                            const text = this.extractChatMessageText(m);
                            this.resolvePendingChatEntry(pending, text);
                            return;
                        }
                    }
                    // session.message：仅续期超时，不在这里 resolve。部分 Gateway 先推送片段或空壳，再以 chat/agent final
                    // 写全文；若此处提前 resolve，侧栏会以短/空正文结束轮次，而 chat.history 仍为完整 transcript。
                    if (msg.type === 'event' && msg.event === 'session.message' && msg.payload && this.pendingChat.size >= 1) {
                        const p = msg.payload as Record<string, unknown>;
                        this.findPendingForChatPayload(p)?.bumpChatTimeout?.();
                    }
                    if (msg.type === 'event' && msg.event === 'chat' && msg.payload?.state === 'error') {
                        const ep = msg.payload as Record<string, unknown>;
                        const runId = ep.runId;
                        let pending = runId ? this.pendingChat.get(String(runId)) : undefined;
                        if (!pending && this.pendingChat.size === 1) {
                            pending = this.pendingChat.entries().next().value?.[1];
                        }
                        if (pending) {
                            this.rejectPendingChatEntry(pending, new Error(String(ep.errorMessage ?? 'Chat error')));
                            return;
                        }
                    }
                    // Gateway 每 ~30s 广播 tick / health（见 openclaw server-maintenance）。长时间无 chat/agent 帧时
                    // 仍表示连接与任务存活，应重置本地 chat 空闲超时，否则会误杀「模型仍在思考」的轮次。
                    if (msg.type === 'event') {
                        const ev = typeof msg.event === 'string' ? msg.event : '';
                        if (
                            (ev === 'tick' || ev === 'health' || ev === 'heartbeat') &&
                            this.pendingChat.size > 0
                        ) {
                            const seen = new Set<PendingChatEntry>();
                            for (const p of this.pendingChat.values()) {
                                if (!seen.has(p)) {
                                    seen.add(p);
                                    p.bumpChatTimeout?.();
                                }
                            }
                        }
                        return;
                    }
                    this.handleWebSocketMessage(raw);
                } catch (e) {
                    console.error('WS message parse error:', e);
                }
            });

            ws.on('error', (error: Error) => {
                console.error('WebSocket error:', error);
                doReject(error instanceof Error ? error : new Error(String(error)));
            });

            ws.on('close', () => {
                if (!ephemeral) {
                    this.isConnected = false;
                    this.ws = null;
                    if (resolved) {
                        if (!this.expectCloseFromUser) {
                            this.sessionEventsSubscribed = false;
                            this.rejectAllPendingWorkloads('与 OpenClaw Gateway 的连接已断开');
                            this.onConnectionLost?.();
                        }
                        this.expectCloseFromUser = false;
                    }
                }
                if (!resolved) {
                    doReject(new Error('WebSocket closed before hello-ok'));
                }
            });
        });
    }

    private async getOrCreateDeviceKey(): Promise<{ privateKeyDer: Buffer; rawPubKey: Buffer }> {
        const stored = await this.configManager.getSecret('openclaw.devicePrivateKey');
        if (stored) {
            const privateKeyDer = Buffer.from(stored, 'base64');
            const privateKeyObj = crypto.createPrivateKey({ key: privateKeyDer, format: 'der', type: 'pkcs8' });
            const pubKeyDer = crypto.createPublicKey(privateKeyObj).export({ type: 'spki', format: 'der' }) as Buffer;
            const rawPubKey = pubKeyDer.subarray(pubKeyDer.length - 32);
            return { privateKeyDer, rawPubKey };
        }
        const { publicKey: pubKeyDer, privateKey: privKeyDer } = crypto.generateKeyPairSync('ed25519', {
            publicKeyEncoding: { type: 'spki', format: 'der' },
            privateKeyEncoding: { type: 'pkcs8', format: 'der' }
        });
        const privBuf = privKeyDer as Buffer;
        await this.configManager.setSecret('openclaw.devicePrivateKey', privBuf.toString('base64'));
        const pubBuf = pubKeyDer as Buffer;
        const rawPubKey = pubBuf.subarray(pubBuf.length - 32);
        return { privateKeyDer: privBuf, rawPubKey };
    }

    private async signChallenge(nonce: string, ts: number, token: string): Promise<{ deviceId: string; publicKey: string; signatureB64: string; signedAt: number }> {
        const { privateKeyDer, rawPubKey } = await this.getOrCreateDeviceKey();
        const deviceId = crypto.createHash('sha256').update(rawPubKey).digest('hex');
        const signedAtMs = typeof ts === 'number' && ts > 0 ? ts : Date.now();
        const scopes = 'operator.read,operator.write,operator.admin';
        const v2Payload = ['v2', deviceId, 'cli', 'cli', 'operator', scopes, String(signedAtMs), token || '', nonce].join('|');
        const privateKeyObj = crypto.createPrivateKey({ key: privateKeyDer, format: 'der', type: 'pkcs8' });
        const sig = crypto.sign(null, Buffer.from(v2Payload, 'utf8'), privateKeyObj);
        return {
            deviceId,
            publicKey: rawPubKey.toString('base64'),
            signatureB64: sig.toString('base64'),
            signedAt: signedAtMs
        };
    }

    private rejectAllPendingWorkloads(reason: string): void {
        for (const [, entry] of this.pendingRpc) {
            clearTimeout(entry.timeoutId);
            entry.reject(new Error(reason));
        }
        this.pendingRpc.clear();
        const seenChat = new Set<PendingChatEntry>();
        for (const [, p] of this.pendingChat) {
            if (!seenChat.has(p)) {
                seenChat.add(p);
                p.reject(new Error(reason));
            }
        }
        this.pendingChat.clear();
    }

    async disconnect(): Promise<void> {
        this.expectCloseFromUser = true;
        this.sendGatewaySessionUnsubscribeFireAndForget();
        this.rejectAllPendingWorkloads('Disconnected');
        if (this.ws) {
            this.ws.close();
            this.ws = null;
            this.isConnected = false;
        } else {
            this.expectCloseFromUser = false;
        }
    }

    async sendChatRequest(request: ChatRequest, stream?: ChatStreamCallbacks): Promise<ChatResponse> {
        const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
        const ctx = request.context;
        const userPrompt = normalizeUserPromptForGateway(request.prompt);
        const maxSel = Math.min(
            Math.max(Number(this.configManager.get('maxSelectedChars')) || 2000, 200),
            200000
        );
        const maxList = Math.min(
            Math.max(Number(this.configManager.get('maxWorkspaceFilesInPrompt')) || 20, 0),
            500
        );
        const rawSel = ctx.selectedCode || '';
        const selectedSlice = rawSel.slice(0, maxSel);
        const selTrunc = rawSel.length > maxSel;
        const includeDiscovery = ctx.includeWorkspaceDiscoveryInPrompt === true;
        const filesSample = includeDiscovery ? (ctx.workspaceFiles || []).slice(0, maxList) : [];
        const rulesText = await this.loadWorkspaceRulesSnippet(ctx.workspaceRoot);
        const hasAttached = (ctx.attachedFiles?.length ?? 0) > 0;
        const extraAppend = (ctx.extraSystemAppend || '').trim();

        const needsSystem =
            Boolean(ctx.filePath) ||
            Boolean(rawSel) ||
            (includeDiscovery && Boolean(ctx.workspaceRoot)) ||
            filesSample.length > 0 ||
            hasAttached ||
            rulesText.length > 0 ||
            Boolean(extraAppend);

        if (needsSystem) {
            let systemContent = '';
            if (rulesText) {
                systemContent += rulesText;
            }
            if (includeDiscovery && ctx.workspaceRoot) {
                systemContent += `Context workspace root (treat "this project" as this folder): ${ctx.workspaceRoot}\n`;
            }
            if (ctx.filePath) {
                systemContent += `Current file: ${displayPathForChatContext(ctx.filePath, ctx.workspaceRoot)}\n`;
            }
            if (rawSel) {
                systemContent += `Selected code:\n\`\`\`\n${selectedSlice}${selTrunc ? '\n[...truncated]' : ''}\n\`\`\`\n`;
            }
            if (includeDiscovery && filesSample.length) {
                systemContent += `Workspace files (sample under that root): ${filesSample.join(', ')}\n`;
            }
            if (ctx.attachedFiles?.length) {
                for (const af of ctx.attachedFiles) {
                    const rawP = (af.path || '(unknown)').trim() || '(unknown)';
                    const p =
                        rawP === '(unknown)' ? rawP : displayPathForChatContext(rawP, ctx.workspaceRoot);
                    systemContent += `\n### Attached file: ${p}\n\`\`\`\n${af.content}\n\`\`\`\n`;
                }
            }
            if (extraAppend) {
                systemContent += `\n${extraAppend}\n`;
            }
            if (systemContent) messages.push({ role: 'system', content: systemContent });
        }
        for (const m of ctx.sessionHistory || []) {
            messages.push({ role: m.role, content: m.content });
        }
        if (request.planExecutionPhase === true) {
            messages.push({ role: 'system', content: CHAT_PLAN_EXECUTION_PHASE_DIRECTIVE });
        } else if (request.planMode === true) {
            messages.push({
                role: 'system',
                content:
                    request.planRevise === true
                        ? CHAT_PLAN_REVISE_DIRECTIVE
                        : CHAT_PLAN_MODE_DIRECTIVE
            });
        }
        messages.push({ role: 'user', content: userPrompt });

        // Chat 仅通过 WebSocket（当前 Gateway 不提供 HTTP 对话接口）
        if (!this.ws || !this.isConnected) {
            throw new Error('请先点击 Connect 连接 OpenClaw，对话仅支持 WebSocket。');
        }
        try {
            const sessionKey =
                request.gatewaySessionKey && request.gatewaySessionKey.length > 0
                    ? request.gatewaySessionKey
                    : await this.ensurePluginSessionKey();
            const content = await this.sendChatRequestOverWs(messages, sessionKey, stream);
            const codeBlocks = this.parseCodeBlocksFromContent(content);
            return { text: content, codeBlocks };
        } catch (error) {
            const em = error instanceof Error ? error.message : String(error);
            if (em !== OPENCLAW_USER_ABORT_MESSAGE) {
                console.error('Chat request failed:', error);
            }
            throw error;
        }
    }

    /** Gateway 会话列表（sessions.list）。须已 WebSocket 连接。 */
    async listGatewaySessions(): Promise<NormalizedSessionsList> {
        await this.ensureWorkspaceSessionStorageReady();
        const attempts: Record<string, unknown>[] = [
            { limit: 200, includeDerivedTitles: true, includeLastMessage: true },
            { limit: 200, includeDerivedTitles: true },
            { limit: 200, messageLimit: 0 },
            { limit: 200 },
            {}
        ];
        let lastErr: Error | undefined;
        for (const params of attempts) {
            try {
                const payload = await this.sendGatewayRpc('sessions.list', params as Record<string, unknown>);
                const norm = normalizeSessionsListPayload(payload);
                const allowed = this.getWorkspaceKnownSessionKeySet();
                if (allowed.size > 0) {
                    norm.sessions = norm.sessions.filter((s) => allowed.has(s.key));
                    if (norm.activeSessionKey && !allowed.has(norm.activeSessionKey)) {
                        norm.activeSessionKey = undefined;
                    }
                } else {
                    norm.sessions = [];
                    norm.activeSessionKey = undefined;
                }
                this.mergeSessionModelsFromGatewayList(norm.sessions);
                void this.persistSessionModels();
                this.mergeSessionAgentsFromGatewayList(norm.sessions);
                void this.persistSessionAgents();
                return norm;
            } catch (e) {
                lastErr = e instanceof Error ? e : new Error(String(e));
            }
        }
        throw lastErr ?? new Error('sessions.list 失败');
    }

    /**
     * sessions.list 行若带 `model`，与 Gateway 对齐本地 `openclaw.sessionModels`（空字符串则清除）。
     */
    private mergeSessionModelsFromGatewayList(sessions: ReadonlyArray<GatewaySessionSummary>): void {
        for (const s of sessions) {
            if (!('listModel' in s)) continue;
            const m = s.listModel ?? '';
            if (m) {
                this.sessionModels.set(s.key, m);
            } else {
                this.sessionModels.delete(s.key);
            }
        }
    }

    private mergeSessionAgentsFromGatewayList(sessions: ReadonlyArray<GatewaySessionSummary>): void {
        for (const s of sessions) {
            if (!('listAgentId' in s)) continue;
            const a = s.listAgentId ?? '';
            if (a) {
                this.sessionAgents.set(s.key, a);
            } else {
                this.sessionAgents.delete(s.key);
            }
        }
    }

    /**
     * 记住用户在侧栏选中的会话，下次 `sessions.list` 同步后默认选中（若在列表中）。
     * 也会参考 Gateway 返回的 activeSessionKey、以及历史 pluginSessionKey。
     */
    async rememberGatewaySessionSelection(sessionKey: string): Promise<void> {
        if (!sessionKey || typeof sessionKey !== 'string') return;
        const k = sessionKey.trim();
        if (!k) return;
        await this.configManager.setWorkspaceState(LAST_UI_GATEWAY_SESSION_KEY, k);
        await this.configManager.setWorkspaceState(PLUGIN_SESSION_KEY_STATE, k);
        this.pluginSessionKey = k;
        await this.configManager.setWorkspaceState(WORKSPACE_CHAT_BOOTSTRAPPED_KEY, true);
        await this.registerWorkspaceSessionKey(k);
    }

    getSessionModel(sessionKey: string): string {
        const k = typeof sessionKey === 'string' ? sessionKey.trim() : '';
        if (!k) return '';
        return this.sessionModels.get(k)?.trim() ?? '';
    }

    async setSessionModel(sessionKey: string, model: string): Promise<void> {
        const k = typeof sessionKey === 'string' ? sessionKey.trim() : '';
        if (!k) return;
        const m = typeof model === 'string' ? model.trim() : '';
        if (m) {
            this.sessionModels.set(k, m);
        } else {
            this.sessionModels.delete(k);
        }
        await this.persistSessionModels();
        void this.tryGatewayPatchSessionModel(k, m ? m : null);
    }

    getSessionAgent(sessionKey: string): string {
        const k = typeof sessionKey === 'string' ? sessionKey.trim() : '';
        if (!k) return '';
        return this.sessionAgents.get(k)?.trim() ?? '';
    }

    /**
     * 记录侧栏为某会话选择的 Agent（用于新建会话及展示；官方 `sessions.patch` 无 `agentId`，已存在会话无法在协议层改绑）。
     */
    async setSessionAgent(sessionKey: string, agentId: string): Promise<void> {
        const k = typeof sessionKey === 'string' ? sessionKey.trim() : '';
        if (!k) return;
        const a = typeof agentId === 'string' ? agentId.trim() : '';
        if (a) {
            this.sessionAgents.set(k, a);
        } else {
            this.sessionAgents.delete(k);
        }
        await this.persistSessionAgents();
    }

    /** 侧栏会话列表「新建」时传入 `sessions.create` 的 `agentId`（与当前聊天会话无关） */
    getNextNewSessionAgent(): string {
        return this.nextNewSessionAgent.trim();
    }

    async setNextNewSessionAgent(agentId: string): Promise<void> {
        const a = typeof agentId === 'string' ? agentId.trim() : '';
        this.nextNewSessionAgent = a;
        await this.configManager.setGlobalState(NEXT_NEW_SESSION_AGENT_STATE, a);
    }

    /** Gateway `sessions.patch` 的 `model`（与官方 `SessionsPatchParamsSchema` 一致）；`null` 清空会话模型。 */
    private async tryGatewayPatchSessionModel(sessionKey: string, model: string | null): Promise<void> {
        if (!this.ws || !this.isConnected) return;
        const k = sessionKey.trim();
        if (!k) return;
        try {
            await this.sendGatewayRpc('sessions.patch', {
                key: k,
                model: model && model.trim() ? model.trim() : null
            } as Record<string, unknown>);
            console.log('OpenClaw: sessions.patch model ok:', k);
        } catch (e) {
            const msg = (e instanceof Error ? e.message : String(e)).toLowerCase();
            if (
                msg.includes('unknown method') ||
                msg.includes('not found') ||
                msg.includes('unsupported') ||
                msg.includes('invalid') ||
                msg.includes('validation')
            ) {
                return;
            }
            console.debug('OpenClaw: sessions.patch model fail:', e);
        }
    }

    private async persistSessionModels(): Promise<void> {
        while (this.sessionModels.size > SESSION_MODELS_MAX_KEYS) {
            const first = this.sessionModels.keys().next().value as string | undefined;
            if (!first) break;
            this.sessionModels.delete(first);
        }
        const obj: Record<string, string> = {};
        for (const [key, val] of this.sessionModels) {
            obj[key] = val;
        }
        await this.configManager.setGlobalState(SESSION_MODELS_STATE, obj);
    }

    private async persistSessionAgents(): Promise<void> {
        while (this.sessionAgents.size > SESSION_AGENTS_MAX_KEYS) {
            const first = this.sessionAgents.keys().next().value as string | undefined;
            if (!first) break;
            this.sessionAgents.delete(first);
        }
        const obj: Record<string, string> = {};
        for (const [key, val] of this.sessionAgents) {
            obj[key] = val;
        }
        await this.configManager.setGlobalState(SESSION_AGENTS_STATE, obj);
    }

    /**
     * 在已知合法 key 集合上解析同步后应选中的会话。
     * `useGatewayActive`: 为 false 时（工作区首次、尚未 bootstrap）不采用 Gateway 的 active，避免新项目抢到其它端当前会话。
     */
    resolvePreferredSessionKey(
        validKeys: Set<string>,
        gatewayActiveKey?: string,
        options?: { useGatewayActive: boolean }
    ): string | undefined {
        const useGa = options?.useGatewayActive !== false;
        const lastUi = this.configManager.getWorkspaceState<string>(LAST_UI_GATEWAY_SESSION_KEY)?.trim();
        if (lastUi && validKeys.has(lastUi)) return lastUi;
        if (useGa && gatewayActiveKey && validKeys.has(gatewayActiveKey)) return gatewayActiveKey;
        const plugin =
            (this.pluginSessionKey?.trim() ||
                this.configManager.getWorkspaceState<string>(PLUGIN_SESSION_KEY_STATE)?.trim()) ??
            '';
        if (plugin && validKeys.has(plugin)) return plugin;
        return undefined;
    }

    /**
     * `ensurePluginSessionKey` 得到的 key 可能暂不在 `sessions.list`（list 滞后或 Gateway 未列出）。
     * 补一行以便侧栏可选中、与「刚连接尚无列表项」时一致。
     */
    private mergePluginSessionRowIfAbsent(sorted: GatewaySessionSummary[]): GatewaySessionSummary[] {
        const key =
            this.pluginSessionKey?.trim() ||
            this.configManager.getWorkspaceState<string>(PLUGIN_SESSION_KEY_STATE)?.trim();
        if (!key) return sorted;
        if (sorted.some((s) => s.key === key)) return sorted;
        return [
            {
                key,
                title: 'OpenClaw VS Code',
                updatedAt: new Date().toISOString()
            },
            ...sorted
        ];
    }

    /** 排序后的列表 + 应默认选中的 key（可能 undefined，由调用方再取 [0]）。 */
    pickDefaultGatewaySessionAfterList(raw: NormalizedSessionsList): {
        sorted: GatewaySessionSummary[];
        preferKey: string | undefined;
    } {
        const sorted0 = sortGatewaySessionsByRecency(raw.sessions);
        const sorted = this.mergePluginSessionRowIfAbsent(sorted0);
        const keys = new Set(sorted.map((s) => s.key));
        const bootstrapped = this.isWorkspaceChatBootstrapped();
        const resolved = this.resolvePreferredSessionKey(keys, raw.activeSessionKey, {
            useGatewayActive: bootstrapped
        });
        const prefer = resolved ?? (bootstrapped ? sorted[0]?.key : undefined);
        return { sorted, preferKey: prefer };
    }

    /** 新建会话后拉列表：始终选中新 key；若 list 尚未包含该 key（延迟一致 / 解析差异），插入占位行避免 UI 仍停在旧会话。 */
    pickGatewaySessionAfterCreate(newKey: string, raw: NormalizedSessionsList): {
        sorted: GatewaySessionSummary[];
        preferKey: string | undefined;
    } {
        const sorted = sortGatewaySessionsByRecency(raw.sessions);
        const keys = new Set(sorted.map((s) => s.key));
        const merged: GatewaySessionSummary[] = keys.has(newKey)
            ? sorted
            : [
                  {
                      key: newKey,
                      title: '新会话',
                      updatedAt: new Date().toISOString()
                  },
                  ...sorted
              ];
        return { sorted: merged, preferKey: newKey };
    }

    /** 某会话的消息历史（chat.history；失败时尝试 sessions.preview）。 */
    async getGatewayChatHistory(sessionKey: string, limit = 120): Promise<GatewayHistoryMessage[]> {
        const keyVariants = [{ sessionKey, limit }, { key: sessionKey, limit }];
        for (const params of keyVariants) {
            try {
                const payload = await this.sendGatewayRpc('chat.history', params as Record<string, unknown>);
                return normalizeChatHistoryPayload(payload);
            } catch {
                /* try next */
            }
        }
        try {
            const payload = await this.sendGatewayRpc('sessions.preview', {
                sessionKey,
                messageLimit: limit
            });
            return normalizeChatHistoryPayload(payload);
        } catch {
            try {
                const payload = await this.sendGatewayRpc('sessions.preview', {
                    key: sessionKey,
                    messageLimit: limit
                });
                return normalizeChatHistoryPayload(payload);
            } catch {
                return [];
            }
        }
    }

    /**
     * 侧栏「新建会话」：与连接后首次 `ensurePluginSessionKey` **同一条实现**（`allocatePluginSessionKey`）。
     * 先 `resetPluginChatSession` 再分配，避免沿用旧缓存。
     * @param agentId 传入时由 `sessions.create` 绑定多 Agent 部署中的目标 Agent（见 OpenClaw `SessionsCreateParamsSchema`）。
     */
    async createSessionOnGateway(label = 'OpenClaw VS Code', agentId?: string): Promise<string> {
        await this.resetPluginChatSession();
        const key = await this.allocatePluginSessionKey(label, { agentId });
        const a = typeof agentId === 'string' ? agentId.trim() : '';
        if (a) {
            await this.setSessionAgent(key, a);
        }
        return key;
    }

    /** `allocatePluginSessionKey` 在 Gateway 无 `sessions.create` 时生成的占位 key，服务端无对应条目。 */
    private isLocalFallbackSessionKey(sessionKey: string): boolean {
        return /^openclaw-vscode-[0-9a-f]{16}$/i.test(String(sessionKey).trim());
    }

    /** 删除目标在 Gateway 上本来就不存在时，仍视为删除成功（侧栏应去掉该项）。 */
    private isIgnorableSessionDeleteError(err: Error): boolean {
        const m = err.message.toLowerCase();
        return (
            m.includes('not found') ||
            m.includes('no such') ||
            m.includes('does not exist') ||
            m.includes('unknown session') ||
            m.includes('session not found') ||
            m.includes('404') ||
            m.includes('不存在') ||
            m.includes('未找到')
        );
    }

    /**
     * 从 Gateway 删除会话；若为本扩展本地占位 key，或 RPC 报「不存在」，不抛错并清理 `pluginSessionKey`（若一致）。
     */
    async deleteSessionOnGateway(sessionKey: string): Promise<void> {
        if (!this.canDeleteSessionFromSidebar(sessionKey)) {
            throw new Error('仅可删除由本扩展创建的会话（其它来源请在 Web / CLI 等端管理）。');
        }
        this.sessionKeysNeedingInitialWorkspaceFileList.delete(String(sessionKey).trim());
        const clearPluginIfMatch = async () => {
            if (this.pluginSessionKey === sessionKey) {
                await this.resetPluginChatSession();
            }
        };

        if (this.isLocalFallbackSessionKey(sessionKey)) {
            await clearPluginIfMatch();
            await this.forgetExtensionCreatedSession(sessionKey);
            await this.removePersistedSessionLabel(sessionKey);
            this.sessionAgents.delete(String(sessionKey).trim());
            void this.persistSessionAgents();
            await this.unregisterWorkspaceSessionKey(sessionKey);
            console.log('OpenClaw: 本地占位会话，跳过 Gateway sessions.delete:', sessionKey);
            return;
        }

        const attempts = [{ key: sessionKey }, { sessionKey }];
        let lastErr: Error | undefined;
        for (const params of attempts) {
            try {
                await this.sendGatewayRpc('sessions.delete', params as Record<string, unknown>);
                await clearPluginIfMatch();
                await this.forgetExtensionCreatedSession(sessionKey);
                await this.removePersistedSessionLabel(sessionKey);
                this.sessionAgents.delete(String(sessionKey).trim());
                void this.persistSessionAgents();
                await this.unregisterWorkspaceSessionKey(sessionKey);
                return;
            } catch (e) {
                lastErr = e instanceof Error ? e : new Error(String(e));
                if (this.isIgnorableSessionDeleteError(lastErr)) {
                    console.warn('OpenClaw: sessions.delete 视为已清理（服务端无此会话）:', lastErr.message);
                    await clearPluginIfMatch();
                    await this.forgetExtensionCreatedSession(sessionKey);
                    await this.removePersistedSessionLabel(sessionKey);
                    this.sessionAgents.delete(String(sessionKey).trim());
                    void this.persistSessionAgents();
                    await this.unregisterWorkspaceSessionKey(sessionKey);
                    return;
                }
            }
        }
        throw lastErr ?? new Error('sessions.delete 失败');
    }

    /** Clear persisted plugin session so next message creates a new Gateway session (not main). */
    async resetPluginChatSession(): Promise<void> {
        this.pluginSessionKey = null;
        await this.configManager.deleteWorkspaceState(PLUGIN_SESSION_KEY_STATE);
        await this.configManager.deleteWorkspaceState(LAST_UI_GATEWAY_SESSION_KEY);
    }

    /**
     * 分配插件当前专用 sessionKey：`sessions.create`（及 displayName 回退）→ 本地 fallback。
     * 侧栏「新建」、以及 **`ensurePluginSessionKey` 在 Gateway 尚无可用会话（列表空或 list 失败）时** 使用；结果写入 `pluginSessionKey` 与 workspaceState。
     */
    private async allocatePluginSessionKey(
        label: string,
        options?: { agentId?: string }
    ): Promise<string> {
        const agentId = options?.agentId?.trim();
        const createParams = (extra: Record<string, unknown>): Record<string, unknown> => {
            const o: Record<string, unknown> = { ...extra };
            if (agentId) o.agentId = agentId;
            return o;
        };
        try {
            const payload = await this.sendGatewayRpc('sessions.create', createParams({ label }));
            let created = extractSessionCreateKey(payload);
            if (created) {
                this.pluginSessionKey = created;
                await this.configManager.setWorkspaceState(PLUGIN_SESSION_KEY_STATE, created);
                await this.rememberExtensionCreatedSession(created);
                await this.registerWorkspaceSessionKey(created);
                this.markSessionNeedsInitialWorkspaceFileList(created);
                console.log('OpenClaw: allocatePluginSessionKey (sessions.create):', created);
                return created;
            }
            try {
                const p2 = await this.sendGatewayRpc('sessions.create', createParams({ displayName: label }));
                created = extractSessionCreateKey(p2);
                if (created) {
                    this.pluginSessionKey = created;
                    await this.configManager.setWorkspaceState(PLUGIN_SESSION_KEY_STATE, created);
                    await this.rememberExtensionCreatedSession(created);
                    await this.registerWorkspaceSessionKey(created);
                    this.markSessionNeedsInitialWorkspaceFileList(created);
                    console.log('OpenClaw: allocatePluginSessionKey (sessions.create displayName):', created);
                    return created;
                }
            } catch {
                /* noop */
            }
            console.warn(
                'OpenClaw: sessions.create 有响应但未解析到 session key，摘要:',
                JSON.stringify(payload)?.slice(0, 400)
            );
        } catch (e) {
            const msg = (e instanceof Error ? e.message : String(e)).toLowerCase();
            if (!isGatewayMethodMissingMessage(msg)) {
                throw e;
            }
            console.warn(
                'OpenClaw: Gateway 无 sessions.create，将使用本地 fallback key。详情:',
                e instanceof Error ? e.message : e
            );
        }
        const fallback = `openclaw-vscode-${crypto.randomBytes(8).toString('hex')}`;
        this.pluginSessionKey = fallback;
        await this.configManager.setWorkspaceState(PLUGIN_SESSION_KEY_STATE, fallback);
        await this.rememberExtensionCreatedSession(fallback);
        await this.registerWorkspaceSessionKey(fallback);
        this.markSessionNeedsInitialWorkspaceFileList(fallback);
        console.warn(
            'OpenClaw: 已生成本地 sessionKey（非 main）。若 chat.send 失败，请升级含 sessions.create 的 Gateway。',
            fallback
        );
        return fallback;
    }

    /**
     * 保证有可用的 `sessionKey` 供未显式指定会话的 `chat.send` 使用。
     * 已有内存/持久化 key 则直接复用；**否则先 `sessions.list`**，按侧栏相同规则选一条已有会话，
     * 避免 Gateway 上已有会话时每次连接都 `sessions.create`。
     * 仅当列表为空或拉取失败时才 `allocatePluginSessionKey`（新建或本地 fallback）。
     */
    private async ensurePluginSessionKey(): Promise<string> {
        await this.ensureWorkspaceSessionStorageReady();
        if (this.pluginSessionKey) return this.pluginSessionKey;
        const stored = this.configManager.getWorkspaceState<string>(PLUGIN_SESSION_KEY_STATE)?.trim();
        if (stored) {
            this.pluginSessionKey = stored;
            return stored;
        }
        try {
            const raw = await this.listGatewaySessions();
            const sorted = sortGatewaySessionsByRecency(raw.sessions);
            const keys = new Set(sorted.map((s) => s.key));
            const bootstrapped = this.isWorkspaceChatBootstrapped();
            const prefer =
                this.resolvePreferredSessionKey(keys, raw.activeSessionKey, {
                    useGatewayActive: bootstrapped
                }) ?? (bootstrapped ? sorted[0]?.key : undefined);
            if (prefer) {
                this.pluginSessionKey = prefer;
                await this.configManager.setWorkspaceState(PLUGIN_SESSION_KEY_STATE, prefer);
                await this.registerWorkspaceSessionKey(prefer);
                console.log('OpenClaw: ensurePluginSessionKey 复用已有会话（未新建）:', prefer);
                return prefer;
            }
        } catch (e) {
            console.warn('OpenClaw: ensurePluginSessionKey 拉取 sessions.list 失败，将尝试新建:', e);
        }
        return this.allocatePluginSessionKey('OpenClaw VS Code');
    }

    /** 订阅会话级事件（含 `session.tool` 工具过程镜像）。须在 hello-ok 之后调用。 */
    private async subscribeGatewaySessionEvents(): Promise<void> {
        if (this.sessionEventsSubscribed) return;
        try {
            const res = (await this.sendGatewayRpc('sessions.subscribe', {})) as { subscribed?: boolean } | null;
            const sub = res && typeof res === 'object' ? res.subscribed : undefined;
            if (sub === false) {
                console.warn('OpenClaw: sessions.subscribe 返回 subscribed:false（Gateway 未绑定 connId）');
                return;
            }
            this.sessionEventsSubscribed = true;
            console.debug('OpenClaw: sessions.subscribe ok（可收 session.tool 镜像）');
        } catch (e) {
            const msg = (e instanceof Error ? e.message : String(e)).toLowerCase();
            // 旧版/精简 Gateway 常见：无 session.tool 镜像；侧栏工具过程由 connect `tool-events` + agent 流承担。
            if (msg.includes('unknown method')) {
                console.debug(
                    'OpenClaw: sessions.subscribe 不可用（可忽略）；工具步骤依赖 connect caps「tool-events」。'
                );
            } else {
                console.warn('OpenClaw: sessions.subscribe 失败（过程条可能为空）:', e);
            }
        }
    }

    /** 断开前 best-effort 取消订阅，避免服务端长期挂着 connId。不占用 pendingRpc。 */
    private sendGatewaySessionUnsubscribeFireAndForget(): void {
        if (!this.sessionEventsSubscribed) return;
        const sock = this.ws;
        this.sessionEventsSubscribed = false;
        if (!sock || sock.readyState !== WS_OPEN) return;
        try {
            sock.send(
                JSON.stringify({
                    type: 'req',
                    id: `unsub-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
                    method: 'sessions.unsubscribe',
                    params: {}
                })
            );
        } catch {
            /* ignore */
        }
    }

    private sendGatewayRpc(method: string, params: Record<string, unknown>): Promise<unknown> {
        const sock = this.ws;
        if (!sock || sock.readyState !== WS_OPEN) {
            return Promise.reject(new Error('WebSocket not open'));
        }
        const id = `rpc-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
        return new Promise((resolve, reject) => {
            const timeoutId = setTimeout(() => {
                if (this.pendingRpc.delete(id)) {
                    reject(new Error(`RPC 超时: ${method}`));
                }
            }, 60000);
            this.pendingRpc.set(id, { resolve, reject, timeoutId });
            sock.send(JSON.stringify({ type: 'req', id, method, params }));
        });
    }

    private async sendChatRequestOverWs(
        messages: Array<{ role: string; content: string }>,
        sessionKey: string,
        stream?: ChatStreamCallbacks
    ): Promise<string> {
        return new Promise((resolve, reject) => {
            const reqId = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
            let chatTimeoutId: ReturnType<typeof setTimeout> | undefined;
            const clearChatTimeout = () => {
                if (chatTimeoutId !== undefined) {
                    clearTimeout(chatTimeoutId);
                    chatTimeoutId = undefined;
                }
            };
            const userContent = messages.filter(m => m.role === 'user').map(m => m.content).join('\n');
            const systemParts = messages.filter(m => m.role === 'system').map(m => m.content);
            const messageText =
                systemParts.length > 0
                    ? `[Context]\n${systemParts.join('\n')}\n\n[User]\n${userContent}`
                    : userContent;

            const entry: PendingChatEntry = {
                resolve: (text: string) => {
                    clearChatTimeout();
                    resolve(text);
                },
                reject: (err: Error) => {
                    clearChatTimeout();
                    reject(err);
                },
                chunks: [],
                sentMessageForEchoStrip: messageText,
                sentUserLineForEchoStrip: userContent,
                sessionKey,
                onDelta: stream?.onDelta,
                onActivity: stream?.onActivity
            };
            const armChatTimeout = () => {
                clearChatTimeout();
                const ms = this.getChatResponseTimeoutMs();
                chatTimeoutId = setTimeout(() => {
                    if (this.pendingChatHasEntry(entry)) {
                        this.rejectPendingChatEntry(
                            entry,
                            new Error(
                                `OpenClaw 响应超时（${Math.round(ms / 1000)}s 内未收到终态回复）。Gateway 若仍在执行，可在设置中增大 openclaw.chatResponseTimeoutSeconds。`
                            )
                        );
                    }
                }, ms);
            };
            entry.bumpChatTimeout = armChatTimeout;
            armChatTimeout();
            this.pendingChat.set(reqId, entry);

            const params: Record<string, unknown> = {
                sessionKey,
                message: messageText,
                idempotencyKey: reqId
            };

            this.ws!.send(
                JSON.stringify({
                    type: 'req',
                    id: reqId,
                    method: 'chat.send',
                    params
                })
            );
        });
    }

    private extractChatMessageText(m: unknown): string {
        if (m == null) return '';
        if (typeof m === 'string') return m;
        if (typeof m !== 'object') return String(m);
        const o = m as Record<string, unknown>;
        if (typeof o.text === 'string') return o.text;
        if (typeof o.outputText === 'string') return o.outputText;
        if (typeof o.body === 'string') return o.body;
        const content = o.content;
        if (typeof content === 'string') return content;
        // OpenAI-style: content: [{ type: 'text', text: '...' }]
        if (Array.isArray(content)) {
            const fromBlocks = content
                .map((block: unknown) => {
                    if (typeof block === 'string') return block;
                    if (block && typeof block === 'object') {
                        const b = block as Record<string, unknown>;
                        if (typeof b.text === 'string') return b.text;
                        if (typeof b.content === 'string') return b.content;
                    }
                    return '';
                })
                .join('');
            if (fromBlocks.length > 0) return fromBlocks;
        }
        const parts = o.parts;
        if (Array.isArray(parts)) {
            return parts
                .map((p: unknown) => {
                    if (p && typeof p === 'object') {
                        const q = p as Record<string, unknown>;
                        if (typeof q.text === 'string') return q.text;
                    }
                    return '';
                })
                .join('');
        }
        return '';
    }

    private parseCodeBlocksFromContent(content: string): ChatResponse['codeBlocks'] {
        const blocks: ChatResponse['codeBlocks'] = [];
        const re = /```(\w*)\n([\s\S]*?)```/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(content)) !== null) {
            blocks.push({ language: m[1] || 'text', code: m[2].trim() });
        }
        return blocks;
    }

    async sendAutocompleteRequest(request: AutocompleteRequest): Promise<AutocompleteResponse> {
        if (!this.isConnected) {
            throw new Error('Not connected to OpenClaw');
        }

        return new Promise((resolve, reject) => {
            const requestId = Math.random().toString(36).substr(2, 9);
            const timeout = setTimeout(() => {
                reject(new Error('Autocomplete timeout'));
            }, request.timeout);

            const messageHandler = (data: string) => {
                try {
                    const response = JSON.parse(data);
                    if (response.requestId === requestId) {
                        clearTimeout(timeout);
                        this.ws?.off('message', messageHandler);
                        
                        if (response.error) {
                            reject(new Error(response.error));
                        } else {
                            resolve(response as AutocompleteResponse);
                        }
                    }
                } catch (error) {
                    console.error('Failed to parse WebSocket message:', error);
                }
            };

            this.ws?.on('message', messageHandler);
            this.ws?.send(JSON.stringify({
                type: 'autocomplete',
                requestId,
                ...request
            }));
        });
    }

    async testConnection(): Promise<boolean> {
        const r = await this.probeGatewayWebSocket();
        return r.ok;
    }

    /**
     * 与侧栏「连接」相同的 WebSocket 握手（connect.challenge → connect → hello-ok），可传入表单值不必先保存。
     * 使用独立临时连接，不占 `this.ws`；已连接时不影响当前会话。
     */
    async probeGatewayWebSocket(options?: {
        host?: string;
        port?: number;
        apiKey?: string;
        timeoutMs?: number;
    }): Promise<{ ok: boolean; message: string }> {
        const host = String(options?.host ?? this.configManager.get('host') ?? '').trim();
        const port = Number(options?.port ?? this.configManager.get('port'));
        const timeoutMs = options?.timeoutMs ?? 15000;
        if (!host) {
            return { ok: false, message: 'Host 不能为空' };
        }
        if (!Number.isFinite(port) || port < 1 || port > 65535) {
            return { ok: false, message: 'Port 无效（应为 1–65535）' };
        }
        const wsUrl = `ws://${host}:${port}`;
        const useExplicitKey = options && 'apiKey' in options;
        const token = useExplicitKey ? String(options!.apiKey ?? '') : String(this.configManager.get('apiKey') ?? '');
        if (!token.trim()) {
            return { ok: false, message: 'Token 不能为空（与 Gateway connect 一致）' };
        }
        try {
            await this.connect({
                wsUrl,
                token,
                ephemeral: true,
                timeoutMs
            });
            return {
                ok: true,
                message: 'WebSocket 握手成功（与侧栏「连接」相同：challenge → connect → hello-ok）。可再点「保存」写入设置。'
            };
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            return { ok: false, message: msg };
        }
    }

    /** 将连接参数写入用户设置并刷新内部 URL（已连接时请自行断开再连） */
    async saveConnectionConfig(host: string, port: number, apiKey: string): Promise<void> {
        const h = host.trim();
        if (!h) {
            throw new Error('Host 不能为空');
        }
        if (!Number.isFinite(port) || port < 1 || port > 65535) {
            throw new Error('Port 无效');
        }
        await this.configManager.set('host', h);
        await this.configManager.set('port', port);
        await this.configManager.set('apiKey', apiKey);
    }

    /**
     * Gateway `models.list`（需 `operator.read`；params 为空对象）。
     * 失败时返回 `error` 与空列表，便于 UI 回退手填。
     */
    async listGatewayModels(): Promise<{ models: GatewayModelChoice[]; error?: string }> {
        try {
            if (!this.ws || !this.isConnected) {
                return { models: [], error: 'WebSocket 未连接' };
            }
            const payload = await this.sendGatewayRpc('models.list', {});
            return { models: this.normalizeModelsListPayload(payload) };
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            return { models: [], error: msg };
        }
    }

    /**
     * Gateway `agents.list`（多 Agent；见官方 `AgentsListResultSchema`）。
     * 失败时返回 `error` 与空列表。
     */
    async listGatewayAgents(): Promise<{
        agents: GatewayAgentChoice[];
        defaultId: string;
        error?: string;
    }> {
        try {
            if (!this.ws || !this.isConnected) {
                return { agents: [], defaultId: '', error: 'WebSocket 未连接' };
            }
            const payload = await this.sendGatewayRpc('agents.list', {});
            return this.normalizeAgentsListPayload(payload);
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            return { agents: [], defaultId: '', error: msg };
        }
    }

    private normalizeAgentsListPayload(payload: unknown): {
        agents: GatewayAgentChoice[];
        defaultId: string;
        error?: string;
    } {
        if (payload == null || typeof payload !== 'object') {
            return { agents: [], defaultId: '' };
        }
        const p = payload as Record<string, unknown>;
        const defaultRaw = p.defaultId;
        const defaultId = typeof defaultRaw === 'string' ? defaultRaw.trim() : '';
        const arr = p.agents;
        if (!Array.isArray(arr)) {
            return { agents: [], defaultId };
        }
        const out: GatewayAgentChoice[] = [];
        for (const a of arr) {
            if (!a || typeof a !== 'object') continue;
            const o = a as Record<string, unknown>;
            const id = typeof o.id === 'string' ? o.id.trim() : '';
            if (!id) continue;
            let name = typeof o.name === 'string' ? o.name.trim() : '';
            const ident = o.identity;
            if (!name && ident && typeof ident === 'object') {
                const inm = (ident as Record<string, unknown>).name;
                if (typeof inm === 'string' && inm.trim()) name = inm.trim();
            }
            const ws = typeof o.workspace === 'string' ? o.workspace.trim() : '';
            out.push({
                id,
                name: name || id,
                ...(ws ? { workspace: ws } : {})
            });
        }
        return { agents: out, defaultId: defaultId || out[0]?.id || '' };
    }

    private normalizeModelsListPayload(payload: unknown): GatewayModelChoice[] {
        if (payload == null || typeof payload !== 'object') return [];
        const models = (payload as Record<string, unknown>).models;
        if (!Array.isArray(models)) return [];
        const out: GatewayModelChoice[] = [];
        for (const m of models) {
            if (!m || typeof m !== 'object') continue;
            const o = m as Record<string, unknown>;
            const id = typeof o.id === 'string' ? o.id.trim() : '';
            if (!id) continue;
            const name = typeof o.name === 'string' ? o.name.trim() : '';
            const provider = typeof o.provider === 'string' ? o.provider.trim() : '';
            out.push({
                id,
                name: name || id,
                provider
            });
        }
        return out;
    }

    /**
     * 主 `ws.on('message')` 已处理 chat / pendingRpc 等；落入此函数的帧多为
     * 已消费过的 `res`（如 unsubscribe）、或其它端广播，勿再当 error 刷屏。
     */
    private handleWebSocketMessage(data: string): void {
        try {
            const message = JSON.parse(data) as { type?: string; id?: unknown };
            const t = message.type;
            if (t === 'pong' || t === 'res' || t === 'rep' || t === 'event') {
                return;
            }
            if (t === 'error') {
                console.error('OpenClaw error:', (message as { error?: unknown }).error);
                return;
            }
            console.debug('OpenClaw: unhandled WS frame type:', t);
        } catch (error) {
            console.error('Failed to parse WebSocket message:', error);
        }
    }

    getConnectionStatus(): boolean {
        return this.isConnected;
    }

    /**
     * 由 `allocatePluginSessionKey` 新建的会话：下一条用户消息应附带工作区根 + 文件样本；调用一次后返回 true 并清除标记。
     */
    takeInitialWorkspaceFileListForSession(sessionKey: string): boolean {
        const k = String(sessionKey).trim();
        if (!k || !this.sessionKeysNeedingInitialWorkspaceFileList.has(k)) {
            return false;
        }
        this.sessionKeysNeedingInitialWorkspaceFileList.delete(k);
        return true;
    }

    private markSessionNeedsInitialWorkspaceFileList(sessionKey: string): void {
        const k = String(sessionKey).trim();
        if (k) {
            this.sessionKeysNeedingInitialWorkspaceFileList.add(k);
        }
    }

    getConfig(): {
        host: string;
        port: number;
        apiKey: string;
        chatPlanMode: boolean;
    } {
        return {
            host: this.configManager.get('host'),
            port: this.configManager.get('port'),
            apiKey: this.configManager.get('apiKey') || '',
            chatPlanMode: this.configManager.getGlobalState<boolean>(CHAT_PLAN_MODE_STATE) === true
        };
    }

    async setChatPlanMode(enabled: boolean): Promise<void> {
        await this.configManager.setGlobalState(CHAT_PLAN_MODE_STATE, Boolean(enabled));
    }
}