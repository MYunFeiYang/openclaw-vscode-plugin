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
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to connect to OpenClaw: ${error}`);
        }
    });

    const disconnectCommand = vscode.commands.registerCommand('openclawNode.disconnect', async () => {
        await openClawService.disconnect();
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
        await openClawService.resetPluginChatSession();
        vscode.window.showInformationMessage('下次在聊天中发消息时，会在 OpenClaw 上新建专用会话（不再使用主会话）。');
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
