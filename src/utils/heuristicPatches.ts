import * as path from 'path';

export interface ProposedPatch {
    /** Short label for QuickPick */
    label: string;
    /** Absolute path resolved from workspace root */
    fsPath: string;
    code: string;
}

/**
 * Best-effort: pair fenced code blocks with a nearby line that looks like a file path.
 * Unreliable; user must confirm each apply.
 */
export function parseProposedPatchesFromAssistantMarkdown(
    content: string,
    workspaceRoot: string
): ProposedPatch[] {
    const root = workspaceRoot.trim();
    if (!root || !content) return [];

    const results: ProposedPatch[] = [];
    const fence = /```(?:[\w-]*)\s*\n([\s\S]*?)```/g;
    let m: RegExpExecArray | null;
    while ((m = fence.exec(content)) !== null) {
        const blockStart = m.index;
        const code = m[1].replace(/\n$/, '');
        const before = content.slice(Math.max(0, blockStart - 800), blockStart);
        const recentLines = before.split('\n').slice(-12);

        let pathGuess = '';
        const pathLine =
            /^[\s>*-]*(?:`)?([\w./\\-]+\.[a-zA-Z0-9]{1,14})(?:`)?\s*(?:\([^)]*\))?\s*$/;
        for (let i = recentLines.length - 1; i >= 0; i--) {
            const line = recentLines[i]?.trim() ?? '';
            const mm = line.match(pathLine);
            if (mm?.[1] && !mm[1].includes('..')) {
                pathGuess = mm[1].replace(/^\/+/, '');
                break;
            }
        }
        if (!pathGuess) {
            const fileHint = before.match(
                /(?:file|path)\s*[:=]\s*[`"'']?([\w./\\-]+\.[a-zA-Z0-9]{1,14})/i
            );
            if (fileHint?.[1] && !fileHint[1].includes('..')) {
                pathGuess = fileHint[1].replace(/^\/+/, '');
            }
        }
        if (!pathGuess) continue;

        const fsPath = path.isAbsolute(pathGuess) ? pathGuess : path.join(root, pathGuess);
        results.push({ label: pathGuess, fsPath, code });
    }
    return results;
}
