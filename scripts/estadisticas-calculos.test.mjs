import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../js/estadisticas-calculos.js', import.meta.url), 'utf8');
const calculations = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const {
    appointmentCategory,
    buildAgendaForecast,
    buildPatientRetention,
    buildPeriodSummary,
    createPatientReferenceIndex,
    sameDatesPreviousYear,
    validDateRange
} = calculations;

const range = { start: '2026-01-01', end: '2026-01-31' };

test('previsión del mes completo mantiene cifras reales, pendientes y cancelaciones diferenciadas', async () => {
    const html = await readFile(new URL('../estadisticas.html', import.meta.url), 'utf8');
    const section = (start, end) => html.slice(html.indexOf(start), html.indexOf(end));
    const elements = new Map();
    const charts = new Map();
    const byId = id => {
        if (!elements.has(id)) elements.set(id, {
            value: '', checked: false, textContent: '', hidden: false,
            classList: { add() {}, remove() {}, toggle() {} },
            append(node) { this.textContent += node.textContent; }
        });
        return elements.get(id);
    };
    const context = {
        byId, validDateRange, sameDatesPreviousYear, buildPeriodSummary, buildAgendaForecast,
        buildPatientRetention: () => ({}), renderPatientRetention() {},
        drawChart: (id, config, hasData) => charts.set(id, { config, hasData }),
        currency: new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }),
        integer: new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0 }),
        percent: new Intl.NumberFormat('es-ES', { style: 'percent', maximumFractionDigits: 1 }),
        palette: Array(8).fill('#000'),
        document: {
            createTextNode: text => ({ textContent: text }),
            createElement: () => ({ textContent: '', className: '' })
        },
        patientReferenceIndex: new Map(), statusNames: new Map(),
        appointments: [
            { fecha: '2024-02-02', hora: '09:00', estado: 'completed', clinica: 'A', sociedad: 'S', referenciaPaciente: 'P1', importe: 100, importe_facultativo: 60 },
            { fecha: '2024-02-04', hora: '09:00', estado: 'pending', clinica: 'A', sociedad: 'S', referenciaPaciente: 'P1', importe: 80, importe_facultativo: 40 },
            { fecha: '2024-02-29', hora: '10:00', estado: 'pending', clinica: 'A', sociedad: 'S', referenciaPaciente: 'P2', importe: 120, importe_facultativo: 70 },
            { fecha: '2024-02-27', estado: 'no_show', clinica: 'A', sociedad: 'S', importe: 50, importe_facultativo: 20 },
            { fecha: '2024-02-28', estado: 'cancelled', clinica: 'A', importe: 500, importe_facultativo: 500 },
            { fecha: '2024-02-25', estado: 'pending', clinica: 'A', importe: '', importe_facultativo: 0 },
            { fecha: '2024-02-26', estado: 'custom', clinica: 'A', importe: 999, importe_facultativo: 999 },
            { fecha: '2024-02-29', estado: 'pending', clinica: 'B', importe: 999, importe_facultativo: 999 },
            { fecha: '2024-03-01', estado: 'pending', clinica: 'A', importe: 999, importe_facultativo: 999 }
        ]
    };
    runInNewContext([
        section('function localDateString(', 'function renderPatientRetention('),
        section('function moneyMapToSortedArrays(', 'function drawChart('),
        section('function renderCharts(', 'function addFilterOptions(')
    ].join('\n'), context);
    context.localDateString = () => '2024-02-15';
    byId('period-filter').value = 'current-month';
    byId('comparison-period').value = 'previous-year';
    byId('compare-filter').checked = true;
    byId('clinic-filter').value = 'A';
    context.renderDashboard();

    assert.equal(byId('agenda-forecast').hidden, false);
    assert.match(byId('agenda-forecast-period').textContent, /01\/02\/2024 – 29\/02\/2024/);
    assert.match(byId('period-summary').textContent, /01\/02\/2024 – 15\/02\/2024.*01\/02\/2023 – 15\/02\/2023/);
    assert.equal(byId('kpi-revenue').textContent, context.currency.format(100));
    assert.equal(byId('kpi-sessions').textContent, '1');
    assert.equal(byId('forecast-pending').textContent, '3');
    assert.equal(byId('forecast-sessions').textContent, '4');
    assert.equal(byId('forecast-patients').textContent, '2');
    assert.equal(byId('forecast-revenue').textContent, context.currency.format(350));
    assert.equal(byId('forecast-fees').textContent, context.currency.format(190));
    assert.equal(byId('forecast-average').textContent, context.currency.format(100));
    assert.match(byId('forecast-warning').textContent, /importes válidos/);
    assert.match(byId('forecast-warning').textContent, /identidad suficiente/);
    assert.match(byId('forecast-warning').textContent, /estados no reconocidos/);
    assert.equal(byId('cancel-count').textContent, '1');
    assert.equal(byId('cancel-rate').textContent, context.percent.format(1 / 7));
    assert.equal(charts.get('chart-cancellations').config.data.datasets[0].data[0], 1);
    assert.ok(Math.abs(charts.get('chart-cancellations').config.data.datasets[1].data[0] - 100 / 7) < 1e-10);
    assert.equal(charts.get('forecast-society').config.data.datasets[0].data[0], 350);
    const hourly = charts.get('forecast-hour').config.data.datasets;
    assert.equal(hourly[0].data[9], 1);
    assert.equal(hourly[1].data[9], 1);
    assert.equal(hourly[1].data[10], 1);
    assert.equal(charts.get('forecast-patients-society').config.data.datasets[0].data[0], 2);

    context.appointments = [{ fecha: '2024-02-29', estado: 'pending', clinica: 'A', referenciaPaciente: 'P1' }];
    context.renderDashboard();
    assert.equal(byId('forecast-revenue').textContent, '—');
    assert.equal(byId('forecast-fees').textContent, '—');
    assert.equal(byId('forecast-average').textContent, '—');
    assert.equal(charts.get('forecast-society').hasData, false);

    byId('period-filter').value = 'previous-month';
    context.renderDashboard();
    assert.equal(byId('agenda-forecast').hidden, true);
});

test('compara las mismas fechas del año anterior y ajusta el 29 de febrero', () => {
    assert.deepEqual(sameDatesPreviousYear({ start: '2026-01-01', end: '2026-11-30' }), {
        start: '2025-01-01', end: '2025-11-30', valid: true
    });
    assert.deepEqual(sameDatesPreviousYear({ start: '2024-02-29', end: '2024-03-31' }), {
        start: '2023-02-28', end: '2023-03-31', valid: true
    });
    assert.equal(sameDatesPreviousYear({ start: '2026-02-01', end: '2026-01-01' }).valid, false);
});

test('compara los indicadores con el periodo elegido y avisa si las fechas no son válidas', async () => {
    const html = await readFile(new URL('../estadisticas.html', import.meta.url), 'utf8');
    const section = (start, end) => html.slice(html.indexOf(start), html.indexOf(end));
    const elements = new Map();
    const byId = id => {
        if (!elements.has(id)) elements.set(id, {
            value: '', checked: false, textContent: '', hidden: false,
            classList: { add() {}, remove() {}, toggle() {} },
            append(node) { this.textContent += node.textContent; }
        });
        return elements.get(id);
    };
    const context = {
        byId, validDateRange, sameDatesPreviousYear, buildPeriodSummary,
        buildPatientRetention: () => ({}), renderPatientRetention() {},
        renderCharts: (model, selectedRange) => { context.chartRange = selectedRange; },
        currency: new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }),
        integer: new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0 }),
        percent: new Intl.NumberFormat('es-ES', { style: 'percent', maximumFractionDigits: 1 }),
        document: {
            createTextNode: text => ({ textContent: text }),
            createElement: () => ({ textContent: '', className: '' })
        },
        patientReferenceIndex: new Map(),
        statusNames: new Map(),
        appointments: [
            { fecha: '2025-03-02', estado: 'completed', clinica: 'A', referenciaPaciente: 'P1', importe: 150, importe_facultativo: 75 },
            { fecha: '2026-01-02', estado: 'completed', clinica: 'A', referenciaPaciente: 'P1', importe: 50, importe_facultativo: 20 },
            { fecha: '2026-02-02', estado: 'completed', clinica: 'A', referenciaPaciente: 'P1', importe: 100, importe_facultativo: 60 },
            { fecha: '2026-02-03', estado: 'completed', clinica: 'B', referenciaPaciente: 'P2', importe: 900, importe_facultativo: 450 },
            { fecha: '2026-03-02', estado: 'completed', clinica: 'A', referenciaPaciente: 'P1', importe: 300, importe_facultativo: 180 }
        ]
    };
    runInNewContext([
        section('function localDateString(', 'function formatMonth('),
        section('function selectedFilters(', 'function makeMonthlyData('),
        section('function feeShareText(', 'function renderPatientRetention('),
        section('function renderMessages(', 'function addFilterOptions(')
    ].join('\n'), context);

    byId('period-filter').value = 'custom';
    byId('date-from').value = '2026-03-01';
    byId('date-to').value = '2026-03-31';
    byId('clinic-filter').value = 'A';
    byId('compare-filter').checked = true;
    byId('comparison-period').value = 'previous-year';
    context.renderDashboard();
    assert.match(byId('period-summary').textContent, /comparación: 01\/03\/2025 – 31\/03\/2025/);
    assert.match(byId('kpi-revenue-detail').textContent, /150,00.*\+100/);

    byId('comparison-period').value = 'previous-month';
    context.renderDashboard();
    assert.match(byId('period-summary').textContent, /comparación: 01\/02\/2026 – 28\/02\/2026/);
    assert.match(byId('kpi-revenue-detail').textContent, /100,00.*\+200/);
    assert.match(byId('kpi-fees-detail').textContent, /60,00.*\+200/);

    byId('comparison-period').value = 'custom';
    byId('comparison-from').value = '2026-01-01';
    byId('comparison-to').value = '2026-01-31';
    context.renderDashboard();
    assert.match(byId('period-summary').textContent, /comparación: 01\/01\/2026 – 31\/01\/2026/);
    assert.match(byId('kpi-revenue-detail').textContent, /50,00.*\+500/);

    context.appointments.push({ fecha: '2026-01-03', estado: 'completed', clinica: 'A', referenciaPaciente: 'P1', importe: 0, importe_facultativo: '' });
    context.renderDashboard();
    assert.match(byId('data-message').textContent, /periodo de comparación no tienen importes válidos/);

    byId('comparison-from').value = '2023-01-01';
    byId('comparison-to').value = '2023-01-31';
    context.renderDashboard();
    assert.match(byId('kpi-revenue-detail').textContent, /sin base comparable/);

    byId('comparison-from').value = '2026-02-01';
    byId('comparison-to').value = '2026-01-31';
    context.renderDashboard();
    assert.match(byId('data-message').textContent, /periodo de comparación no es válido/);
    assert.equal(byId('kpi-revenue-detail').textContent, 'Comparación no disponible: revisa las fechas.');
    assert.equal(byId('kpi-revenue').textContent, context.currency.format(300));
    assert.equal(context.chartRange.start, '2026-03-01');

    byId('compare-filter').checked = false;
    context.renderDashboard();
    assert.equal(byId('kpi-revenue-detail').textContent, 'Comparación desactivada');
    assert.doesNotMatch(byId('period-summary').textContent, /comparación/);
    assert.equal(byId('data-message').hidden, true);

    byId('date-from').value = '2024-03-01';
    byId('date-to').value = '2024-03-31';
    byId('comparison-period').value = 'previous-month';
    const leap = context.getSelectedRange();
    assert.equal(leap.previousStart, '2024-02-01');
    assert.equal(leap.previousEnd, '2024-02-29');
    byId('date-from').value = '2026-01-01';
    byId('date-to').value = '2026-01-31';
    const newYear = context.getSelectedRange();
    assert.equal(newYear.previousStart, '2025-12-01');
    assert.equal(newYear.previousEnd, '2025-12-31');
    assert.equal(validDateRange({ start: '2026-02-30', end: '2026-03-01' }), false);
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

test('compara facturación y honorarios en las gráficas y calcula su porcentaje solo con importes completos', async () => {
    const html = await readFile(new URL('../estadisticas.html', import.meta.url), 'utf8');
    const section = (start, end) => html.slice(html.indexOf(start), html.indexOf(end));
    const configs = new Map();
    const elements = new Map();
    const context = {
        currency: new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }),
        integer: new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0 }),
        percent: new Intl.NumberFormat('es-ES', { style: 'percent', maximumFractionDigits: 1 }),
        palette: Array(8).fill('#000'),
        drawChart: (id, config) => configs.set(id, config),
        byId: id => {
            if (!elements.has(id)) elements.set(id, { textContent: '' });
            return elements.get(id);
        }
    };
    runInNewContext([
        section('function shiftMonth(', 'function setKpi('),
        section('function setKpi(', 'function renderPatientRetention('),
        section('function moneyMapToSortedArrays(', 'function drawChart('),
        section('function renderCharts(', 'function renderMessages(')
    ].join('\n'), context);

    const summary = buildPeriodSummary([
        { fecha: '2026-01-05', estado: 'completed', clinica: 'A', centro: 'Norte', sociedad: 'S1', importe: 100, importe_facultativo: 60 },
        { fecha: '2026-01-06', estado: 'no_presentado', clinica: 'A', centro: 'Sur', sociedad: 'S2', importe: 50, importe_facultativo: 25 },
        { fecha: '2026-01-07', estado: 'completed', clinica: 'A', centro: 'Norte', sociedad: 'S1', importe: '', importe_facultativo: 10 },
        { fecha: '2026-01-08', estado: 'completed', clinica: 'B', centro: 'Norte', sociedad: 'S1', importe: 200, importe_facultativo: 0 },
        { fecha: '2026-01-09', estado: 'completed', clinica: 'C', centro: 'Este', sociedad: 'S3', importe: 40, importe_facultativo: '' },
        { fecha: '2026-01-11', estado: 'completed', clinica: 'D', centro: 'Oeste', sociedad: 'S4', importe: '', importe_facultativo: 30 },
        { fecha: '2026-01-12', estado: 'completed', clinica: 'E', centro: 'Central', sociedad: 'S5', importe: 0, importe_facultativo: 0 },
        { fecha: '2026-01-10', estado: 'cancelled', clinica: 'A', centro: 'Norte', importe: 500, importe_facultativo: 500 },
        { fecha: '2026-02-01', estado: 'completed', clinica: 'A', centro: 'Norte', importe: 500, importe_facultativo: 500 }
    ], range);
    context.renderCharts(summary, range);

    const format = value => context.currency.format(value);
    const check = (id, name, revenue, fee, share) => {
        const chart = configs.get(id);
        assert.equal(chart.options.interaction.axis, 'y');
        const dataIndex = chart.data.labels.indexOf(name);
        assert.notEqual(dataIndex, -1);
        assert.equal(chart.data.datasets[0].data[dataIndex], revenue);
        assert.equal(chart.data.datasets[1].data[dataIndex], fee);
        assert.equal(chart.data.datasets[0].label, 'Facturación total');
        assert.equal(chart.data.datasets[1].label, 'Honorarios del facultativo');
        const footer = chart.options.plugins.tooltip.callbacks.footer([{ dataIndex }]);
        assert.ok(footer.includes(`Honorarios sobre facturación: ${share}`));
        if (fee === null) assert.ok(footer.includes('Honorarios del facultativo: No disponible'));
        if (revenue === null) assert.ok(footer.includes('Facturación total: No disponible'));
        if (revenue !== null) {
            const label = chart.options.plugins.tooltip.callbacks.label({ parsed: { x: revenue, y: dataIndex }, dataset: chart.data.datasets[0] });
            assert.equal(label, `Facturación total: ${format(revenue)}`);
        }
    };
    check('chart-clinic-revenue', 'A', 150, 95, 'No disponible (faltan importes)');
    check('chart-clinic-revenue', 'B', 200, 0, context.percent.format(0));
    check('chart-clinic-revenue', 'C', 40, null, 'No disponible (faltan importes)');
    check('chart-clinic-revenue', 'D', null, 30, 'No disponible (faltan importes)');
    check('chart-clinic-revenue', 'E', 0, 0, 'No disponible');
    check('chart-center-revenue', 'Norte', 300, 70, 'No disponible (faltan importes)');
    check('chart-center-revenue', 'Sur', 50, 25, context.percent.format(0.5));
    check('chart-center-revenue', 'Este', 40, null, 'No disponible (faltan importes)');
    check('chart-society-revenue', 'S2', 50, 25, context.percent.format(0.5));
    const society = configs.get('chart-society-revenue');
    const societyIndex = society.data.labels.indexOf('S2');
    assert.ok(society.options.plugins.tooltip.callbacks.footer([{ dataIndex: societyIndex }])
        .includes(`Peso sobre la facturación registrada: ${context.percent.format(50 / 390)}`));

    const horizontalLabel = configs.get('chart-society-patients').options.plugins.tooltip.callbacks.label;
    assert.equal(horizontalLabel({ parsed: { x: 7, y: 1 }, dataset: { label: 'Pacientes atendidos' } }), 'Pacientes atendidos: 7');
    const economy = configs.get('chart-economy');
    assert.equal(economy.options.interaction.axis, 'x');
    assert.equal(economy.data.datasets.length, 2);
    assert.equal(economy.data.datasets[0].data[0], 390);
    assert.equal(economy.data.datasets[1].data[0], 125);
    assert.equal(economy.options.plugins.tooltip.callbacks.footer([{ dataIndex: 0 }]), 'Honorarios sobre facturación: No disponible (faltan importes)');
    assert.equal(context.feeShareText(200, 80, false), `Honorarios sobre facturación: ${context.percent.format(0.4)}`);
    assert.equal(context.feeShareText(0, 0, false), 'Honorarios sobre facturación: No disponible');
    assert.equal(context.feeShareText(200, 80, true), 'Honorarios sobre facturación: No disponible (faltan importes)');
    const averages = configs.get('chart-averages');
    assert.equal(averages.data.datasets[0].label, 'Facturación media');
    assert.equal(averages.data.datasets[1].label, 'Honorarios medios del facultativo');

    const filtered = buildPeriodSummary(summary.entries.map(entry => entry.appointment), range, { center: 'Sur' });
    context.renderKpis(filtered, filtered, false);
    context.renderCharts(filtered, range);
    assert.equal(elements.get('kpi-fee-share').textContent, `Honorarios sobre facturación: ${context.percent.format(0.5)}`);
    const filteredEconomy = configs.get('chart-economy');
    assert.equal(filteredEconomy.data.datasets[0].data[0], 50);
    assert.equal(filteredEconomy.data.datasets[1].data[0], 25);
    assert.equal(filteredEconomy.options.plugins.tooltip.callbacks.footer([{ dataIndex: 0 }]), `Honorarios sobre facturación: ${context.percent.format(0.5)}`);
    assert.deepEqual([...configs.get('chart-clinic-revenue').data.labels], ['A']);

    context.renderKpis(summary, summary, false);
    assert.equal(elements.get('kpi-fee-share').textContent, 'Honorarios sobre facturación: No disponible (faltan importes)');
});
