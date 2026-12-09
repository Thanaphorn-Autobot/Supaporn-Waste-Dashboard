import crypto from "node:crypto";

const spreadsheetId = process.env.GOOGLE_SHEETS_ID || "1Oh4I2T-GyDrMHYwCiCrVGlJLUH1kwqwo8Jgs1Z9tDDM";
let cachedToken = null, tokenExpiresAt = 0;

function encode(value) { return Buffer.from(value).toString("base64url"); }
async function accessToken() {
  if (cachedToken && Date.now() < tokenExpiresAt - 60_000) return cachedToken;
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const configuredKey = (process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || "").trim();
  let privateKey = configuredKey;
  let serviceEmail = email;
  if (configuredKey.startsWith("{")) {
    try {
      const credentials = JSON.parse(configuredKey);
      privateKey = credentials.private_key || "";
      serviceEmail = serviceEmail || credentials.client_email;
    } catch {
      throw new Error("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY is not valid JSON or a PEM private key");
    }
  }
  privateKey = String(privateKey).trim().replace(/^["']|["']$/g, "").replace(/\\n/g, "\n").replace(/\r\n/g, "\n");
  if (!serviceEmail || !privateKey) throw new Error("Google Sheets private access is not configured");
  let signingKey;
  try {
    signingKey = crypto.createPrivateKey(privateKey);
  } catch {
    throw new Error("Google Service Account private key could not be read. Set GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY to the private_key value from the downloaded JSON, including the BEGIN/END lines, or paste the complete JSON file.");
  }
  const now = Math.floor(Date.now() / 1000);
  const header = encode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = encode(JSON.stringify({ iss: serviceEmail, scope: "https://www.googleapis.com/auth/spreadsheets", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const unsigned = header + "." + claim;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(unsigned), signingKey).toString("base64url");
  const response = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: unsigned + "." + signature }) });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error_description || "Unable to authenticate with Google Sheets");
  cachedToken = payload.access_token; tokenExpiresAt = Date.now() + payload.expires_in * 1000;
  return cachedToken;
}
async function request(path, options = {}) {
  const response = await fetch("https://sheets.googleapis.com/v4/spreadsheets/" + spreadsheetId + path, { ...options, headers: { Authorization: "Bearer " + await accessToken(), ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || "Google Sheets request failed (" + response.status + ")");
  return payload;
}
export const tabs = ["Part", "Material", "Part.Materials", "Machine", "WasteRecord"];
export async function readRows(tab) {
  const range = encodeURIComponent("'" + tab.replace(/'/g, "''") + "'!A:ZZ");
  const payload = await request("/values/" + range + "?valueRenderOption=UNFORMATTED_VALUE");
  return payload.values || [];
}
export async function writeRows(tab, rows, mode = "append") {
  const range = encodeURIComponent("'" + tab.replace(/'/g, "''") + "'!A1");
  const endpoint = mode === "append" ? "/values/" + range + ":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS" : "/values/" + range + "?valueInputOption=RAW";
  return request(endpoint, { method: mode === "append" ? "POST" : "PUT", body: JSON.stringify({ majorDimension: "ROWS", values: rows }) });
}
function columnName(index) {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name;
}
export async function updateRow(tab, rowNo, headers, original, values) {
  const changed = values.flatMap((value,index) => {
    if (String(value ?? "") === String(original[index] ?? "")) return [];
    const range = "'" + tab.replace(/'/g, "''") + "'!" + columnName(index) + rowNo;
    const numericHeader = /(?:\(\s*g\s*\)|loss|ratio|จำนวน|^ng$|produced|qty|%)/i.test(String(headers[index] || ""));
    const numericValue = typeof original[index] === "number" || numericHeader
      ? Number(String(value ?? "").replace(/[,%\s]/g, ""))
      : NaN;
    const nextValue = String(value ?? "") === "" ? "" : Number.isFinite(numericValue) ? numericValue : String(value);
    return [{ range, values: [[nextValue]] }];
  });
  if (changed.length) {
    await request("/values:batchUpdate?valueInputOption=RAW", {
      method: "POST",
      body: JSON.stringify({ valueInputOption: "RAW", data: changed }),
    });
  }
  return values;
}
export async function deleteRow(tab, rowNo) {
  const metadata = await sheetMeta();
  const sheetId = metadata.sheets?.find(sheet => sheet.properties?.title === tab)?.properties?.sheetId;
  if (sheetId === undefined) throw new Error("ไม่พบชีตที่ต้องการลบแถว");
  return request(":batchUpdate", {
    method: "POST",
    body: JSON.stringify({ requests: [{ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: rowNo - 1, endIndex: rowNo } } }] }),
  });
}
export async function replaceRows(tab, rows) {
  const range = encodeURIComponent("'" + tab.replace(/'/g, "''") + "'!A:ZZ");
  await request("/values/" + range + ":clear", { method: "POST", body: "{}" });
  if (rows.length) await writeRows(tab, rows, "replace");
}
export async function sheetMeta() { return request("?fields=sheets.properties(sheetId,title,gridProperties)"); }

