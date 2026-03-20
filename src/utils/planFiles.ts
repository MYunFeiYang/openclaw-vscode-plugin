import { createHash } from 'crypto';
import * as vscode from 'vscode';

export const OPENCLAW_PLAN_DIR = '.openclawPlan';
/** 旧版单文件，仍会在「列出全部计划」时出现 */
export const LEGACY_PLAN_FILENAME = 'plan.md';

function hashSessionKey(gatewaySessionKey: string): string {
    const raw = String(gatewaySessionKey || '').trim() || 'default';
    return createHash('sha256').update(raw, 'utf8').digest('hex');
}

/**
 * 会话指纹短后缀（6 hex），文件名里不可读部分尽量短。
 */
export function planSessionFingerprint(gatewaySessionKey: string): string {
    return hashSessionKey(gatewaySessionKey).slice(0, 6);
}

/** 旧版文件名曾用 14 位指纹，列表时一并识别 */
function planSessionFingerprintLegacy14(gatewaySessionKey: string): string {
    return hashSessionKey(gatewaySessionKey).slice(0, 14);
}

/** 短日期时间：yyMMdd-HHmm（不含秒，重名由 allocate 序号消化） */
export function formatPlanFileTimestamp(d = new Date()): string {
    const p = (n: number) => String(n).padStart(2, '0');
    const yy = String(d.getFullYear()).slice(-2);
    return `${yy}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/**
 * 来自会话标题/首条用户话的片段，安全用于文件名（保留中文、字母、数字、._-）。
 */
export function sanitizePlanSlugForFilename(raw: string, maxLen: number): string {
    let s = String(raw || '')
        .replace(/[\x00-\x1f<>:"/\\|?*]+/g, ' ')
        .trim()
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^[.-]+|[.-]+$/g, '');
    if (s.length > maxLen) {
        s = s.slice(0, maxLen).replace(/-+$/, '');
    }
    return s || '未命名';
}

/**
 * 分配新的计划文件 URI：`plan-{摘要}-{时间戳}-{指纹}.md`，重名则加序号。
 */
export async function allocateNewPlanDocumentUri(
    workspaceRoot: vscode.Uri,
    gatewaySessionKey: string,
    readableLabel: string | undefined,
    vfs: Pick<typeof vscode.workspace.fs, 'stat'>
): Promise<vscode.Uri> {
    const fp = planSessionFingerprint(gatewaySessionKey);
    const slug = sanitizePlanSlugForFilename(readableLabel ?? '', 36);
    const ts = formatPlanFileTimestamp();
    const dir = vscode.Uri.joinPath(workspaceRoot, OPENCLAW_PLAN_DIR);
    const base = `plan-${slug}-${ts}-${fp}`;
    for (let n = 0; n < 200; n++) {
        const name = n === 0 ? `${base}.md` : `${base}-${n}.md`;
        const uri = vscode.Uri.joinPath(dir, name);
        try {
            await vfs.stat(uri);
        } catch {
            return uri;
        }
    }
    return vscode.Uri.joinPath(dir, `${base}-more-${Date.now()}.md`);
}

/**
 * 是否属于某 Gateway 会话的计划文件。
 * 新文件：`...-{fp6}.md`；兼容旧 `...-{fp14}.md` 与 `plan-{fp14}-...`。
 */
export function isSessionPlanFile(name: string, gatewaySessionKey: string): boolean {
    if (!name.toLowerCase().endsWith('.md')) {
        return false;
    }
    if (name === LEGACY_PLAN_FILENAME) {
        return false;
    }
    if (!name.startsWith('plan-')) {
        return false;
    }
    const fp6 = planSessionFingerprint(gatewaySessionKey).toLowerCase();
    const fp14 = planSessionFingerprintLegacy14(gatewaySessionKey).toLowerCase();
    const lower = name.toLowerCase();
    if (lower.endsWith(`-${fp6}.md`) || lower.endsWith(`-${fp14}.md`)) {
        return true;
    }
    return name.startsWith(`plan-${fp6}-`) || name.startsWith(`plan-${fp14}-`);
}

/**
 * 当前 Gateway 会话下的所有计划文件（按文件名降序）。
 */
export async function listPlanUrisForSession(
    folder: vscode.WorkspaceFolder,
    gatewaySessionKey: string
): Promise<vscode.Uri[]> {
    const dir = vscode.Uri.joinPath(folder.uri, OPENCLAW_PLAN_DIR);
    let entries: [string, vscode.FileType][];
    try {
        entries = await vscode.workspace.fs.readDirectory(dir);
    } catch {
        return [];
    }
    const uris: vscode.Uri[] = [];
    for (const [name, typ] of entries) {
        if (typ !== vscode.FileType.File) {
            continue;
        }
        if (isSessionPlanFile(name, gatewaySessionKey)) {
            uris.push(vscode.Uri.joinPath(dir, name));
        }
    }
    uris.sort((a, b) => b.fsPath.localeCompare(a.fsPath));
    return uris;
}

/**
 * `.openclawPlan` 下所有计划类 Markdown（含旧版 plan.md）。
 */
export async function listAllPlanMarkdownUris(folder: vscode.WorkspaceFolder): Promise<vscode.Uri[]> {
    const dir = vscode.Uri.joinPath(folder.uri, OPENCLAW_PLAN_DIR);
    let entries: [string, vscode.FileType][];
    try {
        entries = await vscode.workspace.fs.readDirectory(dir);
    } catch {
        return [];
    }
    const uris: vscode.Uri[] = [];
    for (const [name, typ] of entries) {
        if (typ !== vscode.FileType.File) {
            continue;
        }
        if (!name.toLowerCase().endsWith('.md')) {
            continue;
        }
        if (name === LEGACY_PLAN_FILENAME || name.startsWith('plan-')) {
            uris.push(vscode.Uri.joinPath(dir, name));
        }
    }
    uris.sort((a, b) => b.fsPath.localeCompare(a.fsPath));
    return uris;
}

/** 待执行计划排在列表最前，便于 QuickPick 默认选中 */
export function prioritizePending(uris: vscode.Uri[], pending: vscode.Uri | undefined): vscode.Uri[] {
    if (!pending) {
        return uris;
    }
    const ps = pending.toString();
    const hit = uris.find((u) => u.toString() === ps);
    if (!hit) {
        return uris;
    }
    return [hit, ...uris.filter((u) => u.toString() !== ps)];
}
