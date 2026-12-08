import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Journal} from '../src/journal/storage.js';
import {actors,agreement,closeDate,office,station,type Office} from './helpers.js';
import {supplyBalance} from '../src/business/supply.js';
import {audit} from '../src/report/integrity.js';
import {claimView,demandView,statementView,traceLine} from '../src/report/accounts.js';
import {replacementView,listReplacements,allocationReplacementsView} from '../src/report/replacements.js';
import {packet} from '../src/report/evidence-packet.js';
import {settlementPreview} from '../src/business/settlement.js';

const airContract={
  id:'air-contract',customer:'cargo',station:'east',
  validFrom:'2026-04-01',validThrough:'2026-06-30',
  pathways:['waste-oil','residue'] as const,
  purpose:'airline-program' as const,
  maxKilograms:10000,maxIntensity:300,centsPerKilogram:120
};

// 本文件场景同一协议下会有多批需求，放宽月配额；其余条款与内置示例合同一致
const contract={...agreement,maxKilograms:10000};

function publish(db:Office,id:string,overrides:{
  batch?:Record<string,unknown>;intake?:Record<string,unknown>;certificate?:Record<string,unknown>;
}={}){
  db.write('recv','instruct-batch',{
    id,station:'east',supplier:'vendor',supplierLot:'ext-'+id,pathway:'waste-oil',
    sourceRef:'采购单 '+id,expectedKg:1000,month:'2026-04',...overrides.batch
  });
  db.write('recv','record-intake',{
    id:'int-'+id,batch:id,day:'2026-04-10',acceptedKg:1000,heldKg:0,ticket:'磅单 '+id,...overrides.intake
  });
  db.write('recv','file-certificate',{
    id:'cert-'+id,batch:id,issuer:'cooperative',externalId:'approval-'+id,serial:'serial-'+id,
    acceptedKg:1000,intensity:190,method:'demo-method',evidence:'证明 '+id,...overrides.certificate
  });
  db.write('review','check-certificate',{certificate:'cert-'+id,outcome:'approve',note:'对应合成磅单与证明'});
  db.write('recv','release-batch',{batch:id});
}

function baseOffice(){
  const db=office();
  db.write('admin','add-station',station);
  db.write('admin','add-agreement',contract);
  db.write('admin','add-agreement',airContract);
  return db;
}

function view(db:Office,id:string,who:keyof typeof actors='planner'){
  return db.journal.read(state=>replacementView(state,actors[who],id));
}

test('等价换源按原授权办理：原段数量与证书可追溯，余段维持原承诺，分段发放同价',()=>{
  const db=baseOffice();
  try {
    publish(db,'old');
    publish(db,'eq',{
      batch:{expectedKg:600},
      intake:{id:'int-eq',day:'2026-04-11',acceptedKg:600,ticket:'磅单 eq'},
      certificate:{acceptedKg:600,intensity:205}
    });
    db.write('buyer','place-demand',{id:'need',agreement:'contract',station:'east',month:'2026-04',kg:800,memo:'货主预约'});
    db.write('planner','reserve-allocation',{id:'hold',demand:'need',items:[{batch:'old',kg:800}]});

    // 换源入口的角色边界：客户不能申请，审核员也不能充当经办
    assert.throws(()=>db.write('buyer','apply-replacement',{id:'r',allocation:'hold',
      segment:{batch:'old',kg:300},target:{batch:'eq',kg:300}}),/当前角色不能办理/);
    assert.throws(()=>db.write('review','apply-replacement',{id:'r',allocation:'hold',
      segment:{batch:'old',kg:300},target:{batch:'eq',kg:300}}),/当前角色不能办理/);

    db.write('planner','apply-replacement',{
      id:'repl-eq',allocation:'hold',
      segment:{batch:'old',certificate:'cert-old',kg:300},
      target:{batch:'eq',kg:300},
      note:'同站等价来源，强度与价格不变'
    });
    const pending=view(db,'repl-eq');
    assert.equal(pending.status,'pending-review');
    assert.equal(pending.equivalent,true);
    assert.equal(pending.requiresCustomerConfirmation,false);
    assert.equal(pending.nextAction,'confirm-replacement');
    // 原承诺块：具体数量与证书
    assert.deepEqual(pending.originalCommitment,{
      kind:'original-commitment',
      label:pending.originalCommitment.label,
      allocation:'hold',demand:'need',batch:'old',certificate:'cert-old',intensity:190,kg:300,
      agreement:'contract',customer:'cargo',purpose:'freight-program',
      pathways:['waste-oil'],maxIntensity:250,centsPerKilogram:87,
      allocationState:'reserved',stillUsable:true,
      invalidationConditions:pending.originalCommitment.invalidationConditions
    });
    // 新方案暂留块
    assert.equal(pending.provisionalHold.kg,300);
    assert.equal(pending.provisionalHold.batch,'eq');
    assert.equal(pending.provisionalHold.held,true);
    assert.equal(pending.provisionalHold.accountedInFreeKg,true);
    assert.equal(db.journal.read(state=>supplyBalance(state,'eq')).freeKg,300);
    assert.equal(db.journal.read(state=>supplyBalance(state,'old')).freeKg,200);

    // 经办与审核角色分离：计划员不能执行审核确认
    assert.throws(()=>db.write('planner','confirm-replacement',{id:'repl-eq'}),/当前角色不能办理/);
    db.write('review','confirm-replacement',{id:'repl-eq',note:'证明与条款等价，同意换源'});

    const done=view(db,'repl-eq','buyer'); // 客户可回看当初同意的是哪一份
    assert.equal(done.status,'applied');
    assert.equal(done.original.term.centsPerKilogram,87);
    assert.equal(done.original.term.purpose,'freight-program');
    assert.equal(done.provisionalHold.state,'converted-into-allocation-segment');
    assert.equal(done.viability.originalStillReserved,true); // 预约整体仍有效，仅段换源

    const allocation=db.journal.read(state=>state.allocations.get('hold')!.allocation);
    assert.deepEqual(allocation.items.map(i=>[i.batch,i.certificate,i.kg,i.priceBasis??null,i.replacement??null]),[
      ['old','cert-old',500,null,null],
      ['eq','cert-eq',300,'original','repl-eq']
    ]);
    const eqLine=allocation.items[1];
    assert.equal(eqLine.agreement,'contract');
    assert.equal(eqLine.centsPerKilogram,87);
    assert.deepEqual(eqLine.origin,{allocation:'hold',batch:'old',certificate:'cert-old',kg:300});
    // 余段维持原承诺：old 仍占 500；新段正式占用 eq 300，暂留已转换不重复
    const oldBal=db.journal.read(state=>supplyBalance(state,'old'));
    assert.equal(oldBal.releasedKg,1000);
    assert.equal(oldBal.reservedKg,500);
    assert.equal(oldBal.claimedKg,0);
    assert.equal(oldBal.freeKg,500);
    const eqBal=db.journal.read(state=>supplyBalance(state,'eq'));
    assert.equal(eqBal.releasedKg,600);
    assert.equal(eqBal.reservedKg,300);
    assert.equal(eqBal.claimedKg,0);
    assert.equal(eqBal.freeKg,300);

    db.write('review','issue-claim',{id:'claim-eq',allocation:'hold'});
    const claim=db.journal.read(state=>state.claims.get('claim-eq')!);
    assert.equal(claim.kg,800);
    assert.equal(claim.dueCents,69600); // 800 * 87，等价换源不改变价格
    assert.equal(claim.lines.find(l=>l.batch==='eq')?.replacement,'repl-eq');
    const report=db.journal.read(state=>audit(state,actors.finance,'east','2026-04'));
    assert.deepEqual(report.errors,[]);
  } finally {
    db.journal.close();
  }
});

test('改变计价或认可用途须客户明确确认；确认期双量分别标记；账单一行区分原价段与重确认段',()=>{
  const db=baseOffice();
  try {
    publish(db,'old');
    publish(db,'new',{
      batch:{pathway:'residue',expectedKg:500},
      intake:{id:'int-new',day:'2026-04-12',acceptedKg:500,ticket:'磅单 new'},
      certificate:{id:'cert-new',issuer:'cooperative-air',externalId:'approval-new',serial:'serial-new',
        acceptedKg:500,intensity:260}
    });
    db.write('buyer','place-demand',{id:'need',agreement:'contract',station:'east',month:'2026-04',kg:800,memo:'货主预约'});
    db.write('planner','reserve-allocation',{id:'hold',demand:'need',items:[{batch:'old',kg:800}]});

    db.write('planner','apply-replacement',{
      id:'repl-mix',allocation:'hold',
      segment:{batch:'old',certificate:'cert-old',kg:300},
      target:{batch:'new',kg:300},agreement:'air-contract',
      note:'新源为 residue，用途、强度阈值与每千克费用均不同'
    });
    const waiting=view(db,'repl-mix','buyer');
    assert.equal(waiting.status,'awaiting-customer');
    assert.equal(waiting.equivalent,false);
    assert.deepEqual(waiting.changes,{
      agreementChanged:true,purposeChanged:true,priceChanged:true,intensityChanged:true,scopeChanged:true
    });
    assert.equal(waiting.original.term.centsPerKilogram,87);
    assert.equal(waiting.target.term.centsPerKilogram,120);
    assert.equal(waiting.target.term.purpose,'airline-program');
    // 确认期间：原承诺 800（含被换段 300）仍全额占用 old；新方案暂留 300 占用 new
    assert.equal(db.journal.read(state=>supplyBalance(state,'old')).reservedKg,800);
    assert.equal(db.journal.read(state=>supplyBalance(state,'old')).freeKg,200);
    assert.equal(db.journal.read(state=>supplyBalance(state,'new')).freeKg,200);

    // 未取得客户确认，审核不能办成（状态机拦截）
    assert.throws(()=>db.write('review','confirm-replacement',{id:'repl-mix'}),/awaiting-customer/);
    // 非本客户不能确认
    assert.throws(()=>db.write('air','customer-confirm-replacement',{id:'repl-mix',code:'X'}),/不可见/);
    // 客户明确确认（带凭据与条款快照）
    db.write('buyer','customer-confirm-replacement',{
      id:'repl-mix',code:'CUST-CONFIRM-20260420-1',
      note:'客户确认改用航空用途合同，300kg 按 120 分/kg 重新计价'
    });
    const consented=view(db,'repl-mix','buyer');
    assert.equal(consented.status,'pending-review');
    assert.equal(consented.consent!.code,'CUST-CONFIRM-20260420-1');
    assert.equal(consented.consent!.centsPerKilogram,120);
    assert.equal(consented.consent!.purpose,'airline-program');

    db.write('review','confirm-replacement',{id:'repl-mix'});
    db.write('review','issue-claim',{id:'claim-mix',allocation:'hold'});
    const viewed=db.journal.read(state=>claimView(state,actors.buyer,'claim-mix'));
    assert.equal(viewed.dueCents,79500); // 500*87 + 300*120
    assert.equal(viewed.originalKg,500);
    assert.equal(viewed.originalCents,43500);
    assert.equal(viewed.reconfirmedKg,300);
    assert.equal(viewed.reconfirmedCents,36000);
    assert.deepEqual(viewed.priceSegments.map(s=>[s.basis,s.kg,s.centsPerKilogram,s.dueCents]),[
      ['original',500,87,43500],
      ['reconfirmed',300,120,36000]
    ]);

    // 月底核账：预览的同一账单行携带两段价格
    db.timezone(closeDate);
    const preview=db.journal.read(state=>settlementPreview(state,'east','2026-04'));
    assert.deepEqual(preview.pending,[]);
    assert.equal(preview.totalKg,800);
    assert.equal(preview.totalCents,79500);
    const line=preview.lines[0];
    assert.equal(line.claim,'claim-mix');
    assert.equal(line.originalCents,43500);
    assert.equal(line.reconfirmedCents,36000);
    assert.equal(line.segments?.length,2);

    db.write('finance','issue-statement',{id:'apr-mix',station:'east',month:'2026-04',proof:preview.proof});
    db.write('finance','dispatch-statement',{statement:'apr-mix',reference:'SO-MIX-1'});
    db.write('buyer','receive-statement',{statement:'apr-mix',code:'AC-MIX-1'});
    // 客户从账单的一行即可区分原价段与重新确认段
    const bill=db.journal.read(state=>statementView(state,actors.buyer,'apr-mix')) as any;
    assert.equal(bill.lines.length,1);
    const billLine=bill.lines[0];
    assert.equal(billLine.kg,800);
    assert.equal(billLine.dueCents,79500);
    assert.deepEqual(billLine.segments.map((s:any)=>[s.basis,s.kg,s.dueCents]),[
      ['original',500,43500],['reconfirmed',300,36000]
    ]);
    const traced=db.journal.read(state=>traceLine(state,actors.finance,'apr-mix','claim-mix'));
    assert.equal(traced.line.proof,traced.claim.proof);
    const evidence=db.journal.read(state=>packet(state,actors.finance,'apr-mix'));
    assert.equal(evidence.document.claims[0].priceSegments.length,2);
    const report=db.journal.read(state=>audit(state,actors.finance,'east','2026-04'));
    assert.deepEqual(report.errors,[]);

    db.write('finance','record-payment',{
      id:'pay-mix',statement:'apr-mix',customer:'cargo',bankRef:'BK-MIX-1',
      day:'2026-05-04',currency:'CNY',total:79500,
      assignments:[{claim:'claim-mix',cents:79500}]
    });
    const afterPay=db.journal.read(state=>audit(state,actors.finance,'east','2026-04'));
    assert.deepEqual(afterPay.errors,[]);
  } finally {
    db.journal.close();
  }
});

test('指定验证场景：同一预约一部分提出两个替代，首次等待期另一批需求申请剩余额度，取消后仍按原承诺发放',()=>{
  const db=baseOffice();
  try {
    publish(db,'old');
    publish(db,'eq',{
      batch:{expectedKg:600},
      intake:{id:'int-eq',day:'2026-04-11',acceptedKg:600,ticket:'磅单 eq'},
      certificate:{acceptedKg:600,intensity:205}
    });
    publish(db,'new',{
      batch:{pathway:'residue',expectedKg:500},
      intake:{id:'int-new',day:'2026-04-12',acceptedKg:500,ticket:'磅单 new'},
      certificate:{issuer:'cooperative-air',externalId:'approval-new',serial:'serial-new',
        acceptedKg:500,intensity:260}
    });
    db.write('buyer','place-demand',{id:'need',agreement:'contract',station:'east',month:'2026-04',kg:800,memo:'货主已确认预约'});
    db.write('planner','reserve-allocation',{id:'hold',demand:'need',items:[{batch:'old',kg:800}]});
    assert.equal(db.journal.read(state=>supplyBalance(state,'old')).freeKg,200);

    // 第一次替代：换向条款不同的 new 源（等待客户明确确认）
    db.write('planner','apply-replacement',{
      id:'repl-first',allocation:'hold',
      segment:{batch:'old',certificate:'cert-old',kg:300},
      target:{batch:'new',kg:300},agreement:'air-contract',
      note:'供给方通知当期可用未发的 300kg 段需换源，首选 new'
    });
    assert.equal(view(db,'repl-first').status,'awaiting-customer');
    assert.equal(db.journal.read(state=>supplyBalance(state,'new')).freeKg,200);

    // 第一次等待期间，另一批需求申请原来源剩余额度 200kg
    db.write('buyer','place-demand',{id:'need2',agreement:'contract',station:'east',month:'2026-04',kg:200,memo:'另一批需求'});
    db.write('planner','reserve-allocation',{id:'hold2',demand:'need2',items:[{batch:'old',kg:200}]});
    const oldBalance=db.journal.read(state=>supplyBalance(state,'old'));
    assert.equal(oldBalance.reservedKg,1000); // hold 800 + hold2 200
    assert.equal(oldBalance.freeKg,0);
    assert.throws(()=>db.write('planner','reserve-allocation',{id:'hold-over',demand:'need2',
      items:[{batch:'old',kg:1}]}),/未分配量/);

    // 同一等待期内，另一批需求也可申请新源暂留之后的剩余额度（new 共 500，暂留 300，余 200）
    db.write('buyer','place-demand',{id:'need3',agreement:'air-contract',station:'east',month:'2026-04',kg:201,memo:'竞争新源余量'});
    db.write('planner','reserve-allocation',{id:'hold3',demand:'need3',items:[{batch:'new',kg:200}]});
    assert.equal(db.journal.read(state=>supplyBalance(state,'new')).freeKg,0);
    assert.throws(()=>db.write('planner','reserve-allocation',{id:'hold3-over',demand:'need3',
      items:[{batch:'new',kg:1}]}),/可用量不足/);

    // 同一预约段的第二份不同替换请求：等价的 eq 源
    db.write('planner','apply-replacement',{
      id:'repl-second',allocation:'hold',
      segment:{batch:'old',certificate:'cert-old',kg:300},
      target:{batch:'eq',kg:300},
      note:'同一 300kg 段的另一替代方案（等价来源）'
    });
    assert.equal(view(db,'repl-second').status,'pending-review');
    assert.equal(db.journal.read(state=>supplyBalance(state,'eq')).freeKg,300);
    const list=db.journal.read(state=>allocationReplacementsView(state,actors.planner,'hold'));
    assert.deepEqual(list.replacements.map(r=>r.id).sort(),['repl-first','repl-second']);

    // 包含一次取消：客户取消第一份（改变条款）请求
    db.write('buyer','cancel-replacement',{id:'repl-first',note:'客户决定该段维持原来源与原合同'});
    const cancelled=view(db,'repl-first','buyer');
    assert.equal(cancelled.status,'cancelled');
    assert.match(cancelled.closeNote??'',/维持原来源/);
    assert.equal(cancelled.provisionalHold.held,false);
    assert.equal(cancelled.provisionalHold.state,'released');
    // 第一份暂留释放；等待期内另一批需求已正式占用 new 的 200，故余量为 300
    const newAfterCancel=db.journal.read(state=>supplyBalance(state,'new'));
    assert.equal(newAfterCancel.reservedKg,200);
    assert.equal(newAfterCancel.freeKg,300);
    // 原预约从头到尾未被先释放：仍是 old/cert-old/800
    const holdAfterCancel=db.journal.read(state=>state.allocations.get('hold')!.allocation);
    assert.deepEqual(holdAfterCancel.items,[{batch:'old',certificate:'cert-old',kg:800}]);

    // 取消后仍可按原承诺发放
    db.write('review','issue-claim',{id:'claim-orig',allocation:'hold'});
    const origClaim=db.journal.read(state=>state.claims.get('claim-orig')!);
    assert.equal(origClaim.dueCents,69600);
    assert.equal(origClaim.lines[0].batch,'old');
    assert.equal(origClaim.lines[0].certificate,'cert-old');
    assert.equal(origClaim.lines[0].centsPerKilogram??origClaim.centsPerKilogram,87);

    // 第二份请求因原预约已发凭证而不能再改；经办将其关闭并说明当前状态
    assert.throws(()=>db.write('review','confirm-replacement',{id:'repl-second'}),/已发放凭证/);
    db.write('planner','cancel-replacement',{id:'repl-second',note:'原预约已按原承诺发放，换源入口不再受理'});
    const second=view(db,'repl-second');
    assert.equal(second.status,'cancelled');
    assert.match(second.closeNote??'',/已按原承诺发放/);

    // 客户侧需求视图能看到两笔请求的去向，且能回看原同意条款
    const needView=db.journal.read(state=>demandView(state,actors.buyer,'need'));
    assert.deepEqual(needView.replacements.map(r=>[r.id,r.status]),[
      ['repl-first','cancelled'],['repl-second','cancelled']
    ]);
    const report=db.journal.read(state=>audit(state,actors.finance,'east','2026-04'));
    assert.deepEqual(report.errors,[]);
  } finally {
    db.journal.close();
  }
});

test('同一段两份在途请求只有一笔办成，另一笔自动标记被取代并说明状态，暂留释放',()=>{
  const db=baseOffice();
  try {
    publish(db,'old');
    publish(db,'eq',{batch:{expectedKg:600},intake:{id:'int-eq',day:'2026-04-11',acceptedKg:600,ticket:'磅单 eq'},
      certificate:{acceptedKg:600,intensity:205}});
    publish(db,'alt2',{batch:{expectedKg:400},intake:{id:'int-alt2',day:'2026-04-11',acceptedKg:400,ticket:'磅单 alt2'},
      certificate:{acceptedKg:400,intensity:210}});
    db.write('buyer','place-demand',{id:'need',agreement:'contract',station:'east',month:'2026-04',kg:600,memo:'竞争场景'});
    db.write('planner','reserve-allocation',{id:'hold',demand:'need',items:[{batch:'old',kg:600}]});

    db.write('planner','apply-replacement',{id:'repl-win',allocation:'hold',
      segment:{batch:'old',certificate:'cert-old',kg:300},target:{batch:'eq',kg:300}});
    db.write('planner','apply-replacement',{id:'repl-lose',allocation:'hold',
      segment:{batch:'old',certificate:'cert-old',kg:300},target:{batch:'alt2',kg:300}});
    assert.equal(db.journal.read(state=>supplyBalance(state,'alt2')).freeKg,100);

    db.write('review','confirm-replacement',{id:'repl-win'});
    const loser=view(db,'repl-lose');
    assert.equal(loser.status,'superseded');
    assert.equal(loser.supersededBy,'repl-win');
    assert.match(loser.closeNote??'',/repl-win/);
    assert.equal(loser.provisionalHold.state,'released-to-winner');
    // 败笔的暂留释放，alt2 恢复全部余量
    assert.equal(db.journal.read(state=>supplyBalance(state,'alt2')).freeKg,400);
    // 赢家分段落地
    const allocation=db.journal.read(state=>state.allocations.get('hold')!.allocation);
    assert.deepEqual(allocation.items.map(i=>[i.batch,i.kg,i.replacement??null]),[
      ['old',300,null],['eq',300,'repl-win']
    ]);
    assert.equal(db.journal.read(state=>supplyBalance(state,'eq')).reservedKg,300);
    // 败笔不能再次确认/取消已终态
    assert.throws(()=>db.write('review','confirm-replacement',{id:'repl-lose'}),/superseded/);
    assert.throws(()=>db.write('planner','cancel-replacement',{id:'repl-lose'}),/superseded/);

    db.write('review','issue-claim',{id:'claim-win',allocation:'hold'});
    const report=db.journal.read(state=>audit(state,actors.finance,'east','2026-04'));
    assert.deepEqual(report.errors,[]);
    const list=db.journal.read(state=>listReplacements(state,actors.planner,{status:'superseded'}));
    assert.equal(list.items[0]?.id,'repl-lose');
  } finally {
    db.journal.close();
  }
});

test('新来源容量不足或证明失效时申请整体不落账，原预约仍可发放；已发凭证拒绝换源',()=>{
  const db=baseOffice();
  try {
    publish(db,'old');
    publish(db,'tight',{batch:{expectedKg:300},intake:{id:'int-tight',day:'2026-04-11',acceptedKg:300,ticket:'磅单 tight'},
      certificate:{acceptedKg:300,intensity:200}});
    // 另一预约先占掉 tight 250，仅剩 50
    db.write('buyer','place-demand',{id:'need-other',agreement:'contract',station:'east',month:'2026-04',kg:250,memo:'占用 tight'});
    db.write('planner','reserve-allocation',{id:'hold-tight',demand:'need-other',items:[{batch:'tight',kg:250}]});

    db.write('buyer','place-demand',{id:'need',agreement:'contract',station:'east',month:'2026-04',kg:500,memo:'原预约'});
    db.write('planner','reserve-allocation',{id:'hold',demand:'need',items:[{batch:'old',kg:500}]});

    // 申请 300 到只剩 50 的新源：命令失败且不产生申请记录、不动原预约
    assert.throws(()=>db.write('planner','apply-replacement',{id:'repl-bad-cap',allocation:'hold',
      segment:{batch:'old',kg:300},target:{batch:'tight',kg:300}}),/可用量不足/);
    assert.equal(db.journal.read(state=>state.replacements.size),0);
    assert.deepEqual(db.journal.read(state=>state.allocations.get('hold')!.allocation.items),
      [{batch:'old',certificate:'cert-old',kg:500}]);

    // 证明失效（复核拒绝且未发布）的来源不能作为换源目标
    db.write('recv','instruct-batch',{id:'dead',station:'east',supplier:'vendor',supplierLot:'ext-dead',
      pathway:'waste-oil',sourceRef:'采购单 dead',expectedKg:400,month:'2026-04'});
    db.write('recv','record-intake',{id:'int-dead',batch:'dead',day:'2026-04-11',acceptedKg:400,heldKg:0,ticket:'磅单 dead'});
    db.write('recv','file-certificate',{id:'cert-dead',batch:'dead',issuer:'cooperative',externalId:'approval-dead',
      serial:'serial-dead',acceptedKg:400,intensity:180,method:'m',evidence:'dead'});
    db.write('review','check-certificate',{certificate:'cert-dead',outcome:'reject',note:'证明失效'});
    assert.throws(()=>db.write('planner','apply-replacement',{id:'repl-dead-proof',allocation:'hold',
      segment:{batch:'old',kg:100},target:{batch:'dead',kg:100}}),/已发布的复核证书/);

    // 原预约始终可用并可发放
    db.write('review','issue-claim',{id:'claim-orig',allocation:'hold'});
    assert.equal(db.journal.read(state=>state.claims.get('claim-orig')?.dueCents),43500);
    // 已发凭证的预约，换源入口拒绝修改
    assert.throws(()=>db.write('planner','apply-replacement',{id:'repl-to-issued',allocation:'hold',
      segment:{batch:'old',kg:100},target:{batch:'tight',kg:100}}),/已发凭证/);
  } finally {
    db.journal.close();
  }
});

test('换源事件随 SQLite 日志重放恢复，重启后状态与视图一致',()=>{
  const dir=mkdtempSync(join(tmpdir(),'replacement-replay-'));
  const file=join(dir,'office.sqlite');
  let db=office(file);
  try {
    db.write('admin','add-station',station);
    db.write('admin','add-agreement',agreement);
    publish(db,'old');
    publish(db,'eq',{batch:{expectedKg:600},intake:{id:'int-eq',day:'2026-04-11',acceptedKg:600,ticket:'磅单 eq'},
      certificate:{acceptedKg:600,intensity:205}});
    db.write('buyer','place-demand',{id:'need',agreement:'contract',station:'east',month:'2026-04',kg:400,memo:'重放'});
    db.write('planner','reserve-allocation',{id:'hold',demand:'need',items:[{batch:'old',kg:400}]});
    db.write('planner','apply-replacement',{id:'repl-r',allocation:'hold',
      segment:{batch:'old',certificate:'cert-old',kg:150},target:{batch:'eq',kg:150}});
    db.write('review','confirm-replacement',{id:'repl-r'});
    db.journal.close();

    const reopened=new Journal(file,()=>firstDateIso());
    try {
      const r=reopened.read(state=>replacementView(state,actors.planner,'repl-r'));
      assert.equal(r.status,'applied');
      assert.equal(r.original.kg,150);
      assert.equal(r.target.batch,'eq');
      const alloc=reopened.read(state=>state.allocations.get('hold')!.allocation);
      assert.deepEqual(alloc.items.map(i=>[i.batch,i.kg,i.replacement??null]),[
        ['old',250,null],['eq',150,'repl-r']
      ]);
      assert.equal(reopened.read(state=>supplyBalance(state,'eq')).reservedKg,150);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});

function firstDateIso(){return '2026-04-20T08:00:00.000Z';}

test('confirm-replacement 统一入口按角色分流：客户确认与审核办成都走同一动作名',()=>{
  const db=baseOffice();
  try {
    publish(db,'old');
    publish(db,'new',{
      batch:{pathway:'residue',expectedKg:500},
      intake:{id:'int-new',day:'2026-04-12',acceptedKg:500,ticket:'磅单 new'},
      certificate:{issuer:'cooperative-air',externalId:'approval-new',serial:'serial-new',
        acceptedKg:500,intensity:260}
    });
    db.write('buyer','place-demand',{id:'need',agreement:'contract',station:'east',month:'2026-04',kg:800,memo:'分流'});
    db.write('planner','reserve-allocation',{id:'hold',demand:'need',items:[{batch:'old',kg:800}]});
    db.write('planner','apply-replacement',{id:'repl-dispatch',allocation:'hold',
      segment:{batch:'old',certificate:'cert-old',kg:300},target:{batch:'new',kg:300},
      agreement:'air-contract'});
    // 客户用统一动作名确认
    db.write('buyer','confirm-replacement',{id:'repl-dispatch',code:'DISPATCH-CONFIRM-1'});
    assert.equal(view(db,'repl-dispatch').status,'pending-review');
    // 审核用同一动作名确认办成
    db.write('review','confirm-replacement',{id:'repl-dispatch'});
    assert.equal(view(db,'repl-dispatch').status,'applied');
    db.write('review','issue-claim',{id:'claim-dispatch',allocation:'hold'});
    assert.equal(db.journal.read(state=>state.claims.get('claim-dispatch')!.dueCents),79500);
  } finally {
    db.journal.close();
  }
});

test('命令别名与扁平入参同样受理换源',()=>{
  const db=baseOffice();
  try {
    publish(db,'old');
    publish(db,'eq',{batch:{expectedKg:600},intake:{id:'int-eq',day:'2026-04-11',acceptedKg:600,ticket:'磅单 eq'},
      certificate:{acceptedKg:600,intensity:205}});
    db.write('buyer','place-demand',{id:'need',agreement:'contract',station:'east',month:'2026-04',kg:400,memo:'别名'});
    db.write('planner','reserve-allocation',{id:'hold',demand:'need',items:[{batch:'old',kg:400}]});
    // 别名 request-replacement + 扁平字段（无 segment/target 嵌套）
    db.write('planner','request-replacement',{
      id:'repl-alias',allocation:'hold',
      batch:'old',certificate:'cert-old',kg:150,
      targetBatch:'eq',targetKg:150
    },'alias-key-1');
    assert.equal(view(db,'repl-alias').status,'pending-review');
    // 别名 approve-replacement 完成审核确认
    db.write('review','approve-replacement',{id:'repl-alias'},'alias-key-2');
    const alloc=db.journal.read(state=>state.allocations.get('hold')!.allocation);
    assert.deepEqual(alloc.items.map(i=>[i.batch,i.kg,i.replacement??null]),[
      ['old',250,null],['eq',150,'repl-alias']
    ]);
  } finally {
    db.journal.close();
  }
});
