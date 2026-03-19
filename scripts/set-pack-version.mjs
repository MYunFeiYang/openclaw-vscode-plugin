#!/usr/bin/env node
/**
 * 打包前将 package.json 的 version 设为「基础版本 + 当前时间」，
 * 满足 semver，且每次 pack 唯一、可按时间排序。
 * 格式：{base}-{YYYYMMDDHHmmss}，base 取自当前 package.json 的主次版本（去掉已有 prerelease）。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const pkgPath = join(root, 'package.json');

const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
const raw = String(pkg.version || '0.1.0');
// 取 X.Y.Z 部分作为 base（去掉 -prerelease 或 +build）
const baseMatch = raw.match(/^(\d+)\.(\d+)\.(\d+)/);
const base = baseMatch ? `${baseMatch[1]}.${baseMatch[2]}.${baseMatch[3]}` : '0.1.0';

const d = new Date();
const pad = (n) => String(n).padStart(2, '0');
const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

pkg.version = `${base}-${stamp}`;
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
console.log(`[set-pack-version] version → ${pkg.version}`);
