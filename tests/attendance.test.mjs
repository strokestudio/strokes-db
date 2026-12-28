import {test} from 'node:test';
import assert from 'node:assert/strict';
import {localDb} from './local-db.mjs';
import worker from '../dist/server/index.js';

const day='2026-12-28', extra='2027-01-02';
async function studio() {
  const env={DB:localDb(),STUDIO_OWNER_EMAIL:'admin@example.test'};
  const call=async (operation,...args)=>{
    const response=await worker.fetch(new Request('https://example.test/api/studio',{
      method:'POST',headers:{'content-type':'application/json','oai-authenticated-user-id':'test',
        'oai-authenticated-user-email':env.STUDIO_OWNER_EMAIL},body:JSON.stringify({operation,args})
    }),env);
    assert.notEqual(response.status,500,operation);
    return response.json();
  };
  const ok=async (...args)=>{const r=await call(...args);assert.equal(r.success,true,r.message);return r;};
  await ok('getStudio',day);
  const plans=[];
  for(const name of ['Child A','Child B']){
    const {studentId}=await ok('saveStudent',{childName:name,childAge:5,contactNumber:'03000000000',parentName:'Test'});
    plans.push((await ok('enrolStudent',{studentId,programmeId:'art',sessionDates:[day]})).clientId);
  }
  return {plans,call,ok};
}

test('leave, unscheduled makeup, corrections, duplicate protection and undo preserve balances',async()=>{
  const {plans:[clientId],call,ok}=await studio();
  const mark={clientId,attendanceDate:day,status:'Leave',notes:'Excused'};
  await ok('saveAttendance',mark);
  const details=()=>ok('getClientDetails',clientId);
  assert.equal((await details()).client.sessionsRemaining,1);
  assert.equal((await call('saveAttendance',{...mark,status:'Present'})).success,false);
  const visit={clientId,attendanceDate:extra,status:'Makeup',notes:'Replacement'};
  await ok('saveAttendance',visit);
  let result=await details();
  assert.deepEqual(result.attendance.map(a=>a.status),['Makeup','Leave']);
  assert.equal(result.client.status,'Completed');
  const row=(await ok('getSessionSchedule',extra,1)).schedule[0].clients[0];
  assert.equal(row.scheduled,0);
  assert.equal(row.attendanceStatus,'Makeup');
  assert.equal((await call('saveAttendance',{...visit,attendanceDate:'2027-01-03'})).success,false);
  const {rows}=await ok('getAttendanceReport','2027-01');
  assert.deepEqual(rows.map(r=>[r.month,r.leave,r.makeup,r.present,r.absent]),[['2026-12',1,0,0,0],['2027-01',0,1,0,0]]);
  assert.equal((await ok('getAttendanceReport','2027-07')).rows.length,0);
  await ok('saveAttendance',{...visit,status:'Present',recordedAt:row.recordedAt});
  result=await details();
  assert.equal(result.client.sessionsAttended,1);
  await ok('saveAttendance',{...visit,status:'Absent',recordedAt:result.attendance[0].recordedAt});
  result=await details();
  assert.equal(result.client.sessionsRemaining,1);
  assert.equal(result.client.status,'Active');
  await ok('saveAttendance',{...visit,recordedAt:result.attendance[0].recordedAt});
  await ok('undoAttendance',result.attendance[0].attendanceId);
  assert.equal((await details()).client.sessionsRemaining,1);
  await ok('updateClientStatus',clientId,'Inactive');
  assert.equal((await call('saveAttendance',visit)).success,false);
});

test('partial rosters respect notes, leave, stale edits, independent plans and pending children',async()=>{
  const {plans,ok,call}=await studio();
  const [a,b]=plans;
  const entry={clientId:a,status:'Leave',notes:'Travelling',recordedAt:null};
  const roster={attendanceDate:day,programmeId:'art',rosterIds:plans,entries:[entry]};
  await ok('saveDailyAttendance',roster);
  const other={clientId:b,status:'Makeup',recordedAt:null,notes:'Missed Monday'};
  assert.equal((await call('saveDailyAttendance',{...roster,entries:[entry,other]})).success,false);
  assert.equal((await ok('getClientDetails',b)).attendance.length,0);
  await ok('saveDailyAttendance',{...roster,entries:[other]});
  const rows=(await ok('getSessionSchedule',day,1)).schedule[0].clients;
  assert.deepEqual(rows.map(r=>[r.attendanceStatus,r.attendanceNote]),[['Leave','Travelling'],['Makeup','Missed Monday']]);
  assert.equal((await call('saveDailyAttendance',{...roster,entries:undefined,presentClientIds:[]})).success,false);
  await ok('saveDailyAttendance',{...roster,entries:[{...other,status:'Absent',recordedAt:rows[1].recordedAt}]});
  assert.equal((await ok('getClientDetails',b)).client.sessionsRemaining,1);
  assert.equal((await call('saveAttendance',{clientId:a,attendanceDate:day,status:'Invalid'})).success,false);
});


test('refunds stay within the original receipt, apply on their own dates and close only the chosen plan',async()=>{
  const {plans:[clientId,secondStudent],call,ok}=await studio();
  const {client:{studentId}}=await ok('getClientDetails',clientId);
  const other=await ok('enrolStudent',{studentId,programmeId:'worlds',sessionDates:[day]});
  await ok('saveAttendance',{clientId,attendanceDate:day,status:'Leave',notes:'Family event'});
  await ok('addPayment',{clientId,amount:'1100.50',paymentDate:'2024-03-01'});
  const report=()=>ok('getFinancePage','2024-03-01','2024-03-31');
  const {payments:[payment]}=await report();
  assert.equal(payment.refundable,1100.5);
  const partial={paymentId:payment.paymentId,refundable:1100.5,amount:300.5,notes:'Cancelled day',closePlan:false,refundDate:'2024-03-03'};
  for (const change of [{refundDate:'2024-02-01'},{amount:1100.51},{amount:-1},{amount:0},{notes:''},{paymentId:'missing'},{refundable:2000}])
    assert.equal((await call('recordRefund',{...partial,...change})).success,false);
  await ok('recordRefund',partial);
  assert.equal((await call('recordRefund',{...partial,closePlan:true})).success,false);
  const march=await report();
  assert.equal(march.payments[0].refundable,800);
  assert.equal(march.summary.profit,800);
  assert.equal(march.summary.gross,1100.5);
  assert.equal(march.summary.returned,300.5);
  assert.equal(march.refunds.length,1);
  const before=(await ok('getDashboard',day)).clients.find(c=>c.clientId===clientId);
  assert.equal(before.totalPaid,800);
  assert.equal(before.status,'Active');
  await ok('recordRefund',{...partial,refundable:800,amount:800,refundDate:'2024-04-01',closePlan:true});
  assert.equal((await report()).payments[0].refundable,0);
  assert.equal((await report()).summary.profit,800);
  assert.equal((await ok('getFinancePage','2024-04-01','2024-04-30')).summary.profit,-800);
  const after=await ok('getDashboard',day);
  assert.equal(after.clients.find(c=>c.clientId===clientId).totalPaid,0);
  assert.deepEqual(after.schedule[0].clients.map(c=>c.clientId),[other.clientId,secondStudent]);
  const detail=await ok('getClientDetails',clientId);
  assert.equal(detail.attendance[0].notes,'Family event');
  assert.equal(detail.client.sessionsRemaining,1);
  assert.equal(detail.client.status,'Inactive');
  assert.equal((await ok('getClientDetails',other.clientId)).client.status,'Active');
});


test('upgrade preserves existing marks, notes, balances and receipts',async()=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {readFileSync,readdirSync}=await import('node:fs');
  const db=new DatabaseSync(':memory:');
  const files=readdirSync('dist/drizzle').filter(f=>f.endsWith('.sql')).sort();
  const apply=f=>db.exec(readFileSync('dist/drizzle/'+f,'utf8'));
  files.filter(f=>f<'0003').forEach(apply);
  db.exec(`INSERT INTO clients(clientId,parentName,contactNumber,childName,childNameKey,contactKey,childAge,
    startDate,planDays,status,notes,createdAt,updatedAt,sessionDates,gender,parentInstagramId)
    VALUES ('plan','Test','123','Child','child','123',4,'2025-01-02',3,'Active','','','','[]','','');
    INSERT INTO attendance VALUES ('one','plan','Test','Child','2025-01-02','First','','Present'),
      ('two','plan','Test','Child','2025-01-03','Second','','Absent');
    INSERT INTO payments VALUES ('p','2025-01-01','plan','Test','Child',10000,'Original','');`);
  files.filter(f=>f>='0003').forEach(apply);
  assert.deepEqual(db.prepare('SELECT * FROM attendance ORDER BY attendanceDate').all().map(a=>[a.notes,a.status,a.sessionKind]),
    [['First','Present','Regular'],['Second','Absent','Regular']]);
  assert.equal(db.prepare('SELECT sessionsRemaining FROM clients').get().sessionsRemaining,2);
  assert.equal(db.prepare('SELECT amount FROM payments').get().amount,10000);
  assert.equal(db.prepare('SELECT count(*) AS n FROM refunds').get().n,0);
  db.close();
});
