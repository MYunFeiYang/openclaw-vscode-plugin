#!/usr/bin/env node
/**
 * 清理构建产物（跨平台）。
 * 用法: node scripts/clean.mjs [vsix|out|webview-dist|all]
 *   vsix          — 删除项目根目录下所有 *.vsix（打新包前用）
 *   out           — 删除扩展编译输出 out/
 *   webview-dist  — 删除 webview-ui/dist/
 *   all           — 以上全部（默认）
 */
import { readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = join(scriptDir, '..');

function rmRel(rel) {
    rmSync(join(root, rel), { recursive: true, force: true });
}

function rmVsixInRoot() {
    let names;
    try {
        names = readdirSync(root);
    } catch {
        return;
    }
    for (const name of names) {
        if (name.endsWith('.vsix')) {
            rmSync(join(root, name), { force: true });
        }
    }
}

const t = process.argv[2] ?? 'all';
if (t === 'vsix' || t === 'all') {
    rmVsixInRoot();
}
if (t === 'out' || t === 'all') {
    rmRel('out');
}
if (t === 'webview-dist' || t === 'all') {
    rmRel('webview-ui/dist');
}
