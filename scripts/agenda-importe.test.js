const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'agenda.html'), 'utf8');
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
    .replace(/^\s*import .*;$/gm, '');

function setup({ patients = [], appointments = [], stored = {}, failBatch = false } = {}) {
    const elements = new Map();
    const writes = [];
    const toasts = [];
    const element = id => {
        if (!elements.has(id)) {
            const handlers = new Map();
            let value = '';
            elements.set(id, {
                get value() { return value; },
                set value(next) { value = String(next); },
                checked: false, style: {}, textContent: '', hidden: false,
                classList: { add() {}, remove() {}, toggle() {} },
                querySelector: () => ({ textContent: '' }),
                addEventListener: (type, fn) => handlers.set(type, fn),
                removeEventListener: (type, fn) => { if (handlers.get(type) === fn) handlers.delete(type); },
                click: () => handlers.get('click')?.(),
                focus() {}, reset() {}
            });
        }
        return elements.get(id);
    };
    const fields = {
        fecha: 'fecha', hora: 'hora', duracion: 'duracion', paciente: 'paciente-select',
        sociedad: 'sociedad-cita', clinica: 'clinica-cita', centro: 'centro-cita',
        importe: 'importe-cita', importe_facultativo: 'importe-facultativo',
        porcentaje_facultativo: 'porcentaje-facultativo-cita', observaciones: 'obs-cita',
        estado: 'estado-cita', referenciaPaciente: 'ref-cita'
    };
    const context = {
        console, Date, URLSearchParams, setTimeout,
        document: {
            getElementById: element, querySelectorAll: () => [],
            createElement: () => element('created'), body: { appendChild() {} }
        },
        localStorage: { getItem: () => null, setItem() {} },
        initializeApp: () => ({}), getFirestore: () => ({}), getAuth: () => ({}),
        collection: (...parts) => ({ collection: parts.at(-1) }),
        doc: (...parts) => parts.length === 1
            ? { collection: parts[0].collection, id: 'new-cita' }
            : { collection: parts.at(-2), id: parts.at(-1) },
        getDocs: async request => {
            const [ref, ...conditions] = Array.isArray(request) ? request : [request];
            const records = stored[ref.collection] || [];
            return { docs: records.filter(record => conditions.every(({ field, operator, value }) =>
                operator === '==' ? record.data[field] === value :
                    operator === '>=' ? record.data[field] >= value :
                        operator === '<=' ? record.data[field] <= value : true
            )).map(record => ({ id: record.id, data: () => record.data })) };
        },
        getDoc: async () => ({ exists: () => false }),
        query: (...args) => args, where: (field, operator, value) => ({ field, operator, value }),
        addDoc: async (ref, data) => writes.push({ action: 'add', ref, data }),
        updateDoc: async (ref, data) => writes.push({ action: 'update', ref, data }),
        deleteDoc: async ref => writes.push({ action: 'delete', ref }),
        writeBatch: () => {
            const pending = [];
            return {
                set: (ref, data) => pending.push({ action: 'set', ref, data }),
                update: (ref, data) => pending.push({ action: 'update', ref, data }),
                commit: async () => {
                    if (failBatch) throw new Error('Batch failed');
                    writes.push(...pending);
                }
            };
        },
        onAuthStateChanged() {}, signOut() {},
        FormData: class {
            constructor() {
                return new Map(Object.entries(fields).map(([field, id]) => [field, String(element(id).value)]));
            }
        },
        confirm: () => true
    };
    context.window = context;
    context.APP_CONFIG = { firebase: {} };
    context.location = { search: '' };
    vm.runInNewContext(`(function () { ${script}
        currentUid = 'user';
        patientsMaster = globalThis.testPatients;
        appointments = globalThis.testAppointments;
        clinicsMasterData = [{ nombre: 'Clinica', porcentaje_facultativo: 50, guardar_google_calendar: 'no' }];
        showToast = (message, type) => globalThis.testToasts.push({ message, type });
        loadFilteredAppointments = () => {};
        openTramosModal = () => {};
        globalThis.setTestBlocks = blocks => { agendaBlocks = blocks; todayBlocks = blocks; };
    })();`, Object.assign(context, { testPatients: patients, testAppointments: appointments, testToasts: toasts }));

    element('fecha').value = '2099-01-01';
    element('hora').value = '10:00';
    element('duracion').value = '60';
    element('estado-cita').value = 'pending';
    element('repeticion-veces').value = '1';
    return { context, element, writes, toasts };
}

async function waitForDialog(element) {
    for (let i = 0; i < 10 && element('modalActualizarPaciente').style.display !== 'flex'; i++) {
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(element('modalActualizarPaciente').style.display, 'flex');
}

function submit(element) {
    return element('form-cita').onsubmit({ preventDefault() {}, target: element('form-cita') });
}

const patient = () => ({
    id: 'p1', nombre: 'Ana', apellidos: 'Perez', clinica: 'Clinica',
    importe_sesion: '24.23', porcentaje_facultativo: '50'
});

test('redondea siempre hacia arriba al céntimo sin errores de coma flotante', () => {
    const { context, element } = setup();
    for (const [amount, percentage, expected] of [
        ['24.23', '50', '12.12'], ['24.21', '50', '12.11'],
        ['24.20', '50', '12.10'], ['0.01', '0.01', '0.01'],
        ['0.10', '100', '0.10'], ['24.23', '0', '0.00']
    ]) {
        element('importe-cita').value = amount;
        element('porcentaje-facultativo-cita').value = percentage;
        context.markFacultativoPercentageManual();
        assert.equal(element('importe-facultativo').value, expected);
    }
});

test('al crear una cita actualiza la ficha y la cita juntas si se acepta', async () => {
    const { context, element, writes } = setup({ patients: [patient()] });
    element('paciente-select').value = 'Ana Perez';
    context.handlePatientChange();
    element('importe-cita').value = '30.01';
    element('porcentaje-facultativo-cita').value = '55';
    context.markFacultativoPercentageManual();
    const request = submit(element);
    await waitForDialog(element);
    assert.match(element('actualizar-paciente-detalle').textContent, /30\.01.*55 %/);
    element('actualizar-paciente-si').click();
    await request;
    assert.equal(writes.length, 2);
    assert.equal(writes[0].action, 'set');
    assert.equal(writes[0].data.importe_facultativo, '16.51');
    assert.equal(writes[1].ref.id, 'p1');
    assert.equal(writes[1].data.importe_sesion, '30.01');
    assert.equal(writes[1].data.porcentaje_facultativo, '55');
    context.handlePatientChange();
    assert.equal(element('importe-cita').value, '30.01');
    assert.equal(element('porcentaje-facultativo-cita').value, '55');
});

test('al editar, rechazar la actualización guarda solo la cita; un importe sin cambios no pregunta', async () => {
    const appointment = {
        id: 'c1', fecha: '2099-01-01', hora: '10:00', duracion: '60',
        paciente: 'Ana Perez', clinica: 'Clinica', importe: '24.23',
        importe_facultativo: '12.12', porcentaje_facultativo: '50',
        porcentaje_facultativo_manual: true, estado: 'pending'
    };
    const { context, element, writes } = setup({ patients: [patient()], appointments: [appointment] });
    context.editAppointment('c1');
    element('importe-cita').value = '30';
    context.calculateFacultativoAmount();
    const request = submit(element);
    await waitForDialog(element);
    element('actualizar-paciente-no').click();
    await request;
    assert.equal(writes.length, 1);
    assert.equal(writes[0].ref.collection, 'citas');
    assert.equal(writes[0].ref.id, 'c1');

    context.editAppointment('c1');
    element('importe-cita').value = '24.230';
    await submit(element);
    assert.equal(writes.length, 2);
    assert.equal(element('modalActualizarPaciente').style.display, 'none');
});

test('al editar se pueden actualizar la cita y la ficha, también desde un importe cero', async () => {
    const appointment = {
        id: 'c1', fecha: '2099-01-01', hora: '10:00', duracion: '60',
        paciente: 'Ana Perez', clinica: 'Clinica', importe: 0,
        porcentaje_facultativo: '50', porcentaje_facultativo_manual: true, estado: 'pending'
    };
    const { context, element, writes } = setup({ patients: [patient()], appointments: [appointment] });
    context.editAppointment('c1');
    assert.equal(element('importe-cita').value, '0');
    element('importe-cita').value = '0.01';
    context.calculateFacultativoAmount();
    const request = submit(element);
    await waitForDialog(element);
    element('actualizar-paciente-si').click();
    await request;
    assert.equal(writes.length, 2);
    assert.equal(writes[0].action, 'update');
    assert.equal(writes[0].ref.id, 'c1');
    assert.equal(writes[0].data.importe_facultativo, '0.01');
    assert.equal(writes[1].data.importe_sesion, '0.01');
});

test('si falla la operación conjunta no se modifica la ficha en memoria y se informa del error', async () => {
    const { context, element, writes, toasts } = setup({ patients: [patient()], failBatch: true });
    element('paciente-select').value = 'Ana Perez';
    context.handlePatientChange();
    element('importe-cita').value = '30';
    const request = submit(element);
    await waitForDialog(element);
    element('actualizar-paciente-si').click();
    await request;
    assert.equal(writes.length, 0);
    assert.equal(toasts.at(-1).type, 'error');
    context.handlePatientChange();
    assert.equal(element('importe-cita').value, '24.23');
});

test('no actualiza una ficha ambigua si hay pacientes con el mismo nombre', async () => {
    const { context, element, writes, toasts } = setup({
        patients: [patient(), { ...patient(), id: 'p2' }]
    });
    element('paciente-select').value = 'Ana Perez';
    context.handlePatientChange();
    element('importe-cita').value = '30';
    const request = submit(element);
    await waitForDialog(element);
    element('actualizar-paciente-si').click();
    await request;
    assert.equal(writes.length, 0);
    assert.match(toasts.at(-1).message, /forma única/);
});

test('una reserva repetida guarda solo fecha, hora, duración y tipo en su propia colección', async () => {
    const { context, element, writes } = setup();
    element('tipo-agenda').value = 'bloqueo';
    context.setAgendaType();
    assert.equal(element('paciente-select').required, false);
    element('duracion').value = '90';
    element('repetir-cita').checked = true;
    element('repeticion-veces').value = '2';
    await submit(element);
    assert.equal(writes.length, 3);
    for (const [index, write] of writes.entries()) {
        assert.equal(write.ref.collection, 'bloqueos_agenda');
        assert.equal(write.data.tipo, 'supervision');
        assert.equal(write.data.duracion, 90);
        assert.equal(write.data.fecha, ['2099-01-01', '2099-01-08', '2099-01-15'][index]);
        assert.equal(Object.keys(write.data).length, 4);
    }
});

test('impide solapar reservas y citas, incluidas las repeticiones y cruces de medianoche', async () => {
    const existing = { id: 'existing', data: { fecha: '2099-01-08', hora: '10:30', duracion: 60, paciente: 'Otra' } };
    const first = setup({ stored: { citas: [existing] } });
    first.element('tipo-agenda').value = 'bloqueo';
    first.element('repetir-cita').checked = true;
    first.element('repeticion-veces').value = '1';
    await submit(first.element);
    assert.equal(first.writes.length, 0);
    assert.match(first.toasts.at(-1).message, /08-01-2099/);

    const block = { id: 'b1', data: { fecha: '2099-01-01', hora: '10:30', duracion: 60, tipo: 'supervision' } };
    const second = setup({ patients: [patient()], stored: { bloqueos_agenda: [block] } });
    second.element('paciente-select').value = 'Ana Perez';
    second.context.handlePatientChange();
    await submit(second.element);
    assert.equal(second.writes.length, 0);
    assert.match(second.toasts.at(-1).message, /reserva de supervisión/);

    const overnight = { id: 'night', data: { fecha: '2098-12-31', hora: '23:30', duracion: 90, paciente: 'Otra' } };
    const third = setup({ stored: { citas: [overnight] } });
    third.element('tipo-agenda').value = 'bloqueo';
    third.element('hora').value = '00:15';
    await submit(third.element);
    assert.equal(third.writes.length, 0);
    assert.equal(third.toasts.at(-1).type, 'error');
});

test('permite editar y mover una reserva en su propia colección', async () => {
    const block = { id: 'same', fecha: '2099-01-01', hora: '10:00', duracion: 60, esBloqueo: true };
    const stored = { bloqueos_agenda: [{ id: block.id, data: block }] };
    const { context, element, writes } = setup({ stored });
    context.setTestBlocks([block]);
    context.editBlock('same');
    assert.equal(element('tipo-agenda').value, 'bloqueo');
    assert.equal(element('tipo-agenda').disabled, true);
    element('duracion').value = '75';
    await submit(element);
    assert.equal(writes[0].action, 'update');
    assert.equal(writes[0].ref.collection, 'bloqueos_agenda');
    assert.equal(writes[0].data.duracion, 75);

    let payload;
    const transfer = { setData: (_, value) => { payload = value; }, getData: () => payload };
    context.handleDragStart({ dataTransfer: transfer, target: { style: {} } }, 'same', true);
    await context.handleDrop({
        preventDefault() {}, currentTarget: { style: {} }, dataTransfer: transfer
    }, '2099-01-01', '12:00');
    assert.equal(writes[1].ref.collection, 'bloqueos_agenda');
    assert.equal(writes[1].data.hora, '12:00');
    assert.equal(writes[1].data.estado, undefined);
});

test('una cita con el mismo identificador que la reserva sigue causando conflicto', async () => {
    const block = { id: 'same', fecha: '2099-01-01', hora: '10:00', duracion: 60, esBloqueo: true };
    const { context, element, writes, toasts } = setup({
        stored: {
            bloqueos_agenda: [{ id: 'same', data: block }],
            citas: [{ id: 'same', data: { fecha: '2099-01-01', hora: '10:30', duracion: 60, paciente: 'Otra' } }]
        }
    });
    context.setTestBlocks([block]);
    context.editBlock('same');
    await submit(element);
    assert.equal(writes.length, 0);
    assert.match(toasts.at(-1).message, /cita de Otra/);
});

test('una reserva puede empezar al terminar una cita y se elimina de su propia colección', async () => {
    const appointment = { id: 'c1', data: { fecha: '2099-01-01', hora: '09:00', duracion: 60, paciente: 'Otra' } };
    const { context, element, writes } = setup({ stored: { citas: [appointment] } });
    element('tipo-agenda').value = 'bloqueo';
    await submit(element);
    assert.equal(writes[0].ref.collection, 'bloqueos_agenda');
    await context.deleteBlock('b1');
    assert.equal(writes[1].action, 'delete');
    assert.equal(writes[1].ref.collection, 'bloqueos_agenda');
    assert.equal(writes[1].ref.id, 'b1');
});
