CREATE TABLE clients (
  clientId TEXT PRIMARY KEY,
  parentName TEXT NOT NULL,
  contactNumber TEXT NOT NULL,
  childName TEXT NOT NULL,
  childNameKey TEXT NOT NULL,
  contactKey TEXT NOT NULL,
  childAge REAL NOT NULL,
  startDate TEXT NOT NULL,
  planDays INTEGER NOT NULL CHECK (planDays >= 0),
  sessionsAttended INTEGER NOT NULL DEFAULT 0 CHECK (sessionsAttended >= 0),
  sessionsRemaining INTEGER GENERATED ALWAYS AS (max(0, planDays - sessionsAttended)) VIRTUAL,
  status TEXT NOT NULL CHECK (status IN ('Active', 'Completed', 'Inactive')),
  notes TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  sessionDates TEXT NOT NULL CHECK (json_valid(sessionDates)),
  gender TEXT NOT NULL,
  parentInstagramId TEXT NOT NULL,
  paidAmount INTEGER,
  registrationKey TEXT UNIQUE
) STRICT;
--> statement-breakpoint
CREATE INDEX clients_duplicate ON clients(childNameKey, contactKey);
--> statement-breakpoint
CREATE INDEX clients_created ON clients(createdAt DESC, clientId DESC);
--> statement-breakpoint
CREATE TABLE session_dates (
  clientId TEXT NOT NULL REFERENCES clients(clientId),
  sessionDate TEXT NOT NULL,
  PRIMARY KEY (clientId, sessionDate)
) STRICT;
--> statement-breakpoint
CREATE INDEX session_dates_date ON session_dates(sessionDate, clientId);
--> statement-breakpoint
CREATE TRIGGER client_schedule_insert AFTER INSERT ON clients
BEGIN
  INSERT INTO session_dates SELECT NEW.clientId, value FROM json_each(NEW.sessionDates);
END;
--> statement-breakpoint
CREATE TRIGGER client_schedule_update AFTER UPDATE OF sessionDates ON clients
WHEN NEW.sessionDates <> OLD.sessionDates
BEGIN
  DELETE FROM session_dates WHERE clientId = NEW.clientId;
  INSERT INTO session_dates SELECT NEW.clientId, value FROM json_each(NEW.sessionDates);
END;
--> statement-breakpoint
CREATE TABLE attendance (
  attendanceId TEXT PRIMARY KEY,
  clientId TEXT NOT NULL REFERENCES clients(clientId),
  parentName TEXT NOT NULL,
  childName TEXT NOT NULL,
  attendanceDate TEXT NOT NULL,
  notes TEXT NOT NULL,
  recordedAt TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('Present', 'Absent')),
  UNIQUE (clientId, attendanceDate)
) STRICT;
--> statement-breakpoint
CREATE TRIGGER attendance_present_insert AFTER INSERT ON attendance
WHEN NEW.status = 'Present'
BEGIN
  UPDATE clients SET sessionsAttended = sessionsAttended + 1,
    status = CASE WHEN status = 'Inactive' THEN status WHEN sessionsRemaining <= 1 THEN 'Completed' ELSE 'Active' END,
    updatedAt = NEW.recordedAt WHERE clientId = NEW.clientId;
END;
--> statement-breakpoint
CREATE TRIGGER attendance_status_update AFTER UPDATE OF status ON attendance
WHEN NEW.status <> OLD.status
BEGIN
  UPDATE clients
    SET sessionsAttended = max(0, sessionsAttended + CASE WHEN NEW.status = 'Present' THEN 1 ELSE -1 END),
    status = CASE WHEN status = 'Inactive' THEN status
      WHEN max(0, sessionsAttended + CASE WHEN NEW.status = 'Present' THEN 1 ELSE -1 END) >= planDays THEN 'Completed'
      ELSE 'Active' END,
    updatedAt = NEW.recordedAt WHERE clientId = NEW.clientId;
END;
--> statement-breakpoint
CREATE TRIGGER attendance_present_delete AFTER DELETE ON attendance
WHEN OLD.status = 'Present'
BEGIN
  UPDATE clients SET sessionsAttended = max(0, sessionsAttended - 1),
    status = CASE WHEN status = 'Inactive' THEN status WHEN max(0, sessionsAttended - 1) >= planDays THEN 'Completed' ELSE 'Active' END,
    updatedAt = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE clientId = OLD.clientId;
END;
--> statement-breakpoint
CREATE TABLE payments (
  paymentId TEXT PRIMARY KEY,
  paymentDate TEXT NOT NULL,
  clientId TEXT NOT NULL,
  parentName TEXT NOT NULL,
  childName TEXT NOT NULL,
  amount INTEGER NOT NULL,
  notes TEXT NOT NULL,
  createdAt TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE INDEX payments_date ON payments(paymentDate DESC, createdAt DESC);
--> statement-breakpoint
CREATE TABLE expenses (
  expenseId TEXT PRIMARY KEY,
  expenseDate TEXT NOT NULL,
  description TEXT NOT NULL,
  amount INTEGER NOT NULL,
  notes TEXT NOT NULL,
  createdAt TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE INDEX expenses_date ON expenses(expenseDate DESC, createdAt DESC);
--> statement-breakpoint
CREATE TABLE studio_users (
  email TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('Admin', 'Teacher')),
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  owner INTEGER NOT NULL DEFAULT 0 CHECK (owner IN (0, 1))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX studio_owner ON studio_users(owner) WHERE owner = 1;
--> statement-breakpoint
CREATE TABLE sheet_import (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  digest TEXT NOT NULL,
  importedAt TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE TRIGGER sheet_import_requires_empty_studio BEFORE INSERT ON sheet_import
WHEN EXISTS (SELECT 1 FROM clients) OR EXISTS (SELECT 1 FROM payments) OR EXISTS (SELECT 1 FROM expenses)
BEGIN
  SELECT RAISE(ABORT, 'sheet_import_requires_empty_studio');
END;
