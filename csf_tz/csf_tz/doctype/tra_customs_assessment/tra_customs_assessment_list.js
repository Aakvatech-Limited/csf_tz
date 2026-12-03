frappe.provide("frappe.tra_customs");
frappe.tra_customs.parse = function parseTRA(pages) {
    const fail = message => { throw new Error(message); };
    const num = s => { s=String(s||'').trim().replace(/,/g,''); return /^-?\d+(?:\.\d+)?$/.test(s)?Number(s):null; };
    const date = s => { const m=String(s||'').match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/); if(!m)return null; const iso=m[3]+'-'+m[2]+'-'+m[1]; const d=new Date(iso+'T00:00:00Z'); return !Number.isNaN(d.valueOf())&&d.toISOString().slice(0,10)===iso?iso:null; };
    const dt = s => { const m=String(s||'').match(/\b(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?/); return m?m[1]+' '+m[2]+':'+(m[3]||'00'):null; };
    const rows = pages.map((page,p)=>{
        const out=[];
        page.filter(v=>String(v.s||'').trim()).sort((a,b)=>a.y-b.y||a.x-b.x).forEach(v=>{
            let row=out[out.length-1];
            if(!row || Math.abs(v.y-row.y)>2.5){row={y:v.y,p:p+1,c:[]};out.push(row);}
            row.c.push(v);
        });
        out.forEach(r=>{r.c.sort((a,b)=>a.x-b.x);r.text=r.c.map(x=>x.s.trim()).join(' ').replace(/\s+/g,' ').trim();});
        return out;
    });
    if(!rows.length||!rows[0].length)fail('No readable PDF text. Scanned PDFs require OCR.');
    const first=rows[0];
    const cell=(r,a,b)=>r?r.c.filter(v=>v.x>=a&&v.x<b).map(v=>v.s.trim()).join(' ').replace(/\s+/g,' ').trim():'';
    const find=(rx)=>first.findIndex(r=>rx.test(r.text));
    const after=(rx,predicate)=>{const i=find(rx);if(i<0)return null;if(!predicate)return first[i+1];return first.slice(i+1,i+6).find(predicate)||null;};
    const put=(target,key,value)=>{if(value!==null&&value!==undefined&&value!=='')target[key]=value;};
    if(!first.some(r=>/Tanzania Revenue Authority/i.test(r.text)))fail('Not a recognized Tanzania Revenue Authority PDF.');
    const h=after(/TANSAD\s*(?:Number|No\.?)[^\n]*Date/i);
    const identity=cell(h,429,595).match(/\b([A-Z]{2,}[A-Z0-9]*\d{5,})\s+(\d{2}\/\d{2}\/\d{4})\b/i);
    if(!identity||!date(identity[2]))fail('Could not extract a valid TANSAD number and date. No assessment was created.');
    const d={tansad_number:identity[1].toUpperCase(),tansad_date:date(identity[2]),assessment_currency:'TZS',valuations:[],customs_items:[],item_components:[],item_taxes:[]};
    put(d,'declaration_type',cell(h,240,303));const office=cell(h,303,429).match(/^(\S+)\s+(.+)$/);if(office){d.clearing_office_code=office[1];d.clearing_office_name=office[2];}
    const count=after(/3\.\s*No\s*Items/i, r => /^[1-9]\d*$/.test(cell(r,240,280)));put(d,'number_of_items',num(cell(count,240,280)));put(d,'clearance_plan',cell(count,280,315));put(d,'security_account_number',cell(count,315,430));
    const receipt=cell(count,430,595);if(receipt){put(d,'receipt_number',receipt.replace(/\d{2}\/\d{2}\/\d{4}/,'').trim());put(d,'receipt_date',date(receipt));}
    const country=after(/6\.\s*Country\s+Last\s+Consignment/i);const countryCode=s=>String(s).match(/^([A-Z]{2})\b/i)?.[1].toLowerCase();
    const codes={};put(codes,'country_of_last_consignment',countryCode(cell(country,240,348)));put(codes,'trading_country',countryCode(cell(country,348,457)));put(codes,'country_of_export',countryCode(cell(country,457,595)));
    const importer=after(/9\.\s*Importer\s*\/\s*Consignee/i);put(codes,'country_of_destination',countryCode(cell(importer,240,326)));put(d,'delivery_term',cell(importer,326,411));put(d,'delivery_place',cell(importer,411,488));put(d,'nature_of_transaction',cell(importer,488,595));
    const party=(rx,next,keys)=>{const a=find(rx),b=find(next);if(a<0)return;const mainIndex=first.findIndex((r,j)=>j>a&&j<=(a+5)&&cell(r,0,190));if(mainIndex<0)return;const main=first[mainIndex];put(d,keys[0],cell(main,0,190));put(d,keys[1],cell(main,190,240));const address=[];for(let i=mainIndex+1;i<(b>mainIndex?b:first.length);i++){const v=cell(first[i],0,240);if(v&&!/^Ref\.\s*No/i.test(v))address.push(v);}put(d,keys[2],address.join(' '));};
    party(/2\.\s*Exporter\s*\/\s*Consigner/i,/9\.\s*Importer\s*\/\s*Consignee/i,['supplier_name','exporter_tin','exporter_address']);
    party(/9\.\s*Importer\s*\/\s*Consignee/i,/17\.\s*Declarant\s*\/\s*Agent/i,['importer_name','importer_tin','importer_address']);
    party(/17\.\s*Declarant\s*\/\s*Agent/i,/Ref\.\s*No\./i,['clearing_agent_name','clearing_agent_tin','clearing_agent_address']);
    const invoice=after(/13\.\s*Exchange\s+Rate/i);put(d,'customs_exchange_rate',num(cell(invoice,240,300)));put(d,'invoice_currency',cell(invoice,300,370));put(d,'total_invoice_value',num(cell(invoice,370,438)));put(d,'invoice_number',cell(invoice,438,520));put(d,'invoice_date',date(cell(invoice,520,595)));
    const charges=(rx,keys)=>{const i=find(rx);if(i<0)return;const r=first.find((r,j)=>j>i&&j<=i+4&&(num(cell(r,285,389))!==null||num(cell(r,425,529))!==null));if(!r)return;put(d,keys[0],num(cell(r,285,389)));put(d,keys[1],cell(r,390,425));put(d,keys[2],num(cell(r,425,529)));put(d,keys[3],cell(r,530,595));};
    charges(/Freight\s+Charges.*Insurance/i,['freight_charges','freight_currency','insurance','insurance_currency']);
    const oc=find(/Other\s+charges.*Deductions/i);if(oc>=0){const r=first[oc+1];if(r&&r.y-first[oc].y<18){put(d,'other_charges',num(cell(r,285,389)));put(d,'other_charges_currency',/^[A-Z]{3}$/.test(cell(r,390,425))?cell(r,390,425):null);put(d,'deductions',num(cell(r,425,529)));put(d,'deductions_currency',/^[A-Z]{3}$/.test(cell(r,530,595))?cell(r,530,595):null);}}
    const pkg=after(/18\.\s*No\s*Pckgs/i,r=>/[\d,]+\s*\([^)]+\)/.test(cell(r,240,349)));const pm=cell(pkg,240,349).match(/([\d,]+)\s*\(([^)]+)\)/);if(pm){put(d,'number_of_packages',num(pm[1]));put(d,'package_type',pm[2]);}const gross=cell(pkg,349,458).match(/([\d,.]+)\s*\(([^)]+)\)/);const net=cell(pkg,458,595).match(/([\d,.]+)\s*\(([^)]+)\)/);if(gross){put(d,'gross_weight',num(gross[1]));d.weight_uom_raw=gross[2];}if(net)put(d,'net_weight',num(net[1]));
    const transport=after(/21\.\s*Entry\s*\/\s*Exit\s+Office/i);put(d,'entry_exit_office',cell(transport,240,310));put(d,'location_of_goods',cell(transport,310,437));put(d,'bill_of_lading',cell(transport,437,595));const ref=cell(transport,0,240);const refm=ref.match(/\b(\d[\d-]+)\s+\d{4}-\d{2}-\d{2}/);if(refm){put(d,'reference_number',refm[1]);put(d,'reference_date',dt(ref));}
    const printed=first.find(r=>/Printed\s+on/i.test(r.text));if(printed){const t=printed.text.match(/\b\d{2}\/\d{2}\/\d{4}\s+(\d{2}:\d{2})(?::(\d{2}))?/);const day=date(printed.text);if(day&&t)put(d,'printed_on',day+' '+t[1]+':'+(t[2]||'00'));}
    first.forEach(r=>{const state=cell(r,0,72);if(!/^(Declared|Assessed)$/i.test(state))return;const currency=cell(r,72,115);const total=num(cell(r,480,595));if(total===null||!/^\w{3}$/.test(currency))return;const row={valuation_state:/^declared$/i.test(state)?'Declared':'Assessed',currency,total_customs_value:total};[['total_fob',115,199],['freight',199,265],['insurance',265,330],['other_charges',330,405],['deductions',405,480]].forEach(([k,a,b])=>put(row,k,num(cell(r,a,b))));d.valuations.push(row);});
    if(!d.valuations.length)fail('No declared or assessed shipment valuation could be read.');
    const states=new Set(d.valuations.map(r=>r.valuation_state));if(states.size!==d.valuations.length)fail('Duplicate shipment valuation rows.');
    const currencies=new Set(d.valuations.map(r=>r.currency));if(currencies.size!==1)fail('Valuation currencies differ.');d.assessment_currency=d.valuations[0].currency;
    const assessed=states.has('Assessed');d.source_stage=assessed?'Assessed':'Declared';d.country_codes=codes;
    let item=null,mode='',component=null,pendingSpec=[],pendingDesc=[];const printedTaxes=new Map();
    const finishComponent=()=>{if(!component)return;if(!component.component_number)fail('Could not read the component number for customs item '+item.customs_item_number+'.');d.item_components.push(component);component=null;};
    const finishItem=()=>{finishComponent();pendingSpec=[];pendingDesc=[];};
    const setComponentValues=(c,state,r)=>{const qty=num(cell(r,322,387)),price=num(cell(r,387,477)),value=num(cell(r,477,595));if(qty===null||price===null||value===null)return false;c[state+'_qty']=qty;c[state+'_unit_price']=price;c[state+'_invoice_price']=value;return true;};
    for(const page of rows){for(const r of page){const t=r.text;const head=t.match(/^Item\s+No\.?\s*(\d+)\b/i);if(head){finishItem();item={customs_item_number:Number(head[1]),source_page:r.p};d.customs_items.push(item);mode='item';continue;}if(!item)continue;
        if(/^(?:Tanzania Revenue Authority|United Republic of Tanzania|ASSESSMENT DOCUMENT|\d+\s*\/\s*\d+)$/i.test(t)||/^Tanzania Revenue Authority/i.test(t))continue;
        if(/Declaration by Importer|^I\/We|^SIGNATURE|Printed on/i.test(t)){finishComponent();mode='';continue;}
        if(/Model\s*,?\s*Specification/i.test(t)&&/Component/i.test(t)){finishComponent();mode='component';continue;}
        if(/^29\.\s*Taxes/i.test(t)||/^Tax\s+Type\b/i.test(t)){finishComponent();mode='tax';continue;}
        const total=t.match(/^Total\s+taxes\s+for\s+item\s+(\d+)\b/i);if(total){const amount=num(cell(r,270,360));if(amount===null)fail('Could not read printed tax total for item '+total[1]);printedTaxes.set(Number(total[1]),amount);mode='';continue;}
        const flag=cell(r,295,322);const state=flag==='D'?'declared':flag==='A'?'assessed':null;
        if(mode==='item'){
            const desc=cell(r,0,295);if(desc){if(!item.tariff_description)item.tariff_description=desc;else item.goods_description=[item.goods_description,desc].filter(Boolean).join(' ');}
            if(state){const hs=cell(r,322,387).replace(/\s/g,'');const cv=num(cell(r,387,477));const fob=num(cell(r,477,595));if(hs&&cv!==null){item[state+'_hs_code']=hs;item[state+'_customs_value']=cv;put(item,state+'_fob_value',fob);}}
        }else if(mode==='component'){
            const spec=cell(r,60,201),desc=cell(r,201,295),n=num(cell(r,0,60));
            const hasValues=state&&num(cell(r,322,387))!==null&&num(cell(r,387,477))!==null&&num(cell(r,477,595))!==null;
            if(state==='declared'&&hasValues){finishComponent();component={customs_item_number:item.customs_item_number,model_specification:pendingSpec.join(' '),component_description:pendingDesc.join(' ')};pendingSpec=[];pendingDesc=[];}
            if(state==='assessed'&&hasValues&&!component){component={customs_item_number:item.customs_item_number,model_specification:pendingSpec.join(' '),component_description:pendingDesc.join(' ')};pendingSpec=[];pendingDesc=[];}
            if(component){if(spec)component.model_specification=[component.model_specification,spec].filter(Boolean).join(' ');if(desc)component.component_description=[component.component_description,desc].filter(Boolean).join(' ');if(n!==null)component.component_number=n;if(hasValues)setComponentValues(component,state,r);if(state==='assessed')finishComponent();}
            else {if(spec)pendingSpec.push(spec);if(desc)pendingDesc.push(desc);}
        }else if(mode==='tax'){
            const type=cell(r,0,100),base=num(cell(r,100,210)),rate=num(cell(r,210,270)),amount=num(cell(r,270,360));if(!/^[A-Z][A-Z0-9_-]{1,15}$/.test(type)||base===null)continue; if((rate===null&&cell(r,210,270))||(amount===null&&cell(r,270,360)))fail('Unreadable tax rate or amount for '+type);
            const relief=num(cell(r,360,460)),code=cell(r,460,530),pay=cell(r,530,595);const tax={customs_item_number:item.customs_item_number,tax_type:type,source_page:r.p};
            if(assessed){Object.assign(tax,{tax_base:base,tax_rate:rate??0,assessed_amount:amount??0,assessed_tax_captured:1});put(tax,'relief_amount',relief);put(tax,'relief_code',code);put(tax,'assd_pay',pay);}else{Object.assign(tax,{declared_tax_base:base,declared_tax_rate:rate??0,declared_tax_amount:amount??0,declared_tax_captured:1});put(tax,'declared_relief_amount',relief);put(tax,'declared_relief_code',code);put(tax,'declared_assd_pay',pay);}
            d.item_taxes.push(tax);
        }
    }}finishItem();
    if(!Number.isInteger(d.number_of_items)||d.number_of_items<=0)fail('Could not read declared item count.');
    if(d.customs_items.length!==d.number_of_items||new Set(d.customs_items.map(r=>r.customs_item_number)).size!==d.number_of_items)fail('Expected '+d.number_of_items+' customs items but read '+d.customs_items.length+'. No record was created.');
    const keySet=new Set();for(const c of d.item_components){const key=c.customs_item_number+':'+c.component_number;if(keySet.has(key))fail('Duplicate component '+key);keySet.add(key);}
    const taxKeys=new Set();for(const t of d.item_taxes){const key=t.customs_item_number+':'+t.tax_type;if(taxKeys.has(key))fail('Multiple rows for tax '+key+' require manual review.');taxKeys.add(key);}
    for(const i of d.customs_items){const state=assessed?'assessed':'declared';if(!i[state+'_hs_code']||i[state+'_customs_value']===undefined)fail('Missing '+state+' HS code or customs value for item '+i.customs_item_number+'.');if(!d.item_components.some(c=>c.customs_item_number===i.customs_item_number&&c[state+'_invoice_price']!==undefined))fail('Missing '+state+' component values for item '+i.customs_item_number+'.');const tt=d.item_taxes.filter(t=>t.customs_item_number===i.customs_item_number).reduce((a,t)=>a+(assessed?t.assessed_amount:t.declared_tax_amount),0);if(printedTaxes.has(i.customs_item_number)&&Math.abs(tt-printedTaxes.get(i.customs_item_number))>0.01)fail('Tax rows do not match printed total for item '+i.customs_item_number+'.');if(assessed&&!printedTaxes.has(i.customs_item_number))fail('Missing printed tax total for assessed item '+i.customs_item_number+'.');}
    if(!d.invoice_currency||!d.invoice_number||d.total_invoice_value===undefined)fail('Could not read invoice number, currency and value.');
    const invoiceSum=d.item_components.reduce((a,c)=>a+(c.declared_invoice_price||0),0);const notes=[];if(states.has('Declared')&&Math.abs(invoiceSum-d.total_invoice_value)>0.01)notes.push('Declared components do not match the invoice total.');
    const selected=d.valuations.find(r=>r.valuation_state===d.source_stage);const totalItems=d.customs_items.reduce((a,r)=>a+(r[(assessed?'assessed':'declared')+'_customs_value']||0),0);if(Math.abs(selected.total_customs_value-totalItems)>0.005)notes.push('Shipment valuation differs from the sum of item values by '+(selected.total_customs_value-totalItems).toFixed(2)+'.');
    d.import_notes=notes.join('\n');return d;
};

frappe.provide("frappe.tra_customs");
(function(ns) {
    const DOCTYPE = "TRA Customs Assessment";
    const MAX_SIZE = 20 * 1024 * 1024;
    const fail = m => { throw new Error(m); };
    const rpc = async (method, args) => (await frappe.call({method,args})).message;
    const getList = (doctype, filters, fields, limit=1000) => rpc("frappe.client.get_list",{doctype,filters,fields,limit_page_length:limit});
    const esc = s => frappe.utils.escape_html(String(s || ""));
    async function uploadPrivate(file) {
        const data=new FormData();
        data.append("file",file,file.name);
        data.append("is_private","1");
        data.append("folder","Home/Attachments");
        const response=await fetch("/api/method/upload_file",{method:"POST",body:data,credentials:"same-origin",headers:{"X-Frappe-CSRF-Token":frappe.csrf_token,"Accept":"application/json"}});
        const result=await response.json();
        if(!response.ok||result.exc||!result.message?.file_url)fail("Private PDF upload failed. "+(result.exception||""));
        const uploaded=result.message;
        if(!uploaded.is_private||!uploaded.file_url.startsWith("/private/files/"))fail("Upload did not return a private File.");
        return uploaded;
    }
    const HEADERS=["tansad_date","declaration_type","clearing_office_code","clearing_office_name","number_of_items","clearance_plan","security_account_number","receipt_number","receipt_date","reference_number","reference_date","printed_on","supplier_name","exporter_tin","exporter_address","importer_name","importer_tin","importer_address","clearing_agent_name","clearing_agent_tin","clearing_agent_address","country_of_last_consignment","trading_country","country_of_export","country_of_destination","delivery_term","delivery_place","nature_of_transaction","number_of_packages","package_type","gross_weight","net_weight","weight_uom","entry_exit_office","location_of_goods","bill_of_lading","invoice_number","invoice_date","invoice_currency","customs_exchange_rate","total_invoice_value","freight_currency","freight_charges","insurance_currency","insurance","other_charges_currency","other_charges","deductions_currency","deductions"];
    const REFRESH=new Set(["receipt_number","receipt_date","reference_number","reference_date","printed_on","clearance_plan"]);
    const ITEMS=["tariff_description","goods_description","source_page","declared_hs_code","declared_customs_value","declared_fob_value","assessed_hs_code","assessed_customs_value","assessed_fob_value"];
    const COMPONENTS=["model_specification","component_description","declared_qty","declared_unit_price","declared_invoice_price","assessed_qty","assessed_unit_price","assessed_invoice_price"];
    const DECLARED_TAX=["declared_tax_base","declared_tax_rate","declared_tax_amount","declared_relief_amount","declared_relief_code","declared_assd_pay"];
    const ASSESSED_TAX=["tax_base","tax_rate","assessed_amount","relief_amount","relief_code","assd_pay"];
    const itemKey=r=>String(r.customs_item_number), componentKey=r=>itemKey(r)+":"+r.component_number, taxKey=r=>itemKey(r)+":"+r.tax_type;
    const present=v=>v!==undefined&&v!==null&&v!=="";
    function strictKeys(oldRows,newRows,key,label){
        if(!oldRows.length)return;
        const a=new Set(oldRows.map(key)),b=new Set(newRows.map(key));
        if(a.size!==oldRows.length||b.size!==newRows.length||a.size!==b.size||[...a].some(k=>!b.has(k)))fail(label+" differ from the existing draft. Review added, removed or renumbered rows manually before refreshing.");
    }
    async function mapMasters(data,notes){
        const codes=[...new Set(Object.values(data.country_codes||{}))];
        if(codes.length){
            const countries=await getList("Country",{code:["in",codes]},["name","code"],codes.length+10);
            const map=new Map((countries||[]).map(r=>[String(r.code||"").toLowerCase(),r.name]));
            for(const [field,code] of Object.entries(data.country_codes)){
                if(map.has(code))data[field]=map.get(code);else notes.push("Country mapping requires review: "+field+" ("+code+").");
            }
        }
        if(data.weight_uom_raw){
            const uom=/^(kg|kgs|kilogram|kilograms)$/i.test(data.weight_uom_raw)?"Kg":data.weight_uom_raw;
            const rows=await getList("UOM",{name:uom},["name"],1);
            if(rows?.length)data.weight_uom=rows[0].name;else notes.push("Weight UOM mapping requires review: "+uom+".");
        }
        if(data.delivery_term){
            const rows=await getList("Incoterm",{name:data.delivery_term},["name"],1);
            if(!rows?.length){notes.push("Incoterm requires mapping: "+data.delivery_term+".");delete data.delivery_term;}
        }
        const taxCodes=[...new Set(data.item_taxes.map(r=>r.tax_type))];
        const taxMasters=taxCodes.length?await getList("Customs Tax Type",{name:["in",taxCodes]},["name","default_accounting_treatment"],taxCodes.length+10):[];
        const map=new Map((taxMasters||[]).map(r=>[r.name,r.default_accounting_treatment||"Review"]));
        for(const code of taxCodes)if(!map.has(code))fail("Create the Customs Tax Type master for "+code+" before importing.");
        return map;
    }
    async function prepare(data,company,current,hash){
        const stage=data.source_stage;
        if(current && current.company!==company)fail("This TANSAD already belongs to a different company.");
        if(current && Number(current.docstatus)!==0)fail("This assessment is not a draft. Use the controlled amendment process.");
        const doc=current?structuredClone(current):{doctype:DOCTYPE,company,tansad_number:data.tansad_number,valuations:[],customs_items:[],item_components:[],item_taxes:[],related_transactions:[]};
        doc.valuations=doc.valuations||[];doc.customs_items=doc.customs_items||[];doc.item_components=doc.item_components||[];doc.item_taxes=doc.item_taxes||[];
        const existingStates=new Set(doc.valuations.map(r=>r.valuation_state));
        const preserveDeclared=stage==="Assessed"&&existingStates.has("Declared");
        const attachmentField=stage==="Assessed"?"assessment_document":"declaration_document";
        const hashField=stage==="Assessed"?"assessment_pdf_hash":"declaration_pdf_hash";
        if(current&&doc[hashField]===hash&&doc[attachmentField]&&existingStates.has(stage)&&doc.customs_items.length===data.number_of_items&&doc.item_components.length===data.item_components.length)return {unchanged:true,doc};
        if(existingStates.size&&(doc.assessment_currency!==data.assessment_currency||String(doc.tansad_date)!==data.tansad_date))fail("Extracted assessment date or currency differs from existing data. Review manually.");
        strictKeys(doc.customs_items,data.customs_items,itemKey,"Customs item numbers");
        strictKeys(doc.item_components,data.item_components,componentKey,"Component numbers");
        const notes=data.import_notes?[data.import_notes]:[];
        const taxMaster=await mapMasters(data,notes);
        doc.assessment_currency=data.assessment_currency;
        for(const field of HEADERS){
            if(!present(data[field]))continue;
            if(preserveDeclared&&present(doc[field])&&!REFRESH.has(field)){
                if(String(doc[field])!==String(data[field]))notes.push("Original declared header retained: "+field+".");
            }else doc[field]=data[field];
        }
        for(const v of data.valuations){
            if(v.valuation_state==="Declared"&&preserveDeclared)continue;
            if(stage==="Declared"&&v.valuation_state!=="Declared")continue;
            const old=doc.valuations.find(r=>r.valuation_state===v.valuation_state);
            const target=old||{doctype:"Customs Assessment Valuation",valuation_state:v.valuation_state};
            for(const f of ["currency","total_fob","freight","insurance","other_charges","deductions","total_customs_value"])target[f]=v[f]??null;
            if(!old)doc.valuations.push(target);
        }
        const merge=(oldRows,incoming,key,doctype,fields,identity,descriptionFields)=>{
            for(const fresh of incoming){
                const old=oldRows.find(r=>key(r)===key(fresh));
                const target=old||{doctype};
                for(const f of identity)target[f]=fresh[f];
                for(const f of fields){
                    if(stage==="Declared"&&f.startsWith("assessed_"))continue;
                    if(old&&preserveDeclared&&(f.startsWith("declared_")||descriptionFields.includes(f)))continue;
                    if(Object.hasOwn(fresh,f))target[f]=fresh[f];
                }
                if(!old)oldRows.push(target);
            }
        };
        merge(doc.customs_items,data.customs_items,itemKey,"Customs Assessment Item",ITEMS,["customs_item_number"],["tariff_description","goods_description"]);
        merge(doc.item_components,data.item_components,componentKey,"Customs Assessment Component",COMPONENTS,["customs_item_number","component_number"],["model_specification","component_description"]);
        const incomingTaxKeys=new Set(data.item_taxes.map(taxKey));
        const keep=[];
        for(const old of doc.item_taxes){
            if(incomingTaxKeys.has(taxKey(old))){keep.push(old);continue;}
            if(stage==="Assessed"){
                if(old.declared_tax_captured||old.account_head){
                    for(const f of ASSESSED_TAX)old[f]=null;
                    old.assessed_tax_captured=0;old.recoverable_amount=0;old.capitalizable_amount=0;keep.push(old);
                }
            }else{
                for(const f of DECLARED_TAX)old[f]=null;
                old.declared_tax_captured=0;
                if(old.assessed_tax_captured||Number(old.assessed_amount)||old.account_head)keep.push(old);
            }
        }
        doc.item_taxes=keep;
        for(const fresh of data.item_taxes){
            const old=doc.item_taxes.find(r=>taxKey(r)===taxKey(fresh));
            const target=old||{doctype:"Customs Assessment Tax",customs_item_number:fresh.customs_item_number,tax_type:fresh.tax_type,accounting_treatment:taxMaster.get(fresh.tax_type)};
            if(stage==="Assessed"){
                if(target.accounting_treatment==="Partially Recoverable"&&Number(target.assessed_amount||0)!==Number(fresh.assessed_amount||0)){
                    target.accounting_treatment="Review";target.recoverable_amount=0;target.capitalizable_amount=0;
                    notes.push("Review changed partial tax allocation: "+taxKey(fresh)+".");
                }
                for(const f of ASSESSED_TAX)target[f]=fresh[f]??null;
                target.assessed_tax_captured=1;target.source_page=fresh.source_page;
            }else{
                for(const f of DECLARED_TAX)target[f]=fresh[f]??null;
                target.declared_tax_captured=1;
                if(!target.source_page)target.source_page=fresh.source_page;
            }
            if(!old)doc.item_taxes.push(target);
        }
        doc[hashField]=hash;
        doc.last_pdf_import_on=frappe.datetime.now_datetime();
        doc.last_pdf_import_by=frappe.session.user;
        doc.import_notes=notes.join("\n");
        return {doc,attachmentField,unchanged:false};
    }
    function confirmRefresh(message){
        return new Promise(resolve=>frappe.confirm(message,()=>resolve(true),()=>resolve(false)));
    }
    function openImport(){
        let running=false, selectedFile=null;
        const dialog=new frappe.ui.Dialog({
            title:__("Import TRA Customs Assessment"),
            size:"large",
            fields:[
                {fieldname:"import_header",fieldtype:"HTML"},
                {fieldname:"company",label:__("Company"),fieldtype:"Link",options:"Company",reqd:1,default:frappe.defaults.get_user_default("Company")},
                {fieldname:"pdf_picker",label:__("TRA Declaration or Assessment PDF"),fieldtype:"HTML"}
            ],
            primary_action_label:__("Read PDF and Import"),
            primary_action:async values=>{
                if(running)return;
                const file=selectedFile;
                if(!file){frappe.msgprint(__("Select a PDF file first."));return;}
                if(!/\.pdf$/i.test(file.name)||file.size>MAX_SIZE){frappe.msgprint(__("Select a PDF no larger than 20 MB."));return;}
                running=true;dialog.disable_primary_action();input.disabled=true;drop.attr("aria-disabled","true");clear.prop("disabled",true);
                try{
                    progress(0,__("Extracting PDF text securely on the server."));
                    const bytes=await file.arrayBuffer();
                    if(new TextDecoder().decode(bytes.slice(0,5))!=="%PDF-")fail("Selected file is not a valid PDF.");
                    const digest=await crypto.subtle.digest("SHA-256",bytes);
                    const hash=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
                    const uploaded=await uploadPrivate(file);
                    const pages=await rpc("csf_tz.customs_pdf_extraction.extract_pdf",{file_name:uploaded.name});
                    if(typeof ns.parse!=="function")fail("TRA PDF Parser Client Script is not loaded. Hard-refresh the browser.");
                    const data=ns.parse(pages);
                    progress(1,__("Assessment recognized. Checking existing records and masters."));
                    result.empty().show(); $("<div>").addClass("font-weight-bold").text(data.tansad_number+" · "+data.tansad_date+" · "+data.source_stage).appendTo(result); $("<div>").addClass("text-muted").text(__("{0} items · {1} components · {2} tax rows",[data.customs_items.length,data.item_components.length,data.item_taxes.length])).appendTo(result);
                    const matches=await getList(DOCTYPE,{tansad_number:data.tansad_number},["name","company","docstatus"],2);
                    if(matches?.length>1)fail("More than one assessment matches this TANSAD. Resolve duplicates manually.");
                    const existing=matches?.length?await rpc("frappe.client.get",{doctype:DOCTYPE,name:matches[0].name}):null;
                    const prepared=await prepare(data,values.company,existing,hash);
                    if(prepared.unchanged){
                        dialog.hide();frappe.show_alert({message:__("This PDF was already imported. Existing draft opened."),indicator:"green"});
                        frappe.set_route("Form",DOCTYPE,prepared.doc.name);return;
                    }
                    if(existing&&!(await confirmRefresh(__("Refresh existing draft {0} with this {1} PDF? Existing ERPNext mappings and the earlier declaration will be retained where applicable.",[esc(existing.name),esc(data.source_stage)]))))return;
                    progress(2,__("Uploading original PDF privately..."));
                    prepared.doc[prepared.attachmentField]=uploaded.file_url;
                    progress(3,__("Saving populated draft and calculating taxes..."));
                    const saved=await rpc(existing?"frappe.client.save":"frappe.client.insert",{doc:JSON.stringify(prepared.doc)});
                    if(!saved?.name)fail("The server did not return a saved assessment.");
                    dialog.hide();
                    frappe.show_alert({message:__("Assessment {0}: {1}",[existing?__("updated"):__("created"),saved.name]),indicator:"green"});
                    frappe.set_route("Form",DOCTYPE,saved.name);
                }catch(e){
                    status.css("color","var(--red-600, #b42318)").text(__("Import stopped: ")+String(e.message||e));
                    frappe.msgprint({title:__("TRA PDF Import Failed"),message:esc(e.message||e),indicator:"red"});
                    console.error("TRA PDF import:",e);
                }finally{running=false;input.disabled=false;drop.attr("aria-disabled","false");clear.prop("disabled",false);dialog.enable_primary_action();}
            }
        });
        const head=dialog.fields_dict.import_header.$wrapper;
        const hero=$("<div>").css({padding:"18px",borderRadius:"12px",background:"var(--control-bg)",border:"1px solid var(--border-color)",marginBottom:"16px"}).appendTo(head);
        $("<div>").css({fontSize:"11px",fontWeight:700,letterSpacing:"1.2px",color:"var(--text-muted)"}).text(__("CUSTOMS & IMPORT MANAGEMENT")).appendTo(hero);
        $("<div>").css({fontSize:"20px",fontWeight:650,margin:"6px 0"}).text(__("From PDF to customs assessment")).appendTo(hero);
        $("<div>").addClass("text-muted").text(__("Upload a TRA declaration or assessment. TANSAD details, items and taxes are extracted automatically. Existing drafts are matched before saving.")).appendTo(hero);
        const wrapper=dialog.fields_dict.pdf_picker.$wrapper;
        const drop=$("<button type='button'>").css({width:"100%",padding:"28px 16px",border:"2px dashed var(--border-color)",borderRadius:"12px",background:"var(--card-bg)",color:"var(--text-color)",textAlign:"center",cursor:"pointer"}).appendTo(wrapper);
        $("<div>").css({fontSize:"28px",lineHeight:"1",marginBottom:"10px"}).html(frappe.utils.icon("upload","lg")).appendTo(drop);
        $("<div>").css({fontWeight:650,fontSize:"15px"}).text(__("Drop your TRA PDF here or click to browse")).appendTo(drop);
        $("<div>").addClass("text-muted small").css({marginTop:"6px"}).text(__("Text-based PDF · Up to 20 MB · Private upload")).appendTo(drop);
        const input=$("<input>").attr({type:"file",accept:"application/pdf,.pdf",tabindex:"-1"}).hide().appendTo(wrapper)[0];
        const fileCard=$("<div>").css({padding:"12px",border:"1px solid var(--border-color)",borderRadius:"8px",marginTop:"10px",display:"none"}).appendTo(wrapper);
        const fileRow=$("<div>").css({display:"flex",alignItems:"center",gap:"12px"}).appendTo(fileCard);
        $("<span>").html(frappe.utils.icon("file","lg")).appendTo(fileRow);
        const fileInfo=$("<div>").css({flex:"1",minWidth:0,overflowWrap:"anywhere"}).appendTo(fileRow);
        const fileName=$("<div>").css({fontWeight:600}).appendTo(fileInfo);
        const fileSize=$("<div>").addClass("text-muted small").appendTo(fileInfo);
        const clear=$("<button type='button' class='btn btn-default btn-sm'>").text(__("Remove")).appendTo(fileRow);
        const steps=$("<div>").css({display:"grid",gridTemplateColumns:"repeat(4,minmax(0,1fr))",gap:"6px",marginTop:"16px"}).appendTo(wrapper);
        const stepEls=["Read PDF","Match records","Upload privately","Save draft"].map((label,i)=>{
            const el=$("<div>").css({padding:"8px 5px",border:"1px solid var(--border-color)",borderRadius:"6px",fontSize:"11px",textAlign:"center",color:"var(--text-muted)"}).appendTo(steps);
            $("<div>").css({fontWeight:700,fontSize:"13px"}).text(i+1).appendTo(el); $("<div>").text(__(label)).appendTo(el);return el;
        });
        const status=$("<div role='status' aria-live='polite'>").css({marginTop:"12px",fontSize:"12px",overflowWrap:"anywhere"}).addClass("text-muted").appendTo(wrapper);
        const result=$("<div>").css({border:"1px solid var(--border-color)",borderRadius:"8px",padding:"12px",marginTop:"10px",display:"none"}).appendTo(wrapper);
        function progress(index,message){stepEls.forEach((el,i)=>el.css({background:i<=index?"var(--control-bg)":"transparent",color:i<=index?"var(--text-color)":"var(--text-muted)",fontWeight:i===index?700:400,borderColor:i===index?"var(--text-muted)":"var(--border-color)"}));status.css("color","").text(message);}
        function selectFile(file){
            if(running||!file)return;
            if(!/\.pdf$/i.test(file.name)||file.size>MAX_SIZE){status.css("color","var(--red-600, #b42318)").text(__("Select a PDF no larger than 20 MB."));return;}
            selectedFile=file;fileName.text(file.name);fileSize.text((file.size/1024/1024).toFixed(2)+" MB");fileCard.show();result.hide();progress(-1,__("Ready to import."));dialog.enable_primary_action();
        }
        drop.on("click",()=>{if(!running)input.click();});
        $(input).on("change",()=>selectFile(input.files?.[0]));
        drop.on("dragover",e=>{e.preventDefault();if(!running)drop.css("background","var(--control-bg)");});
        drop.on("dragleave",()=>drop.css("background","var(--card-bg)"));
        drop.on("drop",e=>{e.preventDefault();drop.css("background","var(--card-bg)");if(!running)selectFile(e.originalEvent.dataTransfer.files?.[0]);});
        clear.on("click",()=>{if(running)return;selectedFile=null;input.value="";fileCard.hide();result.hide();progress(-1,__("Choose a PDF to begin."));dialog.disable_primary_action();});
        $("<div>").addClass("text-muted small").css({marginTop:"14px",borderTop:"1px solid var(--border-color)",paddingTop:"10px"}).text(__("The PDF is uploaded privately and extracted on the server. A draft is created or refreshed only after extraction succeeds. Review master mappings on the saved assessment.")).appendTo(wrapper);
        dialog.show();
        dialog.disable_primary_action();
    }
    const settings=frappe.listview_settings[DOCTYPE]||{};
    const previousOnload=settings.onload;
    settings.onload=function(listview){
        if(previousOnload)previousOnload.call(this,listview);
        if(frappe.model.can_create(DOCTYPE))listview.page.add_inner_button(__("Import TRA PDF"),openImport);
    };
    frappe.listview_settings[DOCTYPE]=settings;
})(frappe.tra_customs);
