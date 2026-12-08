import {absent,integer,label,object,present,ref,requireValue,sum} from '../core/input.js';
import {agreementFor,ensureOpen,permissions} from './directory.js';
import {supplyBalance} from './supply.js';
import type {
  Agreement,
  Allocation,
  AllocationItem,
  Certificate,
  Context,
  Event,
  Pathway,
  Replacement,
  ReplacementConsent,
  ReplacementStatus,
  ReplacementTerm,
  State
} from './model.js';

export const OPEN_REPLACEMENT_STATUSES:readonly ReplacementStatus[]=['awaiting-customer','pending-review'];

export function isOpenReplacementStatus(status:string):boolean{
  return status==='awaiting-customer'||status==='pending-review';
}

export function replacementOf(state:State,id:string):Replacement{
  return present(state.replacements,id).replacement;
}

/** 两份请求是否指向同一预约段（同一占用、同一原批次与证书） */
export function sameReplacementSegment(a:Replacement['original'],b:Replacement['original']):boolean{
  return a.allocation===b.allocation&&a.batch===b.batch&&a.certificate===b.certificate;
}

export function replacementsForAllocation(state:State,allocation:string):Replacement[]{
  return [...state.replacements.values()]
    .map(entry=>entry.replacement)
    .filter(r=>r.original.allocation===allocation)
    .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
}

export function replacementsForDemand(state:State,demand:string):Replacement[]{
  return [...state.replacements.values()]
    .map(entry=>entry.replacement)
    .filter(r=>r.original.demand===demand)
    .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
}

function termOf(agreement:Agreement):ReplacementTerm{
  return {
    agreement:agreement.id,
    customer:agreement.customer,
    purpose:agreement.purpose,
    pathways:[...agreement.pathways],
    maxIntensity:agreement.maxIntensity,
    centsPerKilogram:agreement.centsPerKilogram
  };
}

function pick(raw:Record<string,unknown>,keys:string[]):unknown{
  for (const key of keys){
    if (Object.hasOwn(raw,key)&&raw[key]!==undefined) return raw[key];
  }
  return undefined;
}

function optionalRef(raw:unknown,field:string):string|null{
  if (raw===undefined||raw===null) return null;
  return ref(raw,field);
}

interface TargetEvaluation {
  agreement:Agreement;
  term:ReplacementTerm;
  proof:Certificate;
  pathway:Pathway;
  freeKg:number;
}

/**
 * 按与预留占用相同的边界核验新来源：同站同月、合同路线、已复核发布证书、
 * 强度阈值、协议签收窗口与可用量（含其他换源暂留）。
 * 确认时传入 ownReplacementId，把本笔已暂留量视为可转换的占用，避免重复扣减。
 */
function evaluateTarget(state:State,args:{
  station:string;month:string;agreementId:string;batchId:string;kg:number;ownReplacementId?:string;
}):TargetEvaluation{
  const batchEntry=present(state.batches,args.batchId);
  const {batch}=batchEntry;
  requireValue(batch.station===args.station&&batch.month===args.month,
    'supply-scope','新来源批次须与原预约在相同站点与月份');
  const agreement=agreementFor(state,args.agreementId,args.station,args.month);
  const balance=supplyBalance(state,batch.id);
  const proof=balance.certificate;
  requireValue(proof,'supply-capacity','新来源尚无已发布的复核证书，不能换源',409);
  const certificateEntry=present(state.certificates,proof.id);
  requireValue(certificateEntry.check?.outcome==='approve','supply-check','新来源证书尚未复核通过',409);
  requireValue(agreement.pathways.includes(batch.pathway),'supply-path',
    '新来源路线不在适用合同的认可范围');
  let ownProvisional=0;
  if (args.ownReplacementId){
    const own=state.replacements.get(args.ownReplacementId)?.replacement;
    if (own&&isOpenReplacementStatus(own.status)&&own.target.batch===batch.id){
      ownProvisional=own.provisional.kg;
    }
  }
  requireValue(args.kg<=balance.freeKg+ownProvisional,'supply-capacity',
    '新来源可用量不足：可能已被其他预约占用或暂留',409);
  requireValue(proof.intensity<=agreement.maxIntensity,'supply-intensity',
    '新证明强度超过适用合同的强度阈值');
  const weightInWindow=sum(batchEntry.intakes
    .filter(i=>i.day>=agreement.validFrom&&i.day<=agreement.validThrough)
    .map(i=>i.acceptedKg),'协议期间签收量');
  requireValue(weightInWindow>=balance.acceptedKg,'supply-days',
    '新批次存在协议有效期外的签收，不能按该合同换源');
  return {agreement,term:termOf(agreement),proof,pathway:batch.pathway,freeKg:balance.freeKg};
}

interface ParsedApply {
  id:string;
  allocation:string;
  segmentBatch:string;
  segmentCertificate:string|null;
  segmentKg:number;
  targetBatch:string;
  targetKg:number;
  agreementId:string|undefined;
  note:string;
}

function parseApply(rawInput:unknown):ParsedApply{
  const raw=object(rawInput);
  const id=ref(pick(raw,['id','requestId','replacementId']),'换源申请号');
  const allocation=ref(pick(raw,['allocation','allocationId','reservation','hold']),'原预约编号');

  const segmentRaw=pick(raw,['segment','originalSegment','original','from']);
  let segmentBatch:unknown;
  let segmentCertificate:unknown;
  let segmentKgRaw:unknown;
  if (segmentRaw&&typeof segmentRaw==='object'&&!Array.isArray(segmentRaw)){
    const segment=object(segmentRaw);
    segmentBatch=pick(segment,['batch','sourceBatch','originalBatch']);
    segmentCertificate=pick(segment,['certificate','certificateId','cert','sourceCertificate']);
    segmentKgRaw=pick(segment,['kg','kilograms','quantity']);
  } else {
    segmentBatch=pick(raw,['batch','sourceBatch','fromBatch','originalBatch']);
    segmentCertificate=pick(raw,['certificate','sourceCertificate','originalCertificate','certificateId']);
    segmentKgRaw=pick(raw,['kg','segmentKg','originalKg','replaceKg','quantity']);
  }
  const segmentBatchId=ref(segmentBatch,'原工艺批次');
  const segmentCertificateId=optionalRef(segmentCertificate,'原证书');
  const segmentKg=integer(segmentKgRaw,1,100_000_000,'替换段数量');

  const targetRaw=pick(raw,['target','targetSegment','to','newSource','alternative']);
  let targetBatchRaw:unknown;
  let targetKgRaw:unknown;
  if (targetRaw&&typeof targetRaw==='object'&&!Array.isArray(targetRaw)){
    const target=object(targetRaw);
    targetBatchRaw=pick(target,['batch','sourceBatch','newBatch','toBatch']);
    targetKgRaw=pick(target,['kg','kilograms','quantity']);
  } else {
    targetBatchRaw=pick(raw,['targetBatch','newBatch','toBatch','alternativeBatch','replacementBatch']);
    targetKgRaw=pick(raw,['targetKg','newKg','toKg','replacementKg']);
  }
  const targetBatch=ref(targetBatchRaw,'新来源批次');
  if (targetKgRaw===undefined) targetKgRaw=segmentKg;
  const targetKg=integer(targetKgRaw,1,100_000_000,'新方案数量');

  const agreementRaw=pick(raw,['agreement','newAgreement','targetAgreement','contract','agreementId']);
  const agreementId=agreementRaw===undefined?undefined:ref(agreementRaw,'新方案协议号');
  const noteRaw=pick(raw,['note','reason','memo','说明']);
  const note=noteRaw===undefined?'':label(noteRaw,'换源说明',400);
  return {id,allocation,segmentBatch:segmentBatchId,segmentCertificate:segmentCertificateId,
    segmentKg,targetBatch,targetKg,agreementId,note};
}

/** 经办（计划员）提出换源申请：原预约不动，仅为新方案登记暂留量 */
export function applyReplacement(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const input=parseApply(raw);
  permissions(actor,['planner']);
  absent(state.replacements,input.id);
  const hold=present(state.allocations,input.allocation);
  const {allocation}=hold;
  permissions(actor,['planner'],allocation.station);
  const {demand}=present(state.demands,allocation.demand);
  ensureOpen(state,allocation.station,demand.month);
  requireValue(!hold.claim&&hold.releasedNote===null,'replacement-state',
    '原预约已发放凭证或已释放；已发凭证只走凭证调整，换源入口拒绝修改',409);

  const item=allocation.items.find(line=>line.batch===input.segmentBatch
    &&(input.segmentCertificate===null||line.certificate===input.segmentCertificate));
  requireValue(item,'replacement-segment','原预约中找不到对应批次与证书的具体段',404);
  requireValue(input.segmentKg<=item.kg,'replacement-segment-qty','替换数量超过原段的具体数量',409);
  requireValue(input.targetKg===input.segmentKg,'replacement-quantity',
    '换源按同数量段替换，新方案数量须与原段数量一致',409);

  const originalAgreement=agreementFor(state,demand.agreement,allocation.station,demand.month);
  const requestedAgreement=input.agreementId??originalAgreement.id;
  const evaluated=evaluateTarget(state,{
    station:allocation.station,month:demand.month,agreementId:requestedAgreement,
    batchId:input.targetBatch,kg:input.targetKg
  });
  requireValue(evaluated.term.customer===originalAgreement.customer,'replacement-customer',
    '新方案合同必须属于原预约的同一货主',409);
  const originalProof=present(state.certificates,item.certificate).source;
  const originalTerm=termOf(originalAgreement);
  const changes={
    agreementChanged:requestedAgreement!==originalAgreement.id,
    purposeChanged:evaluated.term.purpose!==originalTerm.purpose,
    priceChanged:evaluated.term.centsPerKilogram!==originalTerm.centsPerKilogram,
    intensityChanged:evaluated.proof.intensity!==originalProof.intensity,
    scopeChanged:!originalTerm.pathways.includes(evaluated.pathway)
      ||evaluated.proof.intensity>originalTerm.maxIntensity
  };
  const needsCustomer=changes.priceChanged||changes.purposeChanged;
  const replacement:Replacement={
    id:input.id,
    station:allocation.station,
    createdAt:at,
    createdBy:actor.id,
    note:input.note,
    status:needsCustomer?'awaiting-customer':'pending-review',
    equivalent:!needsCustomer&&!changes.scopeChanged,
    changes,
    original:{
      allocation:allocation.id,
      demand:demand.id,
      customer:originalAgreement.customer,
      station:allocation.station,
      month:demand.month,
      batch:item.batch,
      certificate:item.certificate,
      intensity:originalProof.intensity,
      kg:input.segmentKg,
      term:originalTerm
    },
    target:{
      batch:evaluated.proof.batch,
      certificate:evaluated.proof.id,
      intensity:evaluated.proof.intensity,
      kg:input.targetKg,
      term:evaluated.term
    },
    provisional:{batch:evaluated.proof.batch,certificate:evaluated.proof.id,kg:input.targetKg},
    consent:null,
    appliedAt:null,
    appliedBy:null,
    supersededBy:null,
    closedAt:null,
    closeNote:null
  };
  return [{type:'replacement-registered',value:replacement}];
}

/** 客户对改变计价或认可用途的换源方案作出明确确认 */
export function customerConfirmReplacement(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const rawInput=object(raw);
  const id=ref(pick(rawInput,['id','replacement','replacementId']),'换源申请号');
  const replacement=replacementOf(state,id);
  permissions(actor,['client'],undefined,replacement.original.customer);
  requireValue(replacement.status==='awaiting-customer','replacement-consent-state',
    '该换源申请当前状态为 '+replacement.status+'，不等待客户确认',409);
  const code=label(pick(rawInput,['code','confirmCode','confirmationCode','receipt'])??'',
    '客户确认凭据',120);
  const noteRaw=pick(rawInput,['note','reason','memo']);
  const note=noteRaw===undefined?'':label(noteRaw,'客户确认说明',400);
  const confirmIdRaw=pick(rawInput,['confirmId','confirmationId','consentId']);
  const consentId=confirmIdRaw===undefined?id+'-consent':ref(confirmIdRaw,'客户确认编号');
  const consent:ReplacementConsent={
    id:consentId,by:actor.id,at,code,note,
    purpose:replacement.target.term.purpose,
    centsPerKilogram:replacement.target.term.centsPerKilogram,
    kg:replacement.target.kg
  };
  return [{type:'replacement-consented',replacement:id,value:consent}];
}

/**
 * `confirm-replacement` 统一入口：
 * - 客户账号在 awaiting-customer 阶段调用 => 记录客户明确确认；
 * - 审核员在 pending-review 阶段调用 => 核验并办成换源；
 * 其他角色按权限拒绝。
 */
export function confirmReplacementEntry(state:State,ctx:Context,raw:unknown):Event[]{
  if (ctx.actor.role==='client') return customerConfirmReplacement(state,ctx,raw);
  if (ctx.actor.role==='reviewer') return confirmReplacement(state,ctx,raw);
  permissions(ctx.actor,['reviewer','client']);
  throw new Error('unreachable');
}

/** 审核员确认换源：原子完成分段替换，并关闭同段其他在途请求 */
export function confirmReplacement(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const rawInput=object(raw);
  const id=ref(pick(rawInput,['id','replacement','replacementId']),'换源申请号');
  const replacement=replacementOf(state,id);
  permissions(actor,['reviewer'],replacement.station);
  requireValue(replacement.status==='pending-review','replacement-state',
    '换源申请当前状态为 '+replacement.status+'，不能确认办成',409);
  requireValue(replacement.createdBy!==actor.id,'replacement-owner',
    '换源申请经办人与审核人不能为同一账号',403);
  const noteRaw=pick(rawInput,['note','reviewNote','reason']);
  const note=noteRaw===undefined?'':label(noteRaw,'审核确认说明',400);

  const hold=present(state.allocations,replacement.original.allocation);
  const {allocation}=hold;
  const {demand}=present(state.demands,allocation.demand);
  ensureOpen(state,replacement.station,demand.month);
  requireValue(!hold.claim&&hold.releasedNote===null,'replacement-state',
    '原预约已发放凭证或已释放，换源入口拒绝修改',409);
  const matched=allocation.items.find(line=>
    line.batch===replacement.original.batch&&line.certificate===replacement.original.certificate);
  requireValue(matched&&replacement.original.kg<=matched.kg,'replacement-segment',
    '原预约对应段已变化，无法按申请换源',409);
  if (replacement.changes.priceChanged||replacement.changes.purposeChanged){
    requireValue(replacement.consent,'replacement-consent',
      '换源改变计价或认可用途，须先取得客户明确确认',409);
  }
  // 确认时点再次核验新来源；本笔暂留量转换为正式分段，原预约段此前始终未释放。
  evaluateTarget(state,{
    station:replacement.station,month:replacement.original.month,
    agreementId:replacement.target.term.agreement,batchId:replacement.target.batch,
    kg:replacement.target.kg,ownReplacementId:id
  });

  const basis=replacement.changes.priceChanged||replacement.changes.purposeChanged
    ?'reconfirmed':'original';
  const newItem:AllocationItem={
    batch:replacement.target.batch,
    certificate:replacement.target.certificate,
    kg:replacement.target.kg,
    replacement:id,
    agreement:replacement.target.term.agreement,
    purpose:replacement.target.term.purpose,
    centsPerKilogram:replacement.target.term.centsPerKilogram,
    priceBasis:basis,
    origin:{
      allocation:replacement.original.allocation,
      batch:replacement.original.batch,
      certificate:replacement.original.certificate,
      kg:replacement.original.kg
    }
  };
  if (replacement.consent) newItem.confirmation=replacement.consent.id;

  const index=allocation.items.indexOf(matched);
  const items=allocation.items.slice();
  items.splice(index,1);
  const remainder=matched.kg-replacement.original.kg;
  if (remainder>0){
    items.splice(index,0,{...matched,kg:remainder});
  }
  items.push(newItem);
  const updatedAllocation:Allocation={...allocation,items};
  requireValue(sum(items.map(line=>line.kg),'换源后预约量')===allocation.kg,
    'replacement-quantity','换源后预约总量发生变化',500);

  const applied:Replacement={
    ...replacement,
    status:'applied',
    appliedAt:at,
    appliedBy:actor.id,
    closedAt:at,
    closeNote:note||replacement.closeNote
  };
  const events:Event[]=[{type:'replacement-applied',replacement:applied,allocation:updatedAllocation}];

  // 同一段的其他在途请求只能有一笔办成：其余立即标记被取代并释放其暂留。
  const rivals=[...state.replacements.values()].map(entry=>entry.replacement)
    .filter(other=>other.id!==id
      &&sameReplacementSegment(other.original,replacement.original)
      &&isOpenReplacementStatus(other.status));
  for (const rival of rivals){
    events.push({
      type:'replacement-superseded',replacement:rival.id,by:id,at,
      note:'同一段已由换源申请 '+id+' 办成；本笔请求关闭，其新源暂留释放，原承诺以 '+id+' 的分段为准'
    });
  }
  return events;
}

/** 取消换源申请：经办或该客户均可；取消后暂留释放，原预约不受影响 */
export function cancelReplacement(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const rawInput=object(raw);
  const id=ref(pick(rawInput,['id','replacement','replacementId']),'换源申请号');
  const replacement=replacementOf(state,id);
  permissions(actor,['planner','client'],replacement.station,replacement.original.customer);
  requireValue(isOpenReplacementStatus(replacement.status),'replacement-state',
    '换源申请当前状态为 '+replacement.status+'，不能取消',409);
  const noteRaw=pick(rawInput,['note','reason','memo']);
  const note=noteRaw===undefined?'由 '+actor.id+' 取消换源申请，新方案暂留释放，原预约继续有效':
    label(noteRaw,'取消原因',400);
  return [{type:'replacement-cancelled',replacement:id,at,note}];
}

/** 审核员拒绝换源申请 */
export function rejectReplacement(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const rawInput=object(raw);
  const id=ref(pick(rawInput,['id','replacement','replacementId']),'换源申请号');
  const replacement=replacementOf(state,id);
  permissions(actor,['reviewer'],replacement.station);
  requireValue(isOpenReplacementStatus(replacement.status),'replacement-state',
    '换源申请当前状态为 '+replacement.status+'，不能拒绝',409);
  const noteRaw=pick(rawInput,['note','reason','reviewNote']);
  const note=noteRaw===undefined?'审核未通过换源申请':label(noteRaw,'拒绝依据',400);
  return [{type:'replacement-rejected',replacement:id,at,note}];
}

/** 新来源被占用或证明失效等情况下，经办/审核宣告新方案失败；原预约始终保留 */
export function failReplacement(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const rawInput=object(raw);
  const id=ref(pick(rawInput,['id','replacement','replacementId']),'换源申请号');
  const replacement=replacementOf(state,id);
  permissions(actor,['planner','reviewer'],replacement.station);
  requireValue(isOpenReplacementStatus(replacement.status),'replacement-state',
    '换源申请当前状态为 '+replacement.status+'，不能标记失败',409);
  const noteRaw=pick(rawInput,['note','reason']);
  const note=noteRaw===undefined?'新来源无法落实，换源失败，原预约继续按原承诺办理':
    label(noteRaw,'失败原因',400);
  return [{type:'replacement-failed',replacement:id,at,note}];
}
