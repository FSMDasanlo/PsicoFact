const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');

function loadTranscriptionHandler({ fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ choices: [] }) }), verifyToken } = {}) {
    const exports = {};
    const groqSecret = { value: () => 'test-groq-secret' };
    const modules = {
        'firebase-functions/v2/https': {
            onRequest: (options, handler) => {
                handler.options = options;
                return handler;
            }
        },
        'firebase-functions/params': { defineSecret: () => groqSecret },
        'firebase-admin/app': { initializeApp() {} },
        'firebase-admin/auth': {
            getAuth: () => ({ verifyIdToken: verifyToken || (async () => ({ uid: 'user-1' })) })
        },
        'firebase-admin/firestore': { getFirestore: () => ({}) },
        crypto: require('node:crypto'),
        './ics': { construirIcs: () => '' }
    };
    const context = {
        exports,
        require: name => {
            if (!(name in modules)) throw new Error(`Unexpected dependency: ${name}`);
            return modules[name];
        },
        fetch: fetchImpl,
        AbortSignal,
        console
    };
    vm.runInNewContext(source, context, { filename: 'functions/index.js' });
    return exports.transcribirImagen;
}

function request(body, authorization = 'Bearer valid-token') {
    return {
        method: 'POST',
        body,
        get: header => header === 'Authorization' ? authorization : undefined
    };
}

function response() {
    return {
        statusCode: null,
        payload: null,
        headers: {},
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.payload = payload; return this; },
        set(name, value) { this.headers[name] = value; return this; }
    };
}

test('rejects unauthenticated transcription requests without contacting Groq', async () => {
    let calledGroq = false;
    const handler = loadTranscriptionHandler({ fetchImpl: async () => { calledGroq = true; } });
    const res = response();

    await handler(request({ imageDataUrl: 'data:image/jpeg;base64,aGVsbG8=' }, ''), res);

    assert.equal(res.statusCode, 401);
    assert.equal(calledGroq, false);
});

test('rejects invalid image data before contacting Groq', async () => {
    let calledGroq = false;
    const handler = loadTranscriptionHandler({ fetchImpl: async () => { calledGroq = true; } });
    const res = response();

    await handler(request({ imageDataUrl: 'https://example.com/image.jpg' }), res);

    assert.equal(res.statusCode, 400);
    assert.equal(calledGroq, false);
});

test('sends an authenticated image to the vision model and returns only its transcription', async () => {
    let upstreamRequest;
    const handler = loadTranscriptionHandler({
        fetchImpl: async (url, options) => {
            upstreamRequest = { url, options };
            return {
                ok: true,
                status: 200,
                json: async () => ({ choices: [{ message: { content: '  Texto transcrito  ' } }] })
            };
        }
    });
    const res = response();
    const imageDataUrl = 'data:image/jpeg;base64,aGVsbG8=';

    await handler(request({ imageDataUrl }), res);

    const payload = JSON.parse(upstreamRequest.options.body);
    assert.equal(upstreamRequest.options.headers.Authorization, 'Bearer test-groq-secret');
    assert.equal(payload.model, 'qwen/qwen3.8-27b');
    assert.equal(payload.messages[0].content[1].image_url.url, imageDataUrl);
    assert.equal(res.payload.text, 'Texto transcrito');
    assert.equal(res.headers['Cache-Control'], 'no-store');
});

test('reports Groq rate limits without leaking the provider response', async () => {
    const handler = loadTranscriptionHandler({
        fetchImpl: async () => ({ ok: false, status: 429, text: async () => 'provider details' })
    });
    const res = response();

    await handler(request({ imageDataUrl: 'data:image/jpeg;base64,aGVsbG8=' }), res);

    assert.equal(res.statusCode, 429);
    assert.match(res.payload.error, /límite de uso/);
    assert.doesNotMatch(JSON.stringify(res.payload), /provider details/);
});
