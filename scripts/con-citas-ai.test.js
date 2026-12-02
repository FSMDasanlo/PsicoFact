const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { TextEncoder } = require('node:util');

const html = fs.readFileSync(path.join(__dirname, '..', 'Con_citas.html'), 'utf8');
const moduleScript = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
    .replace(/^\s*import .*;$/gm, '');

function setup(appointments) {
    const elements = new Map();
    const element = id => {
        if (!elements.has(id)) {
            elements.set(id, {
                value: '', textContent: '', innerHTML: '', style: {}, disabled: false,
                addEventListener() {}, reset() {
                    for (const filter of ['fecha-desde', 'fecha-hasta', 'filtro-paciente', 'filtro-clinica', 'filtro-sociedad']) {
                        element(filter).value = '';
                    }
                }
            });
        }
        return elements.get(id);
    };
    const calls = [];
    const charts = [];
    const context = {
        console, TextEncoder, Date,
        Chart: class {
            constructor(canvas, config) { this.config = config; charts.push(this); }
            destroy() { this.destroyed = true; }
        },
        document: { getElementById: element },
        initializeApp: () => ({}), getFirestore: () => ({}), getAuth: () => ({}),
        collection: () => ({}),
        getDocs: async () => ({ docs: appointments.map((data, i) => ({ id: String(i), data: () => data })) }),
        onAuthStateChanged() {}, signOut() {},
        callGroqAI: async (messages, options) => {
            calls.push({ messages, options });
            return 'Respuesta';
        }
    };
    context.window = context;
    context.APP_CONFIG = { firebase: {}, aiModel: 'test-model' };
    vm.runInNewContext(`(function () { ${moduleScript}\nglobalThis.loadForTest = loadAppointments; })();`, context);
    return { context, element, calls, charts };
}

function monthDate(offset) {
    const now = new Date();
    const date = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`;
}

test('la IA usa solo las citas visibles al filtrar, ordenar, cambiar de mes y limpiar', async () => {
    const { context, element, calls } = setup([
        { fecha: monthDate(0), paciente: 'Visible', clinica: 'A', estado: 'completed' },
        { fecha: monthDate(0), paciente: 'Otra', clinica: 'B', estado: 'pending' },
        { fecha: monthDate(-1), paciente: 'Anterior', clinica: 'A', estado: 'pending' }
    ]);
    await context.loadForTest();
    element('filtro-clinica').value = 'A';
    context.handleSearch();
    context.sortTable('paciente');
    element('ia-input').value = 'Dime los detalles';
    await context.askIA();
    assert.match(calls[0].messages[1].content, /Visible/);
    assert.match(calls[0].messages[1].content, /Anterior/);
    assert.doesNotMatch(calls[0].messages[1].content, /Otra/);
    assert.equal(calls[0].options.maxTokens, 512);

    context.filterByMonth(0);
    await context.askIA();
    assert.match(calls[1].messages[1].content, /Visible/);
    assert.match(calls[1].messages[1].content, /Otra/);
    assert.doesNotMatch(calls[1].messages[1].content, /Anterior/);

    context.clearFilters();
    await context.askIA();
    assert.equal(calls.length, 2);
    assert.match(element('ia-response').textContent, /No hay citas visibles/);
});

test('las preguntas habituales envían un resumen completo en lugar de las citas', async () => {
    const appointments = Array.from({ length: 150 }, (_, i) => ({
        fecha: monthDate(0), paciente: i < 75 ? 'Paciente A' : 'Paciente B',
        clinica: 'Clínica ' + 'x'.repeat(100), estado: i < 60 ? 'completed' : 'pending'
    }));
    const { context, element, calls } = setup(appointments);
    await context.loadForTest();
    element('ia-input').value = '¿Cuántas citas hay completadas?';
    await context.askIA();
    assert.match(calls[0].messages[1].content, /"citas_realizadas":60/);
    assert.doesNotMatch(calls[0].messages[1].content, /Clínica/);

    element('ia-input').value = '¿Quién es el paciente más frecuente?';
    await context.askIA();
    assert.match(calls[1].messages[1].content, /"paciente":"Paciente A","citas":75/);
    assert.match(calls[1].messages[1].content, /"paciente":"Paciente B","citas":75/);

    element('ia-input').value = 'Dime los detalles';
    await context.askIA();
    assert.equal(calls.length, 2);
    assert.match(element('ia-response').textContent, /demasiado grande/);
});

test('una respuesta pendiente no se muestra después de cambiar los resultados', async () => {
    const { context, element } = setup([{ fecha: monthDate(0), paciente: 'Paciente' }]);
    let resolve;
    context.callGroqAI = () => new Promise(done => { resolve = done; });
    await context.loadForTest();
    element('ia-input').value = 'Dime los detalles';
    const request = context.askIA();
    context.clearFilters();
    resolve('Respuesta antigua');
    await request;
    assert.equal(element('ia-response').style.display, 'none');
    assert.equal(element('ia-response').textContent, '');
    assert.equal(element('ia-btn').disabled, false);
});

test('el límite preventivo se aplica al tamaño completo de la petición', async () => {
    const { context, element, calls } = setup([{ fecha: monthDate(0), paciente: 'Paciente' }]);
    await context.loadForTest();
    element('ia-input').value = 'a';
    await context.askIA();
    const bytes = Buffer.byteLength(JSON.stringify({
        model: context.APP_CONFIG.aiModel,
        messages: calls[0].messages,
        temperature: 0.1,
        max_tokens: 512
    }));

    element('ia-input').value = 'a'.repeat(1 + 6000 - bytes);
    await context.askIA();
    assert.equal(calls.length, 2);
    element('ia-input').value += 'a';
    await context.askIA();
    assert.equal(calls.length, 2);
    assert.match(element('ia-response').textContent, /demasiado grande/);
});

test('la gráfica usa el histórico completo, dos escalas y solo honorarios cobrables', async () => {
    const { context, element, charts } = setup([
        { fecha: '2026-01-03', estado: 'completed', importe_facultativo: '10.25', clinica: 'A' },
        { fecha: '2026-01-04', estado: 'no_presentado', importe_facultativo: '2.45', clinica: 'A' },
        { fecha: '2026-01-05', estado: 'pending', importe_facultativo: '100', clinica: 'B' },
        { fecha: '2026-01-06', estado: 'cancelled', importe_facultativo: '200', clinica: 'B' },
        { fecha: '2026-02-01', estado: 'realizada', importe_facultativo: '8.30', clinica: 'B' },
        { fecha: '2026-02-02', estado: 'no-show', importe_facultativo: '1.20', clinica: 'B' },
        { fecha: '2026-13-01', estado: 'completed', importe_facultativo: '999', clinica: 'B' }
    ]);
    await context.loadForTest();
    assert.equal(charts.length, 1);
    const chart = charts[0].config;
    assert.deepEqual(Array.from(chart.data.labels), ['Ene 2026', 'Feb 2026']);
    assert.deepEqual(Array.from(chart.data.datasets[0].data), [4, 2]);
    assert.deepEqual(Array.from(chart.data.datasets[1].data), [12.7, 9.5]);
    assert.equal(chart.data.datasets[0].yAxisID, 'citas');
    assert.equal(chart.data.datasets[1].yAxisID, 'honorarios');
    assert.equal(chart.options.scales.citas.position, 'left');
    assert.equal(chart.options.scales.honorarios.position, 'right');

    element('filtro-clinica').value = 'A';
    context.handleSearch();
    context.filterByMonth(0);
    context.clearFilters();
    assert.equal(charts.length, 1);
    assert.deepEqual(Array.from(chart.data.datasets[0].data), [4, 2]);
    assert.deepEqual(Array.from(chart.data.datasets[1].data), [12.7, 9.5]);
});

test('la evolución informa cuando no hay citas con fecha', async () => {
    const { context, element, charts } = setup([]);
    await context.loadForTest();
    assert.equal(charts.length, 0);
    assert.match(element('evolucion-status').textContent, /No hay citas/);
    assert.equal(element('evolucion-chart-container').style.display, 'none');
});

test('la evolución informa si no puede cargar la biblioteca de gráficos', async () => {
    const { context, element, charts } = setup([{ fecha: '2026-01-03', estado: 'completed' }]);
    context.console = { error() {} };
    delete context.Chart;
    await context.loadForTest();
    assert.equal(charts.length, 0);
    assert.match(element('evolucion-status').textContent, /No se pudo cargar la gráfica/);
    assert.equal(element('evolucion-chart-container').style.display, 'none');
});
