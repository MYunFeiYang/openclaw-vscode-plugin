import * as vscode from 'vscode';
import {
    OpenClawService,
    ChatRequest,
    OPENCLAW_USER_ABORT_MESSAGE
} from '../services/openclawService';
import { PlanInEditorController } from '../services/planInEditorController';
import type { GatewaySessionSummary, NormalizedSessionsList } from '../utils/gatewaySessions';

/** Right secondary-sidebar webview: sessions + chat as UI tabs inside one view. */
export class OpenClawMainViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewId = 'openclawNode.main';

    private _view?: vscode.WebviewView;
    private readonly disposables: vscode.Disposable[] = [];
    /** If UI requests a tab before the webview has resolved, apply on first resolve. */
    private pendingTab?: 'sessions' | 'chat' | 'settings';
    private readonly planInEditor: PlanInEditorController;

    constructor(
        private readonly extensionUri: vscode.Uri,
        private readonly openClawService: OpenClawService
    ) {
        this.planInEditor = new PlanInEditorController(
            (msg) => this.post(msg),
            (active) => void vscode.commands.executeCommand('setContext', 'openclaw.planEditorOpen', active)
        );
    }

    resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken
    ): void {
        this._view = webviewView;

        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'webview-ui', 'dist')]
        };
        webviewView.webview.html = this.getHtmlForWebview(webviewView.webview);

        if (this.pendingTab) {
            this.post({ type: 'selectTab', tab: this.pendingTab });
            this.pendingTab = undefined;
        }

        webviewView.onDidDispose(
            () => {
                this._view = undefined;
                this.planInEditor.dispose();
                while (this.disposables.length) {
                    this.disposables.pop()?.dispose();
                }
            },
            null,
            this.disposables
        );

        webviewView.webview.onDidReceiveMessage(
            async (message) => {
                switch (message.type) {
                    case 'sendMessage':
                        await this.handleSendMessage(message as Record<string, unknown>);
                        break;
                    case 'stopChatGeneration': {
                        const cancelled = await this.openClawService.cancelPendingChatGeneration();
                        if (!cancelled) {
                            this.post({ type: 'chatStreamStopped' });
                        }
                        break;
                    }
                    case 'getWorkspaceFiles':
                        await this.handleGetWorkspaceFiles();
                        break;
                    case 'testConnection':
                        await this.handleTestConnection(message as Record<string, unknown>);
                        break;
                    case 'saveOpenclawConfig':
                        await this.handleSaveOpenclawConfig(message as Record<string, unknown>);
                        break;
                    case 'getConfig':
                        await this.handleGetConfig();
                        break;
                    case 'setChatPlanMode':
                        await this.handleSetChatPlanMode(
                            (message as { value?: unknown }).value === true
                        );
                        break;
                    case 'syncGatewaySessions':
                        await this.handleSyncGatewaySessions();
                        break;
                    case 'rememberGatewaySession':
                        await this.openClawService.rememberGatewaySessionSelection(
                            typeof message.gatewaySessionKey === 'string' ? message.gatewaySessionKey : ''
                        );
                        break;
                    case 'loadGatewayHistory':
                        await this.handleLoadGatewayHistory(message.gatewaySessionKey);
                        break;
                    case 'createGatewaySession':
                        await this.handleCreateGatewaySession(message.label);
                        break;
                    case 'deleteGatewaySession':
                        await this.handleDeleteGatewaySession(message.gatewaySessionKey);
                        break;
                    case 'persistSessionSummary':
                        await this.handlePersistSessionSummary(
                            typeof message.gatewaySessionKey === 'string' ? message.gatewaySessionKey : '',
                            typeof message.label === 'string' ? message.label : ''
                        );
                        break;
                    case 'openPlanInEditor':
                        await this.handleOpenPlanInEditor(message as Record<string, unknown>);
                        break;
                    case 'executePlanFromWebview':
                        await this.planInEditor.executePlan();
                        break;
                    case 'dismissPlanFromWebview':
                        await this.planInEditor.dismiss(true);
                        break;
                    case 'revealPlanInEditor': {
                        const m = message as { gatewaySessionKey?: unknown };
                        const key =
                            typeof m.gatewaySessionKey === 'string' ? m.gatewaySessionKey.trim() : '';
                        await this.planInEditor.revealPlan(key || undefined);
                        break;
                    }
                }
            },
            null,
            this.disposables
        );
    }

    /** Focus OpenClaw container (secondary / right sidebar) and this view. */
    async reveal(preserveFocus = false): Promise<void> {
        try {
            await vscode.commands.executeCommand('workbench.action.focusAuxiliaryBar');
        } catch {
            /* command missing in some hosts */
        }
        await vscode.commands.executeCommand('workbench.view.extension.openclawNode');
        try {
            await vscode.commands.executeCommand(`openclawNode.${OpenClawMainViewProvider.viewId}.focus`);
        } catch {
            try {
                await vscode.commands.executeCommand(`${OpenClawMainViewProvider.viewId}.focus`);
            } catch {
                // Host may use a different id; switching container is still useful
            }
        }
        this._view?.show(preserveFocus);
    }

    /** Switch the embedded UI to the 「聊天」 tab (command palette / status bar). */
    focusChatTab(): void {
        if (this._view) {
            this.post({ type: 'selectTab', tab: 'chat' });
        } else {
            this.pendingTab = 'chat';
        }
    }

    /** 侧栏「设置」标签 */
    focusSettingsTab(): void {
        if (this._view) {
            this.post({ type: 'selectTab', tab: 'settings' });
        } else {
            this.pendingTab = 'settings';
        }
    }

    private post(m: unknown): void {
        void this._view?.webview.postMessage(m);
    }

    /**
     * 在侧栏 Webview 内用与全局一致的 ElMessage 位置展示；视图未就绪时返回 false，由调用方回退 VS Code 原生通知。
     */
    tryPostUiToast(level: 'success' | 'info' | 'warning' | 'error', message: string): boolean {
        if (!this._view) {
            return false;
        }
        const text = String(message).trim();
        if (!text) {
            return false;
        }
        void this._view.webview.postMessage({
            type: 'extensionToast',
            level,
            message: text
        });
        return true;
    }

    private async handleSendMessage(m: Record<string, unknown>) {
        try {
            const text = typeof m.text === 'string' ? m.text : undefined;
            const gatewaySessionKey = typeof m.gatewaySessionKey === 'string' ? m.gatewaySessionKey : undefined;
            if (!this.openClawService.getConnectionStatus()) {
                this.post({
                    type: 'error',
                    message: 'Not connected to OpenClaw. Please connect first.'
                });
                return;
            }
            if (!gatewaySessionKey || typeof gatewaySessionKey !== 'string') {
                this.post({
                    type: 'error',
                    message: '未选择 Gateway 会话，请先在「会话」中选中一项或新建会话。'
                });
                return;
            }

            const editor = vscode.window.activeTextEditor;
            const workspaceFolder = vscode.workspace.workspaceFolders?.[0];

            const planExecutionPhase = m.planExecutionPhase === true;
            const request: ChatRequest = {
                prompt: text ?? '',
                gatewaySessionKey,
                planMode: planExecutionPhase ? false : m.planMode === true,
                planRevise: planExecutionPhase ? false : m.planMode === true && m.planRevise === true,
                planExecutionPhase,
                context: {
                    selectedCode: editor?.document.getText(editor.selection) || '',
                    filePath: editor?.document.fileName || '',
                    workspaceRoot: workspaceFolder?.uri.fsPath,
                    workspaceFiles: workspaceFolder ? await this.getWorkspaceFiles(workspaceFolder.uri.fsPath) : [],
                    sessionHistory: []
                },
                modelParams: {
                    temperature: 0.2,
                    maxContextLength: 4096,
                    codeLanguage: editor?.document.languageId || 'text'
                }
            };

            const response = await this.openClawService.sendChatRequest(request, {
                onDelta: (t) => this.post({ type: 'chatStreamDelta', text: t }),
                onActivity: (ev) =>
                    this.post({
                        type: 'chatStreamActivity',
                        kind: ev.kind,
                        line: ev.line,
                        ...(ev.body ? { body: ev.body } : {})
                    })
            });

            void this.openClawService.rememberGatewaySessionSelection(gatewaySessionKey);

            this.post({
                type: 'chatStreamDone',
                text: response.text,
                codeBlocks: response.codeBlocks
            });
        } catch (error) {
            const errMsg = error instanceof Error ? error.message : String(error);
            if (errMsg === OPENCLAW_USER_ABORT_MESSAGE) {
                this.post({ type: 'chatStreamStopped' });
                return;
            }
            this.post({
                type: 'error',
                message: errMsg || 'Unknown error'
            });
        }
    }

    private async handleGetWorkspaceFiles() {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        if (workspaceFolder) {
            const files = await this.getWorkspaceFiles(workspaceFolder.uri.fsPath);
            this.post({
                type: 'workspaceFiles',
                files
            });
        }
    }

    private async handleTestConnection(message?: Record<string, unknown>) {
        try {
            const m = message ?? {};
            const hasOverride =
                typeof m.host === 'string' ||
                m.port != null ||
                typeof m.apiKey === 'string';
            const r = await this.openClawService.probeGatewayWebSocket(
                hasOverride
                    ? {
                          host: typeof m.host === 'string' ? m.host : undefined,
                          port:
                              typeof m.port === 'number'
                                  ? m.port
                                  : typeof m.port === 'string'
                                    ? parseInt(String(m.port), 10)
                                    : undefined,
                          ...(typeof m.apiKey === 'string' ? { apiKey: m.apiKey } : {})
                      }
                    : undefined
            );
            this.post({
                type: 'connectionTest',
                success: r.ok,
                message: r.message
            });
        } catch (error) {
            this.post({
                type: 'connectionTest',
                success: false,
                message: error instanceof Error ? error.message : 'Connection test failed'
            });
        }
    }

    private async handleSaveOpenclawConfig(message: Record<string, unknown>) {
        try {
            const host = typeof message.host === 'string' ? message.host : '';
            const portRaw = message.port;
            const port =
                typeof portRaw === 'number'
                    ? portRaw
                    : typeof portRaw === 'string'
                      ? parseInt(portRaw, 10)
                      : NaN;
            const apiKey = typeof message.apiKey === 'string' ? message.apiKey : '';
            await this.openClawService.saveConnectionConfig(host, port, apiKey);
            this.post({
                type: 'configSaveResult',
                success: true,
                message: '已写入用户设置。若当前已连接 Gateway，请先「断开」再「连接」以使用新地址。'
            });
        } catch (e) {
            this.post({
                type: 'configSaveResult',
                success: false,
                message: e instanceof Error ? e.message : String(e)
            });
        }
    }

    private async handleGetConfig() {
        const cfg = this.openClawService.getConfig();
        this.post({
            type: 'config',
            host: cfg.host,
            port: cfg.port,
            apiKey: cfg.apiKey,
            planMode: cfg.chatPlanMode
        });
    }

    private async handleOpenPlanInEditor(m: Record<string, unknown>): Promise<void> {
        const text = typeof m.text === 'string' ? m.text : '';
        const gatewaySessionKey =
            typeof m.gatewaySessionKey === 'string' ? m.gatewaySessionKey : '';
        if (!gatewaySessionKey.trim()) {
            this.post({ type: 'planEditorOpenFailed', reason: 'noSession' });
            return;
        }
        try {
            const planLabel = typeof m.planLabel === 'string' ? m.planLabel : '';
            await this.planInEditor.openPlan(
                text,
                gatewaySessionKey,
                m.replacePending === true,
                planLabel.trim() || undefined
            );
        } catch (e) {
            this.post({
                type: 'planEditorOpenFailed',
                reason: e instanceof Error ? e.message : String(e)
            });
        }
    }

    /** 命令面板：从编辑区读取计划并交给 Webview 发送执行消息 */
    executePlanFromEditorCommand(): Promise<void> {
        return this.planInEditor.executePlan();
    }

    /** 命令面板 / Webview：关闭计划标签并清除状态 */
    dismissPlanEditorCommand(): Promise<void> {
        return this.planInEditor.dismiss(true);
    }

    /** 命令面板 / 侧栏：打开工作区 `.openclawPlan/plan.md` */
    revealPlanInEditorCommand(): Promise<void> {
        return this.planInEditor.revealPlan();
    }

    private async handleSetChatPlanMode(enabled: boolean): Promise<void> {
        await this.openClawService.setChatPlanMode(enabled);
    }

    /**
     * 侧栏列表行：附带 `canDelete`（仅本扩展创建或本地 fallback key 为 true）。
     * 若 `preferKey` 不在 Gateway 返回的列表中，前置占位行，避免 Webview 自行推断可删性。
     */
    private mapSessionsPayloadForWebview(
        sorted: ReadonlyArray<GatewaySessionSummary>,
        preferKey?: string | null
    ): Array<{
        key: string;
        title?: string;
        updatedAt?: string;
        preview?: string;
        persistedSummary?: string;
        canDelete: boolean;
    }> {
        const oc = this.openClawService;
        const pref =
            preferKey != null && String(preferKey).trim().length > 0 ? String(preferKey).trim() : '';
        const keys = new Set(sorted.map((s) => s.key));
        const rows = sorted.map((s) => {
            const persisted = oc.getPersistedSessionLabel(s.key);
            return {
                key: s.key,
                title: s.title,
                updatedAt: s.updatedAt,
                ...(s.preview ? { preview: s.preview } : {}),
                ...(persisted ? { persistedSummary: persisted } : {}),
                canDelete: oc.canDeleteSessionFromSidebar(s.key)
            };
        });
        if (pref && !keys.has(pref)) {
            return [
                {
                    key: pref,
                    title: '新会话',
                    updatedAt: new Date().toISOString(),
                    canDelete: oc.canDeleteSessionFromSidebar(pref)
                },
                ...rows
            ];
        }
        return rows;
    }

    private async handleSyncGatewaySessions(): Promise<void> {
        try {
            if (!this.openClawService.getConnectionStatus()) {
                this.post({
                    type: 'gatewaySessionsRestored',
                    sessions: [],
                    error: '未连接 Gateway，请先 Connect。'
                });
                return;
            }
            const raw = await this.openClawService.listGatewaySessions();
            const { sorted, preferKey } = this.openClawService.pickDefaultGatewaySessionAfterList(raw);
            if (preferKey) {
                void this.openClawService.rememberGatewaySessionSelection(preferKey);
            }
            this.post({
                type: 'gatewaySessionsRestored',
                sessions: this.mapSessionsPayloadForWebview(sorted, preferKey),
                ...(preferKey != null && preferKey !== '' ? { preferSessionKey: preferKey } : {})
            });
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            this.post({
                type: 'gatewaySessionsRestored',
                sessions: [],
                error: msg,
                preferSessionKey: undefined
            });
        }
    }

    private async handleLoadGatewayHistory(gatewaySessionKey: string | undefined): Promise<void> {
        if (!gatewaySessionKey) {
            this.post({ type: 'gatewayHistoryRestored', gatewaySessionKey: '', messages: [] });
            return;
        }
        try {
            if (!this.openClawService.getConnectionStatus()) {
                this.post({
                    type: 'gatewayHistoryRestored',
                    gatewaySessionKey,
                    messages: [],
                    error: '未连接 Gateway。'
                });
                return;
            }
            const messages = await this.openClawService.getGatewayChatHistory(gatewaySessionKey);
            this.post({
                type: 'gatewayHistoryRestored',
                gatewaySessionKey,
                messages
            });
            const updated = await this.openClawService.maybeUpdateSessionSummaryFromHistory(
                gatewaySessionKey,
                messages
            );
            if (updated) {
                this.post({
                    type: 'sessionPersistedLabel',
                    gatewaySessionKey,
                    label: updated
                });
            }
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            this.post({
                type: 'gatewayHistoryRestored',
                gatewaySessionKey,
                messages: [],
                error: msg
            });
        }
    }

    private async handlePersistSessionSummary(gatewaySessionKey: string, label: string): Promise<void> {
        if (!gatewaySessionKey.trim() || !label.trim()) {
            return;
        }
        const applied = await this.openClawService.applySessionSummaryFromClient(gatewaySessionKey, label);
        if (applied) {
            this.post({
                type: 'sessionPersistedLabel',
                gatewaySessionKey,
                label: applied
            });
        }
    }

    private async handleCreateGatewaySession(label?: string): Promise<void> {
        try {
            if (!this.openClawService.getConnectionStatus()) {
                this.post({
                    type: 'gatewaySessionCreated',
                    error: '未连接 Gateway，请先 Connect。'
                });
                return;
            }
            const key = await this.openClawService.createSessionOnGateway(
                typeof label === 'string' && label.length > 0 ? label : 'OpenClaw VS Code'
            );
            await this.pushGatewaySessionsAfterNewKey(key);
        } catch (e) {
            this.post({
                type: 'gatewaySessionCreated',
                error: e instanceof Error ? e.message : String(e)
            });
        }
    }

    private async handleDeleteGatewaySession(gatewaySessionKey: string | undefined): Promise<void> {
        if (!gatewaySessionKey) {
            return;
        }
        if (!this.openClawService.canDeleteSessionFromSidebar(gatewaySessionKey)) {
            this.post({
                type: 'gatewaySessionDeleted',
                gatewaySessionKey,
                error: '仅可删除由本扩展创建的会话（其它来源请在 Web / CLI 等端管理）。'
            });
            return;
        }
        try {
            if (!this.openClawService.getConnectionStatus()) {
                this.post({
                    type: 'gatewaySessionDeleted',
                    gatewaySessionKey,
                    error: '未连接 Gateway。'
                });
                return;
            }
            await this.openClawService.deleteSessionOnGateway(gatewaySessionKey);
            const raw = await this.openClawService.listGatewaySessions();
            const { sorted, preferKey } = this.openClawService.pickDefaultGatewaySessionAfterList(raw);
            if (preferKey) {
                void this.openClawService.rememberGatewaySessionSelection(preferKey);
            }
            this.post({
                type: 'gatewaySessionsRestored',
                sessions: this.mapSessionsPayloadForWebview(sorted, preferKey),
                ...(preferKey != null && preferKey !== '' ? { preferSessionKey: preferKey } : {})
            });
        } catch (e) {
            this.post({
                type: 'gatewaySessionDeleted',
                gatewaySessionKey,
                error: e instanceof Error ? e.message : String(e)
            });
        }
    }

    /** Called from extension after Connect so UI can refresh session list. */
    notifyGatewayConnected(): void {
        void vscode.commands.executeCommand('setContext', 'openclaw.gatewayConnected', true);
        void this.handleSyncGatewaySessions();
    }

    notifyGatewayDisconnected(): void {
        void vscode.commands.executeCommand('setContext', 'openclaw.gatewayConnected', false);
        this.planInEditor.resetSilent();
        this.post({ type: 'gatewayDisconnected' });
    }

    /** Awaitable refresh (e.g. command palette「新建会话」). */
    async refreshGatewaySessions(): Promise<void> {
        await this.handleSyncGatewaySessions();
    }

    /**
     * 新建会话已得到 `key` 后：拉列表、合并占位、**强制**把侧栏当前会话切到该 key（与 Webview `preferSessionKey` 对齐）。
     * 命令面板「新建会话」须调用本方法，不可再只调 `refreshGatewaySessions()`，否则会按旧规则重选会话。
     */
    async pushGatewaySessionsAfterNewKey(key: string): Promise<void> {
        let raw: NormalizedSessionsList;
        try {
            raw = await this.openClawService.listGatewaySessions();
        } catch (listErr) {
            console.warn('OpenClaw: sessions.list 在新建后失败，仍用占位会话刷新侧栏:', listErr);
            raw = { sessions: [] };
        }
        const { sorted } = this.openClawService.pickGatewaySessionAfterCreate(key, raw);
        void this.openClawService.rememberGatewaySessionSelection(key);
        this.post({
            type: 'gatewaySessionsRestored',
            sessions: this.mapSessionsPayloadForWebview(sorted, key),
            preferSessionKey: key
        });
    }

    private async getWorkspaceFiles(workspacePath: string): Promise<string[]> {
        const pattern = new vscode.RelativePattern(
            workspacePath,
            '**/*.{js,ts,jsx,tsx,vue,py,java,c,cpp,h,hpp,md,json,yml,yaml}'
        );
        const fileUris = await vscode.workspace.findFiles(pattern, '**/node_modules/**');

        return fileUris.map((uri) => uri.fsPath);
    }

    private getHtmlForWebview(webview: vscode.Webview): string {
        const scriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.extensionUri, 'webview-ui', 'dist', 'assets', 'main.js')
        );

        const styleUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.extensionUri, 'webview-ui', 'dist', 'assets', 'main.css')
        );

        const nonce = this.getNonce();

        return `<!DOCTYPE html>
            <html lang="en">
            <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>OpenClaw Chat</title>
                <link href="${styleUri}" rel="stylesheet">
            </head>
            <body>
                <div id="app"></div>
                <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
            </body>
            </html>`;
    }

    private getNonce(): string {
        let text = '';
        const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
        for (let i = 0; i < 32; i++) {
            text += possible.charAt(Math.floor(Math.random() * possible.length));
        }
        return text;
    }
}
