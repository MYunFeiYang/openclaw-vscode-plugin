import * as vscode from 'vscode';
import { OpenClawService, ChatRequest } from '../services/openclawService';

/** Right secondary-sidebar webview: sessions + chat as UI tabs inside one view. */
export class OpenClawMainViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewId = 'openclawNode.main';

    private _view?: vscode.WebviewView;
    private readonly disposables: vscode.Disposable[] = [];
    /** If UI requests a tab before the webview has resolved, apply on first resolve. */
    private pendingTab?: 'sessions' | 'chat';

    constructor(
        private readonly extensionUri: vscode.Uri,
        private readonly openClawService: OpenClawService
    ) {}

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
                        await this.handleSendMessage(message.text);
                        break;
                    case 'getWorkspaceFiles':
                        await this.handleGetWorkspaceFiles();
                        break;
                    case 'getSelectedCode':
                        await this.handleGetSelectedCode();
                        break;
                    case 'applyCode':
                        await this.handleApplyCode(message.code, message.filePath);
                        break;
                    case 'testConnection':
                        await this.handleTestConnection();
                        break;
                    case 'getConfig':
                        await this.handleGetConfig();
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

    private post(m: unknown): void {
        void this._view?.webview.postMessage(m);
    }

    private async handleSendMessage(text: string) {
        try {
            if (!this.openClawService.getConnectionStatus()) {
                this.post({
                    type: 'error',
                    message: 'Not connected to OpenClaw. Please connect first.'
                });
                return;
            }

            const editor = vscode.window.activeTextEditor;
            const workspaceFolder = vscode.workspace.workspaceFolders?.[0];

            const request: ChatRequest = {
                prompt: text,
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

            const response = await this.openClawService.sendChatRequest(request);

            this.post({
                type: 'response',
                data: response
            });
        } catch (error) {
            this.post({
                type: 'error',
                message: error instanceof Error ? error.message : 'Unknown error'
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

    private async handleGetSelectedCode() {
        const editor = vscode.window.activeTextEditor;
        if (editor) {
            this.post({
                type: 'selectedCode',
                code: editor.document.getText(editor.selection),
                filePath: editor.document.fileName
            });
        }
    }

    private async handleApplyCode(code: string, filePath?: string) {
        try {
            if (filePath) {
                const document = await vscode.workspace.openTextDocument(filePath);
                const editor = await vscode.window.showTextDocument(document);

                const fullRange = new vscode.Range(
                    document.positionAt(0),
                    document.positionAt(document.getText().length)
                );

                await editor.edit((editBuilder) => {
                    editBuilder.replace(fullRange, code);
                });
            } else {
                const editor = vscode.window.activeTextEditor;
                if (editor) {
                    await editor.edit((editBuilder) => {
                        editBuilder.replace(editor.selection, code);
                    });
                }
            }

            this.post({
                type: 'codeApplied',
                success: true
            });
        } catch (error) {
            this.post({
                type: 'error',
                message: `Failed to apply code: ${error instanceof Error ? error.message : 'Unknown error'}`
            });
        }
    }

    private async handleTestConnection() {
        try {
            const isConnected = await this.openClawService.testConnection();
            this.post({
                type: 'connectionTest',
                success: isConnected,
                message: isConnected ? 'Connection successful!' : 'Connection failed'
            });
        } catch (error) {
            this.post({
                type: 'connectionTest',
                success: false,
                message: error instanceof Error ? error.message : 'Connection test failed'
            });
        }
    }

    private async handleGetConfig() {
        const cfg = this.openClawService.getConfig();
        this.post({
            type: 'config',
            host: cfg.host,
            port: cfg.port,
            apiKey: cfg.apiKey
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
