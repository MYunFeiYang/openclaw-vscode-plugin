/**
 * Normalize OpenClaw Gateway payloads for sessions.list / chat.history.
 * Shapes may vary slightly by Gateway version — keep parsing defensive.
 */

export type GatewaySessionSummary = {
    key: string;
    title: string;
    updatedAt?: string;
    sessionId?: string;
    /** 列表项附带摘要（若 Gateway 在 sessions.list 中返回） */
    preview?: string;
    /**
     * 仅当 sessions.list 行上**包含** `model` 字段时存在（含空字符串表示 Gateway 侧已清空）。
     * 未返回该字段时不要设置，以便客户端保留本地/合并逻辑。
     */
    listModel?: string;
    /**
     * 仅当 sessions.list 行上**包含** `agentId` 时存在（多 Agent 部署）。
     * 未返回该字段时不要设置。
     */
    listAgentId?: string;
};

export type GatewayHistoryMessage = {
    role: 'user' | 'assistant';
    content: string;
    timestamp: string;
};

function pickString(o: Record<string, unknown>, ...keys: string[]): string | undefined {
    for (const k of keys) {
        const v = o[k];
        if (typeof v === 'string' && v.length > 0) return v;
    }
    return undefined;
}

/**
 * Gateway 常见：ISO 字符串、Unix 秒/毫秒（number）、纯数字 string。
 * 纯数字字符串若直接 `new Date("1710000000000")` 在 JS 中常为 Invalid Date，需先按数值解析。
 */
export function coerceGatewayTimeToIso(v: unknown): string | undefined {
    if (v == null) return undefined;
    if (typeof v === 'number' && Number.isFinite(v)) {
        const ms = v < 1e12 ? v * 1000 : v;
        const d = new Date(ms);
        return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
    }
    if (typeof v === 'string') {
        const t = v.trim();
        if (!t) return undefined;
        if (/^\d+$/.test(t)) {
            const n = Number(t);
            if (!Number.isFinite(n)) return undefined;
            const ms = n < 1e12 ? n * 1000 : n;
            const d = new Date(ms);
            return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
        }
        const d = new Date(t);
        return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
    }
    return undefined;
}

const HISTORY_TS_KEYS = ['timestamp', 'ts', 'createdAt', 'time'] as const;

function pickHistoryTimestampIso(o: Record<string, unknown>): string {
    for (const k of HISTORY_TS_KEYS) {
        if (Object.prototype.hasOwnProperty.call(o, k)) {
            const iso = coerceGatewayTimeToIso(o[k]);
            if (iso) return iso;
        }
    }
    if (typeof o.id === 'number' && Number.isFinite(o.id) && o.id > 1_000_000_000_000) {
        const iso = coerceGatewayTimeToIso(o.id);
        if (iso) return iso;
    }
    return new Date().toISOString();
}

const SESSION_TIME_KEYS = ['updatedAt', 'updated_at', 'lastActivityAt', 'ts', 'createdAt'] as const;

function pickSessionUpdatedAtIso(o: Record<string, unknown>): string | undefined {
    for (const k of SESSION_TIME_KEYS) {
        if (Object.prototype.hasOwnProperty.call(o, k)) {
            const iso = coerceGatewayTimeToIso(o[k]);
            if (iso) return iso;
        }
    }
    return undefined;
}

function rowKey(row: Record<string, unknown>): string | undefined {
    return pickString(row, 'key', 'sessionKey', 'id', 'sessionId');
}

export type NormalizedSessionsList = {
    sessions: GatewaySessionSummary[];
    /** Gateway 若返回「当前/活跃」会话，用于同步后默认选中 */
    activeSessionKey?: string;
};

const CREATE_KEY_WRAP_KEYS = ['data', 'result', 'value', 'body', 'response', 'payload', 'session', 'item'] as const;

/**
 * `sessions.create`（等）响应 payload 上解析会话 key；不同 Gateway 版本字段名或嵌套层级可能不同。
 */
export function extractSessionCreateKey(payload: unknown, depth = 0): string | undefined {
    if (depth > 8 || payload == null) return undefined;
    if (typeof payload === 'string') {
        const t = payload.trim();
        if (t.startsWith('{') || t.startsWith('[')) {
            try {
                return extractSessionCreateKey(JSON.parse(t) as unknown, depth + 1);
            } catch {
                return undefined;
            }
        }
        return undefined;
    }
    if (Array.isArray(payload) && payload.length > 0) {
        return extractSessionCreateKey(payload[0], depth + 1);
    }
    if (typeof payload !== 'object') return undefined;
    const p = payload as Record<string, unknown>;
    const top = pickString(p, 'key', 'sessionKey', 'session_id', 'sessionId', 'id', 'sid');
    if (top) return top;
    for (const w of CREATE_KEY_WRAP_KEYS) {
        const inner = p[w];
        if (inner != null) {
            const k = extractSessionCreateKey(inner, depth + 1);
            if (k) return k;
        }
    }
    return undefined;
}

/** Gateway 表示「没有这个方法 / 未实现」时的常见 error 文案（不区分大小写调用方已 toLowerCase）。 */
export function isGatewayMethodMissingMessage(messageLower: string): boolean {
    if (!messageLower) return false;
    const needles = [
        'unknown method',
        'method not found',
        'unsupported method',
        'no such method',
        'unrecognized method',
        'invalid method',
        'not a valid method',
        'unknown_method',
        'method_not_found',
        'rpc not found',
        '未知方法',
        '方法不存在',
        '不支持该方法'
    ];
    return needles.some((n) => messageLower.includes(n));
}

/** Parse sessions.list `payload` into a flat list + optional active session hint. */
export function normalizeSessionsListPayload(payload: unknown): NormalizedSessionsList {
    let rows: unknown[] = [];
    let activeSessionKey: string | undefined;
    if (Array.isArray(payload)) {
        rows = payload;
    } else if (payload && typeof payload === 'object') {
        const p = payload as Record<string, unknown>;
        activeSessionKey = pickString(
            p,
            'activeSessionKey',
            'currentSessionKey',
            'selectedSessionKey',
            'focusedSessionKey',
            'currentKey',
            'activeKey'
        );
        if (Array.isArray(p.sessions)) rows = p.sessions;
        else if (Array.isArray(p.items)) rows = p.items;
        else if (Array.isArray(p.rows)) rows = p.rows;
        else if (Array.isArray(p.list)) rows = p.list;
    }
    const out: GatewaySessionSummary[] = [];
    for (const r of rows) {
        if (!r || typeof r !== 'object') continue;
        const o = r as Record<string, unknown>;
        const key = rowKey(o);
        if (!key) continue;
        const title =
            pickString(o, 'displayName', 'label', 'title', 'name', 'summary') ||
            key.slice(0, 48) + (key.length > 48 ? '…' : '');
        const preview = pickString(
            o,
            'preview',
            'snippet',
            'lastMessage',
            'lastUserMessage',
            'last_user_message',
            'topic',
            'description',
            'subtitle'
        );
        const updatedAt = pickSessionUpdatedAtIso(o);
        const sessionId = pickString(o, 'sessionId', 'session_id');
        const row: GatewaySessionSummary = { key, title, updatedAt, sessionId };
        if (preview) row.preview = preview;
        if (Object.prototype.hasOwnProperty.call(o, 'model')) {
            const mv = o.model;
            row.listModel = mv == null ? '' : String(mv).trim();
        }
        if (Object.prototype.hasOwnProperty.call(o, 'agentId')) {
            const av = o.agentId;
            row.listAgentId = av == null ? '' : String(av).trim();
        }
        out.push(row);
    }
    return { sessions: out, activeSessionKey };
}

/** Most recently updated first (fallback 0 for missing dates). */
export function sortGatewaySessionsByRecency(list: GatewaySessionSummary[]): GatewaySessionSummary[] {
    return [...list].sort((a, b) => {
        const ta = a.updatedAt ? Date.parse(a.updatedAt) : NaN;
        const tb = b.updatedAt ? Date.parse(b.updatedAt) : NaN;
        const na = Number.isFinite(ta) ? ta : 0;
        const nb = Number.isFinite(tb) ? tb : 0;
        return nb - na;
    });
}

function extractTextContent(part: unknown): string {
    if (part == null) return '';
    if (typeof part === 'string') return part;
    if (typeof part !== 'object') return String(part);
    const p = part as Record<string, unknown>;
    if (typeof p.text === 'string') return p.text;
    if (typeof p.content === 'string') return p.content;
    return '';
}

/** Gateway 历史里的 tool / tool_result → 与侧栏「过程」同风格的 Markdown（含代码块） */
function formatHistoryToolBlock(o: Record<string, unknown>): string | null {
    const name =
        pickString(o, 'name', 'toolName', 'tool_name', 'tool') || 'tool';
    const phase = pickString(o, 'phase', 'status');
    const header = phase ? `${name} · \`${phase}\`` : name;
    const lines: string[] = [`### 🔧 ${header}`, ''];

    const args = o.arguments ?? o.args ?? o.input ?? o.parameters;
    if (args != null) {
        let s: string;
        if (typeof args === 'string') {
            s = args;
        } else {
            try {
                s = JSON.stringify(args, null, 2);
            } catch {
                s = String(args);
            }
        }
        if (s.trim()) {
            lines.push('- **arguments**');
            lines.push('');
            lines.push('```json');
            lines.push(s.length > 12_000 ? `${s.slice(0, 12_000)}\n…` : s);
            lines.push('```');
            lines.push('');
        }
    }

    let resultText = '';
    if (typeof o.content === 'string' && o.content.trim()) {
        resultText = o.content;
    } else if (typeof o.text === 'string' && o.text.trim()) {
        resultText = o.text;
    } else {
        const r = o.result ?? o.output ?? o.message;
        if (typeof r === 'string') resultText = r;
        else if (r != null) {
            try {
                resultText = JSON.stringify(r, null, 2);
            } catch {
                resultText = String(r);
            }
        }
    }

    if (resultText.trim()) {
        lines.push('- **result**');
        lines.push('');
        if (resultText.includes('\n') || resultText.length > 200) {
            lines.push('```text');
            lines.push(resultText.length > 12_000 ? `${resultText.slice(0, 12_000)}\n…` : resultText);
            lines.push('```');
        } else {
            lines.push(`  \`${resultText.replace(/`/g, "'")}\``);
        }
        lines.push('');
    }

    const out = lines.join('\n').trim();
    return out.length > 28 ? out : null;
}

/** One history row -> plain text + role */
export function normalizeHistoryRow(m: unknown): { role: 'user' | 'assistant'; content: string; ts: string } | null {
    if (!m || typeof m !== 'object') return null;
    const o = m as Record<string, unknown>;
    const roleRaw = typeof o.role === 'string' ? o.role.toLowerCase() : '';
    if (roleRaw === 'system') {
        return null;
    }

    const ts = pickHistoryTimestampIso(o);

    if (roleRaw === 'tool' || roleRaw === 'tool_result') {
        const block = formatHistoryToolBlock(o);
        if (!block) return null;
        return { role: 'assistant', content: block, ts };
    }
    const role: 'user' | 'assistant' =
        roleRaw === 'user' || roleRaw === 'human' ? 'user' : 'assistant';

    let content = '';
    if (typeof o.content === 'string') {
        content = o.content;
    } else if (Array.isArray(o.content)) {
        content = o.content.map(extractTextContent).join('');
    } else if (typeof o.text === 'string') {
        content = o.text;
    } else if (o.message && typeof o.message === 'object') {
        const msg = o.message as Record<string, unknown>;
        if (typeof msg.content === 'string') content = msg.content;
        else if (Array.isArray(msg.content)) content = msg.content.map(extractTextContent).join('');
    } else {
        content = extractTextContent(o.body ?? o.outputText ?? o.delta);
    }

    if (!content.trim()) return null;
    return { role, content, ts };
}

/** Parse chat.history (or similar) `payload` into UI messages. */
export function normalizeChatHistoryPayload(payload: unknown): GatewayHistoryMessage[] {
    let rows: unknown[] = [];
    if (Array.isArray(payload)) {
        rows = payload;
    } else if (payload && typeof payload === 'object') {
        const p = payload as Record<string, unknown>;
        if (Array.isArray(p.messages)) rows = p.messages;
        else if (Array.isArray(p.history)) rows = p.history;
        else if (Array.isArray(p.items)) rows = p.items;
    }
    const out: GatewayHistoryMessage[] = [];
    for (const r of rows) {
        const n = normalizeHistoryRow(r);
        if (n) {
            out.push({ role: n.role, content: n.content, timestamp: n.ts });
        }
    }
    return out;
}
