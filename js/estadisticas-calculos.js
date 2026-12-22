const COMPLETED_STATUSES = new Set(['completed', 'realizada', 'realizado']);
const NO_SHOW_STATUSES = new Set(['nopresentado', 'noshow']);
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function normalizedStatus(value) {
    return String(value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[\s_-]/g, '');
}

function normalizedPatientName(value) {
    return String(value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim()
        .replace(/\s+/g, ' ');
}

function validDate(value) {
    if (!ISO_DATE_PATTERN.test(String(value || ''))) return false;
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function validDateRange(range) {
    return validDate(range.start) && validDate(range.end) && range.start <= range.end;
}

function moneyValue(value) {
    if (value === null || value === undefined || String(value).trim() === '') return null;
    const amount = Number(value);
    return Number.isFinite(amount) ? amount : null;
}

function matchesFilters(appointment, filters) {
    return (!filters.clinic || appointment.clinica === filters.clinic) &&
        (!filters.center || appointment.centro === filters.center) &&
        (!filters.society || appointment.sociedad === filters.society);
}

function addDays(dateString, days) {
    const date = new Date(`${dateString}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
}

function median(values) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function datePreviousYear(value) {
    const [year, month, day] = value.split('-').map(Number);
    const targetYear = year - 1;
    const maxDay = new Date(Date.UTC(targetYear, month, 0)).getUTCDate();
    return `${targetYear}-${String(month).padStart(2, '0')}-${String(Math.min(day, maxDay)).padStart(2, '0')}`;
}

export function sameDatesPreviousYear(range) {
    if (!validDateRange(range)) {
        return { start: '', end: '', valid: false };
    }
    return {
        start: datePreviousYear(range.start),
        end: datePreviousYear(range.end),
        valid: true
    };
}

export function appointmentCategory(appointment) {
    const status = normalizedStatus(appointment.estado);
    if (COMPLETED_STATUSES.has(status)) return 'completed';
    if (NO_SHOW_STATUSES.has(status)) return 'no-show';
    if (status === 'cancelled') return 'cancelled';
    if (status === 'pending') return 'pending';
    return 'unknown';
}

export function createPatientReferenceIndex(patients) {
    const referencesByName = new Map();
    for (const patient of patients) {
        const name = normalizedPatientName(`${patient.nombre || ''} ${patient.apellidos || ''}`);
        const reference = String(patient.referencia || '').trim();
        if (!name || !reference) continue;
        if (!referencesByName.has(name)) referencesByName.set(name, new Set());
        referencesByName.get(name).add(reference);
    }
    return referencesByName;
}

export function buildPatientRetention(appointments, range, filters = {}, referenceIndex = new Map(), asOfDate) {
    if (!validDate(range.start) || !validDate(range.end) || range.start > range.end || !validDate(asOfDate)) {
        return { windows: [], medianIntervalDays: null, intervalCount: 0, cohortCount: 0, unreliableSessionCount: 0 };
    }

    const firstAttended = firstAttendedDates(appointments, referenceIndex);
    const filteredDates = new Map();
    let unreliableSessionCount = 0;
    for (const appointment of appointments) {
        if (appointmentCategory(appointment) !== 'completed' || !validDate(appointment.fecha)) continue;
        if (appointment.fecha > asOfDate || !matchesFilters(appointment, filters)) continue;
        const identity = patientIdentity(appointment, referenceIndex);
        if (!identity.key || !identity.key.startsWith('reference:')) {
            if (appointment.fecha >= range.start && appointment.fecha <= range.end) unreliableSessionCount++;
            continue;
        }
        if (!filteredDates.has(identity.key)) filteredDates.set(identity.key, new Set());
        filteredDates.get(identity.key).add(appointment.fecha);
    }

    const cohorts = [];
    for (const [patientKey, firstDate] of firstAttended) {
        if (!patientKey.startsWith('reference:') || firstDate < range.start || firstDate > range.end) continue;
        const visitDates = filteredDates.get(patientKey);
        if (visitDates && visitDates.has(firstDate)) cohorts.push({ firstDate, visitDates });
    }

    const windows = [30, 60, 90].map(days => {
        const eligible = cohorts.filter(patient => addDays(patient.firstDate, days) <= asOfDate);
        const returning = eligible.filter(patient => {
            const deadline = addDays(patient.firstDate, days);
            return [...patient.visitDates].some(date => date > patient.firstDate && date <= deadline);
        }).length;
        return {
            days,
            eligible: eligible.length,
            returning,
            rate: eligible.length ? returning / eligible.length : null
        };
    });

    const intervals = [];
    for (const visitDates of filteredDates.values()) {
        const sortedDates = [...visitDates].sort();
        for (let index = 1; index < sortedDates.length; index++) {
            const laterDate = sortedDates[index];
            if (laterDate < range.start || laterDate > range.end) continue;
            const start = new Date(`${sortedDates[index - 1]}T00:00:00Z`);
            const end = new Date(`${laterDate}T00:00:00Z`);
            intervals.push((end - start) / 86400000);
        }
    }

    return {
        windows,
        medianIntervalDays: median(intervals),
        intervalCount: intervals.length,
        cohortCount: cohorts.length,
        unreliableSessionCount
    };
}

function patientIdentity(appointment, referenceIndex) {
    const reference = String(appointment.referenciaPaciente || '').trim();
    if (reference) return { key: `reference:${reference}`, missingReference: false };

    const name = String(appointment.paciente || '').trim();
    const normalizedName = normalizedPatientName(name);
    if (!normalizedName) return { key: null, missingReference: true };

    const references = referenceIndex.get(normalizedName);
    if (references && references.size === 1) {
        return { key: `reference:${[...references][0]}`, missingReference: true };
    }
    if (references && references.size > 1) return { key: null, missingReference: true };
    return { key: `name:${normalizedName}`, missingReference: true };
}

function firstAttendedDates(appointments, referenceIndex) {
    const firstAttended = new Map();
    for (const appointment of appointments) {
        if (appointmentCategory(appointment) !== 'completed' || !validDate(appointment.fecha)) continue;
        const identity = patientIdentity(appointment, referenceIndex);
        if (!identity.key) continue;
        const previous = firstAttended.get(identity.key);
        if (!previous || appointment.fecha < previous) firstAttended.set(identity.key, appointment.fecha);
    }
    return firstAttended;
}

export function buildPeriodSummary(appointments, range, filters = {}, referenceIndex = new Map()) {
    const firstAttended = firstAttendedDates(appointments, referenceIndex);
    const entries = appointments
        .filter(appointment => validDate(appointment.fecha) && appointment.fecha >= range.start && appointment.fecha <= range.end)
        .filter(appointment => matchesFilters(appointment, filters))
        .map(appointment => {
            const identity = patientIdentity(appointment, referenceIndex);
            return {
                appointment,
                date: appointment.fecha,
                category: appointmentCategory(appointment),
                patientKey: identity.key,
                missingReference: identity.missingReference,
                money: {
                    importe: moneyValue(appointment.importe),
                    importe_facultativo: moneyValue(appointment.importe_facultativo)
                }
            };
        });

    const completed = entries.filter(entry => entry.category === 'completed');
    const billable = entries.filter(entry => entry.category === 'completed' || entry.category === 'no-show');
    const cancelledCount = entries.filter(entry => entry.category === 'cancelled').length;
    const patients = new Set(completed.map(entry => entry.patientKey).filter(Boolean));
    const newPatients = new Set();
    const returningPatients = new Set();
    for (const entry of completed) {
        if (!entry.patientKey) continue;
        const firstDate = firstAttended.get(entry.patientKey);
        if (!firstDate) continue;
        if (firstDate >= range.start && firstDate <= range.end) newPatients.add(entry.patientKey);
        else if (firstDate < range.start) returningPatients.add(entry.patientKey);
    }

    let revenue = 0;
    let fees = 0;
    let margin = 0;
    let completedIncome = 0;
    let completedIncomeCount = 0;
    let missingAmountCount = 0;
    for (const entry of billable) {
        const gross = entry.money.importe;
        const fee = entry.money.importe_facultativo;
        if (gross === null || fee === null) missingAmountCount++;
        if (gross !== null) revenue += gross;
        if (fee !== null) fees += fee;
        if (gross !== null && fee !== null) margin += gross - fee;
    }
    for (const entry of completed) {
        if (entry.money.importe !== null) {
            completedIncome += entry.money.importe;
            completedIncomeCount++;
        }
    }

    const unknownStatuses = new Map();
    for (const entry of entries) {
        if (entry.category !== 'unknown') continue;
        const status = String(entry.appointment.estado || '').trim();
        unknownStatuses.set(status, (unknownStatuses.get(status) || 0) + 1);
    }

    return {
        entries,
        firstAttended,
        revenue,
        fees,
        margin,
        completedCount: completed.length,
        billableCount: billable.length,
        cancelledCount,
        cancellationRate: entries.length ? cancelledCount / entries.length : 0,
        patientCount: patients.size,
        newPatientCount: newPatients.size,
        returningPatientCount: returningPatients.size,
        sessionsPerPatient: patients.size ? completed.length / patients.size : 0,
        averageIncome: completedIncomeCount ? completedIncome / completedIncomeCount : 0,
        missingAmountCount,
        missingIdentityCount: completed.filter(entry => !entry.patientKey).length,
        missingReferenceCount: completed.filter(entry => entry.missingReference).length,
        unknownStatuses,
        unknownStatusCount: [...unknownStatuses.values()].reduce((total, count) => total + count, 0)
    };
}

export function buildAgendaForecast(summary) {
    const sessions = summary.entries.filter(entry => entry.category === 'completed' || entry.category === 'pending');
    const billable = summary.entries.filter(entry => entry.category === 'completed' || entry.category === 'no-show' || entry.category === 'pending');
    const withAmount = sessions.filter(entry => entry.money.importe !== null);
    return {
        pendingCount: sessions.filter(entry => entry.category === 'pending').length,
        sessionCount: sessions.length,
        patientCount: new Set(sessions.map(entry => entry.patientKey).filter(Boolean)).size,
        missingIdentityCount: sessions.filter(entry => !entry.patientKey).length,
        revenue: billable.reduce((total, entry) => total + (entry.money.importe ?? 0), 0),
        fees: billable.reduce((total, entry) => total + (entry.money.importe_facultativo ?? 0), 0),
        revenueAvailable: !billable.length || billable.some(entry => entry.money.importe !== null),
        feesAvailable: !billable.length || billable.some(entry => entry.money.importe_facultativo !== null),
        missingAmountCount: billable.filter(entry => entry.money.importe === null || entry.money.importe_facultativo === null).length,
        averageIncome: withAmount.length ? withAmount.reduce((total, entry) => total + entry.money.importe, 0) / withAmount.length : null
    };
}
