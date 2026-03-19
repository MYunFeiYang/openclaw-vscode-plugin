/**
 * Normalize OpenClaw Gateway payloads for sessions.list / chat.history.
 * Shapes may vary slightly by Gateway version — keep parsing defensive.
 */

export type GatewaySessionSummary = {
    key: string;
    title: string;
    updatedAt?: string;
    sessionId?: string;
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

function rowKey(row: Record<string, unknown>): string | undefined {
    return pickString(row, 'key', 'sessionKey', 'id', 'sessionId');
}

export type NormalizedSessionsList = {
    sessions: GatewaySessionSummary[];
    /** Gateway 若返回「当前/活跃」会话，用于同步后默认选中 */
    activeSessionKey?: string;
};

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
        const updatedAt = pickString(o, 'updatedAt', 'updated_at', 'lastActivityAt', 'ts');
        const sessionId = pickString(o, 'sessionId', 'session_id');
        out.push({ key, title, updatedAt, sessionId });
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

/** One history row -> plain text + role */
export function normalizeHistoryRow(m: unknown): { role: 'user' | 'assistant'; content: string; ts: string } | null {
    if (!m || typeof m !== 'object') return null;
    const o = m as Record<string, unknown>;
    const roleRaw = typeof o.role === 'string' ? o.role.toLowerCase() : '';
    if (roleRaw === 'tool' || roleRaw === 'tool_result' || roleRaw === 'system') {
        return null;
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

    const ts =
        pickString(o, 'timestamp', 'ts', 'createdAt', 'time') ||
        (typeof o.id === 'number' ? String(o.id) : '') ||
        new Date().toISOString();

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
