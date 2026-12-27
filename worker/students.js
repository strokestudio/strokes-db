const defaults = [
  ['messy', 'Messy Play', 0.25, 2],
  ['toddler', 'Mom & Toddler', 2, 4],
  ['house', 'Montessori House', 3.5, 6],
  ['art', 'Art Studio', null, null],
  ['phonics', 'Phonics', null, null],
  ['after', 'After-School Club', 6, 12],
  ['diaries', 'Weekend Diaries', null, null],
  ['worlds', 'Little Worlds', 2.5, 6]
];

const additions = [
  ['winter-camp', 'Winter Camp', null, null],
  ['others', 'Others', null, null]
];

// Preserve every legacy plan ID and its ledger. Never merge profiles by name.
export async function prepareDirectory(db) {
  const pending = await db.prepare(`SELECT
    NOT EXISTS (SELECT 1 FROM programmes) AS seed,
    NOT EXISTS (SELECT 1 FROM programmes WHERE programmeId='winter-camp' OR name='Winter Camp')
      OR NOT EXISTS (SELECT 1 FROM programmes WHERE programmeId='others') AS additions,
    EXISTS (SELECT 1 FROM clients WHERE studentId IS NULL) AS legacy`).first();
  const batch = [];
  if (pending.seed || pending.additions) batch.push(db.prepare(`INSERT OR IGNORE INTO programmes(programmeId,name,minAge,maxAge)
    SELECT json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]') FROM json_each(?)`).bind(JSON.stringify(pending.seed ? [...defaults, ...additions] : additions)));
  if (pending.legacy) batch.push(
    db.prepare(`INSERT INTO students
      SELECT clientId,childName,childNameKey,childAge,gender,parentName,contactNumber,contactKey,parentInstagramId,createdAt
      FROM clients WHERE studentId IS NULL`),
    db.prepare('UPDATE clients SET studentId = clientId WHERE studentId IS NULL')
  );
  if (batch.length) await db.batch(batch);
}
