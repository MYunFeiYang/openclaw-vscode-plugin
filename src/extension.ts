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

export function activate(context: vscode.ExtensionContext) {
    console.log('OpenClaw VSCode extension is now active!');

    const configManager = new ConfigManager(context);
    const openClawService = new OpenClawService(configManager);
    syncOpenclawGatewayContext(openClawService.getConnectionStatus());

    const mainViewProvider = new OpenClawMainViewProvider(context.extensionUri, openClawService);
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
            void vscode.window.showInformationMessage('已连接 OpenClaw Gateway', '知道了');
            mainViewProvider.notifyGatewayConnected();
            refreshOpenclawStatusBar();
        } catch (error) {
            void vscode.window.showErrorMessage(`连接失败: ${error}`, '知道了');
        }
    });

    const disconnectCommand = vscode.commands.registerCommand('openclawNode.disconnect', async () => {
        await openClawService.disconnect();
        mainViewProvider.notifyGatewayDisconnected();
        refreshOpenclawStatusBar();
        void vscode.window.showInformationMessage('已断开 OpenClaw', '知道了');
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
                { label: '$(settings-gear) 连接与设置', detail: 'Host / Port / Token，WebSocket 测试连接', value: 'settings' }
            ],
            { placeHolder: 'OpenClaw' }
        );
        if (pick?.value === 'connect') await vscode.commands.executeCommand('openclawNode.connect');
        else if (pick?.value === 'disconnect') await vscode.commands.executeCommand('openclawNode.disconnect');
        else if (pick?.value === 'chat') await vscode.commands.executeCommand('openclawNode.showChat');
        else if (pick?.value === 'settings') await vscode.commands.executeCommand('openclawNode.openSettings');
    });

    const toggleAutocompleteCommand = vscode.commands.registerCommand('openclawNode.toggleAutocomplete', async () => {
        const currentState = configManager.get('enableAutocomplete');
        await configManager.set('enableAutocomplete', !currentState);
        void vscode.window.showInformationMessage(
            `Autocomplete ${!currentState ? 'enabled' : 'disabled'}`,
            '知道了'
        );
    });

    const newChatSessionCommand = vscode.commands.registerCommand('openclawNode.newChatSession', async () => {
        try {
            if (!openClawService.getConnectionStatus()) {
                void vscode.window.showWarningMessage(
                    '请先点击侧栏「连接」连接 Gateway，再新建会话。',
                    '知道了'
                );
                return;
            }
            const newKey = await openClawService.createSessionOnGateway('OpenClaw VS Code');
            await mainViewProvider.pushGatewaySessionsAfterNewKey(newKey);
            void vscode.window.showInformationMessage(
                '已在 OpenClaw Gateway 创建新会话，列表已刷新。',
                '知道了'
            );
        } catch (e) {
            void vscode.window.showErrorMessage(
                `新建 Gateway 会话失败: ${e instanceof Error ? e.message : String(e)}`,
                '知道了'
            );
        }
    });

    const activityLauncherProvider = new OpenClawActivityLauncherProvider();
    const activityTreeView = vscode.window.createTreeView('openclawNode.activityLauncher', {
        treeDataProvider: activityLauncherProvider
    });

    context.subscriptions.push(
        activityTreeView,
        autocompleteDisposable,
        connectCommand,
        disconnectCommand,
        showChatCommand,
        openSettingsCommand,
        statusBarClickCommand,
        toggleAutocompleteCommand,
        newChatSessionCommand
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
}

export function deactivate() {
    console.log('OpenClaw VSCode extension is now deactivated');
}
