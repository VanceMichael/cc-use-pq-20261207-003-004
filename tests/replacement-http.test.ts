import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {AddressInfo} from 'node:net';
import {once} from 'node:events';
import {Journal} from '../src/journal/storage.js';
import {service} from '../src/http/service.js';
import {directory} from '../src/http/auth.js';
import {agreement,station,tokens} from './helpers.js';

const dir=mkdtempSync(join(tmpdir(),'replacement-http-'));
const file=join(dir,'office.sqlite');
const users=directory(JSON.parse(readFileSync('fixtures/operators.json','utf8')));
let session:ReturnType<typeof service>|undefined;
let journal:Journal|undefined;
let origin='';
let next=0;

async function open(){
  journal=new Journal(file);
  session=service(journal,users);
  session.listen(0,'127.0.0.1');
  await once(session,'listening');
  origin='http://127.0.0.1:'+(session.address() as AddressInfo).port;
}
async function close(){
  if (session){
    const finished=once(session,'close');
    session.close();
    await finished;
    session=undefined;
  }
  if (journal){
    journal.close();
    journal=undefined;
  }
}
async function get(path:string,identity:string|null,status=200){
  const headers:Record<string,string>={};
  if (identity) headers.authorization='Bearer '+tokens[identity];
  const req=await fetch(origin+path,{headers});
  const body=await req.json();
  assert.equal(req.status,status,JSON.stringify(body));
  return body as Record<string,any>;
}
async function send(identity:string,name:string,body:unknown,expectedStatus=201,key='http-write-'+(++next)){
  const res=await fetch(origin+'/v1/commands',{
    method:'POST',
    headers:{
      authorization:'Bearer '+tokens[identity],
      'content-type':'application/json',
      'idempotency-key':key
    },
    body:JSON.stringify({name,body})
  });
  const result=await res.json();
  assert.equal(res.status,expectedStatus,JSON.stringify(result));
  return result as Record<string,any>;
}

test('HTTP 走通换源申请、客户确认、审核办成、分段发放与客户账单，并可重启回读',async()=>{
  try {
    await open();
    const health=await (await fetch(origin+'/health')).json();
    assert.equal(health.status,'ok');

    await send('admin','add-station',station);
    await send('admin','add-agreement',{...agreement,maxKilograms:10000});
    await send('admin','add-agreement',{
      id:'air-contract',customer:'cargo',station:'east',
      validFrom:'2026-04-01',validThrough:'2026-06-30',
      pathways:['waste-oil','residue'],purpose:'airline-program',
      maxKilograms:10000,maxIntensity:300,centsPerKilogram:120
    });

    // 原工艺批次 old：1000kg / 强度 190 / 87 分
    await send('recv','instruct-batch',{id:'old',station:'east',supplier:'vendor',supplierLot:'ext-old',
      pathway:'waste-oil',sourceRef:'采购单 old',expectedKg:1000,month:'2026-04'});
    await send('recv','record-intake',{id:'int-old',batch:'old',day:'2026-04-10',
      acceptedKg:1000,heldKg:0,ticket:'磅单 old'});
    await send('recv','file-certificate',{id:'cert-old',batch:'old',issuer:'cooperative',
      externalId:'approval-old',serial:'serial-old',acceptedKg:1000,intensity:190,
      method:'demo-method',evidence:'证明 old'});
    await send('review','check-certificate',{certificate:'cert-old',outcome:'approve',note:'核对'});
    await send('recv','release-batch',{batch:'old'});

    // 同站另一来源 new：residue / 强度 260 / 航空合同 120 分
    await send('recv','instruct-batch',{id:'new',station:'east',supplier:'vendor2',supplierLot:'ext-new',
      pathway:'residue',sourceRef:'采购单 new',expectedKg:500,month:'2026-04'});
    await send('recv','record-intake',{id:'int-new',batch:'new',day:'2026-04-12',
      acceptedKg:500,heldKg:0,ticket:'磅单 new'});
    await send('recv','file-certificate',{id:'cert-new',batch:'new',issuer:'cooperative-air',
      externalId:'approval-new',serial:'serial-new',acceptedKg:500,intensity:260,
      method:'demo-method-air',evidence:'证明 new'});
    await send('review','check-certificate',{certificate:'cert-new',outcome:'approve',note:'核对新源'});
    await send('recv','release-batch',{batch:'new'});

    await send('buyer','place-demand',{id:'need',agreement:'contract',station:'east',month:'2026-04',kg:800,memo:'HTTP 场景'});
    await send('planner','reserve-allocation',{id:'hold',demand:'need',items:[{batch:'old',kg:800}]});

    // 换源申请（嵌套段结构）
    await send('planner','apply-replacement',{
      id:'repl-http',allocation:'hold',
      segment:{batch:'old',certificate:'cert-old',kg:300},
      target:{batch:'new',kg:300},agreement:'air-contract',
      note:'HTTP 验证：改变用途与价格的换源'
    });

    // 鉴权与客户回看
    await get('/v1/replacements/repl-http',null,401);
    const asBuyer=await get('/v1/replacements/repl-http','buyer');
    assert.equal(asBuyer.data.status,'awaiting-customer');
    assert.equal(asBuyer.data.originalCommitment.batch,'old');
    assert.equal(asBuyer.data.originalCommitment.certificate,'cert-old');
    assert.equal(asBuyer.data.originalCommitment.kg,300);
    assert.equal(asBuyer.data.original.term.centsPerKilogram,87);
    assert.equal(asBuyer.data.provisionalHold.batch,'new');
    assert.equal(asBuyer.data.provisionalHold.kg,300);
    await get('/v1/replacements/repl-http','air',403);
    const listed=await get('/v1/replacements?allocation=hold','planner');
    assert.equal(listed.data.total,1);

    // 未客户确认前审核不能办成
    await send('review','confirm-replacement',{id:'repl-http'},409);
    // 客户明确确认
    await send('buyer','customer-confirm-replacement',{
      id:'repl-http',code:'HTTP-CUST-CONFIRM-1',note:'确认航空用途与 120 分单价'
    });
    // 审核确认办成
    await send('review','confirm-replacement',{id:'repl-http',note:'证据与确认齐备'});
    const applied=await get('/v1/replacements/repl-http','planner');
    assert.equal(applied.data.status,'applied');
    assert.equal(applied.data.appliedBy,'review');

    // 分段发放
    await send('review','issue-claim',{id:'claim-http',allocation:'hold'});
    const claim=await get('/v1/claims/claim-http','buyer');
    assert.equal(claim.data.kg,800);
    assert.equal(claim.data.dueCents,79500);
    assert.equal(claim.data.originalKg,500);
    assert.equal(claim.data.originalCents,43500);
    assert.equal(claim.data.reconfirmedKg,300);
    assert.equal(claim.data.reconfirmedCents,36000);
    assert.deepEqual(claim.data.priceSegments.map((s:any)=>[s.basis,s.kg,s.centsPerKilogram]),[
      ['original',500,87],['reconfirmed',300,120]
    ]);

    // 月底核账、送达、客户回执；客户从账单一行看到两段价格
    const preview=await get('/v1/settlement-preview/east?month=2026-04','finance');
    assert.deepEqual(preview.data.pending,[]);
    await send('finance','issue-statement',{id:'apr-http',station:'east',month:'2026-04',proof:preview.data.proof});
    await send('finance','dispatch-statement',{statement:'apr-http',reference:'HTTP-SO-1'});
    await send('buyer','receive-statement',{statement:'apr-http',code:'HTTP-AC-1'});
    const bill=await get('/v1/statements/apr-http','buyer');
    assert.equal(bill.data.lines.length,1);
    const line=bill.data.lines[0];
    assert.equal(line.dueCents,79500);
    assert.deepEqual(line.segments.map((s:any)=>[s.basis,s.kg,s.dueCents]),[
      ['original',500,43500],['reconfirmed',300,36000]
    ]);
    const evidence=await get('/v1/statements/apr-http/evidence','finance');
    assert.equal(evidence.data.document.claims[0].priceSegments.length,2);
    const auditReport=await get('/v1/audit/east?month=2026-04','finance');
    assert.deepEqual(auditReport.data.errors,[]);

    // 重启回读：换源与分段账单均从 SQLite 日志恢复
    await close();
    await open();
    const recovered=await get('/v1/replacements/repl-http','planner');
    assert.equal(recovered.data.status,'applied');
    const recoveredClaim=await get('/v1/claims/claim-http','buyer');
    assert.equal(recoveredClaim.data.dueCents,79500);
    const recoveredBill=await get('/v1/statements/apr-http','buyer');
    assert.equal(recoveredBill.data.lines[0].segments.length,2);
    process.stdout.write(JSON.stringify({status:'pass-http',replacement:'repl-http',dueCents:79500})+'\n');
  } finally {
    await close();
    rmSync(dir,{recursive:true,force:true});
  }
});
