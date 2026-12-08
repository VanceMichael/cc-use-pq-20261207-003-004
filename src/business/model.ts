export const roles=['administrator','receiving','planner','reviewer','finance','client'] as const;
export const pathways=['waste-oil','residue','synthetic'] as const;
export const uses=['airline-program','freight-program'] as const;
export type Role=typeof roles[number];
export type Pathway=typeof pathways[number];
export type Use=typeof uses[number];
export type PriceBasis='original'|'reconfirmed';
export type ReplacementStatus=
  | 'awaiting-customer'
  | 'pending-review'
  | 'applied'
  | 'cancelled'
  | 'rejected'
  | 'failed'
  | 'superseded';

export interface Actor {
  id:string;
  role:Role;
  station:string|null;
  customer:string|null;
}
export interface Station {
  id:string;
  name:string;
  opened:string;
  currency:string;
}
export interface Agreement {
  id:string;
  customer:string;
  station:string;
  validFrom:string;
  validThrough:string;
  pathways:Pathway[];
  purpose:Use;
  maxKilograms:number;
  maxIntensity:number;
  centsPerKilogram:number;
}
export interface Batch {
  station:string;
  id:string;
  supplier:string;
  supplierLot:string;
  pathway:Pathway;
  sourceRef:string;
  expectedKg:number;
  month:string;
}
export interface Intake {
  id:string;
  batch:string;
  station:string;
  day:string;
  acceptedKg:number;
  heldKg:number;
  ticket:string;
}
export interface Certificate {
  id:string;
  batch:string;
  issuer:string;
  externalId:string;
  serial:string;
  acceptedKg:number;
  intensity:number;
  method:string;
  evidence:string;
}
export interface Check {
  signer:string;
  at:string;
  outcome:'approve'|'reject';
  note:string;
}
export interface Demand {
  id:string;
  agreement:string;
  station:string;
  month:string;
  kg:number;
  memo:string;
}
export interface AllocationItem {
  batch:string;
  certificate:string;
  kg:number;
  /** 该段由哪份换源申请产生 */
  replacement?:string;
  /** 该段计价与认可用途所适用的合同（缺省沿用预约所属协议） */
  agreement?:string;
  purpose?:Use;
  centsPerKilogram?:number;
  priceBasis?:PriceBasis;
  /** 改变计价或用途时的客户明确确认编号 */
  confirmation?:string;
  /** 换源段对应的原预约段追溯（数量与证书） */
  origin?:{allocation:string;batch:string;certificate:string;kg:number};
}
export interface Allocation {
  id:string;
  demand:string;
  station:string;
  kg:number;
  items:Array<AllocationItem>;
}
export interface ClaimLine {
  batch:string;
  certificate:string;
  kg:number;
  intensity:number;
  method:string;
  evidence:string;
  agreement?:string;
  purpose?:Use;
  centsPerKilogram?:number;
  priceBasis?:PriceBasis;
  replacement?:string;
  confirmation?:string;
  origin?:{allocation:string;batch:string;certificate:string;kg:number};
}
export interface PriceSegment {
  basis:PriceBasis;
  agreement:string;
  purpose:Use;
  kg:number;
  centsPerKilogram:number;
  dueCents:number;
  replacements:string[];
  confirmations:string[];
  batches:string[];
}
export interface Claim {
  id:string;
  allocation:string;
  demand:string;
  agreement:string;
  station:string;
  customer:string;
  month:string;
  purpose:Use;
  kg:number;
  centsPerKilogram:number;
  dueCents:number;
  lines:ClaimLine[];
}
export interface StatementLine {
  claim:string;
  customer:string;
  agreement:string;
  purpose:Use;
  kg:number;
  dueCents:number;
  proof:string;
  /** 同一账单行内按价格依据拆分的分段证据金额（原价段 / 重新确认段） */
  segments?:PriceSegment[];
  originalKg?:number;
  originalCents?:number;
  reconfirmedKg?:number;
  reconfirmedCents?:number;
}
export interface Statement {
  id:string;
  station:string;
  month:string;
  issuedAt:string;
  by:string;
  currency:string;
  lines:StatementLine[];
  totalKg:number;
  totalCents:number;
  proof:string;
}
export interface StatementEntry {
  statement:Statement;
  dispatch:{reference:string;sentAt:string}|null;
  receipts:ReadonlyMap<string,{code:string;receivedAt:string}>;
}

export interface Payment {
  id:string;
  statement:string;
  customer:string;
  bankRef:string;
  day:string;
  currency:string;
  total:number;
  assignments:Array<{claim:string;cents:number}>;
  registeredAt:string;
  by:string;
}
export interface PaymentAdjustment {
  id:string;
  payment:string;
  bankRef:string;
  day:string;
  reason:string;
  total:number;
  assignments:Array<{claim:string;cents:number}>;
  registeredAt:string;
  by:string;
}

export interface ReplacementTerm {
  agreement:string;
  customer:string;
  purpose:Use;
  pathways:Pathway[];
  maxIntensity:number;
  centsPerKilogram:number;
}
export interface ReplacementOriginal {
  /** 原预约（占用）编号 */
  allocation:string;
  demand:string;
  customer:string;
  station:string;
  month:string;
  /** 原工艺批次 */
  batch:string;
  /** 原证书 */
  certificate:string;
  intensity:number;
  /** 被替换的具体数量（千克） */
  kg:number;
  /** 当初客户同意的合同条款快照（价格、用途、强度阈值、路线范围） */
  term:ReplacementTerm;
}
export interface ReplacementTarget {
  /** 同一站的另一来源批次 */
  batch:string;
  certificate:string;
  intensity:number;
  kg:number;
  /** 新方案适用合同条款快照 */
  term:ReplacementTerm;
}
export interface ReplacementConsent {
  id:string;
  by:string;
  at:string;
  code:string;
  note:string;
  purpose:Use;
  centsPerKilogram:number;
  kg:number;
}
export interface Replacement {
  id:string;
  station:string;
  createdAt:string;
  createdBy:string;
  note:string;
  status:ReplacementStatus;
  /** 等价条件：计价与认可用途均未改变（且新源在原合同认可范围内） */
  equivalent:boolean;
  changes:{
    agreementChanged:boolean;
    purposeChanged:boolean;
    priceChanged:boolean;
    intensityChanged:boolean;
    scopeChanged:boolean;
  };
  original:ReplacementOriginal;
  target:ReplacementTarget;
  /** 确认期间为新方案暂留的量（计入新批次可用量扣减） */
  provisional:{batch:string;certificate:string;kg:number};
  consent:ReplacementConsent|null;
  appliedAt:string|null;
  appliedBy:string|null;
  /** 被同段另一份请求取代时，指向办成的申请号 */
  supersededBy:string|null;
  closedAt:string|null;
  closeNote:string|null;
}
export interface ReplacementEntry {
  replacement:Replacement;
}

export type Event=
 | {type:'station-added';value:Station}
 | {type:'agreement-added';value:Agreement}
 | {type:'batch-instructed';value:Batch}
 | {type:'intake-recorded';value:Intake}
 | {type:'certificate-filed';value:Certificate}
 | {type:'certificate-checked';certificate:string;value:Check}
 | {type:'batch-released';batch:string;certificate:string}
 | {type:'demand-placed';value:Demand}
 | {type:'allocation-reserved';value:Allocation}
 | {type:'allocation-released';allocation:string;note:string}
 | {type:'claim-issued';value:Claim}
 | {type:'statement-issued';value:Statement}
 | {type:'statement-dispatched';statement:string;reference:string;at:string}
 | {type:'statement-received';statement:string;customer:string;code:string;at:string}
 | {type:'payment-recorded';value:Payment}
 | {type:'payment-reversed';value:PaymentAdjustment}
 | {type:'replacement-registered';value:Replacement}
 | {type:'replacement-consented';replacement:string;value:ReplacementConsent}
 | {type:'replacement-applied';replacement:Replacement;allocation:Allocation}
 | {type:'replacement-cancelled';replacement:string;at:string;note:string}
 | {type:'replacement-rejected';replacement:string;at:string;note:string}
 | {type:'replacement-failed';replacement:string;at:string;note:string}
 | {type:'replacement-superseded';replacement:string;by:string;at:string;note:string};

export interface BatchEntry {
  batch:Batch;
  intakes:Intake[];
  certificate:string|null;
  releasedCertificate:string|null;
}
export interface CertificateEntry {
  source:Certificate;
  filedBy:string;
  check:Check|null;
}
export interface DemandEntry {
  demand:Demand;
  raisedBy:string;
}
export interface AllocationEntry {
  allocation:Allocation;
  by:string;
  claim:string|null;
  releasedNote:string|null;
}

export interface State {
  stations:Map<string,Station>;
  agreements:Map<string,Agreement>;
  batches:Map<string,BatchEntry>;
  certificates:Map<string,CertificateEntry>;
  demands:Map<string,DemandEntry>;
  allocations:Map<string,AllocationEntry>;
  claims:Map<string,Claim>;
  statements:Map<string,StatementEntry>;
  payments:Map<string,Payment>;
  paymentAdjustments:Map<string,PaymentAdjustment>;
  replacements:Map<string,ReplacementEntry>;
}
export interface Context {
  actor:Actor;
  at:string;
}
