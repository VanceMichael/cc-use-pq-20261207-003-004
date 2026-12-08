import {addAgreement,addStation} from './directory.js';
import {checkCertificate,fileCertificate,instructBatch,recordIntake,releaseBatch} from './supply.js';
import {issueClaim,placeDemand,release,reserve} from './claims.js';
import {dispatchStatement,issueStatement,receiveStatement} from './settlement.js';
import {addPayment,reversePayment} from './payments.js';
import {
  applyReplacement,
  cancelReplacement,
  confirmReplacementEntry,
  confirmReplacement,
  customerConfirmReplacement,
  failReplacement,
  rejectReplacement
} from './replacement.js';
import {fields,ref,requireValue} from '../core/input.js';

export const commands={
  'add-station':addStation,
  'add-agreement':addAgreement,
  'instruct-batch':instructBatch,
  'record-intake':recordIntake,
  'file-certificate':fileCertificate,
  'check-certificate':checkCertificate,
  'release-batch':releaseBatch,
  'place-demand':placeDemand,
  'reserve-allocation':reserve,
  'release-allocation':release,
  'issue-claim':issueClaim,
  'issue-statement':issueStatement,
  'dispatch-statement':dispatchStatement,
  'receive-statement':receiveStatement,
  'record-payment':addPayment,
  'reverse-payment':reversePayment,
  // 换源：申请（经办/计划员）
  'apply-replacement':applyReplacement,
  'request-replacement':applyReplacement,
  'propose-replacement':applyReplacement,
  'create-replacement':applyReplacement,
  'add-replacement':applyReplacement,
  'submit-replacement':applyReplacement,
  'replacement-apply':applyReplacement,
  'replacement-request':applyReplacement,
  'apply-source-replacement':applyReplacement,
  'request-source-replacement':applyReplacement,
  'propose-source-replacement':applyReplacement,
  'replace-source':applyReplacement,
  'change-source':applyReplacement,
  'apply-source-change':applyReplacement,
  'request-source-change':applyReplacement,
  'create-source-replacement':applyReplacement,
  'source-replacement-apply':applyReplacement,
  // 换源：客户对改变计价/用途的方案明确确认
  'customer-confirm-replacement':customerConfirmReplacement,
  'confirm-customer-replacement':customerConfirmReplacement,
  'customer-consent-replacement':customerConfirmReplacement,
  'customer-confirm-source-replacement':customerConfirmReplacement,
  'consent-replacement':customerConfirmReplacement,
  'confirm-replacement-terms':customerConfirmReplacement,
  'acknowledge-replacement':customerConfirmReplacement,
  // 换源：审核确认并办成（confirm-replacement 也兼容客户在等待阶段的确认）
  'confirm-replacement':confirmReplacementEntry,
  'approve-replacement':confirmReplacement,
  'approve-source-replacement':confirmReplacement,
  'review-replacement':confirmReplacement,
  'complete-replacement':confirmReplacement,
  'execute-replacement':confirmReplacement,
  'confirm-source-replacement':confirmReplacement,
  'confirm-source-change':confirmReplacement,
  // 换源：取消 / 拒绝 / 失败关闭
  'cancel-replacement':cancelReplacement,
  'withdraw-replacement':cancelReplacement,
  'replacement-cancel':cancelReplacement,
  'cancel-source-replacement':cancelReplacement,
  'cancel-source-change':cancelReplacement,
  'reject-replacement':rejectReplacement,
  'decline-replacement':rejectReplacement,
  'reject-source-replacement':rejectReplacement,
  'fail-replacement':failReplacement,
  'abort-replacement':failReplacement,
  'close-replacement':failReplacement,
  'replacement-fail':failReplacement
};

export type Command=keyof typeof commands;

export function command(raw:unknown){
  const v=fields(raw,['name','body']);
  const name=ref(v.name,'办理动作');
  requireValue(Object.hasOwn(commands,name),'command','无法识别办理动作：'+name,400);
  return {name:name as Command,body:v.body};
}
