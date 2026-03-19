import * as vscode from 'vscode';
import { OpenClawService } from './services/openclawService';
import { ChatPanel } from './panels/chatPanel';
import { AutocompleteProvider } from './providers/autocompleteProvider';
import { ConfigManager } from './utils/configManager';

/** Tree items for OpenClaw sidebar: run command on click */
class OpenClawTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
    private _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined | void>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
        return element;
    }

    getChildren(): vscode.TreeItem[] {
        return [
            { label: 'Connect to OpenClaw', command: { command: 'openclawNode.connect', title: 'Connect' }, iconPath: new vscode.ThemeIcon('link') },
            { label: 'Disconnect', command: { command: 'openclawNode.disconnect', title: 'Disconnect' }, iconPath: new vscode.ThemeIcon('debug-disconnect') },
            { label: 'Open Chat', command: { command: 'openclawNode.showChat', title: 'Open Chat' }, iconPath: new vscode.ThemeIcon('comment-discussion') },
            { label: 'New Gateway Session', command: { command: 'openclawNode.newChatSession', title: 'New session' }, iconPath: new vscode.ThemeIcon('add') }
        ];
    }
}

export function activate(context: vscode.ExtensionContext) {
    console.log('OpenClaw VSCode extension is now active!');

    // Register sidebar tree first. If anything below throws, the view still has a data provider
    // (avoids "There is no data provider registered that can provide view data").
    const openClawTreeProvider = new OpenClawTreeProvider();
    const treeView = vscode.window.createTreeView('openclawNode.sidebar', { treeDataProvider: openClawTreeProvider });
    context.subscriptions.push(treeView);

    const configManager = new ConfigManager(context);
    const openClawService = new OpenClawService(configManager);
    const autocompleteProvider = new AutocompleteProvider(openClawService);

    // Register autocomplete provider
    const autocompleteDisposable = vscode.languages.registerInlineCompletionItemProvider(
        { pattern: '**' },
        autocompleteProvider
    );

    // Register commands (after tree view; tree items reference these command ids)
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

    const showChatCommand = vscode.commands.registerCommand('openclawNode.showChat', () => {
        ChatPanel.render(context, openClawService);
    });

    const statusBarClickCommand = vscode.commands.registerCommand('openclawNode.statusBarClick', async () => {
        const pick = await vscode.window.showQuickPick(
            [
                { label: 'Connect to OpenClaw', detail: 'Connect to Gateway', value: 'connect' },
                { label: 'Disconnect', detail: 'Disconnect from Gateway', value: 'disconnect' },
                { label: 'Open Chat', detail: 'Open OpenClaw Chat panel', value: 'chat' }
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

    context.subscriptions.push(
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
        statusBarItem.tooltip = 'Click to connect or open chat';
        statusBarItem.command = 'openclawNode.statusBarClick';
        statusBarItem.show();
        context.subscriptions.push(statusBarItem);
    } catch (e) {
        console.warn('OpenClaw: could not create status bar item', e);
    }

    // Add all disposables to context (already pushed commands above)

    // 不自动连接：对话仅支持 WebSocket，需用户手动 Connect；避免启动时触发 pairing required / 404 日志
    // if (configManager.get('host') && configManager.get('port')) {
    //     openClawService.connect().catch(...);
    // }
}

export function deactivate() {
    console.log('OpenClaw VSCode extension is now deactivated');
}