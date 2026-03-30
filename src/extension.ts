import * as vscode from 'vscode';
import { OpenClawService } from './services/openclawService';
import { OpenClawMainViewProvider } from './panels/chatPanel';
import { AutocompleteProvider } from './providers/autocompleteProvider';
import { ConfigManager } from './utils/configManager';

/**
 * Left activity bar: shows extension icon + one action — focus the real UI in the secondary (right) sidebar.
 * `secondarySidebar` alone does not get an activity bar icon.
 */
class OpenClawActivityLauncherProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
    private readonly _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined | void>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
        return element;
    }

    getChildren(): vscode.TreeItem[] {
        return [
            {
                label: '在右侧打开 OpenClaw',
                tooltip: '打开辅助侧栏中的 OpenClaw（会话 / 聊天）',
                command: { command: 'openclawNode.showChat', title: 'Open OpenClaw' },
                iconPath: new vscode.ThemeIcon('layout-sidebar-right')
            }
        ];
    }
}

/** 视图标题栏「连接 / 断开」与 `when: openclaw.gatewayConnected` 同步 */
function syncOpenclawGatewayContext(connected: boolean): void {
    void vscode.commands.executeCommand('setContext', 'openclaw.gatewayConnected', connected);
}

/** 优先在 OpenClaw 侧栏 Webview 顶部统一展示；未打开侧栏时用 VS Code 原生通知 */
function notifyOpenClawUi(
    view: OpenClawMainViewProvider,
    level: 'success' | 'info' | 'warning' | 'error',
    message: string
): void {
    if (view.tryPostUiToast(level, message)) {
        return;
    }
    if (level === 'error') {
        void vscode.window.showErrorMessage(message, '知道了');
    } else if (level === 'warning') {
        void vscode.window.showWarningMessage(message, '知道了');
    } else {
        void vscode.window.showInformationMessage(message, '知道了');
    }
}

export function activate(context: vscode.ExtensionContext) {
    console.log('OpenClaw VSCode extension is now active!');

    const configManager = new ConfigManager(context);
    const openClawService = new OpenClawService(configManager);
    syncOpenclawGatewayContext(openClawService.getConnectionStatus());

    const mainViewProvider = new OpenClawMainViewProvider(context.extensionUri, openClawService);
    openClawService.setOnConnectionLost(() => {
        syncOpenclawGatewayContext(false);
        mainViewProvider.notifyGatewayDisconnected();
        refreshOpenclawStatusBar();
    });
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider(OpenClawMainViewProvider.viewId, mainViewProvider, {
            webviewOptions: { retainContextWhenHidden: true }
        })
    );

    const autocompleteProvider = new AutocompleteProvider(openClawService);

    const autocompleteDisposable = vscode.languages.registerInlineCompletionItemProvider(
        { pattern: '**' },
        autocompleteProvider
    );

    let openclawStatusBar: vscode.StatusBarItem | undefined;
    const refreshOpenclawStatusBar = () => {
        if (!openclawStatusBar) return;
        openclawStatusBar.text = openClawService.getConnectionStatus()
            ? '$(pass) OpenClaw'
            : '$(link) OpenClaw';
    };

    const connectCommand = vscode.commands.registerCommand('openclawNode.connect', async () => {
        try {
            await openClawService.connect();
            notifyOpenClawUi(mainViewProvider, 'success', '已连接 OpenClaw Gateway');
            mainViewProvider.notifyGatewayConnected();
            refreshOpenclawStatusBar();
        } catch (error) {
            notifyOpenClawUi(
                mainViewProvider,
                'error',
                `连接失败: ${error instanceof Error ? error.message : String(error)}`
            );
        }
    });

    const disconnectCommand = vscode.commands.registerCommand('openclawNode.disconnect', async () => {
        await openClawService.disconnect();
        mainViewProvider.notifyGatewayDisconnected();
        refreshOpenclawStatusBar();
        notifyOpenClawUi(mainViewProvider, 'info', '已断开 OpenClaw');
    });

    const showChatCommand = vscode.commands.registerCommand('openclawNode.showChat', async () => {
        await mainViewProvider.reveal(false);
        mainViewProvider.focusChatTab();
    });

    const openSettingsCommand = vscode.commands.registerCommand('openclawNode.openSettings', async () => {
        await mainViewProvider.reveal(false);
        mainViewProvider.focusSettingsTab();
    });

    const statusBarClickCommand = vscode.commands.registerCommand('openclawNode.statusBarClick', async () => {
        const pick = await vscode.window.showQuickPick(
            [
                { label: '$(debug-start) 连接 Gateway', detail: 'WebSocket 连接 OpenClaw', value: 'connect' },
                { label: '$(debug-stop) 断开 Gateway', detail: '关闭连接', value: 'disconnect' },
                { label: '$(layout-sidebar-right) 打开侧栏聊天', detail: '聚焦右侧 OpenClaw 视图', value: 'chat' },
                {
                    label: '$(file-text) 查看计划',
                    detail: '打开 .openclawPlan 下的计划（多条时可选）',
                    value: 'revealPlan'
                },
                { label: '$(run) 执行计划（从编辑区）', detail: '用 Plan 模式生成计划后，在编辑器中改完再执行', value: 'executePlan' },
                {
                    label: '$(wand) 用 OpenClaw 编辑选区',
                    detail: '选中代码后可用；打开侧栏并发送修改说明',
                    value: 'editSelection'
                },
                {
                    label: '$(refresh) 重载项目规则缓存',
                    detail: '重新读取 .openclaw/rules.md / OPENCLAW.md',
                    value: 'reloadRules'
                },
                { label: '$(settings-gear) 连接与设置', detail: 'Host / Port / Token，WebSocket 测试连接', value: 'settings' }
            ],
            { placeHolder: 'OpenClaw' }
        );
        if (pick?.value === 'connect') await vscode.commands.executeCommand('openclawNode.connect');
        else if (pick?.value === 'disconnect') await vscode.commands.executeCommand('openclawNode.disconnect');
        else if (pick?.value === 'chat') await vscode.commands.executeCommand('openclawNode.showChat');
        else if (pick?.value === 'executePlan')
            await vscode.commands.executeCommand('openclawNode.executePlanFromEditor');
        else if (pick?.value === 'revealPlan')
            await vscode.commands.executeCommand('openclawNode.revealPlanFile');
        else if (pick?.value === 'editSelection')
            await vscode.commands.executeCommand('openclawNode.editSelectionWithOpenClaw');
        else if (pick?.value === 'reloadRules')
            await vscode.commands.executeCommand('openclawNode.reloadOpenclawRules');
        else if (pick?.value === 'settings') await vscode.commands.executeCommand('openclawNode.openSettings');
    });

    const toggleAutocompleteCommand = vscode.commands.registerCommand('openclawNode.toggleAutocomplete', async () => {
        const currentState = configManager.get('enableAutocomplete');
        await configManager.set('enableAutocomplete', !currentState);
        notifyOpenClawUi(
            mainViewProvider,
            'info',
            !currentState ? '已开启实时代码补全' : '已关闭实时代码补全'
        );
    });

    const executePlanFromEditorCommand = vscode.commands.registerCommand(
        'openclawNode.executePlanFromEditor',
        async () => {
            await mainViewProvider.executePlanFromEditorCommand();
        }
    );

    const cancelPlanEditorCommand = vscode.commands.registerCommand('openclawNode.cancelPlanEditor', async () => {
        await mainViewProvider.dismissPlanEditorCommand();
    });

    const revealPlanFileCommand = vscode.commands.registerCommand('openclawNode.revealPlanFile', async () => {
        await mainViewProvider.revealPlanInEditorCommand();
    });

    const reloadOpenclawRulesCommand = vscode.commands.registerCommand('openclawNode.reloadOpenclawRules', () => {
        openClawService.clearWorkspaceRulesCache();
        void vscode.window.showInformationMessage(
            'OpenClaw 规则缓存已清空；下一条消息将重新读取 .openclaw/rules.md 或 OPENCLAW.md。'
        );
    });

    const editSelectionWithOpenClawCommand = vscode.commands.registerCommand(
        'openclawNode.editSelectionWithOpenClaw',
        async () => {
            const ed = vscode.window.activeTextEditor;
            if (!ed || ed.selection.isEmpty) {
                void vscode.window.showWarningMessage('请先选中要编辑的代码。');
                return;
            }
            const code = ed.document.getText(ed.selection);
            const instr = await vscode.window.showInputBox({
                title: 'OpenClaw',
                prompt: '说明要如何修改选区（将连同选区一并作为上下文发送）'
            });
            if (!instr?.trim()) return;
            const prompt = `User instruction (edit the following selected code):\n${instr.trim()}\n\nSelected code:\n\`\`\`\n${code}\n\`\`\`\n`;
            await mainViewProvider.reveal(false);
            mainViewProvider.focusChatTab();
            mainViewProvider.submitChatFromExtension(prompt);
        }
    );

    const newChatSessionCommand = vscode.commands.registerCommand('openclawNode.newChatSession', async () => {
        try {
            if (!openClawService.getConnectionStatus()) {
                notifyOpenClawUi(
                    mainViewProvider,
                    'warning',
                    '请先点击侧栏「连接」连接 Gateway，再新建会话。'
                );
                return;
            }
            const agent =
                openClawService.getNextNewSessionAgent().trim() || undefined;
            const newKey = await openClawService.createSessionOnGateway(
                'OpenClaw VS Code',
                agent
            );
            await mainViewProvider.pushGatewaySessionsAfterNewKey(newKey);
            notifyOpenClawUi(mainViewProvider, 'success', '已在 OpenClaw Gateway 创建新会话，列表已刷新。');
        } catch (e) {
            notifyOpenClawUi(
                mainViewProvider,
                'error',
                `新建 Gateway 会话失败: ${e instanceof Error ? e.message : String(e)}`
            );
        }
    });

    const activityLauncherProvider = new OpenClawActivityLauncherProvider();
    const activityTreeView = vscode.window.createTreeView('openclawNode.activityLauncher', {
        treeDataProvider: activityLauncherProvider
    });

    context.subscriptions.push(
        vscode.workspace.onDidChangeWorkspaceFolders(() => {
            openClawService.reloadWorkspaceSessionFromStorage();
            if (openClawService.getConnectionStatus()) {
                void mainViewProvider.refreshGatewaySessions();
            }
        }),
        activityTreeView,
        autocompleteDisposable,
        connectCommand,
        disconnectCommand,
        showChatCommand,
        openSettingsCommand,
        statusBarClickCommand,
        toggleAutocompleteCommand,
        newChatSessionCommand,
        executePlanFromEditorCommand,
        cancelPlanEditorCommand,
        revealPlanFileCommand,
        reloadOpenclawRulesCommand,
        editSelectionWithOpenClawCommand
    );

    try {
        openclawStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
        openclawStatusBar.tooltip = '连接 / 断开 Gateway，或打开侧栏聊天';
        openclawStatusBar.command = 'openclawNode.statusBarClick';
        refreshOpenclawStatusBar();
        openclawStatusBar.show();
        context.subscriptions.push(openclawStatusBar);
    } catch (e) {
        console.warn('OpenClaw: could not create status bar item', e);
    }

    void (async () => {
        const oc = vscode.workspace.getConfiguration('openclaw');
        if (oc.get<boolean>('autoConnect') !== true) {
            return;
        }
        if (openClawService.getConnectionStatus()) {
            return;
        }
        const token = String(oc.get<string>('apiKey') ?? '').trim();
        if (!token) {
            console.log('OpenClaw: autoConnect skipped (no openclaw.apiKey)');
            return;
        }
        const host = String(oc.get<string>('host') ?? '').trim();
        if (!host) {
            return;
        }
        try {
            await openClawService.connect();
            syncOpenclawGatewayContext(true);
            mainViewProvider.notifyGatewayConnected();
            refreshOpenclawStatusBar();
            console.log('OpenClaw: auto-connected to Gateway');
        } catch (e) {
            console.warn(
                'OpenClaw: autoConnect failed (use sidebar Connect when Gateway is ready):',
                e instanceof Error ? e.message : e
            );
        }
    })();
}

export function deactivate() {
    console.log('OpenClaw VSCode extension is now deactivated');
}
