import {ordered,present,requireValue,sum} from '../core/input.js';
import {permissions} from '../business/directory.js';
import {supplyBalance} from '../business/supply.js';
import {
  isOpenReplacementStatus,
  replacementsForAllocation,
  replacementsForDemand,
  replacementOf,
  sameReplacementSegment
} from '../business/replacement.js';
import {digest} from '../core/canonical.js';
import type {Actor,Replacement,ReplacementStatus,State} from '../business/model.js';

export interface ReplacementListFilter {
  allocation?:string;
  demand?:string;
  station?:string;
  month?:string;
  status?:string;
}

const REPLACEMENT_STATUSES=['awaiting-customer','pending-review','applied','cancelled','rejected','failed','superseded'];

function visible(row:Replacement,user:Actor):boolean{
  if (user.role==='client') return row.original.customer===user.customer;
  if (user.role==='administrator') return true;
  return row.station===user.station;
}

function nextAction(r:Replacement):string|null{
  switch (r.status){
    case 'awaiting-customer': return 'customer-confirm-replacement';
    case 'pending-review': return 'confirm-replacement';
    default: return null;
  }
}

function commitmentState(state:State,r:Replacement){
  const hold=state.allocations.get(r.original.allocation);
  if (!hold) return 'missing';
  if (hold.releasedNote) return 'released';
  if (hold.claim) return 'issued';
  return 'reserved';
}

/** 换源详情：原承诺段、新方案暂留量及各自失效条件、竞争请求与实时可行性 */
export function replacementView(state:State,user:Actor,id:string){
  const r=replacementOf(state,id);
  if (user.role==='client'){
    permissions(user,['client'],undefined,r.original.customer);
  } else {
    permissions(user,['administrator','planner','reviewer','finance','receiving'],r.station);
  }

  const originalHold=state.allocations.get(r.original.allocation);
  const originalState=commitmentState(state,r);
  const targetBalance=supplyBalance(state,r.target.batch);
  const targetCert=present(state.certificates,r.target.certificate);
  const open=isOpenReplacementStatus(r.status);

  const originalCommitment={
    kind:'original-commitment',
    label:'原承诺（未替换量与被替换段在办成前始终保留）',
    allocation:r.original.allocation,
    demand:r.original.demand,
    batch:r.original.batch,
    certificate:r.original.certificate,
    intensity:r.original.intensity,
    kg:r.original.kg,
    agreement:r.original.term.agreement,
    customer:r.original.term.customer,
    purpose:r.original.term.purpose,
    pathways:[...r.original.term.pathways],
    maxIntensity:r.original.term.maxIntensity,
    centsPerKilogram:r.original.term.centsPerKilogram,
    allocationState:originalState,
    stillUsable:originalState==='reserved',
    invalidationConditions:[
      '原预约被经办人释放（release-allocation）后该承诺终止',
      '原预约发放凭证（issue-claim）后只能走凭证调整，换源入口不再受理',
      '站点该月账单出具（period-closed）后业务月锁定',
      '原证书登记内容与复核结论以台账为准'
    ]
  };

  const provisionalHold={
    kind:'new-plan-provisional',
    label:'为新方案暂留的量（确认期间计入新来源批次占用）',
    batch:r.provisional.batch,
    certificate:r.provisional.certificate,
    intensity:r.target.intensity,
    kg:r.provisional.kg,
    agreement:r.target.term.agreement,
    purpose:r.target.term.purpose,
    centsPerKilogram:r.target.term.centsPerKilogram,
    held:open,
    accountedInFreeKg:open,
    state:r.status==='applied'?'converted-into-allocation-segment':open?'held':
      r.status==='superseded'?'released-to-winner':r.status==='failed'?'released-after-failure':'released',
    invalidationConditions:[
      '申请被取消（cancel-replacement）或审核拒绝（reject-replacement）时释放',
      '同一段另一份请求办成后本笔被取代（superseded），暂留释放',
      '新来源证书复核不通过或未发布时不能办成，原预约不受影响',
      '新来源可用量被其他预约/暂留占用导致确认失败时，本笔可宣告失败并释放'
    ]
  };

  const viability={
    targetBatchFreeKg:targetBalance.freeKg,
    targetCertificateApproved:targetCert.check?.outcome==='approve',
    targetCertificateCheck:targetCert.check?.outcome??null,
    // 本笔暂留已扣减在 freeKg 中；确认转换时自有暂留可转为正式分段
    convertibleKg:targetBalance.freeKg+r.provisional.kg,
    capacitySufficient:r.target.kg<=targetBalance.freeKg+(open?r.provisional.kg:0),
    originalStillReserved:originalState==='reserved'
  };

  const related=[...state.replacements.values()].map(e=>e.replacement)
    .filter(other=>other.id!==r.id&&sameReplacementSegment(other.original,r.original))
    .sort((a,b)=>ordered(a.id,b.id))
    .map(other=>({
      id:other.id,
      status:other.status,
      state:other.status,
      targetBatch:other.target.batch,
      targetKg:other.target.kg,
      equivalent:other.equivalent,
      supersededBy:other.supersededBy,
      closedAt:other.closedAt,
      closeNote:other.closeNote
    }));

  return {
    ...r,
    state:r.status,
    amountUnit:'cents',
    requiresCustomerConfirmation:r.status==='awaiting-customer',
    nextAction:nextAction(r),
    originalCommitment,
    provisionalHold,
    viability,
    related,
    proof:digest(r)
  };
}

export function listReplacements(state:State,user:Actor,filter:ReplacementListFilter={}){
  if (filter.status){
    requireValue(['awaiting-customer','pending-review','applied','cancelled','rejected','failed','superseded']
      .includes(filter.status),'choice','不支持的换源状态',400);
  }
  let rows=[...state.replacements.values()].map(entry=>entry.replacement).filter(r=>visible(r,user));
  if (filter.allocation) rows=rows.filter(r=>r.original.allocation===filter.allocation);
  if (filter.demand) rows=rows.filter(r=>r.original.demand===filter.demand);
  if (filter.station) rows=rows.filter(r=>r.station===filter.station);
  if (filter.month) rows=rows.filter(r=>r.original.month===filter.month);
  if (filter.status) rows=rows.filter(r=>r.status===filter.status);
  rows.sort((a,b)=>ordered(a.id,b.id));
  const items=rows.map(r=>({
    id:r.id,
    status:r.status,
    state:r.status,
    station:r.station,
    equivalent:r.equivalent,
    changes:r.changes,
    allocation:r.original.allocation,
    demand:r.original.demand,
    customer:r.original.customer,
    month:r.original.month,
    originalBatch:r.original.batch,
    originalCertificate:r.original.certificate,
    segmentKg:r.original.kg,
    targetBatch:r.target.batch,
    targetCertificate:r.target.certificate,
    targetKg:r.target.kg,
    priceCentsPerKg:r.target.term.centsPerKilogram,
    purpose:r.target.term.purpose,
    requiresCustomerConfirmation:r.status==='awaiting-customer',
    supersededBy:r.supersededBy,
    createdAt:r.createdAt,
    appliedAt:r.appliedAt,
    closedAt:r.closedAt
  }));
  return {total:items.length,items};
}

export function allocationReplacementsView(state:State,user:Actor,allocationId:string){
  const hold=present(state.allocations,allocationId);
  const {demand}=present(state.demands,hold.allocation.demand);
  const agreement=present(state.agreements,demand.agreement);
  permissions(user,['administrator','planner','reviewer','finance','client'],
    hold.allocation.station,agreement.customer);
  const rows=replacementsForAllocation(state,allocationId);
  return {
    allocation:allocationId,
    demand:demand.id,
    state:hold.releasedNote?'released':hold.claim?'issued':'reserved',
    claim:hold.claim,
    replacements:rows.map(r=>replacementView(state,user,r.id))
  };
}

export function demandReplacementsView(state:State,user:Actor,demandId:string){
  const {demand}=present(state.demands,demandId);
  const agreement=present(state.agreements,demand.agreement);
  permissions(user,['administrator','planner','reviewer','finance','client'],
    demand.station,agreement.customer);
  const rows=replacementsForDemand(state,demandId);
  return {
    demand:demandId,
    replacements:rows.map(r=>replacementView(state,user,r.id))
  };
}

/** 供台账核对使用：统计换源暂留与已办成分段量 */
export function replacementTotals(state:State){
  const all=[...state.replacements.values()].map(e=>e.replacement);
  return {
    requests:all.length,
    open:sum(all.filter(r=>isOpenReplacementStatus(r.status)).map(()=>1),'在途换源'),
    applied:all.filter(r=>r.status==='applied').length,
    provisionalKg:sum(all.filter(r=>isOpenReplacementStatus(r.status)).map(r=>r.provisional.kg),'暂留量'),
    replacedKg:sum(all.filter(r=>r.status==='applied').map(r=>r.original.kg),'已替换量')
  };
}
