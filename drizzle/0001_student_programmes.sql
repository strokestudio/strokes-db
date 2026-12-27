CREATE TABLE students (
  studentId TEXT PRIMARY KEY,
  childName TEXT NOT NULL,
  childNameKey TEXT NOT NULL,
  childAge REAL NOT NULL,
  gender TEXT NOT NULL,
  parentName TEXT NOT NULL,
  contactNumber TEXT NOT NULL,
  contactKey TEXT NOT NULL,
  parentInstagramId TEXT NOT NULL,
  createdAt TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE INDEX students_lookup ON students(childNameKey, contactKey);
--> statement-breakpoint
CREATE TABLE programmes (
  programmeId TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  minAge REAL, maxAge REAL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
) STRICT;
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN studentId TEXT REFERENCES students(studentId);
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN programmeId TEXT REFERENCES programmes(programmeId);
--> statement-breakpoint
CREATE INDEX plans_by_student ON clients(studentId, createdAt DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX active_programme ON clients(studentId, programmeId) WHERE status = 'Active';
--> statement-breakpoint
CREATE INDEX plans_by_programme ON clients(programmeId, status);
--> statement-breakpoint
CREATE INDEX payments_by_plan ON payments(clientId, amount);
--> statement-breakpoint
CREATE TRIGGER sync_student AFTER UPDATE ON students
BEGIN
  UPDATE clients SET childName=NEW.childName, childNameKey=NEW.childNameKey, childAge=NEW.childAge,
    gender=NEW.gender, parentName=NEW.parentName, contactNumber=NEW.contactNumber, contactKey=NEW.contactKey,
    parentInstagramId=NEW.parentInstagramId, updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE studentId=NEW.studentId;
END;
