const nf = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const pf = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const state = { records: [], filtered: [], shown: 50, loading: false, error: "" };
const $ = selector => document.querySelector(selector);
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

function populateYears() {
  const years = [...new Set(state.records.map(record => record.date?.slice(0, 4)).filter(Boolean))].sort((a, b) => b.localeCompare(a));
  $("#parts-year").innerHTML = '<option value="">ทุกปี</option>' + years.map(year => '<option value="' + year + '">' + year + '</option>').join("");
}

function makePartRows(records) {
  const groups = new Map();
  for (const record of records) {
    const partNo = String(record.partNo || "").trim() || "ไม่ระบุ Part No";
    let group = groups.get(partNo);
    if (!group) {
      group = { partNo, names: new Set(), subNos: new Set(), produced: 0, ng: 0 };
      groups.set(partNo, group);
    }
    if (record.partName) group.names.add(String(record.partName).trim());
    if (record.partSubNo) group.subNos.add(String(record.partSubNo).trim());
    group.produced += Number(record.produced) || 0;
    group.ng += Number(record.ng) || 0;
  }
  return [...groups.values()].map(part => ({ ...part, rate: part.produced ? part.ng / part.produced * 100 : 0 }));
}

function getFilteredRows() {
  const from = $("#parts-from").value;
  const to = $("#parts-to").value;
  const query = $("#parts-query").value.trim().toLocaleLowerCase("th");
  const year = $("#parts-year").value;
  const month = $("#parts-month").value;
  const filteredRecords = state.records.filter(record => {
    const date = record.date || "";
    const searchable = [record.partNo, record.partName, record.partSubNo, record.partSubName].join(" ").toLocaleLowerCase("th");
    return (!from || date >= from) && (!to || date <= to) && (!year || date.slice(0, 4) === year) && (!month || date.slice(5, 7) === month) && (!query || searchable.includes(query));
  });
  const metric = $("#parts-sort").value;
  const direction = $("#parts-direction").value === "asc" ? 1 : -1;
  return makePartRows(filteredRecords).sort((a, b) => {
    const primary = direction * ((metric === "ng" ? a.ng - b.ng : a.rate - b.rate));
    return primary || (direction * (a.ng - b.ng)) || a.partNo.localeCompare(b.partNo, "th", { numeric: true });
  });
}

function render() {
  const rows = state.filtered;
  const visible = rows.slice(0, state.shown);
  $("#parts-result-count").textContent = nf.format(rows.length) + " ชิ้นงาน";
  $("#parts-shown-count").textContent = rows.length ? "แสดง " + nf.format(visible.length) + " จาก " + nf.format(rows.length) + " รายการ" : "ไม่พบชิ้นงานที่ตรงกับเงื่อนไข";
  $("#parts-load-more").hidden = visible.length >= rows.length;
  $("#all-parts-table").innerHTML = visible.length ? visible.map((part, index) => {
    const nameList = [...part.names];
    const partName = nameList[0] || "—";
    const otherNames = nameList.length > 1 ? " · และอีก " + (nameList.length - 1) + " ชื่อ" : "";
    const subSummary = part.subNos.size > 1 ? "รวม " + part.subNos.size + " Part Sub No" : "";
    return '<tr><td class="rank">' + String(index + 1).padStart(2, "0") + '</td><td class="part-code">' + escapeHTML(part.partNo) + '</td><td class="part-name" title="' + escapeHTML(nameList.join(" · ")) + '">' + escapeHTML(partName + otherNames) + (subSummary ? '<small class="all-parts-subline">' + escapeHTML(subSummary) + '</small>' : "") + '</td><td class="number">' + nf.format(part.produced) + '</td><td class="number">' + nf.format(part.ng) + '</td><td class="number rate-cell">' + pf.format(part.rate) + '%</td></tr>';
  }).join("") : '<tr><td colspan="6" class="loading">ไม่พบชิ้นงานที่ตรงกับเงื่อนไข</td></tr>';
}

function applyFilters(reset = true) {
  if (reset) state.shown = 50;
  state.filtered = getFilteredRows();
  render();
}

async function loadParts() {
  state.loading = true;
  $("#parts-error").hidden = true;
  $("#parts-result-count").textContent = "กำลังโหลด…";
  $("#all-parts-table").innerHTML = '<tr><td colspan="6" class="loading">กำลังโหลดข้อมูลจาก Google Sheets…</td></tr>';
  try {
    const response = await fetch("/api/waste", { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.detail || payload.error || "ไม่สามารถโหลดข้อมูลได้");
    state.records = payload.records || [];
    populateYears();
    state.error = "";
    applyFilters();
  } catch (error) {
    state.error = error.message || "ไม่สามารถโหลดข้อมูลได้";
    $("#parts-error-message").textContent = state.error;
    $("#parts-error").hidden = false;
    $("#parts-result-count").textContent = "โหลดข้อมูลไม่สำเร็จ";
    $("#parts-shown-count").textContent = "";
    $("#all-parts-table").innerHTML = '<tr><td colspan="6" class="loading">ตรวจสอบการเชื่อมต่อแล้วลองใหม่อีกครั้ง</td></tr>';
    $("#parts-load-more").hidden = true;
  } finally {
    state.loading = false;
  }
}

$("#parts-filter-form").addEventListener("submit", event => { event.preventDefault(); applyFilters(); });
for (const selector of ["#parts-year", "#parts-month", "#parts-sort", "#parts-direction"]) $(selector).addEventListener("change", () => applyFilters());
$("#parts-load-more").addEventListener("click", () => { state.shown += 50; render(); });
$("#parts-refresh").addEventListener("click", loadParts);
$("#parts-retry").addEventListener("click", loadParts);
$("#parts-clear").addEventListener("click", () => {
  $("#parts-filter-form").reset();
  $("#parts-year").value = "";
  $("#parts-month").value = "";
  $("#parts-sort").value = "rate";
  $("#parts-direction").value = "desc";
  applyFilters();
});
loadParts();
