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
    const res=await rpc("tra_find_supplier_item_alias",{supplier,product_name:s.raw});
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
 const fields=[{fieldtype:"HTML",fieldname:"intro",options:"<p>Review automatically matched masters. Unmatched fields allow selection or creation using the standard Link control. Saving aliases is optional and does not change existing names.</p>"},{fieldtype:"Check",fieldname:"remember",label:"Remember confirmed TRA supplier and product names for future imports",default:1}];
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
   const payload={name:frm.doc.name,modified:frm.doc.modified,remember:values.remember,links:specs.map(s=>({table:s.obj===frm.doc?"":s.obj.parentfield,row:s.obj===frm.doc?"":s.obj.name,field:s.key,value:values[s.id]||""})).filter(r=>r.value)};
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
   await rpc("tra_save_master_links",{payload:JSON.stringify(payload)});
   dialog.hide();await frm.reload_doc();frappe.show_alert({message:__("Master links saved"),indicator:"green"});
  }catch(e){console.error(e);frappe.msgprint(escape(e.message||__("Unable to save all master links. Review the server message.")));}finally{dialog.enable_primary_action();}
 }});
 dialog.show();
}
