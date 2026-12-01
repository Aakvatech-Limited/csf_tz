frappe.provide("frappe.tra_customs");
(function(ns) {
    const DOCTYPE = "TRA Customs Assessment";
    const VERSION = "6.5.438";
    const CDN = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/" + VERSION + "/";
    const MAX_SIZE = 20 * 1024 * 1024;
    let libraryPromise;
    const fail = m => { throw new Error(m); };
    const rpc = async (method, args) => (await frappe.call({method,args})).message;
    const getList = (doctype, filters, fields, limit=1000) => rpc("frappe.client.get_list",{doctype,filters,fields,limit_page_length:limit});
    const esc = s => frappe.utils.escape_html(String(s || ""));
    async function getLibraries() {
        if (!libraryPromise) {
            libraryPromise = Promise.all(["pdf.min.mjs","pdf.worker.min.mjs"].map(async name => {
                const response = await fetch(CDN + name, {credentials:"omit",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(30000)});
                if (!response.ok) fail("PDF reader could not load: " + response.status);
                return response.arrayBuffer();
            })).catch(e => {libraryPromise=null;throw new Error("PDF reader unavailable. Check browser access to the pinned PDF.js library. "+e.message);});
        }
        return libraryPromise;
    }
    // The PDF reader runs in an isolated frame without access to the ERPNext
    // session, parent DOM, storage or network requests. Only library code is
    // fetched from the CDN; the PDF itself is processed locally.
    function readerFrame() {
        window.addEventListener("message",async event=>{
            if(event.source!==parent || event.data?.kind!=="tra-pdf-read") return;
            const {id,library,worker,pdf}=event.data;
            let doc, libUrl, workerUrl;
            try {
                libUrl=URL.createObjectURL(new Blob([library],{type:"text/javascript"}));
                workerUrl=URL.createObjectURL(new Blob([worker],{type:"text/javascript"}));
                const lib=await import(libUrl);
                globalThis.pdfjsWorker=await import(workerUrl);
                lib.GlobalWorkerOptions.workerSrc=workerUrl;
                doc=await lib.getDocument({data:new Uint8Array(pdf),isEvalSupported:false,useWasm:false,useWorkerFetch:false,disableFontFace:true,useSystemFonts:false,enableXfa:false,stopAtErrors:true}).promise;
                if(doc.numPages>100)throw new Error("PDF exceeds the 100-page prototype limit.");
                const pages=[];
                let count=0;
                for(let i=1;i<=doc.numPages;i++){
                    const page=await doc.getPage(i), vp=page.getViewport({scale:1}), text=await page.getTextContent();
                    if(vp.width<=0 || vp.height<=0 || Math.abs(vp.width/vp.height-595/842)>0.1)throw new Error("Unsupported TRA page orientation or format.");
                    const [a,b,c,d,e,f]=vp.transform;
                    const items=text.items.filter(r=>typeof r.str==="string"&&r.str.trim()).map(r=>{const x=r.transform[4],y=r.transform[5];return {x:(a*x+c*y+e)*595/vp.width,y:(b*x+d*y+f)*842/vp.height,s:r.str};});
                    count+=items.length;
                    if(count>200000)throw new Error("PDF text exceeds the prototype limit.");
                    pages.push(items);
                }
                parent.postMessage({kind:"tra-pdf-result",id,pages},"*");
            }catch(e){parent.postMessage({kind:"tra-pdf-result",id,error:String(e.message||e)},"*");}
            finally{if(doc)await doc.destroy().catch(()=>{});if(libUrl)URL.revokeObjectURL(libUrl);if(workerUrl)URL.revokeObjectURL(workerUrl);}
        },{once:true});
        parent.postMessage({kind:"tra-pdf-ready"},"*");
    }
    async function readPDF(bytes) {
        const libs=await getLibraries();
        return new Promise((resolve,reject)=>{
            const frame=document.createElement("iframe");
            frame.setAttribute("sandbox","allow-scripts");
            frame.setAttribute("title","Isolated PDF text extraction");
            frame.style.display="none";
            const id=crypto.randomUUID();
            let sent=false,finished=false,timer;
            const finish=(err,pages)=>{
                if(finished)return;finished=true;clearTimeout(timer);window.removeEventListener("message",listener);frame.remove();
                if(err)reject(new Error(err));else resolve(pages);
            };
            const listener=event=>{
                if(event.source!==frame.contentWindow||event.origin!=="null")return;
                if(event.data?.kind==="tra-pdf-ready"&&!sent){
                    sent=true;
                    const library=libs[0].slice(0),worker=libs[1].slice(0),pdf=bytes.slice(0);
                    frame.contentWindow.postMessage({kind:"tra-pdf-read",id,library,worker,pdf},"*",[library,worker,pdf]);
                }else if(event.data?.kind==="tra-pdf-result"&&event.data.id===id){
                    finish(event.data.error,event.data.pages);
                }
            };
            window.addEventListener("message",listener);
            timer=setTimeout(()=>finish("PDF extraction timed out. Check that browser security policy permits the isolated PDF reader."),90000);
            frame.srcdoc='<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; script-src &apos;unsafe-inline&apos; blob:; connect-src &apos;none&apos;; worker-src blob:; font-src blob:; img-src blob: data:; style-src &apos;unsafe-inline&apos;"><script>('+readerFrame.toString()+')();</'+'script>';
            document.body.appendChild(frame);
        });
    }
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
        return uploaded.file_url;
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
                    progress(0,__("Reading PDF locally. No assessment has been created yet."));
                    const bytes=await file.arrayBuffer();
                    if(new TextDecoder().decode(bytes.slice(0,5))!=="%PDF-")fail("Selected file is not a valid PDF.");
                    const digest=await crypto.subtle.digest("SHA-256",bytes);
                    const hash=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
                    const pages=await readPDF(bytes);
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
                    prepared.doc[prepared.attachmentField]=await uploadPrivate(file);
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
        $("<div>").addClass("text-muted small").css({marginTop:"14px",borderTop:"1px solid var(--border-color)",paddingTop:"10px"}).text(__("The PDF is read in your browser. A draft is created or refreshed only after extraction succeeds. Review master mappings on the saved assessment.")).appendTo(wrapper);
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
