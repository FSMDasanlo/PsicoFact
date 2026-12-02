import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../js/estadisticas-calculos.js', import.meta.url), 'utf8');
const calculations = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const {
    appointmentCategory,
    buildPatientRetention,
    buildPeriodSummary,
    createPatientReferenceIndex,
    sameDatesPreviousYear
} = calculations;

const range = { start: '2026-01-01', end: '2026-01-31' };

test('compara las mismas fechas del año anterior y ajusta el 29 de febrero', () => {
    assert.deepEqual(sameDatesPreviousYear({ start: '2026-01-01', end: '2026-11-30' }), {
        start: '2025-01-01', end: '2025-11-30', valid: true
    });
    assert.deepEqual(sameDatesPreviousYear({ start: '2024-02-29', end: '2024-03-31' }), {
        start: '2023-02-28', end: '2023-03-31', valid: true
    });
    assert.equal(sameDatesPreviousYear({ start: '2026-02-01', end: '2026-01-01' }).valid, false);
});

test('distingue sesiones realizadas, no presentadas cobrables y cancelaciones', () => {
    assert.equal(appointmentCategory({ estado: 'completed' }), 'completed');
    assert.equal(appointmentCategory({ estado: 'no_presentado' }), 'no-show');
    assert.equal(appointmentCategory({ estado: 'no-show' }), 'no-show');
    assert.equal(appointmentCategory({ estado: 'cancelled' }), 'cancelled');
    assert.equal(appointmentCategory({ estado: 'custom_state' }), 'unknown');

    const summary = buildPeriodSummary([
        { fecha: '2026-01-05', estado: 'completed', importe: '100', importe_facultativo: '70', referenciaPaciente: 'P1' },
        { fecha: '2026-01-06', estado: 'no_presentado', importe: '60', importe_facultativo: '30', referenciaPaciente: 'P2' },
        { fecha: '2026-01-07', estado: 'cancelled', importe: '200', importe_facultativo: '100', referenciaPaciente: 'P3' }
    ], range);

    assert.equal(summary.completedCount, 1);
    assert.equal(summary.billableCount, 2);
    assert.equal(summary.cancelledCount, 1);
    assert.equal(summary.revenue, 160);
    assert.equal(summary.fees, 100);
    assert.equal(summary.margin, 60);
    assert.equal(summary.averageIncome, 100);
});

test('calcula pacientes distintos, nuevos y recurrentes con historial completo', () => {
    const appointments = [
        { fecha: '2025-12-10', estado: 'completed', referenciaPaciente: 'OLD' },
        { fecha: '2026-01-03', estado: 'completed', referenciaPaciente: 'OLD', importe: '80', importe_facultativo: '50' },
        { fecha: '2026-01-04', estado: 'completed', referenciaPaciente: 'OLD', importe: '80', importe_facultativo: '50' },
        { fecha: '2026-01-08', estado: 'completed', referenciaPaciente: 'NEW', importe: '90', importe_facultativo: '60' }
    ];
    const summary = buildPeriodSummary(appointments, range);

    assert.equal(summary.completedCount, 3);
    assert.equal(summary.patientCount, 2);
    assert.equal(summary.newPatientCount, 1);
    assert.equal(summary.returningPatientCount, 1);
    assert.equal(summary.sessionsPerPatient, 1.5);
});

test('aplica los filtros de clínica, centro y sociedad al resumen', () => {
    const appointments = [
        { fecha: '2026-01-05', estado: 'completed', referenciaPaciente: 'P1', clinica: 'A', centro: 'Norte', sociedad: 'S1', importe: '100', importe_facultativo: '50' },
        { fecha: '2026-01-06', estado: 'completed', referenciaPaciente: 'P2', clinica: 'A', centro: 'Sur', sociedad: 'S1', importe: '200', importe_facultativo: '100' },
        { fecha: '2026-01-07', estado: 'completed', referenciaPaciente: 'P3', clinica: 'B', centro: 'Norte', sociedad: 'S2', importe: '300', importe_facultativo: '150' }
    ];
    const summary = buildPeriodSummary(appointments, range, { clinic: 'A', center: 'Norte', society: 'S1' });

    assert.equal(summary.completedCount, 1);
    assert.equal(summary.revenue, 100);
    assert.equal(summary.patientCount, 1);
});

test('usa la referencia de ficha si el nombre identifica un único paciente y advierte si falta en la cita', () => {
    const index = createPatientReferenceIndex([
        { nombre: 'Ana', apellidos: 'Pérez', referencia: 'REF-A' },
        { nombre: 'Luis', apellidos: 'Soto', referencia: 'REF-B' }
    ]);
    const summary = buildPeriodSummary([
        { fecha: '2026-01-05', estado: 'completed', paciente: 'Ana Pérez', importe: '50', importe_facultativo: '30' }
    ], range, {}, index);

    assert.equal(summary.patientCount, 1);
    assert.equal(summary.missingReferenceCount, 1);
    assert.equal(summary.missingIdentityCount, 0);
});

test('excluye del recuento una identidad ambigua cuando el nombre coincide con varias fichas', () => {
    const index = createPatientReferenceIndex([
        { nombre: 'Ana', apellidos: 'Pérez', referencia: 'REF-A' },
        { nombre: 'Ana', apellidos: 'Pérez', referencia: 'REF-B' }
    ]);
    const summary = buildPeriodSummary([
        { fecha: '2026-01-05', estado: 'completed', paciente: 'Ana Pérez', importe: '50', importe_facultativo: '30' }
    ], range, {}, index);

    assert.equal(summary.patientCount, 0);
    assert.equal(summary.missingIdentityCount, 1);
});

test('calcula retención solo para referencias fiables y cohortes con seguimiento completo', () => {
    const appointments = [
        { fecha: '2026-01-01', estado: 'completed', referenciaPaciente: 'A', clinica: 'Norte' },
        { fecha: '2026-01-15', estado: 'completed', referenciaPaciente: 'A', clinica: 'Norte' },
        { fecha: '2026-01-15', estado: 'completed', referenciaPaciente: 'A', clinica: 'Norte' },
        { fecha: '2026-01-10', estado: 'no_presentado', referenciaPaciente: 'A', clinica: 'Norte' },
        { fecha: '2026-02-01', estado: 'completed', referenciaPaciente: 'B', clinica: 'Norte' },
        { fecha: '2026-04-15', estado: 'completed', referenciaPaciente: 'B', clinica: 'Norte' },
        { fecha: '2026-06-15', estado: 'completed', referenciaPaciente: 'C', clinica: 'Norte' },
        { fecha: '2026-06-20', estado: 'completed', referenciaPaciente: 'C', clinica: 'Norte' },
        { fecha: '2026-03-01', estado: 'completed', paciente: 'Paciente sin referencia', clinica: 'Norte' }
    ];
    const retention = buildPatientRetention(
        appointments,
        { start: '2026-01-01', end: '2026-06-30' },
        { clinic: 'Norte' },
        new Map(),
        '2026-07-01'
    );

    assert.equal(retention.windows[0].eligible, 2);
    assert.equal(retention.windows[0].returning, 1);
    assert.equal(retention.windows[0].rate, 0.5);
    assert.equal(retention.windows[1].eligible, 2);
    assert.equal(retention.windows[1].returning, 1);
    assert.equal(retention.windows[2].eligible, 2);
    assert.equal(retention.windows[2].returning, 2);
    assert.equal(retention.cohortCount, 3);
    assert.equal(retention.unreliableSessionCount, 1);
    assert.equal(retention.medianIntervalDays, 14);
});

test('aplica los filtros de ubicación a los retornos y calcula intervalos solo con sesiones dentro del filtro', () => {
    const appointments = [
        { fecha: '2026-01-01', estado: 'completed', referenciaPaciente: 'A', clinica: 'Norte' },
        { fecha: '2026-01-20', estado: 'completed', referenciaPaciente: 'A', clinica: 'Sur' },
        { fecha: '2026-02-01', estado: 'completed', referenciaPaciente: 'A', clinica: 'Norte' }
    ];
    const retention = buildPatientRetention(
        appointments,
        { start: '2026-01-01', end: '2026-02-01' },
        { clinic: 'Norte' },
        new Map(),
        '2026-06-01'
    );

    assert.equal(retention.windows[0].eligible, 1);
    assert.equal(retention.windows[0].returning, 0);
    assert.equal(retention.windows[1].returning, 1);
    assert.equal(retention.medianIntervalDays, 31);
    assert.equal(retention.intervalCount, 1);
});

test('mantiene fracciones al calcular la mediana de intervalos entre sesiones', () => {
    const retention = buildPatientRetention([
        { fecha: '2026-06-01', estado: 'completed', referenciaPaciente: 'A' },
        { fecha: '2026-06-02', estado: 'completed', referenciaPaciente: 'A' },
        { fecha: '2026-06-04', estado: 'completed', referenciaPaciente: 'A' }
    ], { start: '2026-06-01', end: '2026-06-04' }, {}, new Map(), '2026-12-01');

    assert.equal(retention.intervalCount, 2);
    assert.equal(retention.medianIntervalDays, 1.5);
});

test('avisa de importes ausentes y estados desconocidos sin convertir cancelaciones en ingresos', () => {
    const summary = buildPeriodSummary([
        { fecha: '2026-01-05', estado: 'completed', referenciaPaciente: 'P1', importe: '', importe_facultativo: '50' },
        { fecha: '2026-01-06', estado: 'cancelled', importe: '100', importe_facultativo: '70' },
        { fecha: '2026-01-07', estado: 'custom_state', importe: '200', importe_facultativo: '100' }
    ], range);

    assert.equal(summary.revenue, 0);
    assert.equal(summary.fees, 50);
    assert.equal(summary.cancelledCount, 1);
    assert.equal(summary.unknownStatusCount, 1);
    assert.equal(summary.missingAmountCount, 1);
});
