import * as vscode from 'vscode';
import { OpenClawService, ChatRequest, ChatResponse } from '../services/openclawService';

export class ChatPanel {
    public static currentPanel: ChatPanel | undefined;
    private readonly panel: vscode.WebviewPanel;
    private readonly extensionUri: vscode.Uri;
    private disposables: vscode.Disposable[] = [];

    public static render(context: vscode.ExtensionContext, openClawService: OpenClawService) {
        const column = vscode.window.activeTextEditor
            ? vscode.window.activeTextEditor.viewColumn
            : undefined;

        // If we already have a panel, show it
        if (ChatPanel.currentPanel) {
            ChatPanel.currentPanel.panel.reveal(column);
            return;
        }

        // Otherwise, create a new panel
        const panel = vscode.window.createWebviewPanel(
            'openclawChat',
            'OpenClaw Chat',
            column || vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [
                    vscode.Uri.joinPath(context.extensionUri, 'webview-ui', 'dist')
                ]
            }
        );

        ChatPanel.currentPanel = new ChatPanel(panel, context.extensionUri, openClawService);
    }

    private constructor(
        panel: vscode.WebviewPanel,
        extensionUri: vscode.Uri,
        private openClawService: OpenClawService
    ) {
        this.panel = panel;
        this.extensionUri = extensionUri;

        // Set the webview's initial HTML content
        this.update();

        // Listen for when the panel is disposed
        this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

        // Handle messages from the webview
        this.panel.webview.onDidReceiveMessage(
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

    private async handleSendMessage(text: string) {
        try {
            if (!this.openClawService.getConnectionStatus()) {
                this.panel.webview.postMessage({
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
                    sessionHistory: [] // This should be managed by the webview
                },
                modelParams: {
                    temperature: 0.2,
                    maxContextLength: 4096,
                    codeLanguage: editor?.document.languageId || 'text'
                }
            };

            const response = await this.openClawService.sendChatRequest(request);
            
            this.panel.webview.postMessage({
                type: 'response',
                data: response
            });
        } catch (error) {
            this.panel.webview.postMessage({
                type: 'error',
                message: error instanceof Error ? error.message : 'Unknown error'
            });
        }
    }

    private async handleGetWorkspaceFiles() {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        if (workspaceFolder) {
            const files = await this.getWorkspaceFiles(workspaceFolder.uri.fsPath);
            this.panel.webview.postMessage({
                type: 'workspaceFiles',
                files
            });
        }
    }

    private async handleGetSelectedCode() {
        const editor = vscode.window.activeTextEditor;
        if (editor) {
            this.panel.webview.postMessage({
                type: 'selectedCode',
                code: editor.document.getText(editor.selection),
                filePath: editor.document.fileName
            });
        }
    }

    private async handleApplyCode(code: string, filePath?: string) {
        try {
            if (filePath) {
                // Apply to specific file
                const document = await vscode.workspace.openTextDocument(filePath);
                const editor = await vscode.window.showTextDocument(document);
                
                const fullRange = new vscode.Range(
                    document.positionAt(0),
                    document.positionAt(document.getText().length)
                );
                
                await editor.edit(editBuilder => {
                    editBuilder.replace(fullRange, code);
                });
            } else {
                // Apply to current file
                const editor = vscode.window.activeTextEditor;
                if (editor) {
                    await editor.edit(editBuilder => {
                        editBuilder.replace(editor.selection, code);
                    });
                }
            }
            
            this.panel.webview.postMessage({
                type: 'codeApplied',
                success: true
            });
        } catch (error) {
            this.panel.webview.postMessage({
                type: 'error',
                message: `Failed to apply code: ${error instanceof Error ? error.message : 'Unknown error'}`
            });
        }
    }

    private async handleTestConnection() {
        try {
            const isConnected = await this.openClawService.testConnection();
            this.panel.webview.postMessage({
                type: 'connectionTest',
                success: isConnected,
                message: isConnected ? 'Connection successful!' : 'Connection failed'
            });
        } catch (error) {
            this.panel.webview.postMessage({
                type: 'connectionTest',
                success: false,
                message: error instanceof Error ? error.message : 'Connection test failed'
            });
        }
    }

    private async handleGetConfig() {
        const cfg = this.openClawService.getConfig();
        this.panel.webview.postMessage({
            type: 'config',
            host: cfg.host,
            port: cfg.port,
            apiKey: cfg.apiKey
        });
    }

    private async getWorkspaceFiles(workspacePath: string): Promise<string[]> {
        const files: string[] = [];
        const pattern = new vscode.RelativePattern(workspacePath, '**/*.{js,ts,jsx,tsx,vue,py,java,c,cpp,h,hpp,md,json,yml,yaml}');
        const fileUris = await vscode.workspace.findFiles(pattern, '**/node_modules/**');
        
        return fileUris.map(uri => uri.fsPath);
    }

    private async update() {
        const webview = this.panel.webview;
        this.panel.webview.html = await this.getHtmlForWebview(webview);
    }

    private async getHtmlForWebview(webview: vscode.Webview): Promise<string> {
        // Get the local path to main script run in the webview, then convert it to a uri we can use in the webview.
        const scriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.extensionUri, 'webview-ui', 'dist', 'assets', 'main.js')
        );

        const styleUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.extensionUri, 'webview-ui', 'dist', 'assets', 'main.css')
        );

        // Use a nonce to only allow a specific script to be run.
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

    public dispose() {
        ChatPanel.currentPanel = undefined;

        this.panel.dispose();

        while (this.disposables.length) {
            const disposable = this.disposables.pop();
            if (disposable) {
                disposable.dispose();
            }
        }
    }
}