import {ordered,product,sum} from '../core/input.js';
import type {Claim,ClaimLine,PriceBasis,PriceSegment} from './model.js';

/** 凭证行适用单价：换源分段自带确认价，否则沿用凭证（原协议）单价 */
export function linePrice(line:ClaimLine,claim:Claim):number{
  return line.centsPerKilogram??claim.centsPerKilogram;
}

export function lineBasis(line:ClaimLine,claim:Claim):PriceBasis{
  return line.priceBasis??'original';
}

/** 按最终分段证据与各自价格复算凭证总额 */
export function claimDueCents(claim:Claim):number{
  return sum(claim.lines.map(line=>product(line.kg,linePrice(line,claim),'凭证分段费用')),'凭证费用');
}

interface Group extends PriceSegment {
  order:number;
}

/**
 * 把一张凭证的明细按价格依据/合同/单价归并为账单内的分段：
 * 同一条账单行里既可看到照原价的段，也可看到重新确认价格的段。
 */
export function claimPriceSegments(claim:Claim):PriceSegment[]{
  const groups=new Map<string,Group>();
  let order=0;
  for (const line of claim.lines){
    const basis=lineBasis(line,claim);
    const agreement=line.agreement??claim.agreement;
    const purpose=line.purpose??claim.purpose;
    const cents=linePrice(line,claim);
    const key=[basis,agreement,purpose,cents].join('|');
    let group=groups.get(key);
    if (!group){
      group={
        basis,agreement,purpose,kg:0,centsPerKilogram:cents,dueCents:0,
        replacements:[],confirmations:[],batches:[],order:order++
      };
      groups.set(key,group);
    }
    group.kg+=line.kg;
    group.dueCents+=product(line.kg,cents,'分段费用');
    if (line.replacement&&!group.replacements.includes(line.replacement)) group.replacements.push(line.replacement);
    if (line.confirmation&&!group.confirmations.includes(line.confirmation)) group.confirmations.push(line.confirmation);
    if (!group.batches.includes(line.batch)) group.batches.push(line.batch);
  }
  return [...groups.values()]
    .map(({order:_order,...segment})=>segment)
    .sort((a,b)=>Number(a.basis==='reconfirmed')-Number(b.basis==='reconfirmed')
      ||ordered(a.agreement,b.agreement)||ordered(a.basis,b.basis));
}

export function priceBasisTotals(claim:Claim){
  const segments=claimPriceSegments(claim);
  const pick=(basis:PriceBasis)=>({
    kg:sum(segments.filter(s=>s.basis===basis).map(s=>s.kg),'分段量'),
    cents:sum(segments.filter(s=>s.basis===basis).map(s=>s.dueCents),'分段金额')
  });
  const original=pick('original');
  const reconfirmed=pick('reconfirmed');
  return {originalKg:original.kg,originalCents:original.cents,
    reconfirmedKg:reconfirmed.kg,reconfirmedCents:reconfirmed.cents};
}
