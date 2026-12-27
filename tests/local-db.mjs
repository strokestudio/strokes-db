import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

// D1 subset used by the studio. Testing and local preview only.
export function localDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const file of readdirSync('dist/drizzle').filter(f=>f.endsWith('.sql')).sort()) {
    db.exec(readFileSync('dist/drizzle/'+file,'utf8'));
  }
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      let args = [];
      return {
        bind(...values) { args=values; return this; },
        first() { return statement.get(...args) ?? null; },
        all() { return {results:statement.all(...args)}; },
        run() { return statement.run(...args); }
      };
    },
    batch(statements) {
      db.exec('BEGIN');
      try {
        const results=statements.map(s=>s.all());
        db.exec('COMMIT');
        return results;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }
  };
}
