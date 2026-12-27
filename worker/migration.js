const fields = {
  clients: ['clientId', 'parentName', 'contactNumber', 'childName', 'childAge', 'startDate', 'planDays',
    'sessionsAttended', 'status', 'notes', 'createdAt', 'updatedAt', 'sessionDates', 'gender', 'parentInstagramId', 'paidAmount'],
  attendance: ['attendanceId', 'clientId', 'parentName', 'childName', 'attendanceDate', 'notes', 'recordedAt', 'status'],
  payments: ['paymentId', 'paymentDate', 'clientId', 'parentName', 'childName', 'amount', 'notes', 'createdAt'],
  expenses: ['expenseId', 'expenseDate', 'description', 'amount', 'notes', 'createdAt'],
  users: ['email', 'name', 'role', 'active']
};

const columns = {
  clients: [...fields.clients, 'childNameKey', 'contactKey'],
  attendance: fields.attendance,
  payments: fields.payments,
  expenses: fields.expenses,
  users: fields.users
};

function invalid(message) {
  return { success: false, message };
}

function normalize(data) {
  if (data?.format !== 'strokes-sheet-v1' || Object.keys(fields).some(key => !Array.isArray(data[key]))) {
    throw new Error('Choose a Strokes Google Sheets export.');
  }
  const snapshot = { format: data.format };
  for (const [table, names] of Object.entries(fields)) {
    snapshot[table] = data[table].map(row => {
      if (!row || names.some(name => !Object.hasOwn(row, name))) throw new Error('A row in the export is missing required fields.');
      return Object.fromEntries(names.map(name => [name, row[name]]));
    });
  }
  const clientIds = new Set();
  for (const client of snapshot.clients) {
    if (typeof client.clientId !== 'string' || !client.clientId || clientIds.has(client.clientId)) {
      throw new Error('The export has missing or duplicate client IDs.');
    }
    if (typeof client.childName !== 'string' || typeof client.contactNumber !== 'string' ||
        !Number.isInteger(client.planDays) || client.planDays < 0 ||
        !Number.isInteger(client.sessionsAttended) || client.sessionsAttended < 0 ||
        !['Active', 'Completed', 'Inactive'].includes(client.status) ||
        !Array.isArray(client.sessionDates) || client.sessionDates.some(day => typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day))) {
      throw new Error('The export contains an invalid client record.');
    }
    clientIds.add(client.clientId);
    client.sessionDates = [...new Set(client.sessionDates)].sort();
  }
  const attendanceKeys = new Set();
  for (const row of snapshot.attendance) {
    const key = JSON.stringify([row.clientId, row.attendanceDate]);
    if (!clientIds.has(row.clientId) || attendanceKeys.has(key)) {
      throw new Error('The export has duplicate daily attendance or attendance linked to a missing client.');
    }
    attendanceKeys.add(key);
  }
  return snapshot;
}

function batches(rows) {
  const result = [];
  for (let offset = 0; offset < rows.length; offset += 200) result.push(rows.slice(offset, offset + 200));
  return result;
}

function iso(value) {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value ?? '')
    ? new Date(value + '+05:00').toISOString()
    : value;
}

function money(value) {
  const amount = Math.round(Number(value) * 100);
  if (!Number.isSafeInteger(amount)) throw new Error('The export contains an invalid payment or expense amount.');
  return amount;
}

function toSqlRows(snapshot) {
  return {
    clients: snapshot.clients.map(client => ({
      ...client,
      createdAt: iso(client.createdAt),
      updatedAt: iso(client.updatedAt),
      sessionDates: JSON.stringify(client.sessionDates),
      paidAmount: client.paidAmount === null ? null : money(client.paidAmount),
      childNameKey: client.childName.trim().toLowerCase(),
      contactKey: client.contactNumber.replace(/\D/g, '').replace(/^0092/, '92').replace(/^0?(3\d{9})$/, '92$1')
    })),
    attendance: snapshot.attendance.map(row => ({ ...row, recordedAt: iso(row.recordedAt) })),
    payments: snapshot.payments.map(row => ({ ...row, amount: money(row.amount), createdAt: iso(row.createdAt) })),
    expenses: snapshot.expenses.map(row => ({ ...row, amount: money(row.amount), createdAt: iso(row.createdAt) })),
    users: snapshot.users.map(row => ({ ...row, email: row.email.trim().toLowerCase(), active: row.active === true ? 1 : 0 }))
  };
}

export async function importSheet(db, bucket, data) {
  let snapshot;
  let rows;
  let bytes;
  try {
    snapshot = normalize(data);
    bytes = new TextEncoder().encode(JSON.stringify(snapshot));
    if (bytes.length > 2_000_000) return invalid('This export is too large for the studio importer.');
    rows = toSqlRows(snapshot);
  } catch (error) {
    return invalid(error.message);
  }
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  const lookup = db.prepare('SELECT digest FROM sheet_import WHERE id = 1');
  const previous = await lookup.first();
  if (previous && previous.digest !== digest) return invalid('This studio already imported a different spreadsheet export.');

  if (!previous) {
    const statements = [db.prepare('INSERT INTO sheet_import VALUES (1, ?, ?)').bind(digest, new Date().toISOString())];
    for (const [table, names] of Object.entries(columns)) {
      const destination = table === 'users' ? 'studio_users' : table;
      const select = names.map(name => `json_extract(value, '$.${name}')`).join(', ');
      for (const chunk of batches(rows[table])) {
        statements.push(db.prepare(`INSERT INTO ${destination} (${names.join(', ')})
          SELECT ${select} FROM json_each(?) WHERE 1 ${table === 'users' ? 'ON CONFLICT (email) DO NOTHING' : ''}`)
          .bind(JSON.stringify(chunk)));
      }
    }
    // Restore the legacy totals after attendance triggers have processed the imported history.
    for (const chunk of batches(rows.clients)) {
      const totals = chunk.map(({ clientId, sessionsAttended, status, updatedAt }) => [clientId, sessionsAttended, status, updatedAt]);
      statements.push(db.prepare(`WITH totals AS (SELECT value FROM json_each(?))
        UPDATE clients SET sessionsAttended = json_extract(totals.value, '$[1]'), status = json_extract(totals.value, '$[2]'),
          updatedAt = json_extract(totals.value, '$[3]') FROM totals WHERE clientId = json_extract(totals.value, '$[0]')`)
        .bind(JSON.stringify(totals)));
    }
    try {
      await db.batch(statements);
    } catch (error) {
      if ((await lookup.first())?.digest !== digest) {
        if (String(error.message).includes('sheet_import_requires_empty_studio')) {
          return invalid('Import requires an empty studio. Existing records were kept.');
        }
        return invalid('The spreadsheet could not be imported. Check the export for inconsistent or duplicate records.');
      }
    }
  }

  try {
    await bucket.put('sheets-imports/' + digest + '.json', bytes, { httpMetadata: { contentType: 'application/json' } });
  } catch {
    return invalid('The records were imported. Upload the same export again to finish saving its R2 backup.');
  }
  const counts = Object.entries(snapshot).filter(([, value]) => Array.isArray(value))
    .map(([table, value]) => `${value.length} ${table}`).join(', ');
  return { success: true, message: 'Imported ' + counts + '. The source snapshot was saved to R2.' };
}
