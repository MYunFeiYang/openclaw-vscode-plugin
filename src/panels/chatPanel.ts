import * as vscode from 'vscode';
import {
    OpenClawService,
    ChatRequest,
    OPENCLAW_USER_ABORT_MESSAGE
} from '../services/openclawService';
import { PlanInEditorController } from '../services/planInEditorController';
import type { GatewaySessionSummary, NormalizedSessionsList } from '../utils/gatewaySessions';
import { parseProposedPatchesFromAssistantMarkdown } from '../utils/heuristicPatches';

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
                    case 'fetchGatewayModels':
                        await this.pushGatewayModelsToWebview();
                        break;
                    case 'fetchGatewayAgents':
                        await this.pushGatewayAgentsToWebview();
                        break;
                    case 'fetchNextSessionAgent':
                        this.postNextSessionAgentToWebview();
                        break;
                    case 'setNextSessionAgent':
                        await this.handleSetNextSessionAgent(message as Record<string, unknown>);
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
                        await this.handleRememberGatewaySession(message as Record<string, unknown>);
                        break;
                    case 'setSessionModel':
                        await this.handleSetSessionModel(message as Record<string, unknown>);
                        break;
                    case 'setSessionAgent':
                        await this.handleSetSessionAgent(message as Record<string, unknown>);
                        break;
                    case 'loadGatewayHistory':
                        await this.handleLoadGatewayHistory(message.gatewaySessionKey);
                        break;
                    case 'createGatewaySession':
                        await this.handleCreateGatewaySession(message as Record<string, unknown>);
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
                    case 'applyCodeBlock':
                        await this.handleApplyCodeBlock(message as Record<string, unknown>);
                        break;
                    case 'pickAttachedFiles':
                        await this.handlePickAttachedFiles();
                        break;
                    case 'pickWorkspaceSearchContext':
                        await this.handlePickWorkspaceSearchContext(
                            typeof (message as { query?: unknown }).query === 'string'
                                ? (message as { query: string }).query
                                : ''
                        );
                        break;
                    case 'applyHeuristicPatches':
                        await this.handleApplyHeuristicPatches(
                            typeof (message as { text?: unknown }).text === 'string'
                                ? (message as { text: string }).text
                                : ''
                        );
                        break;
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

    /**
     * 扩展侧命令：向 Webview 注入一条用户消息并走与侧栏相同的发送 / 流式路径（须已有当前会话）。
     */
    submitChatFromExtension(text: string): void {
        const t = text.trim();
        if (!t) return;
        this.post({ type: 'extensionSubmittedChat', text: t });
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
                const msg = 'Not connected to OpenClaw. Please connect first.';
                this.post({ type: 'error', message: msg });
                void vscode.window.showErrorMessage(`OpenClaw: ${msg}`);
                return;
            }
            if (!gatewaySessionKey || typeof gatewaySessionKey !== 'string') {
                const msg = '未选择 Gateway 会话，请先在「会话」中选中一项或新建会话。';
                this.post({ type: 'error', message: msg });
                void vscode.window.showErrorMessage(`OpenClaw: ${msg}`);
                return;
            }

            const editor = vscode.window.activeTextEditor;
            const workspaceFolder = vscode.workspace.workspaceFolders?.[0];

            const planExecutionPhase = m.planExecutionPhase === true;
            const chatModelFromUi =
                typeof m.chatModel === 'string' ? m.chatModel.trim() : '';
            const attachedFiles = this.parseAttachedFilesFromWebview(m.attachedFiles);
            const searchBlob =
                typeof m.searchContextBlob === 'string' ? m.searchContextBlob.trim() : '';
            /** 仅「新建会话后首轮」附带工作区根 + 文件路径样本，避免每轮 [Context] 过长 */
            const includeWorkspaceDiscoveryInPrompt = this.openClawService.takeInitialWorkspaceFileListForSession(
                gatewaySessionKey
            );
            const request: ChatRequest = {
                prompt: text ?? '',
                gatewaySessionKey,
                planMode: planExecutionPhase ? false : m.planMode === true,
                planRevise: planExecutionPhase ? false : m.planMode === true && m.planRevise === true,
                planExecutionPhase,
                ...(chatModelFromUi ? { chatModel: chatModelFromUi } : {}),
                context: {
                    selectedCode: editor?.document.getText(editor.selection) || '',
                    filePath: editor?.document.fileName || '',
                    workspaceRoot: workspaceFolder?.uri.fsPath,
                    includeWorkspaceDiscoveryInPrompt,
                    workspaceFiles:
                        workspaceFolder && includeWorkspaceDiscoveryInPrompt
                            ? await this.getWorkspaceFiles(workspaceFolder.uri.fsPath)
                            : [],
                    sessionHistory: [],
                    ...(attachedFiles.length > 0 ? { attachedFiles } : {}),
                    ...(searchBlob ? { extraSystemAppend: searchBlob } : {})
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
            const finalMsg = (errMsg || 'Unknown error').trim();
            this.post({ type: 'error', message: finalMsg });
            /** Webview 内 ElMessage 在侧栏里常被挡住或不可见，主进程通知保证能看见 */
            const shown =
                finalMsg.length > 800 ? `${finalMsg.slice(0, 800)}…` : finalMsg;
            void vscode.window.showErrorMessage(`OpenClaw: ${shown}`, '知道了');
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

    /** Max chars for insert/replace from assistant code block (safety). */
    private static readonly APPLY_CODE_BLOCK_MAX_CHARS = 512 * 1024;

    private async handleApplyCodeBlock(m: Record<string, unknown>): Promise<void> {
        const code = typeof m.code === 'string' ? m.code : '';
        const action = m.action === 'replace' ? 'replace' : 'insert';
        if (!code.length) {
            this.post({ type: 'codeBlockApplyResult', success: false, message: '代码块为空。' });
            return;
        }
        if (code.length > OpenClawMainViewProvider.APPLY_CODE_BLOCK_MAX_CHARS) {
            this.post({
                type: 'codeBlockApplyResult',
                success: false,
                message: `代码块过大（>${OpenClawMainViewProvider.APPLY_CODE_BLOCK_MAX_CHARS} 字符），已拒绝写入编辑器。`
            });
            return;
        }
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
            this.post({
                type: 'codeBlockApplyResult',
                success: false,
                message: '没有活动编辑器：请先打开一个文件，或将光标放在目标编辑页。'
            });
            return;
        }
        try {
            if (action === 'replace') {
                if (editor.selection.isEmpty) {
                    this.post({
                        type: 'codeBlockApplyResult',
                        success: false,
                        message: '替换选区：请先在编辑器中选中要替换的代码。'
                    });
                    return;
                }
                const range = editor.selection;
                const ok = await editor.edit((eb) => eb.replace(range, code));
                if (!ok) {
                    this.post({
                        type: 'codeBlockApplyResult',
                        success: false,
                        message: '编辑器拒绝本次替换（可能为只读或并发编辑）。'
                    });
                    return;
                }
            } else {
                const pos = editor.selection.active;
                const ok = await editor.edit((eb) => eb.insert(pos, code));
                if (!ok) {
                    this.post({
                        type: 'codeBlockApplyResult',
                        success: false,
                        message: '编辑器拒绝插入（可能为只读或并发编辑）。'
                    });
                    return;
                }
            }
            this.post({
                type: 'codeBlockApplyResult',
                success: true,
                message: action === 'replace' ? '已替换选区内容。' : '已在光标处插入代码。'
            });
        } catch (e) {
            this.post({
                type: 'codeBlockApplyResult',
                success: false,
                message: e instanceof Error ? e.message : String(e)
            });
        }
    }

    private parseAttachedFilesFromWebview(raw: unknown): Array<{ path: string; content: string }> {
        if (!Array.isArray(raw)) return [];
        const cfg = vscode.workspace.getConfiguration('openclaw');
        const maxPer = Math.min(Math.max(cfg.get<number>('maxAttachedFileChars', 16000), 500), 500000);
        const maxN = Math.min(Math.max(cfg.get<number>('maxAttachedFilesPerMessage', 5), 1), 20);
        const out: Array<{ path: string; content: string }> = [];
        for (const item of raw) {
            if (out.length >= maxN) break;
            if (!item || typeof item !== 'object') continue;
            const o = item as Record<string, unknown>;
            const p = typeof o.path === 'string' ? o.path : '';
            let c = typeof o.content === 'string' ? o.content : '';
            if (c.length > maxPer) {
                c = `${c.slice(0, maxPer)}\n\n[...truncated by openclaw.maxAttachedFileChars]`;
            }
            if (p || c) out.push({ path: p, content: c });
        }
        return out;
    }

    private async handlePickAttachedFiles(): Promise<void> {
        const wf = vscode.workspace.workspaceFolders?.[0];
        if (!wf) {
            this.post({ type: 'attachedFilesPicked', error: '请先打开工作区文件夹。' });
            return;
        }
        const uris = await vscode.window.showOpenDialog({
            canSelectMany: true,
            defaultUri: wf.uri,
            openLabel: '附加到本轮对话'
        });
        if (!uris?.length) {
            this.post({ type: 'attachedFilesPicked', files: [] });
            return;
        }
        const cfg = vscode.workspace.getConfiguration('openclaw');
        const maxPer = Math.min(Math.max(cfg.get<number>('maxAttachedFileChars', 16000), 500), 500000);
        const maxN = Math.min(Math.max(cfg.get<number>('maxAttachedFilesPerMessage', 5), 1), 20);
        const out: Array<{ path: string; content: string }> = [];
        for (const u of uris.slice(0, maxN)) {
            try {
                const data = await vscode.workspace.fs.readFile(u);
                const rel = vscode.workspace.asRelativePath(u, false);
                let text = Buffer.from(data).toString('utf8');
                if (text.length > maxPer) {
                    text = `${text.slice(0, maxPer)}\n\n[...truncated by openclaw.maxAttachedFileChars]`;
                }
                out.push({ path: rel, content: text });
            } catch (e) {
                console.warn('OpenClaw: failed to read attach file', u.fsPath, e);
            }
        }
        this.post({ type: 'attachedFilesPicked', files: out });
    }

    private async handlePickWorkspaceSearchContext(queryRaw: string): Promise<void> {
        const query = queryRaw.trim();
        if (!query) {
            this.post({ type: 'workspaceSearchContextPicked', error: '搜索词为空。' });
            return;
        }
        const wf = vscode.workspace.workspaceFolders?.[0];
        if (!wf) {
            this.post({ type: 'workspaceSearchContextPicked', error: '请先打开工作区文件夹。' });
            return;
        }
        const cfg = vscode.workspace.getConfiguration('openclaw');
        const maxFiles = Math.min(Math.max(cfg.get<number>('maxSearchScanFiles', 120), 10), 2000);
        const maxHit = Math.min(Math.max(cfg.get<number>('maxSearchCharsPerHit', 1200), 200), 50000);
        const maxTotal = Math.min(Math.max(cfg.get<number>('maxSearchTotalChars', 10000), 500), 200000);
        const pattern = new vscode.RelativePattern(
            wf.uri,
            '**/*.{js,ts,tsx,mjs,cjs,jsx,vue,py,java,c,cpp,h,hpp,md,json,yml,yaml,rs,go}'
        );
        const uris = await vscode.workspace.findFiles(
            pattern,
            '**/{node_modules,.git,dist,out,build,webview-ui,.openclawPlan}/**',
            maxFiles
        );
        const qLower = query.toLowerCase();
        let accumulated = '';
        for (const uri of uris) {
            if (accumulated.length >= maxTotal) break;
            try {
                const data = await vscode.workspace.fs.readFile(uri);
                const text = Buffer.from(data).toString('utf8');
                const idx = text.toLowerCase().indexOf(qLower);
                if (idx < 0) continue;
                const rel = vscode.workspace.asRelativePath(uri, false);
                const start = Math.max(0, idx - 200);
                const take = Math.min(text.length - start, maxHit + query.length + 200);
                let snippet = text.slice(start, start + take);
                if (snippet.length > maxHit) {
                    snippet = `${snippet.slice(0, maxHit)}\n[...]`;
                }
                const block = `### Workspace search hit in ${rel} (query: "${query}")\n\`\`\`\n${snippet}\n\`\`\`\n\n`;
                if (accumulated.length + block.length > maxTotal) break;
                accumulated += block;
            } catch {
                continue;
            }
        }
        if (!accumulated.trim()) {
            this.post({
                type: 'workspaceSearchContextPicked',
                error: `未找到包含 "${query}" 的文本（已扫描最多 ${maxFiles} 个文件）。`
            });
            return;
        }
        this.post({ type: 'workspaceSearchContextPicked', query, text: accumulated });
    }

    private async handleApplyHeuristicPatches(text: string): Promise<void> {
        const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!root) {
            void vscode.window.showWarningMessage('请先打开工作区文件夹。');
            return;
        }
        const patches = parseProposedPatchesFromAssistantMarkdown(text, root);
        if (!patches.length) {
            void vscode.window.showInformationMessage(
                '未从该条回复中解析出「路径 + 代码块」对（启发式不可靠，可让模型在代码块上一行写相对路径）。'
            );
            return;
        }
        type PickItem = vscode.QuickPickItem & { patch: (typeof patches)[0] };
        const items: PickItem[] = patches.map((p) => ({
            label: p.label,
            description: vscode.workspace.asRelativePath(vscode.Uri.file(p.fsPath)),
            patch: p
        }));
        const chosen = await vscode.window.showQuickPick(items, {
            canPickMany: true,
            title: 'OpenClaw：选择要写入工作区的代码块（将整文件替换或新建文件）'
        });
        if (!chosen?.length) return;
        let okCount = 0;
        for (const ch of chosen) {
            const p = ch.patch;
            const uri = vscode.Uri.file(p.fsPath);
            try {
                await vscode.workspace.fs.stat(uri);
                const doc = await vscode.workspace.openTextDocument(uri);
                const edit = new vscode.WorkspaceEdit();
                const full = doc.getText();
                const range = new vscode.Range(
                    doc.positionAt(0),
                    doc.positionAt(Math.max(0, full.length))
                );
                edit.replace(uri, range, p.code);
                const applied = await vscode.workspace.applyEdit(edit);
                if (applied) okCount += 1;
            } catch {
                try {
                    await vscode.workspace.fs.writeFile(uri, new Uint8Array(Buffer.from(p.code, 'utf8')));
                    okCount += 1;
                } catch (e) {
                    void vscode.window.showWarningMessage(
                        `无法写入 ${p.label}: ${e instanceof Error ? e.message : String(e)}`
                    );
                }
            }
        }
        void vscode.window.showInformationMessage(`OpenClaw：已应用 ${okCount}/${chosen.length} 项。`);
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

    private async handleRememberGatewaySession(m: Record<string, unknown>): Promise<void> {
        const key = typeof m.gatewaySessionKey === 'string' ? m.gatewaySessionKey : '';
        await this.openClawService.rememberGatewaySessionSelection(key);
        if (key.trim()) {
            const k = key.trim();
            this.postSessionModelForKey(k);
            this.postSessionAgentForKey(k);
        }
    }

    private async handleSetSessionModel(m: Record<string, unknown>): Promise<void> {
        const key = typeof m.gatewaySessionKey === 'string' ? m.gatewaySessionKey.trim() : '';
        const model = typeof m.chatModel === 'string' ? m.chatModel : '';
        if (!key) return;
        await this.openClawService.setSessionModel(key, model);
        this.postSessionModelForKey(key);
    }

    private async handleSetSessionAgent(m: Record<string, unknown>): Promise<void> {
        const key = typeof m.gatewaySessionKey === 'string' ? m.gatewaySessionKey.trim() : '';
        const agentId = typeof m.agentId === 'string' ? m.agentId : '';
        if (!key) return;
        await this.openClawService.setSessionAgent(key, agentId);
        this.postSessionAgentForKey(key);
    }

    private async handleSetNextSessionAgent(m: Record<string, unknown>): Promise<void> {
        const agentId = typeof m.agentId === 'string' ? m.agentId : '';
        await this.openClawService.setNextNewSessionAgent(agentId);
        this.postNextSessionAgentToWebview();
    }

    private postNextSessionAgentToWebview(): void {
        this.post({
            type: 'nextSessionAgent',
            agentId: this.openClawService.getNextNewSessionAgent()
        });
    }

    private postSessionModelForKey(gatewaySessionKey: string): void {
        this.post({
            type: 'sessionModel',
            gatewaySessionKey,
            chatModel: this.openClawService.getSessionModel(gatewaySessionKey)
        });
    }

    private postSessionAgentForKey(gatewaySessionKey: string): void {
        this.post({
            type: 'sessionAgent',
            gatewaySessionKey,
            agentId: this.openClawService.getSessionAgent(gatewaySessionKey)
        });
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
        /** 合并 Gateway list 与本地 memento 后的模型 id（空 = 默认） */
        model: string;
        /** 合并后的 Agent id（空 = Gateway 默认） */
        agent: string;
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
                model: oc.mergedSessionModelForWebview(s),
                agent: oc.mergedSessionAgentForWebview(s),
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
                    model: oc.mergedSessionModelForWebview({
                        key: pref,
                        title: '新会话',
                        updatedAt: new Date().toISOString()
                    }),
                    agent: oc.mergedSessionAgentForWebview({
                        key: pref,
                        title: '新会话',
                        updatedAt: new Date().toISOString()
                    }),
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
            await this.openClawService.ensureWorkspaceSessionStorageReady();
            let raw = await this.openClawService.listGatewaySessions();
            let { sorted, preferKey } = this.openClawService.pickDefaultGatewaySessionAfterList(raw);

            if (preferKey === undefined && !this.openClawService.isWorkspaceChatBootstrapped()) {
                try {
                    const newKey = await this.openClawService.createSessionOnGateway('OpenClaw VS Code');
                    const raw2 = await this.openClawService.listGatewaySessions();
                    const pick2 = this.openClawService.pickGatewaySessionAfterCreate(newKey, raw2);
                    sorted = pick2.sorted;
                    preferKey = pick2.preferKey;
                } catch (err) {
                    console.warn('OpenClaw: 工作区首次同步自动新建会话失败:', err);
                    await this.openClawService.markWorkspaceChatBootstrapped();
                    preferKey = sorted[0]?.key;
                }
            }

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

    private async handleCreateGatewaySession(m?: Record<string, unknown>): Promise<void> {
        try {
            if (!this.openClawService.getConnectionStatus()) {
                this.post({
                    type: 'gatewaySessionCreated',
                    error: '未连接 Gateway，请先 Connect。'
                });
                return;
            }
            const label =
                m && typeof m.label === 'string' && m.label.length > 0 ? m.label : 'OpenClaw VS Code';
            const agentRaw = m && typeof m.agentId === 'string' ? m.agentId.trim() : '';
            const agentResolved =
                agentRaw || this.openClawService.getNextNewSessionAgent().trim() || undefined;
            const key = await this.openClawService.createSessionOnGateway(label, agentResolved);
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
        void this.pushGatewayModelsToWebview();
        void this.pushGatewayAgentsToWebview();
    }

    notifyGatewayDisconnected(): void {
        void vscode.commands.executeCommand('setContext', 'openclaw.gatewayConnected', false);
        this.planInEditor.resetSilent();
        this.post({ type: 'gatewayModelsList', models: [] });
        this.post({ type: 'gatewayAgentsList', agents: [], defaultAgentId: '' });
        this.post({ type: 'gatewayDisconnected' });
    }

    /** `models.list` → Webview（设置页下拉）；失败仍 post，带 `modelsListError`。 */
    private async pushGatewayModelsToWebview(): Promise<void> {
        const r = await this.openClawService.listGatewayModels();
        this.post({
            type: 'gatewayModelsList',
            models: r.models.map((m) => ({ id: m.id, name: m.name, provider: m.provider })),
            ...(r.error ? { modelsListError: r.error } : {})
        });
    }

    /** `agents.list` → Webview（会话列表「新建」智能体下拉）。 */
    private async pushGatewayAgentsToWebview(): Promise<void> {
        const r = await this.openClawService.listGatewayAgents();
        this.post({
            type: 'gatewayAgentsList',
            agents: r.agents.map((a) => ({
                id: a.id,
                name: a.name,
                ...(a.workspace ? { workspace: a.workspace } : {})
            })),
            defaultAgentId: r.defaultId,
            ...(r.error ? { agentsListError: r.error } : {})
        });
        this.postNextSessionAgentToWebview();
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

        return fileUris.map((uri) => vscode.workspace.asRelativePath(uri, false) || uri.fsPath);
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
