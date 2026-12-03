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
