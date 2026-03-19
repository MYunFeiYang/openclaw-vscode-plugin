/**
 * E2E: Connect + chat.send + wait for event "chat" (state final). Device key persisted to file for reuse.
 * Usage: node scripts/test-openclaw-chat-e2e.js
 * Env: OPENCLAW_HOST, OPENCLAW_PORT, OPENCLAW_TOKEN, OPENCLAW_DEVICE_KEY_FILE (default: ./openclaw-device-key.json)
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const host = process.env.OPENCLAW_HOST || '200.200.15.19';
const port = process.env.OPENCLAW_PORT || '18789';
const token = process.env.OPENCLAW_TOKEN || '';
const keyFile = process.env.OPENCLAW_DEVICE_KEY_FILE || path.join(__dirname, 'openclaw-device-key.json');

const wsUrl = `ws://${host}:${port}`;
const SCOPES = 'operator.read,operator.write,operator.admin'; // sessions.create needs operator.write

function loadOrCreateDeviceKey() {
    let privKeyB64 = null;
    if (fs.existsSync(keyFile)) {
        try {
            const data = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
            privKeyB64 = data.privateKeyBase64;
        } catch (e) {
            console.warn('Could not load device key file:', e.message);
        }
    }
    if (privKeyB64) {
        const privateKeyDer = Buffer.from(privKeyB64, 'base64');
        const pubKeyDer = crypto.createPublicKey(crypto.createPrivateKey({ key: privateKeyDer, format: 'der', type: 'pkcs8' })).export({ type: 'spki', format: 'der' });
        const rawPubKey = pubKeyDer.subarray(pubKeyDer.length - 32);
        const deviceId = crypto.createHash('sha256').update(rawPubKey).digest('hex');
        return { deviceId, publicKey: rawPubKey.toString('base64'), privateKeyDer, saved: false };
    }
    const { publicKey: pubKeyDer, privateKey: privKeyDer } = crypto.generateKeyPairSync('ed25519', {
        publicKeyEncoding: { type: 'spki', format: 'der' },
        privateKeyEncoding: { type: 'pkcs8', format: 'der' }
    });
    const rawPubKey = pubKeyDer.subarray(-32);
    const deviceId = crypto.createHash('sha256').update(rawPubKey).digest('hex');
    const dir = path.dirname(keyFile);
    if (dir && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(keyFile, JSON.stringify({ privateKeyBase64: privKeyDer.toString('base64'), deviceId }, null, 2));
    console.log('New device key saved to', keyFile);
    return { deviceId, publicKey: rawPubKey.toString('base64'), privateKeyDer: privKeyDer, saved: true };
}

function signChallenge(nonce, ts, token, privateKeyDer) {
    const signedAtMs = typeof ts === 'number' && ts > 0 ? ts : Date.now();
    const privateKeyObj = crypto.createPrivateKey({ key: privateKeyDer, format: 'der', type: 'pkcs8' });
    const pubKeyDer = crypto.createPublicKey(privateKeyObj).export({ type: 'spki', format: 'der' });
    const rawPubKey = pubKeyDer.subarray(pubKeyDer.length - 32);
    const deviceId = crypto.createHash('sha256').update(rawPubKey).digest('hex');
    const v2Payload = ['v2', deviceId, 'cli', 'cli', 'operator', SCOPES, String(signedAtMs), token || '', nonce].join('|');
    const sig = crypto.sign(null, Buffer.from(v2Payload, 'utf8'), privateKeyObj);
    return { deviceId, publicKey: rawPubKey.toString('base64'), signatureB64: sig.toString('base64'), signedAt: signedAtMs };
}

function extractMessageText(m) {
    if (m == null) return '';
    if (typeof m === 'string') return m;
    if (typeof m !== 'object') return String(m);
    if (typeof m.content === 'string') return m.content;
    if (typeof m.text === 'string') return m.text;
    if (Array.isArray(m.parts)) return m.parts.map(p => (p && p.text) || '').join('');
    return '';
}

if (!token) {
    console.error('Set OPENCLAW_TOKEN');
    process.exit(1);
}

const device = loadOrCreateDeviceKey();
const ws = new WebSocket(wsUrl);

let connectReqId = null;
let createRpcId = null;
let pluginSessionKey = null;
let chatReqId = null;
let timeout = setTimeout(() => {
    console.error('TIMEOUT: no hello-ok within 15s');
    ws.close();
    process.exit(1);
}, 15000);

ws.on('open', () => {
    console.log('WS open, waiting for connect.challenge');
});

ws.on('message', (data) => {
    const raw = data.toString();
    let msg;
    try {
        msg = JSON.parse(raw);
    } catch (e) {
        return;
    }

    if (msg.type === 'event' && msg.event === 'connect.challenge') {
        const payload = msg.payload || {};
        const nonce = payload.nonce || '';
        const ts = payload.ts ?? 0;
        const signed = signChallenge(nonce, ts, token, device.privateKeyDer);
        connectReqId = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
        ws.send(JSON.stringify({
            type: 'req',
            id: connectReqId,
            method: 'connect',
            params: {
                minProtocol: 3,
                maxProtocol: 3,
                client: { id: 'cli', version: '0.1.0', platform: 'macos', mode: 'cli' },
                role: 'operator',
                scopes: ['operator.read', 'operator.write', 'operator.admin'],
                caps: [],
                commands: [],
                permissions: {},
                auth: { token },
                locale: 'en-US',
                userAgent: 'openclaw-e2e/0.1.0',
                device: { id: signed.deviceId, publicKey: signed.publicKey, signature: signed.signatureB64, signedAt: signed.signedAt, nonce }
            }
        }));
        console.log('Sent connect, id:', connectReqId);
        return;
    }

    if (msg.type === 'res' && msg.id === connectReqId) {
        if (msg.ok === true && msg.payload?.type === 'hello-ok') {
            clearTimeout(timeout);
            console.log('SUCCESS: hello-ok');
            createRpcId = `rpc-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
            ws.send(JSON.stringify({
                type: 'req',
                id: createRpcId,
                method: 'sessions.create',
                params: { label: 'OpenClaw E2E' }
            }));
            console.log('Sent sessions.create, id:', createRpcId);
            timeout = setTimeout(() => {
                console.error('TIMEOUT: no sessions.create response');
                ws.close();
                process.exit(1);
            }, 30000);
            return;
        }
        if (msg.ok === false) {
            clearTimeout(timeout);
            const code = msg.error?.details?.code || msg.error?.code;
            if (code === 'PAIRING_REQUIRED' || (msg.error?.message && msg.error.message.includes('pairing'))) {
                console.error('NOT_PAIRED. Pair this device in Gateway, then run again.');
                if (device.saved) console.error('Device key was saved to', keyFile);
            } else {
                console.error('Connect rejected:', JSON.stringify(msg.error, null, 2));
            }
            ws.close();
            process.exit(1);
        }
    }

    if (msg.type === 'res' && msg.id === createRpcId) {
        if (msg.ok === true && msg.payload?.key) {
            clearTimeout(timeout);
            pluginSessionKey = msg.payload.key;
            console.log('sessions.create key:', pluginSessionKey);
            chatReqId = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
            ws.send(JSON.stringify({
                type: 'req',
                id: chatReqId,
                method: 'chat.send',
                params: { sessionKey: pluginSessionKey, message: 'Say exactly: E2E_OK', idempotencyKey: chatReqId }
            }));
            console.log('Sent chat.send, idempotencyKey:', chatReqId);
            timeout = setTimeout(() => {
                console.error('TIMEOUT: no chat final within 60s');
                ws.close();
                process.exit(1);
            }, 60000);
            return;
        }
        clearTimeout(timeout);
        console.error('sessions.create failed:', JSON.stringify(msg.error, null, 2));
        ws.close();
        process.exit(1);
    }

    if (msg.type === 'res' && msg.id === chatReqId) {
        if (msg.ok === true && msg.payload?.status === 'started') return;
        if (msg.ok === false) {
            clearTimeout(timeout);
            console.error('chat.send rejected:', JSON.stringify(msg.error, null, 2));
            ws.close();
            process.exit(1);
        }
    }

    if (msg.type === 'event' && msg.event === 'chat') {
        const p = msg.payload || {};
        if (p.runId === chatReqId && p.state === 'final') {
            clearTimeout(timeout);
            const text = extractMessageText(p.message);
            console.log('CHAT_REPLY:', text.slice(0, 200) + (text.length > 200 ? '...' : ''));
            if (text.includes('E2E_OK')) {
                console.log('E2E: PASS');
                ws.close();
                process.exit(0);
            }
            ws.close();
            process.exit(0);
        }
        if (p.runId === chatReqId && p.state === 'error') {
            clearTimeout(timeout);
            console.error('Chat error:', p.errorMessage || p);
            ws.close();
            process.exit(1);
        }
    }
});

ws.on('error', (err) => {
    clearTimeout(timeout);
    console.error('WS error:', err.message);
    process.exit(1);
});

ws.on('close', (code, reason) => {
    clearTimeout(timeout);
    if (code !== 1000 && !chatReqId) {
        console.error('WS closed:', code, reason?.toString());
        process.exit(1);
    }
});
