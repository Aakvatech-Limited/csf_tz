function customs_summary(frm) {
 const rows=frm.doc.item_taxes||[], valuations=frm.doc.valuations||[];
 const assessed=valuations.find(r=>r.valuation_state==='Assessed');
 const declared=valuations.find(r=>r.valuation_state==='Declared');
 const state=assessed?'Assessed':declared?'Declared':'Awaiting Declaration';
 const taxField=assessed?'assessed_amount':'declared_tax_amount';
 const t={IMP:0,CPF:0,RDL:0,VAT:0,Other:0};
 let cap=0,rec=0,relief=0;
 rows.forEach(r=>{
   const a=flt(r[taxField]);
   t[['IMP','CPF','RDL','VAT'].includes(r.tax_type)?r.tax_type:'Other']+=a;
   relief+=flt(assessed?r.relief_amount:r.declared_relief_amount);
   if(assessed){
     if(r.accounting_treatment==='Capitalizable')cap+=a;
     if(r.accounting_treatment==='Recoverable')rec+=a;
     if(r.accounting_treatment==='Partially Recoverable'){cap+=flt(r.capitalizable_amount);rec+=flt(r.recoverable_amount);}
   }
 });
 const total=Object.values(t).reduce((a,b)=>a+b,0);
 const money=n=>frappe.utils.escape_html(format_currency(n,frm.doc.assessment_currency||'TZS'));
 const labels={IMP:'Import Duty',CPF:'Customs Processing Fee',RDL:'Railway Development Levy',VAT:'Import VAT',Other:'Other Taxes'};
 const colors={IMP:'#376a99',CPF:'#9474bf',RDL:'#e7a33e',VAT:'#159a88',Other:'#888'};
 const bar=Object.keys(t).map(k=>'<div style="background:'+colors[k]+';width:'+(total>0?Math.max(0,t[k]/total*100):0)+'%"></div>').join('');
 const lines=Object.keys(t).map(k=>'<div style="display:flex;gap:10px;padding:6px 0;align-items:center"><span style="width:10px;height:10px;background:'+colors[k]+'"></span><span style="flex:1">'+labels[k]+'</span><strong>'+money(t[k])+'</strong><span style="width:55px;text-align:right">'+(total>0?(t[k]/total*100).toFixed(1):'0.0')+'%</span></div>').join('');
 const card=(l,n)=>'<div style="border:1px solid var(--border-color);padding:12px;border-radius:8px;flex:1;min-width:180px"><div>'+l+'</div><strong style="font-size:19px">'+money(n)+'</strong></div>';
 const cards=(declared?card('Declared customs value',flt(declared.total_customs_value)):'')+(assessed?card('Assessed customs value',flt(assessed.total_customs_value)):'')+card('Potential non-VAT taxes',total-t.VAT)+card('Potential import VAT',t.VAT)+(assessed?card('Classified capitalizable taxes',cap)+card('Classified recoverable taxes',rec):'')+card('Reported relief',relief);
 let note=assessed?'Potential amounts are indicative; accounting classification requires verification. Relief is reported separately.':'Provisional declaration only. Assessed amounts and final accounting classification await the TRA assessment.';
 if(!assessed&&!declared)note='Upload a declaration or assessment PDF from the list view to populate this summary.';
 const title=assessed?'Total assessed duties and taxes':declared?'Total declared duties and taxes (provisional)':'Awaiting PDF import';
 frm.get_field('tax_summary').$wrapper.html('<div style="border:1px solid var(--border-color);border-radius:12px;padding:20px"><h4>Consolidated Customs Tax Summary</h4><p class="text-muted">'+state+'</p><div>'+title+'</div><div style="font-size:30px;font-weight:700">'+money(total)+'</div><div style="display:flex;height:10px;overflow:hidden;border-radius:8px;margin:12px 0">'+bar+'</div>'+lines+'<hr><div style="display:flex;flex-wrap:wrap;gap:10px">'+cards+'</div><p style="margin-top:12px;color:var(--text-muted)">'+note+'</p></div>');
}
frappe.ui.form.on('TRA Customs Assessment',{refresh:customs_summary,assessment_currency:customs_summary,validate:customs_summary});
frappe.ui.form.on('Customs Assessment Tax',{item_taxes_add:customs_summary,item_taxes_remove:customs_summary,tax_type:customs_summary,assessed_amount:customs_summary,declared_tax_amount:customs_summary,relief_amount:customs_summary,declared_relief_amount:customs_summary,accounting_treatment:customs_summary,recoverable_amount:customs_summary,capitalizable_amount:customs_summary});
frappe.ui.form.on('Customs Assessment Valuation',{valuations_add:customs_summary,valuations_remove:customs_summary,valuation_state:customs_summary,total_customs_value:customs_summary});

