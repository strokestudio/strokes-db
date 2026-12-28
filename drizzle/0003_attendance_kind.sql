ALTER TABLE attendance ADD COLUMN sessionKind TEXT NOT NULL DEFAULT 'Regular'
  CHECK (sessionKind IN ('Regular','Makeup','Leave'));
--> statement-breakpoint
CREATE INDEX attendance_month ON attendance(attendanceDate, clientId);
