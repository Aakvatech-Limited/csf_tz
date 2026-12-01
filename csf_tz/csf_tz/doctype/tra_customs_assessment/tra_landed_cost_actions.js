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
 const r=await frappe.call({method:"tra_create_landed_cost_voucher",args:{assessment:frm.doc.name,receipts:JSON.stringify(selected)},freeze:true});
 if(r.message?.name){dialog.hide();frappe.set_route("Form","Landed Cost Voucher",r.message.name);}
 }finally{dialog.enable_primary_action();}
 }});
 dialog.show();
}
