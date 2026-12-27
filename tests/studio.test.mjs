import {test} from 'node:test';
import assert from 'node:assert/strict';
import {localDb} from './local-db.mjs';
import worker from '../dist/server/index.js';

const day='2027-01-02', later='2027-01-09';
const profile={parentName:'Example Parent',childName:'Test A',childAge:4,contactNumber:'03000000000'};
function studio(){
  const DB=localDb();
  const env={DB,STUDIO_OWNER_EMAIL:'admin@example.test'};
  async function request(email,operation,...args){
    const headers={'content-type':'application/json'};
    if(email) Object.assign(headers,{'oai-authenticated-user-id':'test','oai-authenticated-user-email':email});
    const response=await worker.fetch(new Request('https://example.test/api/studio',{
      method:'POST',headers,body:JSON.stringify({operation,args})
    }),env);
    const result=await response.json();
    assert.notEqual(response.status,500,operation);
    return result;
  }
  const call=(...args)=>request(env.STUDIO_OWNER_EMAIL,...args);
  const ok=async (...args)=>{
    const result=await call(...args);
    assert.equal(result.success,true,args[0]+' '+result.message);
    return result;
  };
  return {DB,call,ok,request};
}

test('profile can exist without a plan, siblings share a normalized number',async()=>{
  const {call,ok}=studio();
  await ok('getStudio',day);
  await ok('saveStudent',profile);
  assert.equal((await call('saveStudent',{...profile,childName:'test a',contactNumber:'+923000000000'})).success,false);
  await ok('saveStudent',{...profile,childName:'Test B'});
  const dashboard=await ok('getDashboard',day);
  assert.equal(dashboard.summary.totalClients,2);
  assert.equal(dashboard.clients.length,0);
});

test('two programmes on the same date keep separate attendance, payments and statuses',async()=>{
  const {call,ok}=studio();
  await ok('getStudio',day);
  const {studentId}=await ok('saveStudent',profile);
  const enrol={studentId,programmeId:'art',sessionDates:[day,day],paidAmount:'1200.50'};
  const {clientId}=await ok('enrolStudent',enrol);
  assert.equal((await call('enrolStudent',enrol)).success,false);
  const other=await ok('enrolStudent',{...enrol,programmeId:'worlds',paidAmount:''});
  const dashboard=await ok('getDashboard',day);
  assert.equal(dashboard.schedule[0].count,2);
  assert.equal(dashboard.summary.totalClients,1);
  assert.equal(dashboard.summary.activeClients,2);
  const roster={attendanceDate:day,programmeId:'art',rosterIds:[clientId],presentClientIds:[clientId]};
  assert.equal((await call('saveDailyAttendance',{...roster,rosterIds:[clientId,other.clientId]})).success,false);
  await ok('saveDailyAttendance',roster);
  await ok('saveDailyAttendance',roster);
  assert.equal((await ok('getClientDetails',other.clientId)).attendance.length,0);
  const details=await ok('getClientDetails',clientId);
  assert.equal(details.client.status,'Completed');
  assert.equal(details.client.sessionsAttended,1);
  assert.equal(details.attendance.length,1);
  await ok('undoAttendance',details.attendance[0].attendanceId);
  await ok('extendPlan',{clientId,sessionDates:[day,later]});
  await ok('saveStudent',{...profile,studentId,childName:'Example Edit'});
  assert.equal((await ok('getClientDetails',other.clientId)).client.childName,'Example Edit');
  const changed=(await ok('getClientDetails',clientId)).client;
  assert.equal(changed.planDays,2);
  await ok('updateClient',{...changed,notes:'updated'});
  await ok('addPayment',{clientId,amount:150,paymentDate:day});
  const finances=await ok('getFinancePage','2020-01-01','2099-01-01');
  assert.equal(finances.summary.income,1350.5);
  assert.ok(finances.payments.every(p=>p.programmeName==='Art Studio'));
  assert.equal((await ok('getDashboard',day)).clients.find(c=>c.clientId===clientId).totalPaid,1350.5);
  await ok('updateClientStatus',clientId,'Inactive');
  await ok('enrolStudent',enrol);
  assert.equal((await call('updateClientStatus',clientId,'Active')).success,false);
});

test('legacy import keeps ID, notes, schedule, ledger, status and history on assignment',async()=>{
  const {DB,ok,call}=studio();
  DB.prepare(`INSERT INTO clients(clientId,parentName,contactNumber,childName,childNameKey,contactKey,childAge,
      startDate,planDays,status,notes,createdAt,updatedAt,sessionDates,gender,parentInstagramId)
      VALUES ('old','Example','923000000000','Child','child','923000000000',4,?,2,'Active','original',?,?,?,'','')`)
    .bind(day,day,day,JSON.stringify([day,later])).run();
  await ok('addPayment',{clientId:'old',amount:700,paymentDate:day});
  await ok('markAttendance',{clientId:'old',attendanceDate:day});
  const initial=await ok('getStudio',day);
  assert.equal(initial.clients[0].programmeId,null);
  assert.equal(initial.clients[0].nextDate,later);
  await ok('assignProgramme',{clientId:'old',programmeId:'house'});
  assert.equal((await call('assignProgramme',{clientId:'old',programmeId:'art'})).success,false);
  const dashboard=await ok('getDashboard',day);
  assert.equal(dashboard.students.length,1);
  assert.equal(dashboard.clients[0].totalPaid,700);
  const {client,attendance}=await ok('getClientDetails','old');
  assert.equal(client.programmeName,'Montessori House');
  assert.equal(client.notes,'original');
  assert.equal(client.status,'Active');
  assert.equal(attendance.length,1);
  assert.deepEqual(client.sessionDates,[day,later]);
  assert.equal((await call('updateClient',{...client,sessionDates:[later]})).success,false);
});

test('catalogue requires an admin and closed programmes reject new plans',async()=>{
  const {ok,request,call}=studio();
  assert.equal((await request(null,'getStudio')).success,false);
  await ok('getStudio',day);
  await ok('saveAllowedUser',{email:'teacher@example.test',name:'Example',active:true,role:'Teacher'});
  assert.equal((await request('teacher@example.test','saveProgramme',{name:'Blocked'})).success,false);
  const {programmeId}=await ok('saveProgramme',{name:'Workshop',minAge:3,maxAge:6});
  assert.equal((await call('saveProgramme',{name:'workshop'})).success,false);
  await ok('saveProgramme',{programmeId,name:'Workshop',active:false});
  const {studentId}=await ok('saveStudent',profile);
  for(const id of [programmeId,'missing']){
    assert.equal((await call('enrolStudent',{studentId,programmeId:id,sessionDates:[day],paidAmount:100})).success,false);
  }
  assert.equal((await ok('getDashboard',day)).clients.length,0);
  assert.equal((await ok('getFinanceReport','2020-01-01','2099-01-01')).summary.income,0);
});

test('existing catalogues gain Winter Camp and Others once, without reopening closed camps', async()=>{
  const {DB,ok,call}=studio();
  DB.prepare("INSERT INTO programmes VALUES ('legacy','Old Workshop',NULL,NULL,1)").run();
  const first = await ok('getStudio',day);
  assert.deepEqual(first.programmes.map(p=>p.name),['Old Workshop','Winter Camp','Others']);
  await ok('saveProgramme',{programmeId:'winter-camp',name:'Winter Camp',active:false});
  assert.equal((await call('saveProgramme',{programmeId:'others',name:'Renamed'})).success,false);
  const again=await ok('getDashboard',day);
  assert.equal(again.programmes.length,3);
  assert.equal(again.programmes.find(p=>p.name==='Winter Camp').active,0);
});

test('teachers can describe one-off sessions, keep separate rosters and enter earlier payment dates',async()=>{
  const {ok,request}=studio();
  await ok('getStudio',day);
  const email='teacher@example.test';
  await ok('saveAllowedUser',{email,name:'Example',active:true,role:'Teacher'});
  const {studentId}=await ok('saveStudent',profile);
  const plan={studentId,programmeId:'others',sessionDates:[day],paidAmount:'1500',paymentDate:'2026-12-18'};
  assert.equal((await request(email,'enrolStudent',{...plan,programmeDescription:'  '})).success,false);
  const saved=await request(email,'enrolStudent',{...plan,programmeDescription:'Clay workshop'});
  assert.equal(saved.success,true);
  const {clientId}=saved;
  const other=await ok('saveStudent',{...profile,childName:'Second'});
  const second=await ok('enrolStudent',{studentId:other.studentId,programmeId:'others',sessionDates:[day],programmeDescription:'Book club'});
  const report=await ok('getFinancePage','2026-12-18','2026-12-18');
  assert.equal(report.summary.income,1500);
  assert.equal(report.payments[0].programmeName,'Others · Clay workshop');
  const {client}=await ok('getClientDetails',clientId);
  assert.equal(client.programmeDescription,'Clay workshop');
  await ok('updateClient',{...client,programmeDescription:'Clay class'});
  const schedule=await ok('getSessionSchedule',day,1);
  assert.equal(schedule.schedule[0].clients.find(c=>c.clientId===clientId).programmeName,'Others · Clay class');
  await ok('saveDailyAttendance',{attendanceDate:day,programmeId:'others',programmeDescription:'Clay class',rosterIds:[clientId],presentClientIds:[clientId]});
  assert.equal((await ok('getClientDetails',second.clientId)).attendance.length,0);
});
