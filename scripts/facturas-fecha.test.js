const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'facturas.html'), 'utf8');
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
    .replace(/^\s*import .*;$/gm, '');

function setup(date, { patients = [], records = [
    { id: '1', fecha: '2026-12-10', paciente: 'Diciembre', clinica: 'Clinica', importe: 20 },
    { id: '2', fecha: '2026-11-10', paciente: 'Noviembre', clinica: 'Clinica', importe: 10 }
] } = {}) {
    const elements = new Map();
    const element = id => {
        if (!elements.has(id)) {
            let value = '';
            const options = id === 'filtro-mes'
                ? Array.from({ length: 13 }, (_, i) => ({ value: i ? String(i).padStart(2, '0') : '' }))
                : id === 'filtro-ano' || id === 'filtro-cliente' ? [{ value: '' }] : null;
            elements.set(id, {
                options, style: {}, innerHTML: '', textContent: '',
                get value() { return value; },
                set value(next) {
                    next = String(next);
                    value = options && !options.some(option => String(option.value) === next) ? '' : next;
                },
                appendChild(option) { options.push(option); },
                querySelectorAll: () => [], addEventListener() {}
            });
        }
        return elements.get(id);
    };
    let printed = '';
    const context = {
        console, setTimeout: fn => fn(),
        Date: class extends Date { constructor(...args) { super(...(args.length ? args : [date])); } },
        document: { getElementById: element, createElement: () => ({}) },
        initializeApp: () => ({}), getFirestore: () => ({}), getAuth: () => ({}), getStorage: () => ({}),
        collection: (...args) => ({ name: args.at(-1) }), doc: () => ({}),
        query: ref => ref, where: () => ({}), orderBy: () => ({}),
        getDoc: async () => ({ exists: () => false }),
        getDocs: async ref => {
            const values = ref.name === 'clinicas' ? [{ nombre: 'Clinica' }]
                : ref.name === 'pacientes' ? patients : records;
            const docs = values.map(value => ({ id: value.id, data: () => value }));
            return { docs, forEach: fn => docs.forEach(fn) };
        },
        onAuthStateChanged() {}, signOut() {},
        open: () => ({ document: { write: html => { printed = html; }, close() {} }, print() {} })
    };
    context.window = context;
    context.APP_CONFIG = { firebase: {} };
    vm.runInNewContext(`(function () { ${script}\nglobalThis.initForTest = init; })();`, context);
    return { context, element, printed: () => printed };
}

test('selecciona el periodo actual y aplica los filtros sin impedir cambiarlos', async () => {
    const { context, element } = setup('2026-12-02T12:00:00');
    assert.equal(element('filtro-mes').value, '12');
    assert.equal(element('filtro-ano').value, '2026');
    await context.initForTest();
    element('filtro-cliente').value = 'Clinica';
    await context.loadInvoices();
    assert.match(element('invoices-body').innerHTML, /Diciembre/);
    assert.doesNotMatch(element('invoices-body').innerHTML, /Noviembre/);
    element('filtro-mes').value = '11';
    await context.loadInvoices();
    assert.match(element('invoices-body').innerHTML, /Noviembre/);
    assert.doesNotMatch(element('invoices-body').innerHTML, /Diciembre/);
    await context.initForTest();
    assert.equal(element('filtro-mes').value, '11');
});

test('selecciona enero y añade el año actual si queda fuera del intervalo habitual', () => {
    const { element } = setup('2061-01-02T12:00:00');
    assert.equal(element('filtro-mes').value, '01');
    assert.equal(element('filtro-ano').value, '2061');
    element('filtro-mes').value = '';
    element('filtro-ano').value = '';
    assert.equal(element('filtro-mes').value, '');
    assert.equal(element('filtro-ano').value, '');
});

test('la tabla agrupada e impresión muestran nombres e iniciales sin mezclar pacientes', async () => {
    const records = [
        { id: '1', fecha: '2026-12-01', paciente: 'Laura Serrano', referenciaPaciente: 'LS1', clinica: 'Clinica', importe: 20 },
        { id: '2', fecha: '2026-12-02', paciente: 'Laura Serrano', referenciaPaciente: 'LS1', clinica: 'Clinica', importe: 20 },
        { id: '3', fecha: '2026-12-03', paciente: 'Laura Salas', referenciaPaciente: 'LS2', clinica: 'Clinica', importe: 30 },
        { id: '4', fecha: '2026-12-04', paciente: 'María José Pérez Ruiz', referenciaPaciente: 'MJP', clinica: 'Clinica', importe: 40 },
        { id: '5', fecha: '2026-12-05', paciente: 'Elena López', clinica: 'Clinica', importe: 50 },
        { id: '6', fecha: '2026-12-06', paciente: 'Ana María Sin Ficha', clinica: 'Clinica', importe: 60 }
    ];
    const patients = [
        { nombre: 'Laura', apellidos: 'Serrano', referencia: 'LS1' },
        { nombre: 'Laura', apellidos: 'Salas', referencia: 'LS2' },
        { nombre: 'María José', apellidos: 'Pérez Ruiz', referencia: 'MJP' }
    ];
    const { context, element, printed } = setup('2026-12-02T12:00:00', { patients, records });
    await context.initForTest();
    element('filtro-cliente').value = 'Clinica';
    await context.loadInvoices();
    context.openGroupedTableModal();
    const table = element('grouped-table-body').innerHTML;
    assert.equal((table.match(/Laura S\./g) || []).length, 2);
    assert.match(table, /María José P\./);
    assert.match(table, /Elena L\./);
    assert.match(table, /Ana \(apellido no disponible\)/);
    assert.doesNotMatch(table, /LS1|LS2|Serrano|Pérez Ruiz/);
    assert.equal(element('grouped-total-clinica').textContent, '220.00 €');
    context.printGroupedSummaryTable();
    assert.match(printed(), /María José P\./);
    assert.equal((printed().match(/Laura S\./g) || []).length, 2);
    assert.doesNotMatch(printed(), /LS1|Serrano/);
});
