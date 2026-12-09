import { currentAdmin } from "./_lib/auth.js";
import { deleteRow as deleteSheetRow, replaceRows, tabs, updateRow, writeRows } from "./_lib/sheets.js";
import { readPublicRows } from "./_lib/public-sheets.js";
import { createXlsx } from "./_lib/xlsx.js";

const key = value => String(value || "").trim().toLocaleLowerCase("th").replace(/\s+/g, " ");
const json = (res, status, data) => res.status(status).json(data);
function csvDate(value) {
  if (typeof value === "number") return new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86400000).toISOString().slice(0, 10);
  const raw = String(value || "").trim();
  const thai = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (thai) return Number(thai[3]) > 2400 ? `${Number(thai[3]) - 543}-${thai[2].padStart(2,"0")}-${thai[1].padStart(2,"0")}` : `${thai[3]}-${thai[2].padStart(2,"0")}-${thai[1].padStart(2,"0")}`;
  const d = new Date(raw); return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0,10);
}
function headerIndex(headers, candidates) { return headers.findIndex(h => candidates.includes(key(h))); }
function primaryKey(tab, headers, row) {
  const cols = tab === "Part" ? ["partid"] : tab === "Material" ? ["materialid"] : tab === "Part.Materials" ? ["partid", "materialid"] : tab === "Machine" ? ["machineid", "m/c no", "machine no", "mc no./size"] : ["partid", "วันที่ผลิต", "date", "po no", "m/c no"];
  const idx = cols.map(name => headers.findIndex(h => key(h) === name)).filter(i => i >= 0);
  return idx.length ? idx.map(i => key(row[i])).join("|") : "";
}
function inspectImport(tab, headers, rows, existing) {
  const problems = [], warnings = [];
  if (!tabs.includes(tab)) return { valid: false, problems: ["ไม่รองรับชีตนี้"] , warnings };
  if (!Array.isArray(headers) || !headers.length || !Array.isArray(rows) || !rows.length) return { valid: false, problems: ["ไฟล์ไม่มีหัวตารางหรือไม่มีข้อมูล"], warnings };
  headers.forEach((value,i)=>{if(!String(value||"").trim())problems.push(`แถว 1 คอลัมน์ ${i+1} (${String.fromCharCode(65+i)}1): ชื่อหัวตารางว่าง`);});
  const duplicateHeaders = new Map(); headers.forEach((h,i)=>{const k=key(h);if(!k)return;if(duplicateHeaders.has(k))problems.push(`แถว 1 คอลัมน์ ${i+1} (${String.fromCharCode(65+i)}1): หัวตาราง “${h}” ซ้ำกับคอลัมน์ ${duplicateHeaders.get(k)}`);else duplicateHeaders.set(k,String.fromCharCode(65+i));});
  const knownHeaders = existing[0] || [];
  if (knownHeaders.length) {
    headers.forEach((h,i)=>{if(key(h)!==key(knownHeaders[i]))problems.push(`แถว 1 คอลัมน์ ${String.fromCharCode(65+i)}: ได้ “${h||"(ว่าง)"}” แต่ชีตต้องเป็น “${knownHeaders[i]||"(ไม่มีคอลัมน์นี้)"}”`);});
    if(headers.length<knownHeaders.length)for(let i=headers.length;i<knownHeaders.length;i++)problems.push(`แถว 1: ขาดคอลัมน์ ${String.fromCharCode(65+i)} “${knownHeaders[i]}”`);
    if(headers.length>knownHeaders.length)for(let i=knownHeaders.length;i<headers.length;i++)problems.push(`แถว 1: มีคอลัมน์เกินที่ ${String.fromCharCode(65+i)} “${headers[i]}”`);
  }
  rows.forEach((row,i)=>{if(!Array.isArray(row)||row.length!==headers.length){const n=Array.isArray(row)?row.length:0;problems.push(`แถว ${i+2}: มี ${n} ช่อง แต่หัวตารางมี ${headers.length} คอลัมน์`);}});
  if (problems.length) return { valid:false, problems:[...new Set(problems)], warnings };
  const seen = new Set(), known = new Set((existing.slice(1) || []).map(row => primaryKey(tab, knownHeaders, row)).filter(Boolean));
  for (let i=0;i<rows.length;i++) {
    const signature = primaryKey(tab, headers, rows[i]);
    if (signature && (seen.has(signature) || known.has(signature))) problems.push(`แถว ${i+2}: คีย์ข้อมูลซ้ำ (${signature})`);
    if (signature) seen.add(signature);
  }
  const values = Object.fromEntries(headers.map((h,i) => [key(h), i]));
  const requiredByTab = {
    Part: [["partid"]], Material: [["materialid"]], "Part.Materials": [["partid"],["materialid"]],
    Machine: [["machineid","m/c no","machine no","mc no./size"]],
    WasteRecord: [["วันที่ผลิต","date","production date"],["part no","partno","รหัสชิ้นงาน"],["จำนวนผลิต","produced qty","produced"],["ng","จำนวน ng"]],
  };
  for (const candidates of requiredByTab[tab] || []) if (headerIndex(headers,candidates) < 0) problems.push("ขาดคอลัมน์จำเป็น: " + candidates[0]);
  if (problems.length) return { valid:false, problems, warnings };
  const numericFields = tab === "Part" ? ["part (g)","runner (g)","loss (%)"] : tab === "Part.Materials" ? ["ratio"] : tab === "WasteRecord" ? ["จำนวนผลิต","produced qty","produced","ng","จำนวน ng"] : [];
  for (const field of numericFields) {
    const index = values[field]; if (index === undefined) continue;
    rows.forEach((row,i) => { const raw=String(row[index]??"").trim(); if(!raw)return; const n=Number(raw.replace(/[,% ]/g,"")); if(!Number.isFinite(n))problems.push(`แถว ${i+2} คอลัมน์ ${String.fromCharCode(65+index)} (${headers[index]}): ค่า “${raw}” ไม่ใช่ตัวเลข`); else if(n<0)problems.push(`แถว ${i+2} คอลัมน์ ${String.fromCharCode(65+index)} (${headers[index]}): ค่า “${raw}” ต้องไม่ติดลบ`); });
  }
  if (tab === "WasteRecord") {
    const produced=headerIndex(headers,["จำนวนผลิต","produced qty","produced"]), ng=headerIndex(headers,["ng","จำนวน ng"]);
    rows.forEach((row,i)=>{if(Number(String(row[ng]||0).replace(/[, ]/g,""))>Number(String(row[produced]||0).replace(/[, ]/g,"")))warnings.push(`แถว ${i+2}: จำนวน NG มากกว่าจำนวนผลิต`);});
  }
  if (tab === "Part.Materials") {
    const parts = new Set((existing.Part || []).slice(1).map(row=>key(row[headerIndex(existing.Part[0], ["partid"])] )).filter(Boolean));
    const materials = new Set((existing.Material || []).slice(1).map(row=>key(row[headerIndex(existing.Material[0], ["materialid"])] )).filter(Boolean));
    rows.forEach((row,i)=>{ if (values.partid !== undefined && !parts.has(key(row[values.partid]))) warnings.push(`แถว ${i+2}: PartID ไม่พบในชีต Part`); if (values.materialid !== undefined && !materials.has(key(row[values.materialid]))) warnings.push(`แถว ${i+2}: MaterialID ไม่พบในชีต Material`); });
  }
  if (tab === "WasteRecord") {
    const parts = new Set((existing.Part || []).slice(1).map(row=>key(row[headerIndex(existing.Part[0], ["partid"])] )).filter(Boolean));
    if (values.partid !== undefined) rows.forEach((row,i)=>{ if (row[values.partid] && !parts.has(key(row[values.partid])) && !/^#(N\/A|REF!|VALUE!)/i.test(String(row[values.partid]))) warnings.push(`แถว ${i+2}: PartID ไม่พบในชีต Part`); });
  }
  return { valid: !problems.length, problems: [...new Set(problems)], warnings: [...new Set(warnings)] };
}
async function loadExisting() { const data = {}; await Promise.all(tabs.map(async tab => data[tab] = await readPublicRows(tab))); return data; }
const cell = (headers,row,names)=>{const i=headerIndex(headers,names);return i<0?"":key(row[i]);};
function referencedIdentity(tab,headers,row,data){
  const identities=tab==="Part"?[[["partid","part id"],[["Part.Materials",["partid","part id"]],["WasteRecord",["partid","part id"]]]],[["part no","partno"],[["Part.Materials",["part no","partno"]],["WasteRecord",["part no","partno","รหัสชิ้นงาน"]]]]]:tab==="Material"?[[["materialid"],[["Part.Materials",["materialid","material id"]]]],[["mat'l no","material no"],[["Part.Materials",["mat'l no","material no"]]]]]:tab==="Machine"?[[["m/c no","mc no./size","machine no"],[["WasteRecord",["m/c no","mc no","machine no"]]]]]:[];
  return identities.filter(([fields,refs])=>{const value=cell(headers,row,fields);return value&&refs.some(([sheet,candidates])=>{const rows=data[sheet]||[],h=rows[0]||[],i=headerIndex(h,candidates);return i>=0&&rows.slice(1).some(r=>key(r[i])===value);});});
}
function hasReferences(tab,headers,row,data){return referencedIdentity(tab,headers,row,data).length>0;}
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  try {
    if (req.method === "GET" && String(req.query?.action || "") === "export") {
      const rows=await readPublicRows("WasteRecord"), headers=rows[0]||[], dateIdx=headerIndex(headers,["วันที่ผลิต","date","production date"]);
      const from=String(req.query?.from||""), to=String(req.query?.to||""), all=String(req.query?.all||"")==="true";
      if(!all&&!from&&!to)return json(res,400,{error:"เลือกช่วงวันที่หรือเลือกส่งออกทั้งหมดก่อน"});
      if(from&&to&&from>to)return json(res,400,{error:"วันที่เริ่มต้นต้องไม่อยู่หลังวันที่สิ้นสุด"});
      if(!all&&dateIdx<0)return json(res,400,{error:"ไม่พบคอลัมน์วันที่ผลิตในชีต WasteRecord"});
      const data=rows.slice(1).filter(row=>{if(all||dateIdx<0)return true;const date=csvDate(row[dateIdx]);return (!from||date>=from)&&(!to||date<=to);}).map(row=>row.filter((_,i)=>i!==1));
      res.setHeader("Cache-Control","public, s-maxage=60, stale-while-revalidate=120");
      return json(res,200,{headers:headers.filter((_,i)=>i!==1),rows:data});
    }
    if (!currentAdmin(req)) return json(res,401,{error:"กรุณาเข้าสู่ระบบ Admin"});
    if (req.method === "GET") {
      const action = String(req.query?.action || "sheets");
      if (action === "sheets") return json(res,200,{sheets:tabs});
      if (action === "sheet" || action === "template") {
        const tab = String(req.query?.tab || "");
        if (!tabs.includes(tab)) return json(res,400,{error:"ไม่พบชีตที่เลือก"});
        const rows = await readPublicRows(tab);
        return json(res,200,{tab,headers:rows[0]||[],rows:action === "sheet" ? rows.slice(1) : []});
      }
      if (action === "all") return json(res,200,{data:await loadExisting()});
      if (action === "all-xlsx") {
        const data=await loadExisting(), buffer=createXlsx(tabs.map(tab=>({name:tab,rows:data[tab]||[]})));
        res.setHeader("Content-Type","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        res.setHeader("Content-Disposition","attachment; filename=database-export.xlsx");
        return res.status(200).send(buffer);
      }
      return json(res,400,{error:"ไม่รองรับคำขอนี้"});
    }
    if (req.method !== "POST") return json(res,405,{error:"Method not allowed"});
    const action=String(req.body?.action||"");
    if(action==="edit-row"||action==="delete-row"){
      const tab=String(req.body?.tab||""), rowNo=Number(req.body?.rowNo);
      if(!tabs.includes(tab)||!Number.isInteger(rowNo)||rowNo<2)return json(res,400,{error:"ตำแหน่งแถวไม่ถูกต้อง"});
      const data=await loadExisting(), sheet=data[tab]||[], headers=sheet[0]||[], index=rowNo-1, original=sheet[index];
      if(!original)return json(res,404,{error:"ไม่พบแถวที่ต้องการ ระบบอาจมีการเปลี่ยนแปลงข้อมูลแล้ว"});
      if(JSON.stringify(original)!==JSON.stringify(req.body?.original||[]))return json(res,409,{error:"ข้อมูลแถวนี้เปลี่ยนไปแล้ว กรุณาโหลดข้อมูลใหม่ก่อนแก้ไข"});
      if(action==="delete-row"){
        if(hasReferences(tab,headers,original,data))return json(res,409,{error:"ลบรายการนี้ไม่ได้ เพราะมีข้อมูลชีตอื่นอ้างอิงอยู่"});
        await deleteSheetRow(tab,rowNo);return json(res,200,{ok:true});
      }
      const updated=req.body?.values;
      if(!Array.isArray(updated)||updated.length!==headers.length)return json(res,400,{error:"จำนวนค่าที่แก้ต้องตรงกับจำนวนหัวตาราง"});
      const validation=inspectImport(tab,headers,[updated],[headers]);
      if(!validation.valid)return json(res,400,{error:"ข้อมูลที่แก้ไม่ถูกต้อง: "+validation.problems.join(" · ")});
      const referenced=referencedIdentity(tab,headers,original,data);
      if(referenced.some(([fields])=>{const i=headerIndex(headers,fields);return i>=0&&key(original[i])!==key(updated[i]);}))return json(res,409,{error:"เปลี่ยนรหัสรายการนี้ไม่ได้ เพราะมีข้อมูลชีตอื่นอ้างอิงอยู่"});
      const signature=primaryKey(tab,headers,updated);
      if(signature&&sheet.slice(1).some((r,i)=>i!==index-1&&primaryKey(tab,headers,r)===signature))return json(res,409,{error:"คีย์ข้อมูลซ้ำกับรายการอื่น"});
      const savedRow=await updateRow(tab,rowNo,headers,original,updated);
      return json(res,200,{ok:true,row:savedRow});
    }
    if (action === "preview-import" || action === "import") {
      const tab=String(req.body?.tab||""), mode=req.body?.mode==="append"?"append":"replace";
      if(!tabs.includes(tab))return json(res,400,{error:"ไม่พบชีตที่เลือก"});
      const data=await loadExisting(), existing=data[tab], headers=req.body?.headers, rows=req.body?.rows;
      const report=inspectImport(tab,headers,rows,mode==="append"?existing: [existing[0]||[]]);
      if(action==="preview-import")return json(res,200,{report,rowCount:Array.isArray(rows)?rows.length:0});
      if(!report.valid)return json(res,400,{error:"พบข้อผิดพลาด ต้องแก้ก่อนนำเข้า",report});
      if(report.warnings.length&&!req.body?.acceptWarnings)return json(res,409,{error:"มีรายการเตือน ต้องยืนยันก่อนนำเข้า",report});
      if(mode==="append")await writeRows(tab,[headers,...rows]); else await replaceRows(tab,[headers,...rows]);
      return json(res,200,{ok:true,imported:rows.length,report});
    }
    return json(res,400,{error:"ไม่รองรับคำขอนี้"});
  } catch(error) { return json(res,500,{error:error.message||"จัดการข้อมูลระบบไม่สำเร็จ"}); }
}

