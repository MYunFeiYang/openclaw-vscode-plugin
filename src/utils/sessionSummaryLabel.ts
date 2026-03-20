/**
 * 从对话消息生成侧栏/会话 label 用的简短「总结」（非 LLM，可抽取式合并首末轮与首条答复）。
 * 与 Gateway `sessions.patch.label` 上限 512 对齐（见 OpenClaw SESSION_LABEL_MAX_LENGTH）。
 */
export const SESSION_SUMMARY_LABEL_MAX = 512;

function stripForSummary(raw: string): string {
    let s = raw.replace(/\r\n/g, '\n');
    s = s.replace(/```[\s\S]*?```/gi, ' ');
    s = s.replace(/`[^`\n]+`/g, ' ');
    s = s.replace(/[#>*_\[\]()]/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    return s;
}

function trunc(s: string, max: number): string {
    const t = s.trim();
    if (t.length <= max) return t;
    return t.slice(0, Math.max(1, max - 1)) + '…';
}

/**
 * @param messages 按时间顺序；assistant 可带 streaming 占位（会跳过空/streaming）
 */
export function buildConversationSummaryLabel(
    messages: Array<{ role: string; content: string; streaming?: boolean }>,
    maxLen = SESSION_SUMMARY_LABEL_MAX
): string | undefined {
    const users = messages.filter(
        (m) => m.role === 'user' && typeof m.content === 'string' && stripForSummary(m.content).length > 0
    );
    if (users.length === 0) return undefined;

    const assistants = messages.filter(
        (m) =>
            m.role === 'assistant' &&
            !m.streaming &&
            typeof m.content === 'string' &&
            stripForSummary(m.content).length > 0
    );

    const first = stripForSummary(users[0].content);
    const last = stripForSummary(users[users.length - 1].content);
    const firstBrief = trunc(first, 52);
    const lastBrief = last !== first ? trunc(last, 40) : '';

    const asst0 = assistants[0] ? stripForSummary(assistants[0].content) : '';
    const asstBrief = asst0 ? trunc(asst0, 36) : '';

    let out: string;
    if (users.length >= 4) {
        out = `${firstBrief} · 共${users.length}条提问`;
    } else if (users.length > 1 && lastBrief) {
        out = `${firstBrief} → ${lastBrief}`;
    } else if (asstBrief) {
        out = `${firstBrief} · ${asstBrief}`;
    } else {
        out = firstBrief;
    }

    out = out.replace(/\s+/g, ' ').trim();
    if (!out) return undefined;
    if (out.length > maxLen) {
        out = out.slice(0, Math.max(1, maxLen - 1)) + '…';
    }
    return out;
}
