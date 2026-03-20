import * as vscode from 'vscode';
import {
    allocateNewPlanDocumentUri,
    listAllPlanMarkdownUris,
    listPlanUrisForSession,
    OPENCLAW_PLAN_DIR,
    prioritizePending
} from '../utils/planFiles';

/** 侧栏 Webview 收到的与计划编辑器相关的消息 */
export type PlanEditorWebviewMessage =
    | { type: 'planEditorOpened'; gatewaySessionKey: string }
    | { type: 'planEditorDismissed'; reason?: 'closed' | 'cancelled' }
    | { type: 'planEditorExecute'; body: string; gatewaySessionKey: string }
    | { type: 'planEditorOpenFailed'; reason: string };

function fullDocumentRange(doc: vscode.TextDocument): vscode.Range {
    if (doc.lineCount === 0) {
        return new vscode.Range(0, 0, 0, 0);
    }
    const last = doc.lineCount - 1;
    const line = doc.lineAt(last);
    return new vscode.Range(0, 0, last, line.text.length);
}

async function closeTabForUri(uri: vscode.Uri): Promise<void> {
    for (const group of vscode.window.tabGroups.all) {
        for (const tab of group.tabs) {
            const input = tab.input;
            if (input instanceof vscode.TabInputText && input.uri.toString() === uri.toString()) {
                await vscode.window.tabGroups.close(tab);
                return;
            }
        }
    }
}

async function showPlanDocument(uri: vscode.Uri): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc, {
        viewColumn: vscode.ViewColumn.One,
        preview: false
    });
}

type PlanPickItem = vscode.QuickPickItem & { uri: vscode.Uri };

/**
 * Plan：新建写入新文件；「修改当前计划」在扩展仍跟踪待执行文件时覆盖同一文件。
 * 执行始终针对当前待执行那一份。
 */
export class PlanInEditorController implements vscode.Disposable {
    private planDocUri: vscode.Uri | undefined;
    private gatewaySessionKey: string | undefined;

    constructor(
        private readonly postToWebview: (msg: PlanEditorWebviewMessage) => void,
        private readonly setContextActive: (active: boolean) => void
    ) {}

    dispose(): void {
        this.planDocUri = undefined;
        this.gatewaySessionKey = undefined;
        this.setContextActive(false);
    }

    get hasActivePlan(): boolean {
        return this.gatewaySessionKey != null;
    }

    resetSilent(): void {
        this.planDocUri = undefined;
        this.gatewaySessionKey = undefined;
        this.setContextActive(false);
    }

    /**
     * @param replacePending 为 true 时覆盖当前待执行计划文件（尚未执行时自动修订）；否则新建文件。
     * @param planLabel 新建文件名的可读片段（通常取最近用户输入摘要）。
     */
    async openPlan(
        content: string,
        gatewaySessionKey: string,
        replacePending?: boolean,
        planLabel?: string
    ): Promise<void> {
        const text = content ?? '';
        if (!String(text).trim()) {
            this.postToWebview({ type: 'planEditorOpenFailed', reason: 'empty' });
            return;
        }

        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) {
            this.postToWebview({
                type: 'planEditorOpenFailed',
                reason: 'noWorkspace'
            });
            return;
        }

        const wantReplace =
            replacePending === true &&
            this.planDocUri != null &&
            this.gatewaySessionKey === gatewaySessionKey;

        if (wantReplace && this.planDocUri) {
            try {
                await vscode.workspace.fs.stat(this.planDocUri);
            } catch {
                /* 文件丢失则改为新建 */
                await this.fallbackNewPlanFile(text, gatewaySessionKey, folder, planLabel);
                return;
            }
            const targetUri = this.planDocUri;
            const openDoc = vscode.workspace.textDocuments.find(
                (d) => d.uri.toString() === targetUri.toString()
            );
            if (openDoc) {
                const edit = new vscode.WorkspaceEdit();
                edit.replace(openDoc.uri, fullDocumentRange(openDoc), text);
                const ok = await vscode.workspace.applyEdit(edit);
                if (!ok) {
                    this.postToWebview({ type: 'planEditorOpenFailed', reason: 'applyEditFailed' });
                    return;
                }
            } else {
                await vscode.workspace.fs.writeFile(targetUri, Buffer.from(text, 'utf8'));
            }
            this.gatewaySessionKey = gatewaySessionKey;
            this.setContextActive(true);
            this.postToWebview({ type: 'planEditorOpened', gatewaySessionKey });
            return;
        }

        await this.fallbackNewPlanFile(text, gatewaySessionKey, folder, planLabel);
    }

    private async fallbackNewPlanFile(
        text: string,
        gatewaySessionKey: string,
        folder: vscode.WorkspaceFolder,
        planLabel?: string
    ): Promise<void> {
        this.gatewaySessionKey = gatewaySessionKey;

        const dirUri = vscode.Uri.joinPath(folder.uri, OPENCLAW_PLAN_DIR);
        try {
            await vscode.workspace.fs.createDirectory(dirUri);
        } catch {
            /* 目录已存在 */
        }

        const fileUri = await allocateNewPlanDocumentUri(
            folder.uri,
            gatewaySessionKey,
            planLabel?.trim() || undefined,
            vscode.workspace.fs
        );
        await vscode.workspace.fs.writeFile(fileUri, Buffer.from(text, 'utf8'));

        this.planDocUri = fileUri;
        this.setContextActive(true);
        this.postToWebview({ type: 'planEditorOpened', gatewaySessionKey });
    }

    /**
     * @param gatewaySessionKey 来自 Webview 的当前会话；未传时列出工作区内全部计划。
     */
    async revealPlan(gatewaySessionKey?: string): Promise<void> {
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) {
            void vscode.window.showWarningMessage(
                `未打开工作区文件夹，无法显示 ${OPENCLAW_PLAN_DIR} 下的计划。请先打开项目根目录。`
            );
            return;
        }

        const key = gatewaySessionKey?.trim();

        if (!key) {
            const all = await listAllPlanMarkdownUris(folder);
            if (all.length === 0) {
                void vscode.window.showInformationMessage(
                    '还没有计划文件。请先在 Plan 模式下发送消息生成计划。'
                );
                return;
            }
            if (all.length === 1) {
                await showPlanDocument(all[0]);
                return;
            }
            const ordered = prioritizePending(all, this.planDocUri);
            const pick = await vscode.window.showQuickPick<PlanPickItem>(
                ordered.map((u) => ({
                    label: vscode.workspace.asRelativePath(u),
                    uri: u
                })),
                { placeHolder: '选择要打开的计划文件' }
            );
            if (pick?.uri) {
                await showPlanDocument(pick.uri);
            }
            return;
        }

        const sessionUris = await listPlanUrisForSession(folder, key);
        if (sessionUris.length === 0) {
            void vscode.window.showInformationMessage(
                '当前会话还没有计划文件。请先在 Plan 模式下发送消息生成计划。'
            );
            return;
        }

        // 侧栏「查看计划」：有待执行文件时直接打开，避免与会话下历史计划混在一起再选一次
        if (this.planDocUri && this.gatewaySessionKey === key) {
            try {
                await vscode.workspace.fs.stat(this.planDocUri);
                await showPlanDocument(this.planDocUri);
                return;
            } catch {
                this.planDocUri = undefined;
                this.gatewaySessionKey = undefined;
                this.setContextActive(false);
                this.postToWebview({ type: 'planEditorDismissed', reason: 'closed' });
            }
        }

        if (sessionUris.length === 1) {
            await showPlanDocument(sessionUris[0]);
            return;
        }

        const ordered = prioritizePending(sessionUris, this.planDocUri);
        const pick = await vscode.window.showQuickPick<PlanPickItem>(
            ordered.map((u) => {
                const rel = vscode.workspace.asRelativePath(u);
                const isPending = this.planDocUri && u.toString() === this.planDocUri.toString();
                return {
                    label: rel,
                    description: isPending ? '当前待执行（点「执行计划」会发这份）' : undefined,
                    uri: u
                };
            }),
            { placeHolder: '本会话有多条计划，请选择要打开的文件' }
        );
        if (pick?.uri) {
            await showPlanDocument(pick.uri);
        }
    }

    private async resolveReadablePlanUri(): Promise<vscode.Uri | undefined> {
        if (this.planDocUri) {
            try {
                await vscode.workspace.fs.stat(this.planDocUri);
                return this.planDocUri;
            } catch {
                return undefined;
            }
        }
        return undefined;
    }

    async executePlan(): Promise<void> {
        const key = this.gatewaySessionKey;
        if (!key) {
            void vscode.window.showWarningMessage('当前没有待执行的计划。请先在 Plan 模式下生成计划。');
            return;
        }
        const uri = await this.resolveReadablePlanUri();
        if (!uri) {
            void vscode.window.showWarningMessage(
                `找不到当前待执行的计划文件（应在 ${OPENCLAW_PLAN_DIR}/ 下）。`
            );
            return;
        }
        const doc =
            vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString()) ??
            (await vscode.workspace.openTextDocument(uri));
        const body = doc.getText().trim();
        if (!body) {
            void vscode.window.showWarningMessage('计划内容为空，请在编辑器中填写后再执行。');
            return;
        }
        this.postToWebview({ type: 'planEditorExecute', body, gatewaySessionKey: key });
        this.planDocUri = undefined;
        this.gatewaySessionKey = undefined;
        this.setContextActive(false);
    }

    async dismiss(closeTab: boolean): Promise<void> {
        const uri = this.planDocUri;
        const hadPending = this.gatewaySessionKey != null;
        this.planDocUri = undefined;
        this.gatewaySessionKey = undefined;
        this.setContextActive(false);
        if (closeTab && uri) {
            await closeTabForUri(uri);
        }
        if (hadPending) {
            this.postToWebview({ type: 'planEditorDismissed', reason: 'cancelled' });
        }
    }
}
