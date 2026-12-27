import { prepareDirectory } from './students.js';
import { page, styles, script } from './assets.js';
import { importSheet } from './migration.js';

class InputError extends Error {}

const operations = {
  getDashboard, getClientDetails, getSessionSchedule, getFinanceReport, getFinancePage,
  saveStudent, saveProgramme, enrolStudent, assignProgramme, updateClient, markAttendance, saveDailyAttendance, undoAttendance, extendPlan,
  updateClientStatus, addPayment, addExpense, getAllowedUsers, saveAllowedUser, importSheet
};
const adminOnly = new Set(['saveProgramme', 'getAllowedUsers', 'saveAllowedUser', 'importSheet']);
const assets = new Map([
  ['/', [page, 'text/html']],
  ['/studio.css', [styles, 'text/css']],
  ['/studio.js', [script, 'text/javascript']]
]);
const headers = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin'
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const asset = assets.get(url.pathname);
    if (asset && request.method === 'GET') {
      return new Response(asset[0], { headers: { ...headers, 'content-type': asset[1] + '; charset=utf-8' } });
    }
    if (url.pathname !== '/api/studio' || request.method !== 'POST') {
      return new Response('Not found', { status: 404, headers });
    }
    if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '') ||
        request.headers.get('sec-fetch-site') === 'cross-site') {
      return json({ success: false, message: 'Invalid request.' }, 403);
    }
    const identity = request.headers.get('oai-authenticated-user-id');
    const email = request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase();
    if (!identity && env.SHEET_IMPORT_KEY &&
        request.headers.get('x-strokes-import-key') === env.SHEET_IMPORT_KEY) {
      const imported = await env.DB.prepare('SELECT digest FROM sheet_import WHERE id = 1').first();
      if (imported && await env.MIGRATIONS.head('sheets-imports/' + imported.digest + '.json')) {
        return json({ success: false, message: 'The studio migration is complete.' }, 409);
      }
      try {
        return json(await importSheet(env.DB, env.MIGRATIONS, await request.json()));
      } catch {
        return json({ success: false, message: 'The studio could not import this spreadsheet.' }, 400);
      }
    }
    if (!identity || !email) return json({ success: false, message: 'Your session has expired. Sign in with ChatGPT.' }, 401);
    if (email.endsWith('@sites.invalid')) {
      return json({ success: false, message: 'Open the published Site and sign in with your approved ChatGPT account.' }, 403);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ success: false, message: 'Invalid request.' }, 400);
    }
    const operation = body?.operation;
    const args = body?.args;
    if (typeof operation !== 'string' || (operation !== 'getStudio' && !Object.hasOwn(operations, operation)) || !Array.isArray(args)) {
      return json({ success: false, message: 'Unknown studio operation.' }, 400);
    }
    try {
      const db = env.DB;
      const user = await getUser(db, email, env.STUDIO_OWNER_EMAIL);
      if (!user?.active) return json({ success: false, message: 'This account no longer has access to the studio.' }, 403);
      if (adminOnly.has(operation) && user.role !== 'Admin') {
        return json({ success: false, message: 'Administrator access is required.' }, 403);
      }
      if (operation === 'getStudio') return json(ok('', { user, ...await getDashboard(db, ...args) }));
      if (operation === 'importSheet') return json(await importSheet(db, env.MIGRATIONS, args[0]));
      return json(await operations[operation](db, ...args));
    } catch (error) {
      if (error instanceof InputError) return json({ success: false, message: error.message }, 400);
      if (/UNIQUE constraint failed: clients.studentId, clients.programmeId/.test(error.message))
        return json({ success: false, message: 'Already enrolled. Extend the active plan or deactivate it first.' }, 409);
      if (/UNIQUE constraint failed: programmes.name/.test(error.message))
        return json({ success: false, message: 'This programme name is already in use.' }, 409);
      console.error('Studio operation failed', operation, error.name);
      return json({ success: false, message: 'The studio could not complete the request. Please try again.' }, 500);
    }
  }
};

async function getUser(db, email, ownerEmail) {
  const lookup = db.prepare('SELECT email, name, role, active, owner FROM studio_users WHERE email = ?').bind(email);
  const user = await lookup.first();
  if (email !== ownerEmail?.trim().toLowerCase() || (user?.owner && user.active && user.role === 'Admin')) return user;

  const [, , , users] = await db.batch([
    db.prepare("DELETE FROM studio_users WHERE owner = 1 AND email GLOB 'sites-shared-capture+*@sites.invalid'"),
    db.prepare('UPDATE studio_users SET owner = 0 WHERE owner = 1 AND email <> ?').bind(email),
    db.prepare(`INSERT INTO studio_users (email, name, role, active, owner)
      VALUES (?, 'Studio Administrator', 'Admin', 1, 1)
      ON CONFLICT (email) DO UPDATE SET role = 'Admin', active = 1, owner = 1`).bind(email),
    lookup
  ]);
  return users.results[0];
}

function json(result, status = 200) {
  return Response.json(result, { status, headers });
}

function ok(message, data = {}) {
  return { success: true, message, ...data };
}

function text(value, limit = 500) {
  return String(value ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function required(value, label, limit) {
  const clean = text(value, limit);
  if (!clean) throw new InputError(label + ' is required.');
  return clean;
}

function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new InputError('Enter a valid date.');
  const parsed = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new InputError('Enter a valid date.');
  return value;
}

function today() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Karachi' }).format(new Date());
}

function scheduleRange(start, length) {
  const first = new Date(date(start || today()) + 'T00:00:00Z');
  const days = Number(length ?? 7);
  if (!Number.isInteger(days) || days < 1 || days > 31) throw new InputError('Choose between 1 and 31 days.');
  return Array.from({ length: days }, (_, offset) => new Date(first.getTime() + offset * 86400000).toISOString().slice(0, 10));
}

function sessionDates(values) {
  if (!Array.isArray(values) || !values.length) throw new InputError('Select at least one session date.');
  return [...new Set(values.map(date))].sort();
}

function phone(value) {
  const digits = String(value ?? '').replace(/\D/g, '').replace(/^0092/, '92').replace(/^0?(3\d{9})$/, '92$1');
  if (!/^923\d{9}$/.test(digits)) throw new InputError('Enter a valid Pakistani mobile number, such as 03001234567.');
  return digits;
}

function cents(value) {
  const amount = Math.round(Number(value) * 100);
  if (!Number.isFinite(amount) || amount < 1 || amount > 10000000000) throw new InputError('Enter a valid amount greater than zero.');
  return amount;
}

function studentInput(payload) {
  const childAge = Number(payload.childAge);
  const gender = text(payload.gender);
  if (!Number.isFinite(childAge) || childAge <= 0 || childAge > 25) throw new InputError('Please enter a valid child age.');
  if (!['', 'Male', 'Female', 'Other', 'Prefer not to say'].includes(gender)) throw new InputError('Please select a valid gender.');
  return {
    parentName: required(payload.parentName, 'Parent name', 150),
    contactNumber: phone(payload.contactNumber),
    childName: required(payload.childName, 'Child name', 150),
    childAge, gender,
    parentInstagramId: text(payload.parentInstagramId, 100)
  };
}

function description(programmeId, value) {
  return programmeId === 'others' ? required(value, 'Programme description', 80) : '';
}

function programmeLabel(alias) {
  return `(SELECT CASE WHEN ${alias}.programmeId='others'
    THEN name || ' · ' || ${alias}.programmeDescription ELSE name END
    FROM programmes p WHERE p.programmeId=${alias}.programmeId)`;
}

const clientFields = `clientId, studentId, programmeId, programmeDescription, ${programmeLabel('clients')} AS programmeName, parentName, contactNumber, childName, childAge, startDate, planDays,
  sessionsAttended, sessionsRemaining, status, notes, createdAt, updatedAt, sessionDates,
  gender, parentInstagramId, paidAmount / 100.0 AS paidAmount`;

function clientOutput(row) {
  return { ...row, sessionDates: JSON.parse(row.sessionDates) };
}

function scheduleQuery(db, dates) {
  return db.prepare(`SELECT s.sessionDate, c.clientId, c.childName, c.parentName, c.contactNumber, c.gender, c.programmeId, c.programmeDescription, ${programmeLabel('c')} AS programmeName,
    COALESCE(a.status, 'Pending') AS attendanceStatus
    FROM session_dates s JOIN clients c ON c.clientId = s.clientId
    LEFT JOIN attendance a ON a.clientId = s.clientId AND a.attendanceDate = s.sessionDate
    WHERE s.sessionDate BETWEEN ? AND ? AND c.status <> 'Inactive' AND (c.sessionsRemaining>0 OR a.status='Present')
    ORDER BY s.sessionDate, c.childName COLLATE NOCASE, c.clientId`).bind(dates[0], dates.at(-1));
}

function shapeSchedule(dates, rows) {
  const buckets = new Map(dates.map(date => [date, []]));
  for (const { sessionDate, ...client } of rows) buckets.get(sessionDate).push(client);
  return dates.map(date => ({ date, count: buckets.get(date).length, clients: buckets.get(date) }));
}

async function getDashboard(db, start) {
  const dateKey = today();
  const dates = scheduleRange(start || dateKey, 7);
  await prepareDirectory(db);
  const [students, programmes, clients, schedule, todayCount] = await db.batch([
    db.prepare('SELECT studentId,childName,childAge,gender,parentName,contactNumber,parentInstagramId,createdAt FROM students ORDER BY createdAt DESC, studentId DESC'),
    db.prepare(`SELECT * FROM programmes ORDER BY programmeId='others', name COLLATE NOCASE`),
    db.prepare(`SELECT clientId,studentId,programmeId,programmeDescription,status,planDays,sessionsRemaining,sessionsAttended,startDate,
      (SELECT min(sessionDate) FROM session_dates s WHERE s.clientId=clients.clientId AND sessionDate>=?
        AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.clientId=s.clientId AND a.attendanceDate=s.sessionDate)) AS nextDate,
      COALESCE((SELECT sum(amount)/100.0 FROM payments t WHERE t.clientId=clients.clientId), paidAmount/100.0) AS totalPaid
      FROM clients ORDER BY createdAt DESC,clientId DESC`).bind(dateKey),
    scheduleQuery(db, dates),
    db.prepare(`SELECT COUNT(*) AS count FROM session_dates s JOIN clients c ON c.clientId = s.clientId
      LEFT JOIN attendance a ON a.clientId=c.clientId AND a.attendanceDate=s.sessionDate
      WHERE s.sessionDate = ? AND c.status <> 'Inactive' AND (c.sessionsRemaining>0 OR a.status='Present')`).bind(dateKey)
  ]);
  const summary = { totalClients: students.results.length, activeClients: 0, sessionsToday: todayCount.results[0].count, lowSessions: 0 };
  for (const client of clients.results) {
    if (client.status === 'Active') {
      summary.activeClients++;
      if (client.sessionsRemaining <= 2) summary.lowSessions++;
    }
  }
  return ok('', { students: students.results, programmes: programmes.results, clients: clients.results, summary, schedule: shapeSchedule(dates, schedule.results) });
}

async function getSessionSchedule(db, start, length) {
  const dates = scheduleRange(start, length);
  const { results } = await scheduleQuery(db, dates).all();
  return ok('', { schedule: shapeSchedule(dates, results) });
}

async function getClientDetails(db, clientId) {
  const id = required(clientId, 'Client ID');
  const [client, attendance] = await db.batch([
    db.prepare(`SELECT ${clientFields} FROM clients WHERE clientId = ?`).bind(id),
    db.prepare('SELECT * FROM attendance WHERE clientId = ? ORDER BY attendanceDate DESC, recordedAt DESC').bind(id)
  ]);
  if (!client.results.length) throw new InputError('Client record not found.');
  return ok('', { client: clientOutput(client.results[0]), attendance: attendance.results });
}

async function saveStudent(db, payload = {}) {
  const c = studentInput(payload);
  const editing = !!payload.studentId;
  const id = editing ? required(payload.studentId, 'Student') : 'S-' + crypto.randomUUID();
  const fields = [c.childName, c.childName.toLowerCase(), c.childAge, c.gender, c.parentName,
    c.contactNumber, c.contactNumber, c.parentInstagramId];
  const unique = `NOT EXISTS (SELECT 1 FROM students WHERE childNameKey=? AND contactKey=? AND studentId<>?)`;
  const check = [fields[1], c.contactNumber, id];
  const now = new Date().toISOString();
  const set = `childName=?,childNameKey=?,childAge=?,gender=?,parentName=?,contactNumber=?,contactKey=?,parentInstagramId=?`;
  const batch = editing ? [
    db.prepare(`UPDATE students SET ${set} WHERE studentId=? AND ${unique} RETURNING studentId`)
      .bind(...fields,id,...check),
  ] : [
    db.prepare(`INSERT INTO students SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${unique} RETURNING studentId`)
      .bind(id,...fields,now,...check)
  ];
  const [saved] = await db.batch(batch);
  if (!saved.results.length) throw new InputError('Check the directory. This student and contact already exist or the profile is unavailable.');
  return ok(editing ? 'Profile updated' : 'Student added', { studentId: id });
}

async function saveProgramme(db, payload = {}) {
  const id = payload.programmeId ? required(payload.programmeId, 'Programme') : 'P-' + crypto.randomUUID();
  const name = required(payload.name, 'Programme name', 80);
  if (id === 'others' || name.toLowerCase() === 'others') throw new InputError('Others is reserved for one-off activities.');
  const age = value => {
    if (!text(value)) return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 25) throw new InputError('Use ages between 0 and 25 years.');
    return n;
  };
  const min = age(payload.minAge), max = age(payload.maxAge);
  if (min !== null && max !== null && min > max) throw new InputError('Minimum age exceeds maximum age.');
  const active = Number(payload.active !== false);
  const saved = await (payload.programmeId
    ? db.prepare('UPDATE programmes SET name=?,minAge=?,maxAge=?,active=? WHERE programmeId=? RETURNING programmeId')
        .bind(name,min,max,active,id)
    : db.prepare('INSERT INTO programmes VALUES (?,?,?,?,?) RETURNING programmeId').bind(id,name,min,max,active)).first();
  if (!saved) throw new InputError('Programme unavailable.');
  return ok('Programme saved', saved);
}

async function enrolStudent(db, payload = {}) {
  const id = required(payload.studentId, 'Student');
  const programme = required(payload.programmeId, 'Programme');
  const dates = sessionDates(payload.sessionDates);
  const paid = text(payload.paidAmount) ? cents(payload.paidAmount) : null;
  const now = new Date().toISOString(), day = today();
  const prefix = 'ST-' + day.slice(0,4) + '-';
  const key = crypto.randomUUID();
  const batch = [db.prepare(`INSERT INTO clients (clientId,parentName,contactNumber,childName,childNameKey,contactKey,
    childAge,startDate,planDays,status,notes,createdAt,updatedAt,sessionDates,gender,parentInstagramId,
    paidAmount,registrationKey,studentId,programmeId,programmeDescription)
    SELECT ? || printf('%04d', COALESCE((SELECT max(CAST(substr(clientId,9) AS INTEGER))
      FROM clients WHERE clientId>=? AND clientId<?),0)+1),
      s.parentName,s.contactNumber,s.childName,s.childNameKey,s.contactKey,s.childAge,?,?,'Active',?,?,?,?,s.gender,
      s.parentInstagramId,?,?,s.studentId,p.programmeId,?
    FROM students s JOIN programmes p ON p.programmeId=? AND p.active=1
    WHERE s.studentId=? RETURNING clientId`).bind(prefix,prefix,prefix.slice(0,-1)+'.',dates[0],dates.length,
      text(payload.notes,1000),now,now,JSON.stringify(dates),paid,key,description(programme,payload.programmeDescription),programme,id)];
  if (paid !== null) batch.push(db.prepare(`INSERT INTO payments SELECT ?,?,clientId,parentName,childName,
    paidAmount,'Initial payment',? FROM clients WHERE registrationKey=?`).bind('PM-'+key,date(payload.paymentDate || day),now,key));
  const [saved] = await db.batch(batch);
  if (!saved.results.length) throw new InputError('Select a student and an open programme.');
  return ok('Enrolment saved', saved.results[0]);
}

async function assignProgramme(db, payload = {}) {
  const result = await db.prepare(`UPDATE clients SET programmeId=?,programmeDescription=?,updatedAt=? WHERE clientId=? AND programmeId IS NULL
    AND EXISTS (SELECT 1 FROM programmes WHERE programmeId=? AND active=1) RETURNING clientId`)
    .bind(required(payload.programmeId,'Programme'),description(payload.programmeId,payload.programmeDescription),new Date().toISOString(),required(payload.clientId,'Plan'),payload.programmeId).first();
  if (!result) throw new InputError('This plan is already assigned or the programme is closed.');
  return ok('Programme assigned', result);
}

async function updateClient(db, payload = {}) {
  const dates = sessionDates(payload.sessionDates);
  const id = required(payload.clientId,'Plan');
  const details = text(payload.programmeDescription,80);
  const saved = await db.prepare(`UPDATE clients SET
    programmeDescription=CASE WHEN programmeId='others' THEN ? ELSE '' END,
    startDate=?,planDays=?,notes=?,updatedAt=?,sessionDates=?,
    status=CASE WHEN status='Inactive' THEN status WHEN sessionsAttended=? THEN 'Completed' ELSE 'Active' END
    WHERE clientId=? AND sessionsAttended<=? AND updatedAt=?
    AND (programmeId IS NOT 'others' OR ? <> '')
    AND NOT EXISTS (SELECT 1 FROM attendance a JOIN session_dates s
      ON s.clientId=a.clientId AND s.sessionDate=a.attendanceDate
      WHERE a.clientId=? AND s.sessionDate NOT IN (SELECT value FROM json_each(?)))
    RETURNING clientId`).bind(details,dates[0],dates.length,text(payload.notes,1000),new Date().toISOString(),
      JSON.stringify(dates),dates.length,id,dates.length,required(payload.updatedAt,'Plan version'),details,id,JSON.stringify(dates)).first();
  if (!saved) throw new InputError('Keep recorded dates and attended sessions. Refresh if the plan has changed.');
  return ok('Plan updated', saved);
}


async function markAttendance(db, payload = {}) {
  const id = required(payload.clientId, 'Client');
  const day = date(payload.attendanceDate);
  const [existing, record, updated] = await db.batch([
    db.prepare('SELECT status, sessionsRemaining FROM clients WHERE clientId = ?').bind(id),
    db.prepare(`INSERT INTO attendance SELECT ?, clientId, parentName, childName, ?, ?, ?, 'Present'
      FROM clients WHERE clientId = ? AND status = 'Active' AND sessionsRemaining > 0
      ON CONFLICT (clientId, attendanceDate) DO UPDATE SET notes = excluded.notes,
        recordedAt = excluded.recordedAt, status = excluded.status WHERE attendance.status <> 'Present'
      RETURNING attendanceId`).bind('AT-' + crypto.randomUUID(), day, text(payload.notes, 1000), new Date().toISOString(), id),
    db.prepare('SELECT status, sessionsRemaining FROM clients WHERE clientId = ?').bind(id)
  ]);
  const client = existing.results[0];
  if (!client) throw new InputError('Client record not found.');
  if (client.status === 'Inactive') throw new InputError('This client is inactive. Change the status before recording attendance.');
  if (record.results.length) {
    const state = updated.results[0];
    return ok(state.sessionsRemaining ? 'Attendance recorded' : 'Attendance recorded. Plan Completed', { ...record.results[0], ...state });
  }
  if (client.status === 'Completed' || client.sessionsRemaining <= 0) {
    return { success: false, code: 'PLAN_COMPLETED', message: 'This plan has been completed' };
  }
  return { success: false, code: 'DUPLICATE_ATTENDANCE', message: "This child's attendance has already been recorded today" };
}

async function saveDailyAttendance(db, payload = {}) {
  const day = date(payload.attendanceDate);
  const ids = payload.rosterIds;
  const present = payload.presentClientIds;
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
      !Array.isArray(present) || new Set(present).size !== present.length ||
      present.some(id=>!ids.includes(id))) throw new InputError('Check the attendance selection.');
  const programme = payload.programmeId === null ? null : required(payload.programmeId, 'Programme');
  const saved = await db.prepare(`WITH roster AS (
      SELECT c.clientId,c.parentName,c.childName FROM session_dates s JOIN clients c USING (clientId)
      WHERE sessionDate=? AND c.status<>'Inactive' AND c.programmeId IS ? AND c.programmeDescription=?
        AND (c.sessionsRemaining>0 OR EXISTS (SELECT 1 FROM attendance a
          WHERE a.clientId=c.clientId AND a.attendanceDate=s.sessionDate AND a.status='Present'))
    ), present AS (SELECT value AS clientId FROM json_each(?))
    INSERT INTO attendance
      SELECT 'AT-' || lower(hex(randomblob(16))), roster.clientId,parentName,childName,?,'Daily roster',?,
        CASE WHEN present.clientId IS NULL THEN 'Absent' ELSE 'Present' END
      FROM roster LEFT JOIN present USING (clientId)
      WHERE (SELECT count(*) FROM roster)=?
        AND NOT EXISTS (SELECT value FROM json_each(?) EXCEPT SELECT clientId FROM roster)
      ON CONFLICT (clientId, attendanceDate) DO UPDATE SET
        notes=CASE WHEN attendance.status<>excluded.status THEN excluded.notes ELSE attendance.notes END,
        recordedAt=CASE WHEN attendance.status<>excluded.status THEN excluded.recordedAt ELSE attendance.recordedAt END,
        status=excluded.status RETURNING clientId`)
    .bind(day,programme,description(programme,payload.programmeDescription),JSON.stringify(present),day,new Date().toISOString(),ids.length,JSON.stringify(ids)).all();
  if (!saved.results.length) throw new InputError('The roster has changed. Refresh the schedule before saving.');
  return ok('Attendance saved for ' + day, { presentCount: present.length, absentCount: ids.length - present.length });
}

async function undoAttendance(db, attendanceId) {
  const result = await db.prepare('DELETE FROM attendance WHERE attendanceId = ? RETURNING attendanceId')
    .bind(required(attendanceId, 'Attendance ID')).first();
  if (!result) throw new InputError('Attendance entry not found.');
  return ok('Attendance entry removed and session totals updated');
}

async function extendPlan(db, payload = {}) {
  const id = required(payload.clientId, 'Client');
  const dates = sessionDates(payload.sessionDates);
  const [existing, result] = await db.batch([
    db.prepare('SELECT 1 FROM clients WHERE clientId = ?').bind(id),
    db.prepare(`WITH new_dates AS (
      SELECT value AS day FROM json_each(?) EXCEPT SELECT sessionDate FROM session_dates WHERE clientId = ?
    ), all_dates AS (
      SELECT day FROM new_dates UNION SELECT sessionDate FROM session_dates WHERE clientId = ? ORDER BY 1
    )
    UPDATE clients SET planDays = planDays + (SELECT count(*) FROM new_dates),
      sessionDates = (SELECT json_group_array(day) FROM all_dates),
      status = CASE WHEN status = 'Inactive' THEN status ELSE 'Active' END, updatedAt = ?
    WHERE clientId = ? AND EXISTS (SELECT 1 FROM new_dates)
    RETURNING planDays, sessionsRemaining, status, sessionDates`)
      .bind(JSON.stringify(dates), id, id, new Date().toISOString(), id)
  ]);
  if (!existing.results.length) throw new InputError('Client record not found.');
  if (!result.results.length) throw new InputError('All selected dates are already in this plan.');
  return ok('Session dates added successfully', clientOutput(result.results[0]));
}

async function updateClientStatus(db, clientId, status) {
  const id = required(clientId, 'Client ID');
  if (!['Active', 'Completed', 'Inactive'].includes(status)) throw new InputError('Invalid client status.');
  const [existing, result] = await db.batch([
    db.prepare('SELECT 1 FROM clients WHERE clientId = ?').bind(id),
    db.prepare(`UPDATE clients SET status = ?, updatedAt = ? WHERE clientId = ?
      AND (? <> 'Active' OR sessionsRemaining > 0) RETURNING status`).bind(status, new Date().toISOString(), id, status)
  ]);
  if (!existing.results.length) throw new InputError('Client record not found.');
  if (!result.results.length) throw new InputError('Extend the completed plan before marking this client Active.');
  return ok('Client status updated', result.results[0]);
}

async function finance(db, start, end, includeClients) {
  start = date(start);
  end = date(end);
  if (start > end) throw new InputError('Start date cannot be after end date.');
  const statements = [
    db.prepare(`SELECT payments.*, ${programmeLabel('c')} AS programmeName
      FROM payments LEFT JOIN clients c USING (clientId)
      WHERE paymentDate BETWEEN ? AND ? ORDER BY paymentDate DESC, payments.createdAt DESC`).bind(start, end),
    db.prepare('SELECT * FROM expenses WHERE expenseDate BETWEEN ? AND ? ORDER BY expenseDate DESC, createdAt DESC').bind(start, end)
  ];
  if (includeClients) statements.push(db.prepare(`SELECT clientId, parentName, childName, ${programmeLabel('c')} AS programmeName,
    startDate FROM clients c ORDER BY childName COLLATE NOCASE, startDate DESC`));
  const [payments, expenses, clients] = await db.batch(statements);
  const income = payments.results.reduce((total, item) => total + item.amount, 0);
  const outgoing = expenses.results.reduce((total, item) => total + item.amount, 0);
  const toCurrency = ({ amount, ...item }) => ({ ...item, amount: amount / 100 });
  return ok('', {
    payments: payments.results.map(toCurrency),
    expenses: expenses.results.map(toCurrency),
    summary: { income: income / 100, outgoing: outgoing / 100, profit: (income - outgoing) / 100 },
    ...(clients ? { clients: clients.results } : {})
  });
}

function getFinanceReport(db, start, end) {
  return finance(db, start, end, false);
}

function getFinancePage(db, start, end) {
  return finance(db, start, end, true);
}

async function addPayment(db, payload = {}) {
  const result = await db.prepare(`INSERT INTO payments SELECT ?, ?, clientId, parentName, childName, ?, ?, ?
    FROM clients WHERE clientId = ? RETURNING paymentId`)
    .bind('PM-' + crypto.randomUUID(), date(payload.paymentDate), cents(payload.amount),
      text(payload.notes, 1000), new Date().toISOString(), required(payload.clientId, 'Client')).first();
  if (!result) throw new InputError('Client record not found.');
  return ok('Payment recorded successfully.');
}

async function addExpense(db, payload = {}) {
  await db.prepare('INSERT INTO expenses VALUES (?, ?, ?, ?, ?, ?)')
    .bind('EX-' + crypto.randomUUID(), date(payload.expenseDate), required(payload.description, 'Expense description', 200),
      cents(payload.amount), text(payload.notes, 1000), new Date().toISOString()).run();
  return ok('Expense recorded successfully.');
}

async function getAllowedUsers(db) {
  const { results } = await db.prepare('SELECT email, name, role, active, owner FROM studio_users ORDER BY name COLLATE NOCASE').all();
  return ok('', { users: results });
}

async function saveAllowedUser(db, payload = {}) {
  const email = required(payload.email, 'Email', 254).toLowerCase();
  const name = required(payload.name, 'Name', 150);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InputError('Enter a valid email address.');
  if (!['Admin', 'Teacher'].includes(payload.role)) throw new InputError('Select a valid role.');
  const result = await db.prepare(`INSERT INTO studio_users (email, name, role, active) VALUES (?, ?, ?, ?)
    ON CONFLICT (email) DO UPDATE SET name = excluded.name, role = excluded.role, active = excluded.active
    WHERE studio_users.owner = 0 RETURNING email`).bind(email, name, payload.role, Number(payload.active === true)).first();
  if (!result) throw new InputError('The site owner’s access is managed by ChatGPT Sites.');
  return ok('Studio access saved.');
}
