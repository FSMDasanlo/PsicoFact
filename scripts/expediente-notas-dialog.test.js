const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'Expediente_paciente.html'), 'utf8');
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
    .replace(/^\s*import .*;$/gm, '');

function setup() {
    const elements = new Map();
    const element = id => {
        if (!elements.has(id)) {
            const handlers = new Map();
            elements.set(id, {
                value: '', textContent: '', disabled: false, style: {}, files: [], open: false,
                addEventListener(type, handler) { handlers.set(type, handler); },
                focus() {},
                showModal() { this.open = true; },
                close(result) {
                    this.returnValue = result;
                    this.open = false;
                    const handler = handlers.get('close');
                    handlers.delete('close');
                    if (handler) handler();
                },
                fire(type, event = {}) { return handlers.get(type)(event); }
            });
        }
        return elements.get(id);
    };
    const calls = { ocr: 0, ai: 0 };
    const context = {
        console, URLSearchParams, Date,
        document: { getElementById: element, addEventListener() {} },
        initializeApp: () => ({}), getFirestore: () => ({}), getAuth: () => ({}),
        onAuthStateChanged() {}, signOut() {}
    };
    context.window = context;
    context.APP_CONFIG = { firebase: {} };
    context.testCalls = calls;
    vm.runInNewContext(`(function () { ${script}
        transcribeSessionNotesWithOcr = async () => {
            testCalls.ocr++;
            return { text: 'Resultado OCR', confidence: 90 };
        };
        transcribeSessionNotesWithAi = async () => {
            testCalls.ai++;
            return 'Resultado IA';
        };
    })();`, context);
    return { element, calls };
}

test('sin autorización solo se ejecuta el OCR local', async () => {
    const { element, calls } = setup();
    element('imagenNotasSesion').files = [{ type: 'image/jpeg', size: 100 }];

    const pending = element('imagenNotasSesion').fire('change');
    assert.equal(element('dialogoNotasSesion').open, true);
    assert.match(element('dialogoNotasDescripcion').textContent, /Groq/);
    element('dialogoNotasSesion').close('cancelar');
    await pending;

    assert.equal(calls.ocr, 1);
    assert.equal(calls.ai, 0);
    assert.equal(element('resultadoOcrNotas').value, 'Resultado OCR');
    assert.equal(element('usarIaNotas').disabled, true);
});

test('la autorización ejecuta ambos métodos sin insertar el resultado automáticamente', async () => {
    const { element, calls } = setup();
    element('imagenNotasSesion').files = [{ type: 'image/jpeg', size: 100 }];
    element('notasSesionTexto').value = 'Nota original';

    const pending = element('imagenNotasSesion').fire('change');
    element('dialogoNotasSesion').close('aceptar');
    await pending;

    assert.equal(calls.ocr, 1);
    assert.equal(calls.ai, 1);
    assert.equal(element('resultadoIaNotas').value, 'Resultado IA');
    assert.equal(element('notasSesionTexto').value, 'Nota original');
});

test('reemplazar notas requiere confirmación y mantiene el contenido si se cancela', async () => {
    const { element } = setup();
    element('notasSesionTexto').value = 'Nota original';
    element('resultadoIaNotas').value = 'Resultado IA';

    const cancelled = element('usarIaNotas').fire('click');
    assert.match(element('dialogoNotasTitulo').textContent, /Reemplazar/);
    element('dialogoNotasSesion').close('cancelar');
    await cancelled;
    assert.equal(element('notasSesionTexto').value, 'Nota original');

    const accepted = element('usarIaNotas').fire('click');
    element('dialogoNotasSesion').close('aceptar');
    await accepted;
    assert.equal(element('notasSesionTexto').value, 'Resultado IA');
});
