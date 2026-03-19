/**
 * Standalone script to test OpenClaw Gateway WebSocket connection.
 * Usage: node scripts/test-openclaw-connection.js
 * Env: OPENCLAW_HOST, OPENCLAW_PORT, OPENCLAW_TOKEN (defaults from package if missing)
 */
const crypto = require('crypto');
const WebSocket = require('ws');

const host = process.env.OPENCLAW_HOST || '200.200.15.19';
const port = process.env.OPENCLAW_PORT || '18789';
const token = process.env.OPENCLAW_TOKEN || 'c5ade0dfe235f65bd6388f6c9378cb6abc104a4f534c21a5';

const wsUrl = `ws://${host}:${port}`;

function signChallenge(nonce, ts, token) {
    const { publicKey: pubKeyDer, privateKey: privKeyDer } = crypto.generateKeyPairSync('ed25519', {
        publicKeyEncoding: { type: 'spki', format: 'der' },
        privateKeyEncoding: { type: 'pkcs8', format: 'der' }
    });
    // Ed25519 SPKI DER: 12-byte header + 32-byte raw key (44 bytes). Server expects deviceId = SHA256(raw) and publicKey = base64(raw).
    const rawPubKey = pubKeyDer.subarray(-32);
    const deviceId = crypto.createHash('sha256').update(rawPubKey).digest('hex');
    const signedAtMs = typeof ts === 'number' && ts > 0 ? ts : Date.now();
    const scopes = 'operator.read,operator.write';
    const v2Payload = ['v2', deviceId, 'cli', 'cli', 'operator', scopes, String(signedAtMs), token || '', nonce].join('|');
    const privateKeyObj = crypto.createPrivateKey({ key: privKeyDer, format: 'der', type: 'pkcs8' });
    const sig = crypto.sign(null, Buffer.from(v2Payload, 'utf8'), privateKeyObj);
    return {
        deviceId,
        publicKey: rawPubKey.toString('base64'),
        signatureB64: sig.toString('base64'),
        signedAt: signedAtMs
    };
}

console.log('Connecting to', wsUrl, '...');
const ws = new WebSocket(wsUrl);

let connectReqId = null;
const timeout = setTimeout(() => {
    console.error('TIMEOUT: no hello-ok within 10s');
    ws.close();
    process.exit(1);
}, 10000);

ws.on('open', () => {
    console.log('WS open, waiting for connect.challenge');
});

ws.on('message', (data) => {
    const raw = data.toString();
    const msg = JSON.parse(raw);

    if (msg.type === 'event' && msg.event === 'connect.challenge') {
        const payload = msg.payload || {};
        const nonce = payload.nonce || '';
        const ts = payload.ts ?? 0;
        console.log('Received connect.challenge, nonce length:', nonce.length, 'ts:', ts);
        const { deviceId, publicKey, signatureB64, signedAt } = signChallenge(nonce, ts, token);
        connectReqId = `test-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
        ws.send(JSON.stringify({
            type: 'req',
            id: connectReqId,
            method: 'connect',
            params: {
                minProtocol: 3,
                maxProtocol: 3,
                client: { id: 'cli', version: '0.1.0', platform: 'macos', mode: 'cli' },
                role: 'operator',
                scopes: ['operator.read', 'operator.write'],
                caps: [],
                commands: [],
                permissions: {},
                auth: { token },
                locale: 'en-US',
                userAgent: 'openclaw-cli/0.1.0',
                device: { id: deviceId, publicKey, signature: signatureB64, signedAt, nonce }
            }
        }));
        console.log('Sent connect request, id:', connectReqId);
        return;
    }

    if (msg.type === 'res' && msg.id === connectReqId) {
        clearTimeout(timeout);
        if (msg.ok === true && msg.payload?.type === 'hello-ok') {
            console.log('SUCCESS: hello-ok received');
            ws.close();
            process.exit(0);
        }
        if (msg.ok === false) {
            console.error('Gateway rejected connect:');
            console.error(JSON.stringify(msg.error, null, 2));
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
    if (code !== 1000) {
        console.error('WS closed:', code, reason?.toString());
        process.exit(1);
    }
});
