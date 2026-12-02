const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { construirIcs } = require('../functions/ics');

test('el calendario sincronizado incluye reservas sin mezclarlas con citas ni duplicar UID', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'functions', 'index.js'), 'utf8');
    const token = 'a'.repeat(48);
    const collections = [];
    const db = {
        doc: () => ({ get: async () => ({ exists: true, data: () => ({ token }) }) }),
        collection: name => {
            collections.push(name);
            const records = name.endsWith('/citas')
                ? [{ id: 'same', data: () => ({ fecha: '2099-01-01', hora: '10:00', duracion: 60, paciente: 'Paciente' }) }]
                : [{ id: 'same', data: () => ({ fecha: '2099-01-01', hora: '11:00', duracion: 90, tipo: 'supervision' }) }];
            const query = { where: () => query, limit: () => query, get: async () => ({ docs: records }) };
            return query;
        }
    };
    const modules = {
        'firebase-functions/v2/https': { onRequest: (_, handler) => handler },
        'firebase-admin/app': { initializeApp() {} },
        'firebase-admin/firestore': { getFirestore: () => db },
        crypto,
        './ics': { construirIcs }
    };
    const context = { require: name => modules[name], exports: {}, Date, console };
    vm.runInNewContext(source, context);
    const response = {
        headers: {}, statusCode: 0, body: '',
        set(name, value) { this.headers[name] = value; return this; },
        status(code) { this.statusCode = code; return this; },
        send(body) { this.body = body; return this; }
    };
    await context.exports.calendario({ query: { u: 'abcdefghijklm', t: token } }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(collections.length, 2);
    assert.ok(collections.some(name => name.endsWith('/bloqueos_agenda')));
    assert.match(response.body, /UID:same@psicofact\r\n/);
    assert.match(response.body, /UID:same@supervision\.psicofact\r\n/);
    assert.match(response.body, /SUMMARY:Supervisión \/ preparación\r\n/);
    assert.match(response.body, /DTEND;TZID=Europe\/Madrid:20990101T123000/);
    assert.match(response.body, /SUMMARY:Paciente\r\n/);
});
