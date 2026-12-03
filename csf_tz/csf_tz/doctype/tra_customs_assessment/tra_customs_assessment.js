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


frappe.ui.form.on("TRA Customs Assessment", {
 refresh(frm) {
  if(frm.is_new() || frm.doc.docstatus!==0) return;
  frm.add_custom_button(__("Link Masters"),()=>tra_master_dialog(frm));
  if(frm.doc.last_pdf_import_on && sessionStorage.getItem("tra_mapping_"+frm.doc.name)!==frm.doc.last_pdf_import_on){
   sessionStorage.setItem("tra_mapping_"+frm.doc.name,frm.doc.last_pdf_import_on);
   tra_master_dialog(frm);
  }
 }
});
async function tra_master_dialog(frm){
 const norm=s=>String(s||"").toUpperCase().replace(/[^A-Z0-9]/g,"");
 const rpc=async(method,args)=>(await frappe.call({method,args})).message;
 const list=(doctype,filters,fields)=>rpc("frappe.client.get_list",{doctype,filters,fields,limit_page_length:100});
 const escape=s=>frappe.utils.escape_html(String(s||""));
 const specs=[];
 const add=(label,dt,raw,obj,key,extra={})=>specs.push({label,dt,raw,obj,key,...extra});
 add("Exporter / Supplier","Supplier",frm.doc.supplier_name,frm.doc,"supplier",{tin:frm.doc.exporter_tin});
 add("Clearing Agent","Supplier",frm.doc.clearing_agent_name,frm.doc,"clearing_agent",{tin:frm.doc.clearing_agent_tin});
 for(const [key,label,dt] of [["company","Company","Company"],["country_of_last_consignment","Last Consignment Country","Country"],["trading_country","Trading Country","Country"],["country_of_export","Export Country","Country"],["country_of_destination","Destination Country","Country"],["delivery_term","Delivery Term","Incoterm"],["weight_uom","Weight UOM","UOM"],["invoice_currency","Invoice Currency","Currency"],["assessment_currency","Assessment Currency","Currency"],["freight_currency","Freight Currency","Currency"],["insurance_currency","Insurance Currency","Currency"],["other_charges_currency","Other Charges Currency","Currency"],["deductions_currency","Deductions Currency","Currency"]]) if(frm.doc[key]||!["other_charges_currency","deductions_currency"].includes(key))add(label,dt,frm.doc[key],frm.doc,key);
 async function match(s,supplier){
  if(s.obj[s.key])return s.obj[s.key];
  if(!s.raw)return "";
  if(s.dt==="Supplier"){
   const hits=new Set();
   for(const [field,value] of [["custom_tra_assessment_name",s.raw],["supplier_name",s.raw],["tax_id",s.tin]]){
    if(!value)continue;
    for(const row of await list("Supplier",{[field]:value,disabled:0},["name"]))hits.add(row.name);
   }
   return hits.size===1?[...hits][0]:"";
  }
  if(s.dt==="Item"){
   if(supplier){
    const res=await rpc("csf_tz.customs_assessment_api.tra_find_supplier_item_alias",{supplier,product_name:s.raw});
    if(res?.item_code)return res.item_code;
    if(res?.ambiguous)return "";
   }
   const hits=new Set();
   for(const f of ["item_code","item_name"])for(const row of await list("Item",{[f]:s.raw,disabled:0},["name"]))hits.add(row.name);
   for(const value of [s.obj.component_description,s.obj.model_specification].filter(Boolean)){
    if(norm(value)===norm(s.raw))continue;
    // Short descriptions may be shared by size variants: do not auto-match them.
   }
   return hits.size===1?[...hits][0]:"";
  }
  if(s.dt==="Customs Tariff Number"){
   const rows=await list(s.dt,{tariff_number:s.raw},["name"]);
   return rows.length===1?rows[0].name:"";
  }
  return "";
 }
 const fields=[{fieldtype:"HTML",fieldname:"intro",options:"<p>Review automatically matched masters. Unmatched fields allow selection or creation using the standard Link control. Saving aliases is optional and does not change existing names.</p>"},{fieldtype:"Check",fieldname:"remember",label:"Remember confirmed TRA supplier and product names for future imports",default:1},{fieldtype:"Check",fieldname:"remember_tax_defaults",label:"Remember company tax account defaults (manager permission required)",default:0}];
 let supplier=frm.doc.supplier;
 for(let i=0;i<specs.length;i++){
  const s=specs[i];s.id="map_"+i;
  try{s.matched=await match(s,supplier);}catch(e){s.matched=s.obj[s.key]||"";console.warn("TRA match",s.label,e);}
  if(s.key==="supplier")supplier=s.matched;
  fields.push({fieldtype:"Link",fieldname:s.id,label:s.label,options:s.dt,default:s.matched||"",description:escape(s.raw||"Not stated in PDF")+(s.matched?" · Matched":" · Select or create if applicable"),get_query:()=>({filters:s.dt==="Account"?{company:frm.doc.company,is_group:0}:["Supplier","Item"].includes(s.dt)?{disabled:0}:{}})});
 }
 fields.push({fieldtype:"Section Break",label:"Item Creation Defaults"},
 {fieldtype:"Link",fieldname:"new_item_group",label:"Default Item Group",options:"Item Group",get_query:()=>({filters:{is_group:0}})},
 {fieldtype:"Column Break"},
 {fieldtype:"Link",fieldname:"new_uom",label:"Default UOM",options:"UOM"},
 {fieldtype:"Check",fieldname:"new_stock_item",label:"Maintain Stock for New Items",default:1},
 {fieldtype:"Section Break",label:"Item / Component Mapping"});
 const tariffRows=[];
 for(const r of frm.doc.customs_items||[]){
  let tariff=r.customs_tariff_number||"";
  try{tariff=await match({dt:"Customs Tariff Number",raw:r.assessed_hs_code||r.declared_hs_code,obj:r,key:"customs_tariff_number"},supplier);}catch(e){console.warn(e);}
  tariffRows.push({source_row:r.name,item_number:r.customs_item_number,hs_code:r.assessed_hs_code||r.declared_hs_code,customs_tariff_number:tariff||""});
 }
 const itemRows=[];
 for(const r of frm.doc.item_components||[]){
  const raw=[r.component_description,r.model_specification].filter(Boolean).join(" | ");
  let matched=r.item_code||"";
  try{matched=await match({dt:"Item",raw,obj:r,key:"item_code"},supplier);}catch(e){console.warn(e);}
  const tariff=tariffRows.find(t=>t.item_number===r.customs_item_number);
  itemRows.push({source_row:r.name,tariff_row:tariff?.source_row,hs_code:tariff?.hs_code,customs_tariff_number:tariff?.customs_tariff_number||"",reference:r.customs_item_number+" / "+r.component_number,product_name:raw,item_code:matched||"",uom:r.uom||"",auto_create:0,new_item_code:matched?"":raw.slice(0,140)});
 }
 fields.push({fieldtype:"Table",fieldname:"item_mappings",label:"Items",cannot_add_rows:true,cannot_delete_rows:true,in_place_edit:true,data:itemRows,fields:[
 {fieldtype:"Data",fieldname:"source_row",hidden:1},{fieldtype:"Data",fieldname:"tariff_row",hidden:1},
 {fieldtype:"Data",fieldname:"hs_code",label:"TRA HS Code",read_only:1},
 {fieldtype:"Link",fieldname:"customs_tariff_number",label:"Customs Tariff Number",options:"Customs Tariff Number"},
 {fieldtype:"Data",fieldname:"reference",label:"Ref.",read_only:1,in_list_view:1,columns:1},
 {fieldtype:"Small Text",fieldname:"product_name",label:"TRA Product / Specification",read_only:1,in_list_view:1,columns:3},
 {fieldtype:"Link",fieldname:"item_code",label:"Existing Item",options:"Item",in_list_view:1,columns:2,get_query:()=>({filters:{disabled:0}})},
 {fieldtype:"Link",fieldname:"uom",label:"UOM",options:"UOM",in_list_view:1,columns:1},
 {fieldtype:"Check",fieldname:"auto_create",label:"Auto-create",in_list_view:1,columns:1},
 {fieldtype:"Data",fieldname:"new_item_code",label:"New Item Code / Name",in_list_view:1,columns:2}
 ]});
 fields.push({fieldtype:"Section Break",label:"Item Tax and Account Mapping"},{fieldtype:"Table",fieldname:"tax_mappings",label:"Taxes",cannot_add_rows:true,cannot_delete_rows:true,in_place_edit:true,data:(frm.doc.item_taxes||[]).map(r=>({source_row:r.name,item_number:r.customs_item_number,source_tax:r.tax_type,tax_type:r.tax_type,account_head:r.account_head,assessed_amount:r.assessed_amount,accounting_treatment:r.accounting_treatment})),fields:[
 {fieldtype:"Data",fieldname:"source_row",hidden:1},
 {fieldtype:"Int",fieldname:"item_number",label:"Item",read_only:1,in_list_view:1,columns:1},
 {fieldtype:"Data",fieldname:"source_tax",label:"TRA Tax",read_only:1},
 {fieldtype:"Link",fieldname:"tax_type",label:"Tax Type",options:"Customs Tax Type",in_list_view:1,columns:2},
 {fieldtype:"Currency",fieldname:"assessed_amount",label:"Assessed Amount",options:frm.doc.assessment_currency,read_only:1,in_list_view:1,columns:2},
 {fieldtype:"Data",fieldname:"accounting_treatment",label:"Treatment (from assessment)",read_only:1,in_list_view:1,columns:2},
 {fieldtype:"Link",fieldname:"account_head",label:"GL Account",options:"Account",in_list_view:1,columns:3,get_query:()=>({filters:{company:frm.doc.company,is_group:0}})}
 ]});
 const dialog=new frappe.ui.Dialog({title:__("Link TRA Assessment Masters"),size:"extra-large",fields,primary_action_label:__("Save Links"),primary_action:async values=>{
  dialog.disable_primary_action();
  try{
   const payload={name:frm.doc.name,modified:frm.doc.modified,remember:values.remember,remember_tax_defaults:values.remember_tax_defaults,links:specs.map(s=>({table:s.obj===frm.doc?"":s.obj.parentfield,row:s.obj===frm.doc?"":s.obj.name,field:s.key,value:values[s.id]||""})).filter(r=>r.value)};
   payload.create_items=[];
   const tariffs=new Map();
   for(const row of values.item_mappings||[]){
    if(row.tariff_row&&row.customs_tariff_number){
     if(tariffs.has(row.tariff_row)&&tariffs.get(row.tariff_row)!==row.customs_tariff_number)throw new Error("Components of the same customs item must use the same tariff.");
     tariffs.set(row.tariff_row,row.customs_tariff_number);
    }
   }
   for(const [row,value] of tariffs)payload.links.push({table:"customs_items",row,field:"customs_tariff_number",value});
   for(const row of values.tax_mappings||[]){
    if(row.tax_type)payload.links.push({table:"item_taxes",row:row.source_row,field:"tax_type",value:row.tax_type});
    if(row.account_head)payload.links.push({table:"item_taxes",row:row.source_row,field:"account_head",value:row.account_head});
   }
   for(const row of values.item_mappings||[]){
    if(row.item_code && row.auto_create)throw new Error("Select either an existing Item or auto-create for "+row.reference);
    if(row.item_code)payload.links.push({table:"item_components",row:row.source_row,field:"item_code",value:row.item_code});
    if(row.auto_create){
     if(!row.new_item_code||!values.new_item_group||!(row.uom||values.new_uom))throw new Error("New item code, item group and UOM required for "+row.reference);
     payload.create_items.push({row:row.source_row,item_code:row.new_item_code,item_group:values.new_item_group,uom:row.uom||values.new_uom,is_stock_item:values.new_stock_item});
    }else if(row.uom)payload.links.push({table:"item_components",row:row.source_row,field:"uom",value:row.uom});
   }
   await rpc("csf_tz.customs_assessment_api.tra_save_master_links",{payload:JSON.stringify(payload)});
   dialog.hide();await frm.reload_doc();frappe.show_alert({message:__("Master links saved"),indicator:"green"});
  }catch(e){console.error(e);frappe.msgprint(escape(e.message||__("Unable to save all master links. Review the server message.")));}finally{dialog.enable_primary_action();}
 }});
 dialog.show();
}

function tra_lcv_missing(d){
 const missing=[];
 for(const [field,label] of Object.entries({company:"Company",supplier:"Supplier",purchase_order:"Purchase Order",import_file:"Import File",assessment_currency:"Assessment Currency",invoice_currency:"Invoice Currency",country_of_last_consignment:"Last Consignment Country",trading_country:"Trading Country",country_of_export:"Export Country",country_of_destination:"Destination Country",delivery_term:"Delivery Term",weight_uom:"Weight UOM"}))if(!d[field])missing.push(label);
 if(d.clearing_agent_name&&!d.clearing_agent)missing.push("Clearing Agent");
 for(const [amount,currency] of [["freight_charges","freight_currency"],["insurance","insurance_currency"],["other_charges","other_charges_currency"],["deductions","deductions_currency"]])if(flt(d[amount])&&!d[currency])missing.push(frappe.unscrub(currency));
 if(!d.customs_items?.length||!d.item_components?.length||!d.item_taxes?.length)missing.push("Customs items, components and taxes");
 for(const r of d.customs_items||[])if(!r.customs_tariff_number)missing.push("HS code: item "+r.customs_item_number);
 for(const r of d.item_components||[])if(!r.item_code||!r.uom)missing.push("Item / UOM: "+r.customs_item_number+"/"+r.component_number);
 for(const r of d.item_taxes||[]){
 if(!r.tax_type)missing.push("Tax type: row "+r.idx);
 if(flt(r.assessed_amount)>0){
 if(!["Capitalizable","Recoverable","Partially Recoverable","Expense"].includes(r.accounting_treatment))missing.push("Tax classification: row "+r.idx);
 if(!r.account_head)missing.push("Tax account: row "+r.idx);
 }}
 return missing;
}
frappe.ui.form.on("TRA Customs Assessment", {
 refresh(frm) {
  frm.set_query("purchase_order",()=>({filters:{company:frm.doc.company,supplier:frm.doc.supplier||"",docstatus:1}}));
  frm.set_query("import_file",()=>({filters:frm.doc.supplier?{supplier_name:frm.doc.supplier}:{}}));
  if(frm.is_new()||frm.doc.docstatus===2)return;
  if(frm.doc.assessment_stage==="Assessed"){
   const missing=tra_lcv_missing(frm.doc);
   if(!missing.length&&!frm.is_dirty())frm.add_custom_button(__("Create Landed Cost Voucher"),()=>tra_lcv_dialog(frm),__("Create"));
   else frm.add_custom_button(__("LCV Readiness"),()=>frappe.msgprint({title:__("Complete linking before LCV generation"),message:missing.map(x=>frappe.utils.escape_html(x)).join("<br>")||__("Save the assessment first."),indicator:"orange"}));
  }
  frappe.db.get_list("Landed Cost Voucher",{filters:{custom_tra_customs_assessment:frm.doc.name,docstatus:["!=",2]},fields:["name"],limit:1}).then(rows=>{if(rows.length)frm.add_custom_button(__("Open Linked Landed Cost Voucher"),()=>frappe.set_route("Form","Landed Cost Voucher",rows[0].name));});
  if(frm.doc.landed_cost_voucher)frm.add_custom_button(__("Landed Cost Voucher"),()=>frappe.set_route("Form","Landed Cost Voucher",frm.doc.landed_cost_voucher));
 },
 async purchase_order(frm){
  if(!frm.doc.purchase_order||frm.doc.import_file)return;
  const r=await frappe.db.get_list("Import File",{filters:{tansad_no:frm.doc.tansad_number},fields:["name","supplier_name"],limit:3});
  const m=r.filter(x=>!x.supplier_name||x.supplier_name===frm.doc.supplier);
  if(m.length===1)await frm.set_value("import_file",m[0].name);
 }
});
async function tra_lcv_dialog(frm){
 if(frm.is_dirty()){frappe.msgprint(__("Save the assessment first."));return;}
 const missing=tra_lcv_missing(frm.doc);
 if(missing.length){frappe.msgprint({title:__("Incomplete mappings"),message:missing.map(x=>frappe.utils.escape_html(x)).join("<br>"),indicator:"orange"});return;}
 const rows=await frappe.db.get_list("Purchase Receipt",{filters:{company:frm.doc.company,supplier:frm.doc.supplier,docstatus:1,is_return:0},fields:["name","posting_date"],limit:100});
 const candidates=[];
 for(const r of rows){
  const receipt=await frappe.db.get_doc("Purchase Receipt",r.name);
  if(receipt.items.length&&receipt.items.every(x=>x.purchase_order===frm.doc.purchase_order))candidates.push({receipt:r.name,posting_date:r.posting_date,include:0});
 }
 const dialog=new frappe.ui.Dialog({title:__("Create Draft Landed Cost Voucher"),size:"large",fields:[
 {fieldtype:"HTML",fieldname:"note",options:"<p>Select only receipts covering this customs assessment in full. Confirm that the customs charges are not already capitalized or included in another voucher. Recoverable VAT and reported relief are excluded from the calculation.</p>"},
 {fieldtype:"Currency",fieldname:"capitalizable",label:"Capitalizable Customs Charges",read_only:1,default:frm.doc.total_capitalizable_taxes,options:frm.doc.assessment_currency},
 {fieldtype:"Table",fieldname:"receipts",label:"Purchase Receipts",cannot_add_rows:true,cannot_delete_rows:true,in_place_edit:true,data:candidates,fields:[
 {fieldtype:"Check",fieldname:"include",label:"Include",in_list_view:1,columns:2},
 {fieldtype:"Link",options:"Purchase Receipt",fieldname:"receipt",label:"Purchase Receipt",read_only:1,in_list_view:1,columns:5},
 {fieldtype:"Date",fieldname:"posting_date",label:"Posting Date",read_only:1,in_list_view:1,columns:3}]},
 {fieldtype:"Check",fieldname:"confirm",label:"I confirm the selected receipts cover this assessment and the costs have not already been capitalized",reqd:1}
 ],primary_action_label:__("Create Draft Voucher"),primary_action:async v=>{
 const selected=(v.receipts||[]).filter(r=>r.include).map(r=>r.receipt);
 if(!v.confirm||!selected.length){frappe.msgprint(__("Select receipts and confirm the cost coverage."));return;}
 dialog.disable_primary_action();
 try{
 const r=await frappe.call({method:"csf_tz.customs_assessment_api.tra_create_landed_cost_voucher",args:{assessment:frm.doc.name,receipts:JSON.stringify(selected)},freeze:true});
 if(r.message?.name){dialog.hide();frappe.set_route("Form","Landed Cost Voucher",r.message.name);}
 }finally{dialog.enable_primary_action();}
 }});
 dialog.show();
}
