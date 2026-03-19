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

export function activate(context: vscode.ExtensionContext) {
    console.log('OpenClaw VSCode extension is now active!');

    const configManager = new ConfigManager(context);
    const openClawService = new OpenClawService(configManager);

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

    const connectCommand = vscode.commands.registerCommand('openclawNode.connect', async () => {
        try {
            await openClawService.connect();
            vscode.window.showInformationMessage('Connected to OpenClaw successfully!');
            mainViewProvider.notifyGatewayConnected();
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to connect to OpenClaw: ${error}`);
        }
    });

    const disconnectCommand = vscode.commands.registerCommand('openclawNode.disconnect', async () => {
        await openClawService.disconnect();
        mainViewProvider.notifyGatewayDisconnected();
        vscode.window.showInformationMessage('Disconnected from OpenClaw');
    });

    const showChatCommand = vscode.commands.registerCommand('openclawNode.showChat', async () => {
        await mainViewProvider.reveal(false);
        mainViewProvider.focusChatTab();
    });

    const statusBarClickCommand = vscode.commands.registerCommand('openclawNode.statusBarClick', async () => {
        const pick = await vscode.window.showQuickPick(
            [
                { label: 'Connect to OpenClaw', detail: 'Connect to Gateway', value: 'connect' },
                { label: 'Disconnect', detail: 'Disconnect from Gateway', value: 'disconnect' },
                { label: 'Open Chat', detail: 'Focus OpenClaw (right sidebar, 聊天 tab)', value: 'chat' }
            ],
            { placeHolder: 'OpenClaw' }
        );
        if (pick?.value === 'connect') await vscode.commands.executeCommand('openclawNode.connect');
        else if (pick?.value === 'disconnect') await vscode.commands.executeCommand('openclawNode.disconnect');
        else if (pick?.value === 'chat') await vscode.commands.executeCommand('openclawNode.showChat');
    });

    const toggleAutocompleteCommand = vscode.commands.registerCommand('openclawNode.toggleAutocomplete', async () => {
        const currentState = configManager.get('enableAutocomplete');
        await configManager.set('enableAutocomplete', !currentState);
        vscode.window.showInformationMessage(`Autocomplete ${!currentState ? 'enabled' : 'disabled'}`);
    });

    const newChatSessionCommand = vscode.commands.registerCommand('openclawNode.newChatSession', async () => {
        try {
            if (!openClawService.getConnectionStatus()) {
                vscode.window.showWarningMessage('请先 Connect，再在 Gateway 上新建会话。');
                return;
            }
            await openClawService.createSessionOnGateway('OpenClaw VS Code');
            await mainViewProvider.refreshGatewaySessions();
            vscode.window.showInformationMessage('已在 OpenClaw Gateway 创建新会话，列表已刷新。');
        } catch (e) {
            vscode.window.showErrorMessage(
                `新建 Gateway 会话失败: ${e instanceof Error ? e.message : String(e)}`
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
        statusBarClickCommand,
        toggleAutocompleteCommand,
        newChatSessionCommand
    );

    try {
        const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
        statusBarItem.text = '$(link) OpenClaw';
        statusBarItem.tooltip = 'Click to connect or open chat (right sidebar)';
        statusBarItem.command = 'openclawNode.statusBarClick';
        statusBarItem.show();
        context.subscriptions.push(statusBarItem);
    } catch (e) {
        console.warn('OpenClaw: could not create status bar item', e);
    }
}

export function deactivate() {
    console.log('OpenClaw VSCode extension is now deactivated');
}
