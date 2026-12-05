/**
 * Google Apps Script API endpoint untuk J&T Sprinter Ecommerce
 * Pasang script ini di Google Apps Script (Extensions > Apps Script)
 * yang terhubung ke Google Spreadsheet J&T Anda.
 *
 * Pastikan untuk merubah MASUKKAN_SPREADSHEET_ID_ANDA dan
 * FOTO_FOLDER_ID_GOOGLE_DRIVE_ANDA terlebih dahulu sebelum deploy.
 */

const SPREADSHEET_ID = "12ly2pM3Vof9IKTwjselkLUX6sMdcdI6rcb_KvbjcQ_Y";
const FOTO_FOLDER_ID = "19peJr4JWqKA6Ei4AwuXgohhF2C59ugyp";

// BUSINESS_STATE v2 Header Definition (Columns A:S)
// Menggunakan pemisahan state bisnis independen sesuai arsitektur baru.
const RESI_HEADERS = [
  "ID",                   // A: ID
  "Tanggal",              // B: Tanggal Scan
  "Jam",                  // C: Jam Scan
  "Resi",                 // D: No Resi
  "Outlet",               // E: Outlet Penjemputan
  "Seller",               // F: Nama Seller
  "Operator",             // G: Operator Scanner
  "Status",               // H: Status (Legacy Compatibility)
  "PhotoURL",             // I: Link Foto Resi Utama
  "PackageStatus",        // J: Status Paket (NONE, Untuk Diserahkan, Diserahkan)
  "WaybillStatus",        // K: Status Waybill (NONE, Belum Diambil, Sudah Pickup)
  "ReviewStatus",         // L: Status Review Foto (PENDING, COMPLETED)
  "RetakeStatus",         // M: Status Retake Foto (NONE, PENDING, COMPLETED)
  "AlertStatus",          // N: Status Alur Pembatalan (NONE, PENDING, IN_PROGRESS, RESOLVED)
  "CancelStatus",         // O: Status Pembatalan (NONE, CANCELLED)
  "CancelEvidencePhoto",  // P: Link Foto Bukti Pemisahan Paket Batal
  "CancelHandledBy",      // Q: Operator yang memisahkan paket batal
  "CancelHandledAt",      // R: Waktu pemisahan paket batal
  "CancelRemark",         // S: Catatan pembatalan paket
  "BatchSeq"              // T: Sesi batch scan harian per seller (default 1)
];

function doGet(e) {
  try {
    const action = e.parameter.action;
    if (action === "get_master_seller" || action === "get_sellers") {
      return handleGetMasterSeller();
    } else if (action === "get_data_master") {
      return handleGetDataMaster();
    } else if (action === "get_masters") {
      return handleGetMasters();
    } else if (action === "get_records") {
      return handleGetRecords();
    } else if (action === "get_retur") {
      return handleGetRetur();
    } else if (action === "get_retur_bagging") {
      return handleGetReturBagging(e.parameter.kodeBagging);
    }
    return ContentService.createTextOutput(JSON.stringify({ success: false, error: "Action '" + action + "' not found" }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ success: false, error: err.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function doPost(e) {
  try {
    const payload = JSON.parse(e.postData.contents);
    const action = payload.action;

    if (action === "sync_master_seller") {
      return handleSyncMasterSeller(payload);
    } else if (action === "save_master_seller" || action === "save_seller") {
      return handleSaveMasterSeller(payload);
    } else if (action === "update_master_seller") {
      return handleUpdateMasterSeller(payload);
    } else if (action === "delete_master_seller") {
      return handleDeleteMasterSeller(payload);
    } else if (action === "save_data_master") {
      return handleSaveDataMaster(payload.keysValues);
    } else if (action === "sync_batch") {
      return handleSyncBatch(payload.records);
    } else if (action === "add_seller") {
      return handleAddSeller(payload);
    } else if (action === "add_operator") {
      return handleAddOperator(payload.operatorName);
    } else if (action === "add_outlet") {
      return handleAddOutlet(payload.outletName);
    } else if (action === "get_masters") {
      return handleGetMasters();
    } else if (action === "get_records") {
      return handleGetRecords();
    } else if (action === "sync_masters") {
      return handleSyncMasters(payload.sellers, payload.operators, payload.outlets);
    } else if (action === "save_retur_batch") {
      return handleSaveReturBatch(payload.records);
    } else if (action === "save_handover") {
      return handleSaveHandover(payload.handover);
    } else if (action === "get_retur") {
      return handleGetRetur();
    } else if (action === "get_retur_bagging") {
      return handleGetReturBagging(payload.kodeBagging);
    } else if (action === "delete_retur") {
      return handleDeleteRetur(payload.returId, payload.deletedAt, payload.deletedBy);
    } else if (action === "save_cancel_serah") {
      return handleSaveCancelSerah(payload);
    }
    
    return ContentService.createTextOutput(JSON.stringify({ success: false, error: "Action '" + action + "' not found" }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ success: false, error: err.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function syncBatchLocked_(records) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const driveFolder = DriveApp.getFolderById(FOTO_FOLDER_ID);
  let newlyScanned = 0;
  
  // Cache existing resi lists per sheet to prevent redundant and slow sheet queries inside the loop
  const existingResisCache = {};
  // IDs that failed to process are reported back to the client so ONLY those specific
  // records stay PENDING and get retried - one bad record no longer blocks/hides the
  // sync status of every other record in the batch.
  const failedIds = [];
  
  for (let i = 0; i < records.length; i++) {
    const r = records[i];

    try {
      // ROUTING TEPAT BERDASARKAN OUTLET PENJEMPUTAN
      let sheetName = "Data Resi J&T Pasir Jaha Balaraja"; 
      if (r.Outlet && r.Outlet.indexOf("Jayanti") !== -1) {
        sheetName = "Data Resi J&T Jayanti";
      } else if (r.Outlet && r.Outlet.indexOf("Cikupa Mas") !== -1) {
        sheetName = "Data Resi J&T Cikupa Mas";
      }
      
      const sheet = ss.getSheetByName(sheetName) || ss.insertSheet(sheetName);
      
      // Set headers jika kosong, atau migrasi kolom baru non-destruktif
      if (sheet.getLastRow() === 0) {
        sheet.appendRow(RESI_HEADERS);
        sheet.getRange(1, 1, 1, RESI_HEADERS.length).setFontWeight("bold").setBackground("#f1f5f9");
      } else {
        ensureResiColumns_(sheet);
      }
      
      // Load existing resis for this sheet from cache, or query and cache if not loaded yet
      if (!existingResisCache[sheetName]) {
        existingResisCache[sheetName] = getExistingResiList(sheet);
      }
      const existingResis = existingResisCache[sheetName];
      
      // Update status jika resi sudah ada (proteksi duplikat & memproses pembatalan)
      if (existingResis.indexOf(r.Resi) !== -1) {
        updateRowStatus(sheet, r.Resi, r.Status, r);
        continue;
      }
      
      // Konversi base64 image dan upload ke Google Drive (FOTO RESI)
      let finalPhotoUrl = r.PhotoURL;
      if (r.PhotoURL && r.PhotoURL.indexOf("data:image") === 0) {
        try {
          const rawBase64 = r.PhotoURL.split(",")[1];
          const blob = Utilities.newBlob(Utilities.base64Decode(rawBase64), "image/jpeg", r.Resi + ".jpg");
          const file = driveFolder.createFile(blob);
          file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
          finalPhotoUrl = file.getUrl();
        } catch (uploadErr) {
          finalPhotoUrl = "Upload error: " + uploadErr.toString();
        }
      }

      // Konversi base64 image dan upload ke Google Drive (FOTO PEMISAHAN PAKET BATAL)
      let finalCancelEvidencePhoto = r.CancelEvidencePhoto;
      if (r.CancelEvidencePhoto && r.CancelEvidencePhoto.indexOf("data:image") === 0) {
        try {
          const rawBase64 = r.CancelEvidencePhoto.split(",")[1];
          const blob = Utilities.newBlob(Utilities.base64Decode(rawBase64), "image/jpeg", r.Resi + "_cancel.jpg");
          const file = driveFolder.createFile(blob);
          file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
          finalCancelEvidencePhoto = file.getUrl();
        } catch (uploadErr) {
          finalCancelEvidencePhoto = "Upload error: " + uploadErr.toString();
        }
      }
      
      sheet.appendRow([
        r.ID || "",
        r.Tanggal || "",
        r.Jam || "",
        r.Resi || "",
        r.Outlet || "",
        r.Seller || "",
        r.Operator || "",
        r.Status || "SCANNED",
        finalPhotoUrl || "",
        r.PackageStatus || "",
        r.WaybillStatus || "",
        r.ReviewStatus || "",
        r.RetakeStatus || "",
        r.AlertStatus || "",
        r.CancelStatus || "",
        finalCancelEvidencePhoto || "",
        r.CancelHandledBy || "",
        r.CancelHandledAt || "",
        r.CancelRemark || "",
        Number(r.BatchSeq) >= 1 ? Number(r.BatchSeq) : 1
      ]);
      
      // Track newly added Resi in our local cache list so duplicates within the same batch are resolved without slow sheet re-reads
      existingResis.push(r.Resi);
      newlyScanned++;
    } catch (recordErr) {
      // Isolate the failure to THIS record only - log it and keep processing the rest
      // of the batch instead of letting one bad record throw away the whole request.
      Logger.log("Gagal memproses resi " + r.ID + " (" + r.Resi + "): " + recordErr.toString());
      failedIds.push(r.ID);
    }
  }
  
  // Update real-time summary dashboard sheet
  try {
    updateDashboardSheet(ss);
  } catch (dashErr) {
    Logger.log("Gagal memperbarui sheet dashboard: " + dashErr.toString());
  }
  
  return ContentService.createTextOutput(JSON.stringify({ success: true, added: newlyScanned, failedIds: failedIds }))
    .setMimeType(ContentService.MimeType.JSON);
}

function handleAddSeller(payloadOrName) {
  const sellerObj = typeof payloadOrName === "string"
    ? { AkunSeller: payloadOrName }
    : (payloadOrName && payloadOrName.seller ? payloadOrName.seller : (payloadOrName || {}));
  const akun = (sellerObj.AkunSeller || sellerObj.akunSeller || sellerObj.sellerName || sellerObj.nama || "").toString().trim();
  if (!akun) {
    return jsonOut_({ success: false, error: "Akun Seller wajib diisi" });
  }
  return handleSaveMasterSeller({
    seller: {
      id: sellerObj.id || ("SEL_" + Date.now()),
      kodeSeller: sellerObj.kodeSeller || ("KS-" + Date.now()),
      NamaSeller: sellerObj.NamaSeller || sellerObj.namaSeller || "",
      AkunSeller: akun,
      NoHP: sellerObj.NoHP || sellerObj.noHp || "",
      Alamat: sellerObj.Alamat || sellerObj.alamat || "",
      statusAktif: sellerObj.statusAktif || "ACTIVE"
    }
  });
}

function handleAddOperator(name) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheet = ss.getSheetByName("Operator List") || ss.getSheetByName("Daftar Operator") || ss.getSheetByName("Data Operator") || ss.insertSheet("Data Operator");
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(["Nama Operator"]);
    sheet.getRange(1, 1).setFontWeight("bold").setBackground("#f1f5f9");
  }
  
  const data = sheet.getRange(2, 1, Math.max(1, sheet.getLastRow() - 1), 1).getValues();
  const exists = data.some(row => row[0].toString().toLowerCase() === name.trim().toLowerCase());
  
  if (!exists) {
    sheet.appendRow([name.trim()]);
    return ContentService.createTextOutput(JSON.stringify({ success: true, message: "Operator ditambahkan" }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  return ContentService.createTextOutput(JSON.stringify({ success: false, error: "Operator sudah ada" }))
    .setMimeType(ContentService.MimeType.JSON);
}

function handleAddOutlet(name) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheet = ss.getSheetByName("Daftar Outlet") || ss.getSheetByName("Outlet List") || ss.insertSheet("Daftar Outlet");
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(["Nama Outlet"]);
    sheet.getRange(1, 1).setFontWeight("bold").setBackground("#f1f5f9");
  }
  
  const data = sheet.getRange(2, 1, Math.max(1, sheet.getLastRow() - 1), 1).getValues();
  const exists = data.some(row => row[0].toString().toLowerCase() === name.trim().toLowerCase());
  
  if (!exists) {
    sheet.appendRow([name.trim()]);
    return ContentService.createTextOutput(JSON.stringify({ success: true, message: "Outlet ditambahkan" }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  return ContentService.createTextOutput(JSON.stringify({ success: false, error: "Outlet sudah ada" }))
    .setMimeType(ContentService.MimeType.JSON);
}

function handleGetMasters() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sellers = readMasterSellers_(ss);
  const seenAkun = {};
  sellers.forEach(function(s) {
    if (s.AkunSeller) seenAkun[s.AkunSeller.toLowerCase()] = true;
  });

  // Fallback / merge from Seller List or Daftar Seller if any
  const sellerSheet = ss.getSheetByName("Seller List") || ss.getSheetByName("Daftar Seller");
  if (sellerSheet && sellerSheet.getLastRow() > 1) {
    const rows = sellerSheet.getRange(2, 1, sellerSheet.getLastRow() - 1, 1).getValues();
    for (let r = 0; r < rows.length; r++) {
      const val = (rows[r][0] || "").toString().trim();
      if (val && !seenAkun[val.toLowerCase()]) {
        seenAkun[val.toLowerCase()] = true;
        sellers.push({
          id: "SEL_LEGACY_" + r + "_" + val.replace(/[^A-Z0-9]/ig, ""),
          kodeSeller: "KS-" + (val.replace(/[^A-Z0-9]/ig, "") || r),
          NamaSeller: "",
          AkunSeller: val,
          NoHP: "",
          Alamat: "",
          statusAktif: "ACTIVE"
        });
      }
    }
  }
  
  // Get Operators
  const opSheet = ss.getSheetByName("Operator List") || ss.getSheetByName("Daftar Operator") || ss.getSheetByName("Data Operator");
  let operators = [];
  if (opSheet && opSheet.getLastRow() > 1) {
    operators = opSheet.getRange(2, 1, opSheet.getLastRow() - 1, 1).getValues().map(r => r[0].toString());
  }

  // Get Outlets
  const outletSheet = ss.getSheetByName("Daftar Outlet") || ss.getSheetByName("Outlet List");
  let outlets = [];
  if (outletSheet && outletSheet.getLastRow() > 1) {
    outlets = outletSheet.getRange(2, 1, outletSheet.getLastRow() - 1, 1).getValues().map(r => r[0].toString());
  }
  
  return ContentService.createTextOutput(JSON.stringify({ success: true, sellers: sellers, operators: operators, outlets: outlets }))
    .setMimeType(ContentService.MimeType.JSON);
}

function handleGetRecords() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheets = ss.getSheets();
  const records = [];
  
  for (let i = 0; i < sheets.length; i++) {
    const sName = sheets[i].getName();
    if (sName.indexOf("Data Resi J&T") === 0 || sName.indexOf("Data Resi") === 0) {
      const lastRow = sheets[i].getLastRow();
      const lastCol = sheets[i].getLastColumn();
      if (lastRow > 1) {
        // Read up to RESI_HEADERS.length (20) columns, clip to actual lastCol for legacy 19-col sheets
        const colsToRead = Math.min(RESI_HEADERS.length, lastCol);
        const data = sheets[i].getRange(2, 1, lastRow - 1, colsToRead).getValues();
        for (let j = 0; j < data.length; j++) {
          const rawRow = data[j];
          // Pad row with empty strings up to RESI_HEADERS.length elements
          const row = [];
          for (let colIdx = 0; colIdx < RESI_HEADERS.length; colIdx++) {
            row.push(colIdx < rawRow.length ? rawRow[colIdx] : "");
          }
          
          let tglStr = "";
          if (row[1] instanceof Date) {
            const d = row[1];
            const YYYY = d.getFullYear();
            const MM = String(d.getMonth() + 1).padStart(2, "0");
            const DD = String(d.getDate()).padStart(2, "0");
            tglStr = YYYY + "-" + MM + "-" + DD;
          } else {
            tglStr = row[1] ? row[1].toString() : "";
          }

          let jamStr = "";
          if (row[2] instanceof Date) {
            const d = row[2];
            const hh = String(d.getHours()).padStart(2, "0");
            const mm = String(d.getMinutes()).padStart(2, "0");
            const ssSec = String(d.getSeconds()).padStart(2, "0");
            jamStr = hh + ":" + mm + ":" + ssSec;
          } else {
            jamStr = row[2] ? row[2].toString() : "";
          }

          let cancelHandledAtStr = "";
          if (row[17] instanceof Date) {
            cancelHandledAtStr = row[17].toISOString();
          } else {
            cancelHandledAtStr = row[17] ? row[17].toString() : "";
          }

          records.push({
            ID: row[0] ? row[0].toString() : "",
            Tanggal: tglStr,
            Jam: jamStr,
            Resi: row[3] ? row[3].toString() : "",
            Outlet: row[4] ? row[4].toString() : "",
            Seller: row[5] ? row[5].toString() : "",
            Operator: row[6] ? row[6].toString() : "",
            Status: row[7] ? row[7].toString() : "SCANNED",
            PhotoURL: row[8] ? row[8].toString() : "",
            PackageStatus: row[9] ? row[9].toString() : "",
            WaybillStatus: row[10] ? row[10].toString() : "",
            ReviewStatus: row[11] ? row[11].toString() : "",
            RetakeStatus: row[12] ? row[12].toString() : "",
            AlertStatus: row[13] ? row[13].toString() : "",
            CancelStatus: row[14] ? row[14].toString() : "",
            CancelEvidencePhoto: row[15] ? row[15].toString() : "",
            CancelHandledBy: row[16] ? row[16].toString() : "",
            CancelHandledAt: cancelHandledAtStr,
            CancelRemark: row[18] ? row[18].toString() : "",
            BatchSeq: Number(row[19]) >= 1 ? Number(row[19]) : 1,
            SyncStatus: "SYNCED"
          });
        }
      }
    }
  }

  return ContentService.createTextOutput(JSON.stringify({ success: true, records: records }))
    .setMimeType(ContentService.MimeType.JSON);
}

function getExistingResiList(sheet) {
  if (sheet.getLastRow() <= 1) return [];
  const range = sheet.getRange(2, 4, sheet.getLastRow() - 1, 1);
  return range.getValues().map(row => row[0].toString());
}

function updateRowStatus(sheet, resi, status, record) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return;
  const data = sheet.getRange(2, 4, lastRow - 1, 1).getValues();
  for (let i = 0; i < data.length; i++) {
    if (data[i][0].toString() === resi) {
      const rowNum = i + 2;
      sheet.getRange(rowNum, 8).setValue(status); // Kolom 8 adalah 'Status'
      
      // Jika ada objek record lengkap, update kolom-kolom baru tanpa merusak kolom lain
      if (record && typeof record === "object") {
        if (record.PackageStatus !== undefined) sheet.getRange(rowNum, 10).setValue(record.PackageStatus);
        if (record.WaybillStatus !== undefined) sheet.getRange(rowNum, 11).setValue(record.WaybillStatus);
        if (record.ReviewStatus !== undefined) sheet.getRange(rowNum, 12).setValue(record.ReviewStatus);
        if (record.RetakeStatus !== undefined) sheet.getRange(rowNum, 13).setValue(record.RetakeStatus);
        if (record.AlertStatus !== undefined) sheet.getRange(rowNum, 14).setValue(record.AlertStatus);
        if (record.CancelStatus !== undefined) sheet.getRange(rowNum, 15).setValue(record.CancelStatus);
        
        let evidencePhotoUrl = record.CancelEvidencePhoto;
        if (evidencePhotoUrl && evidencePhotoUrl.indexOf("data:image") === 0) {
          try {
            const driveFolder = DriveApp.getFolderById(FOTO_FOLDER_ID);
            const rawBase64 = evidencePhotoUrl.split(",")[1];
            const blob = Utilities.newBlob(Utilities.base64Decode(rawBase64), "image/jpeg", resi + "_cancel.jpg");
            const file = driveFolder.createFile(blob);
            file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
            evidencePhotoUrl = file.getUrl();
          } catch (uploadErr) {
            evidencePhotoUrl = "Upload error: " + uploadErr.toString();
          }
        }
        
        if (evidencePhotoUrl !== undefined) sheet.getRange(rowNum, 16).setValue(evidencePhotoUrl);
        if (record.CancelHandledBy !== undefined) sheet.getRange(rowNum, 17).setValue(record.CancelHandledBy);
        if (record.CancelHandledAt !== undefined) sheet.getRange(rowNum, 18).setValue(record.CancelHandledAt);
        if (record.CancelRemark !== undefined) sheet.getRange(rowNum, 19).setValue(record.CancelRemark);
        if (record.BatchSeq !== undefined) sheet.getRange(rowNum, 20).setValue(Number(record.BatchSeq) >= 1 ? Number(record.BatchSeq) : 1);
      }
      break;
    }
  }
}

// ==========================================
// AUTO GENERATE REAL-TIME DASHBOARD DATA OUTLET & SELLER
// ==========================================
function updateDashboardSheet(ss) {
  const dashboard = ss.getSheetByName("Dashboard") || ss.insertSheet("Dashboard");
  dashboard.clear();
  
  // Style Dashboard
  dashboard.appendRow(["RINGKASAN REKAP DATA PICKUP - J&T EXPRESS"]);
  dashboard.getRange("A1").setFontSize(14).setFontWeight("bold").setFontColor("#b91c1c");
  dashboard.getRange("A2").setValue("Diperbarui secara real-time: " + Utilities.formatDate(new Date(), "GMT+7", "dd-MM-yyyy HH:mm:ss"));
  dashboard.getRange("A2").setFontSize(9).setFontItalic(true).setFontColor("#4b5563");
  dashboard.appendRow([]); // Spacing

  const sheets = ss.getSheets();
  const outletCounts = {};
  const sellerCounts = {};
  let totalScanned = 0;
  let totalCancelled = 0;
  
  for (let i = 0; i < sheets.length; i++) {
    const sName = sheets[i].getName();
    if (sName.indexOf("Data Resi J&T") === 0 || sName.indexOf("Data Resi") === 0) {
      const lastRow = sheets[i].getLastRow();
      const lastCol = sheets[i].getLastColumn();
      if (lastRow > 1) {
        const colsToRead = Math.min(9, lastCol);
        const data = sheets[i].getRange(2, 1, lastRow - 1, colsToRead).getValues();
        for (let j = 0; j < data.length; j++) {
          const rawRow = data[j];
          const row = [];
          for (let colIdx = 0; colIdx < 9; colIdx++) {
            row.push(colIdx < rawRow.length ? rawRow[colIdx] : "");
          }
          const outlet = row[4] ? row[4].toString().trim() : "";
          const seller = row[5] ? row[5].toString().trim() : "";
          const status = row[7] ? row[7].toString().trim() : "";
          
          if (outlet) outletCounts[outlet] = (outletCounts[outlet] || 0) + 1;
          if (seller) sellerCounts[seller] = (sellerCounts[seller] || 0) + 1;
          
          if (status === "CANCELLED") {
            totalCancelled++;
          } else {
            totalScanned++;
          }
        }
      }
    }
  }

  // Section 1: Dashboard Cards
  dashboard.getRange("D4:E4").merge().setValue("METRIK UTAMA").setFontWeight("bold").setBackground("#fee2e2").setFontColor("#b91c1c").setHorizontalAlignment("center");
  dashboard.getRange("D5").setValue("Total Paket Berhasil (EXITO)");
  dashboard.getRange("E5").setValue(totalScanned).setFontWeight("bold").setFontColor("#16a34a");
  dashboard.getRange("D6").setValue("Total Paket Dibatalkan");
  dashboard.getRange("E6").setValue(totalCancelled).setFontWeight("bold").setFontColor("#dc2626");
  dashboard.getRange("D7").setValue("Total Pickup Diproses");
  dashboard.getRange("E7").setValue(totalScanned + totalCancelled).setFontWeight("bold").setFontColor("#111827");
  dashboard.getRange("D4:E7").setBorder(true, true, true, true, true, true, "#d1d5db", SpreadsheetApp.BorderStyle.SOLID);

  // Section 2: Outlet summary table
  dashboard.getRange("A4:B4").merge().setValue("VOLUME PER OUTLET").setFontWeight("bold").setBackground("#f3f4f6").setHorizontalAlignment("center");
  dashboard.getRange("A5").setValue("Nama Outlet").setFontWeight("bold");
  dashboard.getRange("B5").setValue("Jumlah Paket").setFontWeight("bold");
  
  let currentLine = 6;
  const outletsList = Object.keys(outletCounts).sort();
  for (let k = 0; k < outletsList.length; k++) {
    dashboard.getRange(currentLine, 1).setValue(outletsList[k]);
    dashboard.getRange(currentLine, 2).setValue(outletCounts[outletsList[k]]);
    currentLine++;
  }
  if (outletsList.length === 0) {
    dashboard.getRange(currentLine, 1).setValue("(Belum ada data)");
    dashboard.getRange(currentLine, 2).setValue(0);
    currentLine++;
  }
  dashboard.getRange(4, 1, currentLine - 4, 2).setBorder(true, true, true, true, true, true, "#d1d5db", SpreadsheetApp.BorderStyle.SOLID);

  // Section 3: Seller summary table
  const sellerStartRow = currentLine + 2;
  dashboard.getRange(sellerStartRow, 1, 1, 2).merge().setValue("VOLUME PER SELLER").setFontWeight("bold").setBackground("#f3f4f6").setHorizontalAlignment("center");
  dashboard.getRange(sellerStartRow + 1, 1).setValue("Nama Seller").setFontWeight("bold");
  dashboard.getRange(sellerStartRow + 1, 2).setValue("Jumlah Paket").setFontWeight("bold");
  
  let sellerRow = sellerStartRow + 2;
  const sellersList = Object.keys(sellerCounts).sort((a,b) => sellerCounts[b] - sellerCounts[a]);
  for (let k = 0; k < sellersList.length; k++) {
    dashboard.getRange(sellerRow, 1).setValue(sellersList[k]);
    dashboard.getRange(sellerRow, 2).setValue(sellerCounts[sellersList[k]]);
    sellerRow++;
  }
  if (sellersList.length === 0) {
    dashboard.getRange(sellerRow, 1).setValue("(Belum ada data)");
    dashboard.getRange(sellerRow, 2).setValue(0);
    sellerRow++;
  }
  dashboard.getRange(sellerStartRow, 1, sellerRow - sellerStartRow, 2).setBorder(true, true, true, true, true, true, "#d1d5db", SpreadsheetApp.BorderStyle.SOLID);
  
  // Format formatting
  dashboard.getRange("A1:E100").setFontFamily("Arial");
  dashboard.autoResizeColumn(1);
  dashboard.autoResizeColumn(2);
  dashboard.autoResizeColumn(4);
  dashboard.autoResizeColumn(5);
}

// ==========================================
// AKSES MENU INISIALISASI DI SPREADSHEET
// ==========================================

// Membuat menu otomatis di Google Sheets saat dokumen dibuka
function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu("J&T Scanner Setup")
      .addItem("Inisialisasi Sheet & Header Otomatis", "setupSheetHeaders")
      .addToUi();
  } catch (e) {
    // Mengabaikan error di luar konteks UI
  }
}

// Fungsi utama untuk inisialisasi sheet & header otomatis di awal setup
function setupSheetHeaders() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  
  const setupTargets = [
    { 
      name: "Data Resi J&T Pasir Jaha Balaraja", 
      headers: RESI_HEADERS 
    },
    { 
      name: "Data Resi J&T Jayanti", 
      headers: RESI_HEADERS 
    },
    { 
      name: "Data Resi J&T Cikupa Mas", 
      headers: RESI_HEADERS 
    },
    { 
      name: "Seller List", 
      headers: ["Nama Seller"] 
    },
    { 
      name: "Data Operator", 
      headers: ["Nama Operator"] 
    },
    { 
      name: "Daftar Outlet", 
      headers: ["Nama Outlet"] 
    },
    {
      name: "DATA_RETUR",
      headers: RETUR_HEADERS
    },
    {
      name: "DATA_RETUR_SERAH",
      headers: HANDOVER_HEADERS
    },
    {
      name: "AUDIT_RETUR",
      headers: AUDIT_RETUR_HEADERS
    },
    {
      name: "DATA_CANCEL_SERAH",
      headers: CANCEL_SERAH_HEADERS
    }
  ];
  
  let resultMsg = "Hasil Inisialisasi Sheet:\\n";
  
  for (let i = 0; i < setupTargets.length; i++) {
    const target = setupTargets[i];
    let sheet = ss.getSheetByName(target.name);
    
    if (!sheet) {
      sheet = ss.insertSheet(target.name);
    }
    
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(target.headers);
      sheet.getRange(1, 1, 1, target.headers.length).setFontWeight("bold").setBackground("#f1f5f9");
      
      // Auto populate template values for metadata to help user start
      if (target.name === "Daftar Outlet") {
        sheet.appendRow(["J&T Pasir Jaha Balaraja"]);
        sheet.appendRow(["J&T Jayanti"]);
        sheet.appendRow(["J&T Cikupa Mas"]);
      } else if (target.name === "Seller List") {
        sheet.appendRow(["Skincare A"]);
        sheet.appendRow(["Fashion B"]);
        sheet.appendRow(["Elektronik C"]);
        sheet.appendRow(["Hijab Trend"]);
      } else if (target.name === "Data Operator") {
        sheet.appendRow(["FITRI FAJRIA"]);
        sheet.appendRow(["M. HARI YANTO"]);
        sheet.appendRow(["M. DANANG"]);
      }
      
      resultMsg += "✓ " + target.name + " (Berhasil di-setup dengan Header & Template)\\n";
    } else {
      // Sheet sudah ada dan berisi data -> Lakukan Migrasi Kolom/Header Baru
      const existingHeaders = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(h => h.toString().trim());
      const missingHeaders = [];
      
      for (let hIdx = 0; hIdx < target.headers.length; hIdx++) {
        const hName = target.headers[hIdx];
        // Jika header di index ini tidak cocok dengan existingHeaders, atau existingHeaders lebih pendek
        if (hIdx >= existingHeaders.length || existingHeaders[hIdx] !== hName) {
          missingHeaders.push(hName);
        }
      }
      
      if (missingHeaders.length > 0) {
        const startCol = existingHeaders.length + 1;
        sheet.getRange(1, startCol, 1, missingHeaders.length).setValues([missingHeaders])
          .setFontWeight("bold")
          .setBackground("#f1f5f9");
        resultMsg += "✓ " + target.name + " (Berhasil di-migrasi: Ditambahkan " + missingHeaders.length + " kolom baru)\\n";
      } else {
        resultMsg += "• " + target.name + " (Sudah up-to-date - Dilewati)\\n";
      }
    }

  }
  
  // Setup Dashboard
  try {
    updateDashboardSheet(ss);
    resultMsg += "✓ Dashboard (Berhasil di-generate)\\n";
  } catch (dashE) {}

  try {
    SpreadsheetApp.getUi().alert("Inisialisasi Selesai!\\n\\n" + resultMsg + "\\nLangkah ini aman dijalankan dan hanya menulis header bila sheet masih kosong atau menambahkan kolom baru yang kurang.");
  } catch (e) {
    Logger.log("Setup Selesai: " + resultMsg);
  }
  
  return { success: true, message: resultMsg };
}
function handleGetDataMaster() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  let sheet = ss.getSheetByName("DATA_MASTER");
  if (!sheet) {
    sheet = ss.insertSheet("DATA_MASTER");
    sheet.appendRow(["KEY", "VALUE", "DESCRIPTION"]);
  }
  const lastRow = sheet.getLastRow();
  let values = [];
  if (lastRow > 1) {
    values = sheet.getRange(2, 1, lastRow - 1, 2).getValues();
  }
  return ContentService.createTextOutput(JSON.stringify({ success: true, values: values }))
    .setMimeType(ContentService.MimeType.JSON);
}

function handleSaveDataMaster(keysValues) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  let sheet = ss.getSheetByName("DATA_MASTER");
  if (!sheet) {
    sheet = ss.insertSheet("DATA_MASTER");
    sheet.appendRow(["KEY", "VALUE", "DESCRIPTION"]);
  }
  // This uses a simple overwrite logic for the provided keys 
  const lastRow = sheet.getLastRow();
  const existingData = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, 3).getValues() : [];
  
  const currentMap = {};
  for (let i = 0; i < existingData.length; i++) {
    if (existingData[i][0]) {
      currentMap[existingData[i][0]] = { value: existingData[i][1], desc: existingData[i][2], rowIndex: i + 2 };
    }
  }

  for (let j = 0; j < keysValues.length; j++) {
    const key = keysValues[j].key;
    const val = keysValues[j].value;
    if (currentMap[key]) {
      sheet.getRange(currentMap[key].rowIndex, 2).setValue(val);
    } else {
      sheet.appendRow([key, val, ""]);
    }
  }
  
  return ContentService.createTextOutput(JSON.stringify({ success: true }))
    .setMimeType(ContentService.MimeType.JSON);
}


function readMasterSellers_(ss) {
  const sheet = sellerSheet_(ss);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  const data = sheet.getRange(2, 1, lastRow - 1, SELLER_HEADERS.length).getValues();
  const list = [];
  for (let i = 0; i < data.length; i++) {
    const r = data[i];
    const akun = (r[3] || "").toString().trim();
    if (!akun) continue;
    list.push({
      id: (r[0] || "").toString().trim(),
      kodeSeller: (r[1] || "").toString().trim(),
      NamaSeller: (r[2] || "").toString().trim(),
      AkunSeller: akun,
      kategoriProduk: (r[4] || "").toString().trim(),
      adminSeller: (r[5] || "").toString().trim(),
      NoHP: (r[6] || "").toString().trim(),
      Alamat: (r[7] || "").toString().trim(),
      gps: (r[8] || "").toString().trim(),
      radius: (r[9] || "").toString().trim(),
      pickupTime: (r[10] || "").toString().trim(),
      targetHarian: Number(r[11]) || 0,
      statusAktif: ((r[12] || "ACTIVE").toString().trim().toUpperCase() === "INACTIVE") ? "INACTIVE" : "ACTIVE",
      catatan: (r[13] || "").toString().trim()
    });
  }
  return list;
}

function handleGetSellers() {
  return handleGetMasterSeller();
}

function handleGetMasterSeller() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheet = sellerSheet_(ss);
  const lastRow = sheet.getLastRow();
  const lastCol = Math.max(1, sheet.getLastColumn());
  const headers = lastRow >= 1 ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => (h || "").toString().trim()) : SELLER_HEADERS;
  const values = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, lastCol).getValues() : [];
  const sellers = readMasterSellers_(ss);
  return jsonOut_({ success: true, sellers: sellers, values: values, headers: headers });
}


function handleDeleteMasterSeller(payload) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheet = ss.getSheetByName("MASTER_SELLER");
  if (!sheet) return ContentService.createTextOutput(JSON.stringify({ success: false, error: "Sheet not found" })).setMimeType(ContentService.MimeType.JSON);
  
  const id = payload.id;
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = 0; i < ids.length; i++) {
      if (ids[i][0] === id) {
        sheet.deleteRow(i + 2);
        return ContentService.createTextOutput(JSON.stringify({ success: true })).setMimeType(ContentService.MimeType.JSON);
      }
    }
  }
  return ContentService.createTextOutput(JSON.stringify({ success: false, error: "Seller not found" })).setMimeType(ContentService.MimeType.JSON);
}

/**
 * PATCH URGENT Kode.gs  (TASK_10)
 * Cara pasang di Apps Script:
 *  1. HAPUS fungsi lama: handleSaveMasterSeller, handleUpdateMasterSeller,
 *     handleSyncMasterSeller, handleSyncMasters.
 *  2. Pada fungsi lama "handleSyncBatch(records)", UBAH NAMA saja menjadi
 *     "syncBatchLocked_(records)" (isi tidak diubah).
 *  3. Paste SEMUA isi file ini di bawah kode yang ada.
 *  4. Jalankan selfCheckSellerRow_() sekali dari editor -> harus "OK".
 *  5. Deploy > Manage deployments > Edit > New version > Deploy.
 *
 * Tidak diubah: handleGetMasterSeller, handleDeleteMasterSeller, auth, routing outlet.
 */

// Header MASTER_SELLER v2 (14 kolom, A:N): memisahkan NamaSeller (Gudang) & AkunSeller (Toko Online)
const SELLER_HEADERS = [
  "ID", "KodeSeller", "NamaSeller", "AkunSeller", "Kategori", "AdminSeller", "NoHP",
  "Alamat", "GPS", "Radius", "PickupTime", "TargetHarian", "Status", "Catatan"
];

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ponytail: auto-migrasi non-destruktif sheet 13-kolom lama (geser col C lama -> col D AkunSeller, kosongkan col C NamaSeller).
function ensureSellerSchema_(sh) {
  if (!sh) return;
  if (sh.getLastRow() === 0) {
    sh.appendRow(SELLER_HEADERS);
    return;
  }
  const lastCol = Math.max(1, sh.getLastColumn());
  const rawHeaders = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  const normHeaders = rawHeaders.map(function(h) { return (h || "").toString().toLowerCase().replace(/[\s_]+/g, ""); });
  if (normHeaders.indexOf("akunseller") === -1) {
    if (lastCol >= 3) {
      sh.insertColumnAfter(3);
    }
    const maxCols = sh.getMaxColumns();
    if (maxCols < SELLER_HEADERS.length) {
      sh.insertColumnsAfter(maxCols, SELLER_HEADERS.length - maxCols);
    }
    sh.getRange(1, 1, 1, SELLER_HEADERS.length).setValues([SELLER_HEADERS]);
    const lastRow = sh.getLastRow();
    if (lastRow > 1) {
      const cdRange = sh.getRange(2, 3, lastRow - 1, 2);
      const cdVals = cdRange.getValues();
      for (let i = 0; i < cdVals.length; i++) {
        const legacyToko = (cdVals[i][0] || "").toString().trim();
        const existingAkun = (cdVals[i][1] || "").toString().trim();
        if (legacyToko && !existingAkun) {
          cdVals[i][1] = legacyToko; // col D: AkunSeller
          cdVals[i][0] = "";         // col C: NamaSeller (Gudang kosong untuk data lama)
        }
      }
      cdRange.setValues(cdVals);
    }
  } else if (sh.getMaxColumns() < SELLER_HEADERS.length) {
    sh.insertColumnsAfter(sh.getMaxColumns(), SELLER_HEADERS.length - sh.getMaxColumns());
  }
}

function sellerSheet_(ss) {
  let sh = ss.getSheetByName("MASTER_SELLER") ||
           ss.getSheetByName("MASTER SELLERS") ||
           ss.getSheetByName("MASTER_SELLERS") ||
           ss.getSheetByName("Master_Seller");
  if (!sh) {
    sh = ss.insertSheet("MASTER_SELLER");
  }
  ensureSellerSchema_(sh);
  return sh;
}

// Bangun 1 baris 14 kolom. Field yang tidak dikirim klien mempertahankan nilai lama (old).
function sellerRow_(s, old) {
  old = old || [];
  const pick = function(v, i) { return (v !== undefined && v !== null ? v : (old[i] !== undefined ? old[i] : "")); };
  const akunVal = s.AkunSeller !== undefined ? s.AkunSeller : (s.akunSeller !== undefined ? s.akunSeller : s.nama);
  const gudangVal = (s.AkunSeller !== undefined || s.akunSeller !== undefined)
    ? (s.NamaSeller !== undefined ? s.NamaSeller : s.namaSeller)
    : undefined;
  const hpVal = s.NoHP !== undefined ? s.NoHP : s.noHp;
  const alamatVal = s.Alamat !== undefined ? s.Alamat : s.alamat;
  return [
    pick(s.id, 0),
    pick(s.kodeSeller, 1),
    pick(gudangVal, 2),
    pick(akunVal, 3),
    pick(s.kategoriProduk, 4),
    pick(s.adminSeller, 5),
    pick(hpVal, 6),
    pick(alamatVal, 7),
    pick(s.gps, 8),
    pick(s.radius, 9),
    pick(s.pickupTime, 10),
    pick(s.targetHarian, 11),
    pick(s.statusAktif, 12) || "ACTIVE",
    pick(s.catatan, 13)
  ];
}

function findDuplicateAkunSeller_(rows, akunSeller, excludeId) {
  const norm = (akunSeller || "").toString().trim().toLowerCase();
  if (!norm) return false;
  for (let i = 0; i < rows.length; i++) {
    if (excludeId && rows[i][0] === excludeId) continue;
    const rowAkun = (rows[i][3] || "").toString().trim().toLowerCase();
    if (rowAkun === norm) return true;
  }
  return false;
}

function handleSaveMasterSeller(payload) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheet = sellerSheet_(ss);
  const seller = (payload && payload.seller) ? payload.seller : (payload || {});
  const akun = (seller.AkunSeller !== undefined ? seller.AkunSeller : (seller.akunSeller !== undefined ? seller.akunSeller : seller.nama) || "").toString().trim();
  if (!akun) {
    return jsonOut_({ success: false, error: "Akun Seller wajib diisi" });
  }
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const data = sheet.getRange(2, 1, lastRow - 1, SELLER_HEADERS.length).getValues();
    if (findDuplicateAkunSeller_(data, akun, null)) {
      return jsonOut_({ success: false, error: "Akun Seller '" + akun + "' sudah terdaftar" });
    }
    for (let i = 0; i < data.length; i++) {
      if (seller.kodeSeller && data[i][1] === seller.kodeSeller) {
        return jsonOut_({ success: false, error: "Kode Seller already exists" });
      }
    }
  }
  sheet.appendRow(sellerRow_(seller, null));
  return jsonOut_({ success: true });
}

function handleUpdateMasterSeller(payload) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  if (!ss.getSheetByName("MASTER_SELLER")) return jsonOut_({ success: false, error: "Sheet not found" });
  const sheet = sellerSheet_(ss);
  const seller = payload.seller || {};
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const all = sheet.getRange(2, 1, lastRow - 1, SELLER_HEADERS.length).getValues();
    const akun = (seller.AkunSeller !== undefined ? seller.AkunSeller : (seller.akunSeller !== undefined ? seller.akunSeller : "")).toString().trim();
    if (akun && findDuplicateAkunSeller_(all, akun, seller.id)) {
      return jsonOut_({ success: false, error: "Akun Seller '" + akun + "' sudah terdaftar" });
    }
    for (let i = 0; i < all.length; i++) {
      if (all[i][0] !== seller.id) continue;
      if (seller.kodeSeller) {
        for (let j = 0; j < all.length; j++) {
          if (j !== i && all[j][1] === seller.kodeSeller) return jsonOut_({ success: false, error: "Kode Seller already exists" });
        }
      }
      sheet.getRange(i + 2, 1, 1, SELLER_HEADERS.length).setValues([sellerRow_(seller, all[i])]);
      return jsonOut_({ success: true });
    }
  }
  return jsonOut_({ success: false, error: "Seller not found" });
}

function handleSyncMasterSeller(payload) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheet = sellerSheet_(ss);
  const sellers = payload.sellers || [];
  if (sellers.length === 0) return jsonOut_({ success: true });

  const lastRow = sheet.getLastRow();
  const all = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, SELLER_HEADERS.length).getValues() : [];
  const idToIdx = {};
  const kodeToId = {};
  const akunToId = {};
  for (let i = 0; i < all.length; i++) {
    if (all[i][0]) idToIdx[all[i][0]] = i;
    if (all[i][1]) kodeToId[all[i][1]] = all[i][0];
    const rowAkun = (all[i][3] || "").toString().trim().toLowerCase();
    if (rowAkun) akunToId[rowAkun] = all[i][0];
  }

  const appends = [];
  const errors = [];
  for (let i = 0; i < sellers.length; i++) {
    const s = sellers[i];
    const akun = (s.AkunSeller !== undefined ? s.AkunSeller : (s.akunSeller !== undefined ? s.akunSeller : s.nama) || "").toString().trim();
    if (!akun) {
      errors.push("Akun Seller kosong pada baris " + (i + 1));
      continue;
    }
    const akunKey = akun.toLowerCase();
    if (akunToId[akunKey] && akunToId[akunKey] !== s.id) {
      errors.push("Akun Seller '" + akun + "' sudah terdaftar.");
      continue;
    }
    if (kodeToId[s.kodeSeller] && kodeToId[s.kodeSeller] !== s.id) {
      errors.push("Kode Seller " + s.kodeSeller + " already exists.");
      continue;
    }
    const idx = idToIdx[s.id];
    if (idx !== undefined) {
      sheet.getRange(idx + 2, 1, 1, SELLER_HEADERS.length).setValues([sellerRow_(s, all[idx])]);
    } else {
      akunToId[akunKey] = s.id;
      appends.push(sellerRow_(s, null));
    }
  }
  if (appends.length > 0) {
    sheet.getRange(sheet.getLastRow() + 1, 1, appends.length, SELLER_HEADERS.length).setValues(appends);
  }
  return jsonOut_({ success: errors.length === 0, errors: errors });
}

// Cek cepat: jalankan dari editor Apps Script. Gagal = throw.
function selfCheckSeller() {
  const old = ["S1", "KS1", "Gudang A", "Toko A", "Fashion", "Admin A", "0811", "Alamat", "gps", "50", "08:00", "20", "ACTIVE", "cat"];
  const r = sellerRow_({ id: "S1", AkunSeller: "Toko B", NoHP: "0822" }, old);
  if (r.length !== 14) throw new Error("harus 14 kolom");
  if (r[2] !== "Gudang A" || r[3] !== "Toko B" || r[6] !== "0822") throw new Error("kolom yang diubah salah posisi");
  if (r[5] !== "Admin A" || r[9] !== "50" || r[10] !== "08:00" || r[11] !== "20" || r[12] !== "ACTIVE") {
    throw new Error("kolom lain tertimpa");
  }
  if (sellerRow_({ id: "X", AkunSeller: "Y" }, null)[12] !== "ACTIVE") throw new Error("default status salah");
  return "OK";
}

// Script sekali jalan untuk merapikan duplikat MASTER_SELLER berdasarkan norm(AkunSeller).
function dedupeSellersOnce_() {
  const DRY_RUN = true; // Ubah ke false setelah cek Executions log DRY RUN
  const CHUNK_SIZE = 500;
  const TARGET_SHEETS = ["MASTER_TRANSAKSI", "DATA_RETUR", "DATA_RETUR_SERAH", "DATA_CANCEL_SERAH"];
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sellerSheet = sellerSheet_(ss);
  const lastRow = sellerSheet.getLastRow();
  if (lastRow <= 1) {
    Logger.log("MASTER_SELLER kosong.");
    return { dryRun: DRY_RUN, groups: 0 };
  }

  const norm = function(v) { return (v || "").toString().trim().toLowerCase(); };
  const sCols = Math.max(SELLER_HEADERS.length, sellerSheet.getLastColumn());
  const sHeaders = sellerSheet.getRange(1, 1, 1, sCols).getValues()[0].map(function(h) { return norm(h).replace(/[\s_]+/g, ""); });
  const iId = sHeaders.indexOf("id") !== -1 ? sHeaders.indexOf("id") : 0;
  const iAkun = sHeaders.indexOf("akunseller") !== -1 ? sHeaders.indexOf("akunseller") : 3;
  const iStatus = sHeaders.indexOf("status") !== -1 ? sHeaders.indexOf("status") : 12;

  const sRows = sellerSheet.getRange(2, 1, lastRow - 1, sCols).getValues();
  const byAkun = {};
  for (let r = 0; r < sRows.length; r++) {
    const id = (sRows[r][iId] || "").toString().trim();
    const akunKey = norm(sRows[r][iAkun]);
    if (!id || !akunKey) continue;
    if (!byAkun[akunKey]) byAkun[akunKey] = [];
    byAkun[akunKey].push({ rowNum: r + 2, id: id, akun: (sRows[r][iAkun] || "").toString().trim(), status: (sRows[r][iStatus] || "ACTIVE").toString().trim() });
  }

  // Baca sheet transaksi sekali per sheet untuk hitung referensi SellerID
  const refCounts = {};
  const sheetCache = [];
  for (let s = 0; s < TARGET_SHEETS.length; s++) {
    const shName = TARGET_SHEETS[s];
    const sh = ss.getSheetByName(shName);
    if (!sh || sh.getLastRow() <= 1) continue;
    const cols = Math.max(1, sh.getLastColumn());
    const hdrs = sh.getRange(1, 1, 1, cols).getValues()[0].map(function(h) { return norm(h).replace(/[\s_]+/g, ""); });
    const selColIdx = hdrs.indexOf("sellerid");
    if (selColIdx === -1) continue;
    const idColVals = sh.getRange(2, selColIdx + 1, sh.getLastRow() - 1, 1).getValues();
    for (let i = 0; i < idColVals.length; i++) {
      const sid = (idColVals[i][0] || "").toString().trim();
      if (sid) refCounts[sid] = (refCounts[sid] || 0) + 1;
    }
    sheetCache.push({ name: shName, sheet: sh, colNum: selColIdx + 1, colVals: idColVals });
  }

  // Filter hanya grup duplikat (count > 1) dan pilih primary
  const idMap = {}; // dupId -> primaryId
  const disableRows = []; // { rowNum, id, akun }
  const plan = [];
  const akunKeys = Object.keys(byAkun);

  for (let k = 0; k < akunKeys.length; k++) {
    const key = akunKeys[k];
    const group = byAkun[key];
    if (group.length <= 1) continue;

    // ponytail: tie-break tanpa CreatedAt: terbanyak ref -> baris teratas -> ID terkecil.
    group.sort(function(a, b) {
      const diffRef = (refCounts[b.id] || 0) - (refCounts[a.id] || 0);
      if (diffRef !== 0) return diffRef;
      if (a.rowNum !== b.rowNum) return a.rowNum - b.rowNum;
      return a.id.localeCompare(b.id);
    });

    const primary = group[0];
    const dupIds = [];
    for (let g = 1; g < group.length; g++) {
      idMap[group[g].id] = primary.id;
      dupIds.push(group[g].id);
      if (norm(group[g].status) !== "inactive") {
        disableRows.push({ rowNum: group[g].rowNum, id: group[g].id, akun: group[g].akun });
      }
    }

    const perSheet = {};
    for (let c = 0; c < sheetCache.length; c++) {
      let hit = 0;
      const vals = sheetCache[c].colVals;
      for (let i = 0; i < vals.length; i++) {
        if (dupIds.indexOf((vals[i][0] || "").toString().trim()) !== -1) hit++;
      }
      perSheet[sheetCache[c].name] = hit;
    }
    plan.push({ akunKey: key, primaryId: primary.id, primaryRefs: refCounts[primary.id] || 0, dupIds: dupIds, reassignPerSheet: perSheet });
  }

  Logger.log("[dedupeSellersOnce_] DRY_RUN=" + DRY_RUN + " | Duplicate groups=" + plan.length);
  for (let p = 0; p < plan.length; p++) {
    Logger.log(JSON.stringify(plan[p]));
  }
  if (DRY_RUN || plan.length === 0) return { dryRun: DRY_RUN, plan: plan };

  // Reassign SellerID terlebih dahulu per sheet (batch chunked)
  for (let c = 0; c < sheetCache.length; c++) {
    const sc = sheetCache[c];
    const dirtyChunks = {}; // chunkStartRow -> values
    for (let i = 0; i < sc.colVals.length; i++) {
      const cur = (sc.colVals[i][0] || "").toString().trim();
      if (idMap[cur]) {
        sc.colVals[i][0] = idMap[cur];
        const chunkIdx = Math.floor(i / CHUNK_SIZE);
        dirtyChunks[chunkIdx] = true;
      }
    }
    const chunkKeys = Object.keys(dirtyChunks);
    for (let ck = 0; ck < chunkKeys.length; ck++) {
      const startIdx = Number(chunkKeys[ck]) * CHUNK_SIZE;
      const slice = sc.colVals.slice(startIdx, startIdx + CHUNK_SIZE);
      try {
        sc.sheet.getRange(startIdx + 2, sc.colNum, slice.length, 1).setValues(slice);
      } catch (err) {
        // ponytail: batch gagal -> fallback per baris dalam chunk agar 1 baris error tidak membatalkan semuanya.
        Logger.log("Batch error sheet=" + sc.name + " startRow=" + (startIdx + 2) + ": " + err);
        for (let r = 0; r < slice.length; r++) {
          try {
            sc.sheet.getRange(startIdx + 2 + r, sc.colNum).setValue(slice[r][0]);
          } catch (rowErr) {
            Logger.log("Row error sheet=" + sc.name + " row=" + (startIdx + 2 + r) + ": " + rowErr);
          }
        }
      }
    }
  }

  // Soft-disable baris non-primary di MASTER_SELLER (Status = INACTIVE)
  for (let d = 0; d < disableRows.length; d++) {
    try {
      sellerSheet.getRange(disableRows[d].rowNum, iStatus + 1).setValue("INACTIVE");
    } catch (err) {
      Logger.log("Disable error sheet=MASTER_SELLER row=" + disableRows[d].rowNum + ": " + err);
    }
  }

  return { dryRun: false, mergedGroups: plan.length, disabledRows: disableRows.length };
}

// ---------- FIX 2: kunci agar 2 perangkat tidak menulis resi ganda ----------

// ponytail: satu kunci global untuk seluruh script; pecah per-outlet jika antrean sync terasa lambat.
function handleSyncBatch(records) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    return jsonOut_({
      success: false,
      error: "Server sibuk, akan dicoba ulang otomatis",
      failedIds: (records || []).map(function (r) { return r.ID; })
    });
  }
  try {
    return syncBatchLocked_(records);
  } finally {
    lock.releaseLock();
  }
}

// ---------- FIX 3: sync_masters tidak menghapus daftar jika kiriman kosong ----------

function rewriteList_(ss, sheetNames, defaultName, header, values) {
  let sheet = null;
  for (let i = 0; i < sheetNames.length && !sheet; i++) sheet = ss.getSheetByName(sheetNames[i]);
  if (!sheet) sheet = ss.insertSheet(defaultName);
  sheet.clear();
  const rows = [[header]].concat(values.map(function (v) { return [v]; }));
  sheet.getRange(1, 1, rows.length, 1).setValues(rows);
  sheet.getRange(1, 1).setFontWeight("bold").setBackground("#f1f5f9");
}

function handleSyncMasters(sellers, operators, outlets) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const clean = function (a) {
    return (a || []).map(function (v) { return v.toString().trim(); }).filter(Boolean);
  };
  sellers = clean(sellers);
  operators = clean(operators);
  outlets = clean(outlets);

  const skipped = [];
  if (sellers.length) rewriteList_(ss, ["Seller List", "Daftar Seller"], "Seller List", "Nama Seller", sellers); else skipped.push("sellers");
  if (operators.length) rewriteList_(ss, ["Operator List", "Daftar Operator", "Data Operator"], "Data Operator", "Nama Operator", operators); else skipped.push("operators");
  if (outlets.length) rewriteList_(ss, ["Daftar Outlet", "Outlet List"], "Daftar Outlet", "Nama Outlet", outlets); else skipped.push("outlets");

  try { updateDashboardSheet(ss); } catch (e) {}
  return jsonOut_({ success: true, message: "Berhasil disinkronkan ke Spreadsheet!", skippedEmpty: skipped });
}

// ==========================================
// FITUR PAKET RETUR (TASK_11)
// ==========================================

// ponytail: 21 kolom (hapus DP; KodeBagging=col20, JumlahManifest=col21)
const RETUR_HEADERS = [
  "ReturID", "Resi", "SellerID", "Seller", "Outlet", "Sumber",
  "TglTerima", "JamTerima", "AdminTerima", "Kondisi", "FotoTerimaURL",
  "Status", "HandoverID", "Catatan", "CreatedAt", "UpdatedAt", "DeletedAt",
  "TglDatang", "IsiPaket", "KodeBagging", "JumlahManifest"
];

const HANDOVER_HEADERS = [
  "HandoverID", "SellerID", "Seller", "Outlet", "TglSerah", "JamSerah",
  "AdminSerah", "Metode", "JumlahPaket", "DaftarResi", "NamaPenerima",
  "FotoBuktiURL", "Catatan", "CreatedAt", "DeletedAt"
];

const AUDIT_RETUR_HEADERS = [
  "Waktu", "User", "Role", "Aksi", "RecordID", "Detail"
];

const CANCEL_SERAH_HEADERS = [
  "CancelSerahID", "Resi", "SellerID", "Seller", "Outlet", "TglSerah", "AdminSerah", "FotoBuktiURL", "CreatedAt"
];

// ponytail: reuse pola ensureReturColumns_ untuk tambah BatchSeq di col 20 secara non-destruktif.
function ensureResiColumns_(sheet) {
  if (!sheet) return;
  const lastCol = sheet.getLastColumn();
  if (lastCol > 0 && lastCol < RESI_HEADERS.length) {
    const missingCount = RESI_HEADERS.length - lastCol;
    sheet.insertColumnsAfter(lastCol, missingCount);
    const missingHeaders = RESI_HEADERS.slice(lastCol);
    sheet.getRange(1, lastCol + 1, 1, missingCount).setValues([missingHeaders]).setFontWeight("bold").setBackground("#f1f5f9");
  }
}

function ensureReturColumns_(sheet) {
  if (!sheet) return;
  let lastCol = sheet.getLastColumn();
  if (lastCol > 0) {
    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    for (let i = headers.length - 1; i >= 0; i--) {
      if ((headers[i] || "").toString().trim().toUpperCase() === "DP") {
        sheet.deleteColumn(i + 1);
      }
    }
    lastCol = sheet.getLastColumn();
  }
  if (lastCol < RETUR_HEADERS.length) {
    const missingCount = RETUR_HEADERS.length - lastCol;
    sheet.insertColumnsAfter(lastCol, missingCount);
    const missingHeaders = RETUR_HEADERS.slice(lastCol);
    sheet.getRange(1, lastCol + 1, 1, missingCount).setValues([missingHeaders]).setFontWeight("bold").setBackground("#f1f5f9");
  }
}

function getReturFolder_(driveFolder) {
  const subFolders = driveFolder.getFoldersByName("Retur");
  if (subFolders.hasNext()) {
    return subFolders.next();
  }
  return driveFolder.createFolder("Retur");
}

function writeAuditRetur_(ss, user, role, aksi, recordId, detail) {
  try {
    let sheet = ss.getSheetByName("AUDIT_RETUR");
    if (!sheet) {
      sheet = ss.insertSheet("AUDIT_RETUR");
      sheet.appendRow(AUDIT_RETUR_HEADERS);
      sheet.getRange(1, 1, 1, AUDIT_RETUR_HEADERS.length).setFontWeight("bold").setBackground("#f1f5f9");
    }
    const nowStr = Utilities.formatDate(new Date(), "GMT+7", "yyyy-MM-dd HH:mm:ss");
    sheet.appendRow([nowStr, user || "", role || "Operator", aksi, recordId || "", detail || ""]);
  } catch (e) {
    Logger.log("Audit retur error: " + e.toString());
  }
}

function handleSaveReturBatch(records) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    return jsonOut_({
      success: false,
      error: "Server sibuk (lock timeout), coba lagi dalam beberapa detik.",
      failedIds: (records || []).map(function(r) { return r.ReturID; })
    });
  }

  try {
    const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    let sheet = ss.getSheetByName("DATA_RETUR");
    if (!sheet) {
      sheet = ss.insertSheet("DATA_RETUR");
      sheet.appendRow(RETUR_HEADERS);
      sheet.getRange(1, 1, 1, RETUR_HEADERS.length).setFontWeight("bold").setBackground("#f1f5f9");
    } else {
      ensureReturColumns_(sheet);
    }

    const driveFolder = DriveApp.getFolderById(FOTO_FOLDER_ID);
    const returFolder = getReturFolder_(driveFolder);

    const lastRow = sheet.getLastRow();
    const existingByResi = {};
    if (lastRow > 1) {
      const data = sheet.getRange(2, 1, lastRow - 1, RETUR_HEADERS.length).getValues();
      for (let i = 0; i < data.length; i++) {
        const resi = (data[i][1] || "").toString().trim().toUpperCase();
        const deletedAt = data[i][16];
        if (resi && !deletedAt) {
          existingByResi[resi] = {
            returId: (data[i][0] || "").toString().trim(),
            photoUrl: (data[i][10] || "").toString().trim()
          };
        }
      }
    }

    let addedCount = 0;
    const alreadySynced = [];
    const duplicates = [];
    const failedIds = [];
    const appends = [];
    const results = [];
    const auditItems = [];
    const nowIso = new Date().toISOString();

    for (let i = 0; i < (records || []).length; i++) {
      const r = records[i];
      try {
        const cleanResi = (r.Resi || "").toString().trim().toUpperCase();
        if (!cleanResi) {
          failedIds.push(r.ReturID);
          continue;
        }
        const cleanReturId = (r.ReturID || "").toString().trim();

        // Cek apakah resi sudah ada di spreadsheet
        if (existingByResi[cleanResi]) {
          const existingRecord = existingByResi[cleanResi];
          if (existingRecord.returId === cleanReturId) {
            // Idempotent: ReturID sama, kembalikan di alreadySynced beserta photoUrl yang sudah tersimpan
            alreadySynced.push({
              id: cleanReturId,
              resi: cleanResi,
              photoUrl: existingRecord.photoUrl || ""
            });
          } else {
            // ReturID BERBEDA, kembalikan di duplicates
            duplicates.push(cleanResi);
          }
          continue;
        }

        let finalPhotoUrl = r.FotoTerimaURL || "";
        if (finalPhotoUrl && finalPhotoUrl.indexOf("data:image") === 0) {
          try {
            const rawBase64 = finalPhotoUrl.split(",")[1];
            const blob = Utilities.newBlob(Utilities.base64Decode(rawBase64), "image/jpeg", "Retur_" + cleanResi + "_" + Date.now() + ".jpg");
            const file = returFolder.createFile(blob);
            file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
            finalPhotoUrl = file.getUrl();
          } catch (uploadErr) {
            // Foto tidak boleh hilang saat upload gagal: JANGAN append baris, masukkan ReturID ke failedIds (tetap PENDING di klien)
            Logger.log("Upload foto retur gagal untuk " + cleanReturId + ": " + uploadErr.toString());
            failedIds.push(cleanReturId);
            continue;
          }
        }

        const cleanIsiPaket = (r.IsiPaket || "").toString().trim().slice(0, 60);
        const cleanKodeBagging = (r.KodeBagging || "").toString().trim().toUpperCase();
        const cleanJumlahManifest = Math.max(0, Number(r.JumlahManifest) || 0);

        const row = [
          cleanReturId,
          cleanResi,
          r.SellerID || "",
          r.Seller || "",
          r.Outlet || "",
          r.Sumber || "",
          r.TglTerima || Utilities.formatDate(new Date(), "GMT+7", "yyyy-MM-dd"),
          r.JamTerima || Utilities.formatDate(new Date(), "GMT+7", "HH:mm:ss"),
          r.AdminTerima || "",
          r.Kondisi || "Baik",
          finalPhotoUrl,
          "DITERIMA", // Server save_retur_batch harus SELALU menyimpan sebagai DITERIMA (status DISERAHKAN hanya boleh diubah oleh save_handover)
          "", // HandoverID selalu "" saat save_retur_batch (jangan salin dari klien)
          r.Catatan || "",
          r.CreatedAt || nowIso,
          r.UpdatedAt || nowIso,
          "", // DeletedAt
          r.TglDatang || r.TglTerima || Utilities.formatDate(new Date(), "GMT+7", "yyyy-MM-dd"),
          cleanIsiPaket,
          cleanKodeBagging,
          cleanJumlahManifest
        ];

        appends.push(row);
        results.push({ id: cleanReturId, photoUrl: finalPhotoUrl });
        existingByResi[cleanResi] = { returId: cleanReturId, photoUrl: finalPhotoUrl };
        addedCount++;

        auditItems.push({
          admin: r.AdminTerima,
          returId: cleanReturId,
          resi: cleanResi,
          kondisi: r.Kondisi || "Baik",
          sumber: r.Sumber || "-"
        });
      } catch (err) {
        Logger.log("Error processing retur record " + r.ReturID + ": " + err.toString());
        failedIds.push(r.ReturID);
      }
    }

    if (appends.length > 0) {
      const startRow = sheet.getLastRow() + 1;
      const count = appends.length;
      const endRow = startRow + count - 1;
      if (endRow > sheet.getMaxRows()) {
        sheet.insertRowsAfter(sheet.getMaxRows(), endRow - sheet.getMaxRows());
      }
      sheet.getRange(startRow, 2, count, 1).setNumberFormat("@");
      sheet.getRange(startRow, 4, count, 3).setNumberFormat("@");
      sheet.getRange(startRow, 7, count, 2).setNumberFormat("@");
      sheet.getRange(startRow, 14, count, 1).setNumberFormat("@");
      sheet.getRange(startRow, 15, count, 3).setNumberFormat("@");
      sheet.getRange(startRow, 18, count, 3).setNumberFormat("@");

      sheet.getRange(startRow, 1, count, RETUR_HEADERS.length).setValues(appends);
      // Pindahkan writeAuditRetur_ ke SETELAH setValues berhasil
      for (let a = 0; a < auditItems.length; a++) {
        const item = auditItems[a];
        writeAuditRetur_(ss, item.admin, "Admin/Operator", "TERIMA_RETUR", item.returId, "Terima resi " + item.resi + " (" + item.kondisi + ") dari " + item.sumber);
      }
    }

    return jsonOut_({
      success: true,
      added: addedCount,
      alreadySynced: alreadySynced,
      duplicates: duplicates,
      failedIds: failedIds,
      results: results
    });
  } catch (outerErr) {
    return jsonOut_({ success: false, error: outerErr.toString() });
  } finally {
    lock.releaseLock();
  }
}

function handleSaveHandover(handover) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    return jsonOut_({
      success: false,
      error: "Server sibuk (lock timeout), coba lagi dalam beberapa detik."
    });
  }

  try {
    const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    let returSheet = ss.getSheetByName("DATA_RETUR");
    if (!returSheet) return jsonOut_({ success: false, error: "Sheet DATA_RETUR belum ada" });

    let hoSheet = ss.getSheetByName("DATA_RETUR_SERAH");
    if (!hoSheet) {
      hoSheet = ss.insertSheet("DATA_RETUR_SERAH");
      hoSheet.appendRow(HANDOVER_HEADERS);
      hoSheet.getRange(1, 1, 1, HANDOVER_HEADERS.length).setFontWeight("bold").setBackground("#f1f5f9");
    }

    const cleanHandoverId = (handover.HandoverID || "").toString().trim();
    if (!cleanHandoverId) {
      return jsonOut_({ success: false, error: "HandoverID kosong" });
    }

    // Idempotency check: jika HandoverID sudah ada di DATA_RETUR_SERAH, kembalikan success tanpa menulis ulang dan tanpa upload foto lagi
    const hoLastRow = hoSheet.getLastRow();
    if (hoLastRow > 1) {
      const hoData = hoSheet.getRange(2, 1, hoLastRow - 1, 15).getValues();
      for (let h = 0; h < hoData.length; h++) {
        const existHoId = (hoData[h][0] || "").toString().trim();
        const deletedAt = hoData[h][14];
        if (existHoId === cleanHandoverId && !deletedAt) {
          return jsonOut_({
            success: true,
            alreadySynced: true,
            handoverId: cleanHandoverId,
            photoUrl: (hoData[h][11] || "").toString().trim()
          });
        }
      }
    }

    // 1. DaftarResi dari klien adalah ARRAY. Terima array maupun string, lalu hapus resi dobel (Set) SEBELUM menghitung actualJumlah
    const parsedResis = (Array.isArray(handover.DaftarResi) ? handover.DaftarResi : String(handover.DaftarResi || "").split(","))
      .map(function(s) { return s.toString().trim().toUpperCase(); })
      .filter(Boolean);
    const rawResis = Array.from(new Set(parsedResis));
    if (rawResis.length === 0) {
      return jsonOut_({ success: false, error: "Daftar resi kosong" });
    }

    // Hitung ulang JumlahPaket di server secara ketat dari DaftarResi unik
    const actualJumlah = rawResis.length;

    // Baca DATA_RETUR untuk validasi semua resi
    const lastRow = returSheet.getLastRow();
    if (lastRow <= 1) {
      return jsonOut_({ success: false, error: "Data retur masih kosong di spreadsheet" });
    }

    const returData = returSheet.getRange(2, 1, lastRow - 1, 17).getValues();
    const resiToRowIdx = {};

    for (let i = 0; i < returData.length; i++) {
      const resi = (returData[i][1] || "").toString().trim().toUpperCase();
      const deletedAt = returData[i][16];
      if (resi && !deletedAt) {
        resiToRowIdx[resi] = i;
      }
    }

    // 3. handleSaveHandover harus aman diulang (resume):
    // Saat validasi, resi berstatus DISERAHKAN dengan HandoverID SAMA dengan handover ini dianggap valid (lewati update, jangan error).
    // Hanya resi berstatus DISERAHKAN dengan HandoverID BERBEDA yang ditolak.
    const resisToUpdate = [];
    for (let j = 0; j < rawResis.length; j++) {
      const targetResi = rawResis[j];
      const rIdx = resiToRowIdx[targetResi];
      if (rIdx === undefined) {
        return jsonOut_({ success: false, error: "Resi " + targetResi + " tidak ditemukan di DATA_RETUR" });
      }
      const currentStatus = (returData[rIdx][11] || "").toString().trim();
      const currentHoId = (returData[rIdx][12] || "").toString().trim();
      const currentSellerId = (returData[rIdx][2] || "").toString().trim();

      if (currentStatus === "DISERAHKAN") {
        if (currentHoId === cleanHandoverId) {
          // HandoverID sama: lewati update status baris ini, aman diulang
          continue;
        } else {
          return jsonOut_({
            success: false,
            error: "Resi " + targetResi + " sudah berstatus DISERAHKAN sebelumnya (Handover: " + (currentHoId || "-") + ")"
          });
        }
      }

      if (handover.SellerID && currentSellerId && currentSellerId !== handover.SellerID) {
        return jsonOut_({ success: false, error: "Resi " + targetResi + " bukan milik seller " + handover.Seller });
      }

      resisToUpdate.push({ resi: targetResi, rowIdx: rIdx });
    }

    // 2. Foto tidak boleh hilang: Upload Foto Bukti serah terima ke subfolder Retur SEBELUM mengubah status resi apa pun
    const driveFolder = DriveApp.getFolderById(FOTO_FOLDER_ID);
    const returFolder = getReturFolder_(driveFolder);
    let finalPhotoUrl = handover.FotoBuktiURL || "";
    if (finalPhotoUrl && finalPhotoUrl.indexOf("data:image") === 0) {
      try {
        const rawBase64 = finalPhotoUrl.split(",")[1];
        const blob = Utilities.newBlob(Utilities.base64Decode(rawBase64), "image/jpeg", "Handover_" + cleanHandoverId + "_" + Date.now() + ".jpg");
        const file = returFolder.createFile(blob);
        file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
        finalPhotoUrl = file.getUrl();
      } catch (uploadErr) {
        return jsonOut_({
          success: false,
          error: "Upload foto bukti gagal, akan dicoba ulang"
        });
      }
    }

    const nowIso = new Date().toISOString();

    // Update Status, HandoverID, UpdatedAt pada masing-masing baris di DATA_RETUR (kolom 12-13 setValues sekaligus, kolom 16 UpdatedAt)
    for (let k = 0; k < resisToUpdate.length; k++) {
      const item = resisToUpdate[k];
      const sheetRowNum = item.rowIdx + 2;

      returSheet.getRange(sheetRowNum, 12, 1, 2).setValues([["DISERAHKAN", cleanHandoverId]]);
      returSheet.getRange(sheetRowNum, 16).setValue(nowIso);
    }

    // 3. Tulis baris DATA_RETUR_SERAH dan audit SETELAH semua update status selesai
    const targetRow = hoSheet.getLastRow() + 1;
    if (targetRow > hoSheet.getMaxRows()) {
      hoSheet.insertRowsAfter(hoSheet.getMaxRows(), targetRow - hoSheet.getMaxRows());
    }
    hoSheet.getRange(targetRow, 5, 1, 2).setNumberFormat("@");
    hoSheet.getRange(targetRow, 10, 1, 1).setNumberFormat("@");
    hoSheet.getRange(targetRow, 14, 1, 2).setNumberFormat("@");

    hoSheet.getRange(targetRow, 1, 1, HANDOVER_HEADERS.length).setValues([[
      cleanHandoverId,
      handover.SellerID || "",
      handover.Seller || "",
      handover.Outlet || "",
      handover.TglSerah || Utilities.formatDate(new Date(), "GMT+7", "yyyy-MM-dd"),
      handover.JamSerah || Utilities.formatDate(new Date(), "GMT+7", "HH:mm:ss"),
      handover.AdminSerah || "",
      handover.Metode || "AMBIL_DI_OUTLET",
      actualJumlah,
      rawResis.join(", "),
      handover.NamaPenerima || "",
      finalPhotoUrl,
      handover.Catatan || "",
      nowIso,
      ""
    ]]);

    writeAuditRetur_(ss, handover.AdminSerah, "Admin/Operator", "SERAH_TERIMA", cleanHandoverId, "Serahkan " + actualJumlah + " paket retur ke " + handover.NamaPenerima + " (" + (handover.Metode || "AMBIL_DI_OUTLET") + ")");

    return jsonOut_({
      success: true,
      handoverId: cleanHandoverId,
      photoUrl: finalPhotoUrl
    });
  } catch (outerErr) {
    return jsonOut_({ success: false, error: outerErr.toString() });
  } finally {
    lock.releaseLock();
  }
}

// ponytail: resolusi nama sheet toleran (exact -> trim + case/spasi/underscore-insensitive) tanpa menyentuh handleSaveReturBatch.
function resolveSheet_(ss, expectedName) {
  const exact = ss.getSheetByName(expectedName);
  if (exact) return exact;
  const norm = function(s) {
    return (s || "").toString().trim().toUpperCase().replace(/[\s_]+/g, "_");
  };
  const target = norm(expectedName);
  const sheets = ss.getSheets ? ss.getSheets() : [];
  for (let i = 0; i < sheets.length; i++) {
    if (norm(sheets[i].getName()) === target) return sheets[i];
  }
  return null;
}

function handleGetRetur() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const returSheet = resolveSheet_(ss, "DATA_RETUR");
  const hoSheet = resolveSheet_(ss, "DATA_RETUR_SERAH");

  const returs = [];
  const handovers = [];

  if (returSheet && returSheet.getLastRow() > 1) {
    const lastRow = returSheet.getLastRow();
    const lastCol = returSheet.getLastColumn();
    const numCols = Math.min(lastCol, RETUR_HEADERS.length);
    if (numCols > 0) {
      // ponytail: baca baris header + data sekaligus dengan Math.min(lastCol, 21) & fallback indeks 21-kolom pasca-hapus DP (DeletedAt=16..JumlahManifest=20).
      const allValues = returSheet.getRange(1, 1, lastRow, numCols).getValues();
      const headerRow = allValues[0] || [];
      const colIdx = function(name, fallbackIdx) {
        const idx = headerRow.indexOf(name);
        return idx >= 0 ? idx : fallbackIdx;
      };
      const iReturID = colIdx("ReturID", 0);
      const iResi = colIdx("Resi", 1);
      const iSellerID = colIdx("SellerID", 2);
      const iSeller = colIdx("Seller", 3);
      const iOutlet = colIdx("Outlet", 4);
      const iSumber = colIdx("Sumber", 5);
      const iTglTerima = colIdx("TglTerima", 6);
      const iJamTerima = colIdx("JamTerima", 7);
      const iAdminTerima = colIdx("AdminTerima", 8);
      const iKondisi = colIdx("Kondisi", 9);
      const iFotoTerimaURL = colIdx("FotoTerimaURL", 10);
      const iStatus = colIdx("Status", 11);
      const iHandoverID = colIdx("HandoverID", 12);
      const iCatatan = colIdx("Catatan", 13);
      const iCreatedAt = colIdx("CreatedAt", 14);
      const iUpdatedAt = colIdx("UpdatedAt", 15);
      const iDeletedAt = colIdx("DeletedAt", 16);
      const iTglDatang = colIdx("TglDatang", 17);
      const iIsiPaket = colIdx("IsiPaket", 18);
      const iKodeBagging = colIdx("KodeBagging", 19);
      const iJumlahManifest = colIdx("JumlahManifest", 20);
      const cellStr = function(row, idx) {
        return (idx < row.length && row[idx] !== null && row[idx] !== undefined) ? row[idx].toString().trim() : "";
      };
      const cellIso = function(row, idx) {
        if (idx >= row.length || row[idx] === null || row[idx] === undefined || row[idx] === "") return "";
        return (row[idx] instanceof Date) ? row[idx].toISOString() : row[idx].toString().trim();
      };

      for (let i = 1; i < allValues.length; i++) {
        try {
          const row = allValues[i];
          const deletedAt = cellStr(row, iDeletedAt);
          if (deletedAt) continue;

          const returIdStr = cellStr(row, iReturID);
          const resiStr = cellStr(row, iResi).toUpperCase();
          if (!returIdStr && !resiStr) continue;

          let tglStr = (iTglTerima < row.length && row[iTglTerima] instanceof Date) ? Utilities.formatDate(row[iTglTerima], "GMT+7", "yyyy-MM-dd") : cellStr(row, iTglTerima);
          let jamStr = (iJamTerima < row.length && row[iJamTerima] instanceof Date) ? Utilities.formatDate(row[iJamTerima], "GMT+7", "HH:mm:ss") : cellStr(row, iJamTerima);
          let tglDatangStr = (iTglDatang < row.length && row[iTglDatang] instanceof Date) ? Utilities.formatDate(row[iTglDatang], "GMT+7", "yyyy-MM-dd") : (cellStr(row, iTglDatang) || tglStr);
          let isiPaketStr = cellStr(row, iIsiPaket);
          let kodeBaggingStr = cellStr(row, iKodeBagging).toUpperCase();
          let jumlahManifestNum = (iJumlahManifest < row.length && row[iJumlahManifest] !== "" && row[iJumlahManifest] !== null && row[iJumlahManifest] !== undefined) ? (Number(row[iJumlahManifest]) || 0) : 0;

          returs.push({
            ReturID: returIdStr,
            Resi: resiStr,
            SellerID: cellStr(row, iSellerID),
            Seller: cellStr(row, iSeller),
            Outlet: cellStr(row, iOutlet),
            Sumber: cellStr(row, iSumber),
            TglDatang: tglDatangStr,
            KodeBagging: kodeBaggingStr,
            JumlahManifest: jumlahManifestNum,
            TglTerima: tglStr,
            JamTerima: jamStr,
            AdminTerima: cellStr(row, iAdminTerima),
            Kondisi: cellStr(row, iKondisi) || "Baik",
            IsiPaket: isiPaketStr,
            FotoTerimaURL: cellStr(row, iFotoTerimaURL),
            Status: (cellStr(row, iStatus).toUpperCase() || "DITERIMA"),
            HandoverID: cellStr(row, iHandoverID),
            Catatan: cellStr(row, iCatatan),
            CreatedAt: cellIso(row, iCreatedAt),
            UpdatedAt: cellIso(row, iUpdatedAt),
            DeletedAt: deletedAt,
            SyncStatus: "SYNCED"
          });
        } catch (rowErr) {
          Logger.log("[get_retur] row " + (i + 1) + " error: " + rowErr.toString());
        }
      }
    }
  }

  Logger.log(
    "[get_retur] sheet=" + (returSheet ? returSheet.getName() : "NOT_FOUND") +
    " lastRow=" + (returSheet ? returSheet.getLastRow() : 0) +
    " lastCol=" + (returSheet ? returSheet.getLastColumn() : 0) +
    " return returs=" + returs.length
  );

  if (hoSheet && hoSheet.getLastRow() > 1) {
    const data = hoSheet.getRange(2, 1, hoSheet.getLastRow() - 1, 15).getValues();
    for (let i = 0; i < data.length; i++) {
      try {
        const row = data[i];
        const deletedAt = row[14] ? row[14].toString().trim() : "";
        if (deletedAt) continue;

        let tglStr = row[4] instanceof Date ? Utilities.formatDate(row[4], "GMT+7", "yyyy-MM-dd") : (row[4] ? row[4].toString() : "");
        let jamStr = row[5] instanceof Date ? Utilities.formatDate(row[5], "GMT+7", "HH:mm:ss") : (row[5] ? row[5].toString() : "");

        handovers.push({
          HandoverID: row[0] ? row[0].toString() : "",
          SellerID: row[1] ? row[1].toString() : "",
          Seller: row[2] ? row[2].toString() : "",
          Outlet: row[3] ? row[3].toString() : "",
          TglSerah: tglStr,
          JamSerah: jamStr,
          AdminSerah: row[6] ? row[6].toString() : "",
          Metode: row[7] ? row[7].toString() : "AMBIL_DI_OUTLET",
          JumlahPaket: Number(row[8]) || 0,
          DaftarResi: row[9] ? row[9].toString() : "",
          NamaPenerima: row[10] ? row[10].toString() : "",
          FotoBuktiURL: row[11] ? row[11].toString() : "",
          Catatan: row[12] ? row[12].toString() : "",
          CreatedAt: row[13] ? row[13].toString() : "",
          DeletedAt: deletedAt,
          SyncStatus: "SYNCED"
        });
      } catch (hoErr) {
        Logger.log("[get_retur] handover row " + (i + 2) + " error: " + hoErr.toString());
      }
    }
  }

  return jsonOut_({
    success: true,
    returs: returs,
    handovers: handovers
  });
}

function handleGetReturBagging(kodeBaggingRaw) {
  const cleanCode = (kodeBaggingRaw || "").toString().trim().toUpperCase();
  if (!cleanCode) {
    return jsonOut_({ success: true, kodeBagging: "", resis: [] });
  }
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const returSheet = ss.getSheetByName("DATA_RETUR");
  if (!returSheet || returSheet.getLastRow() <= 1 || returSheet.getLastColumn() < 20) {
    return jsonOut_({ success: true, kodeBagging: cleanCode, resis: [] });
  }
  const lastRow = returSheet.getLastRow();
  const data = returSheet.getRange(2, 1, lastRow - 1, 20).getValues();
  const seen = {};
  const resis = [];
  for (let i = 0; i < data.length; i++) {
    const row = data[i];
    const deletedAt = row[16];
    if (deletedAt) continue;
    const kb = (row[19] || "").toString().trim().toUpperCase();
    const resi = (row[1] || "").toString().trim().toUpperCase();
    if (kb === cleanCode && resi && !seen[resi]) {
      seen[resi] = true;
      resis.push(resi);
    }
  }
  return jsonOut_({ success: true, kodeBagging: cleanCode, resis: resis });
}

function handleDeleteRetur(returIdRaw, deletedAtRaw, deletedByRaw) {
  const cleanReturId = (returIdRaw || "").toString().trim();
  if (!cleanReturId) {
    return jsonOut_({ success: false, error: "ReturID kosong" });
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    return jsonOut_({ success: false, error: "Server sibuk (lock timeout), coba lagi." });
  }
  try {
    const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    const returSheet = ss.getSheetByName("DATA_RETUR");
    if (!returSheet || returSheet.getLastRow() <= 1) {
      return jsonOut_({ success: true, notFound: true });
    }
    const lastRow = returSheet.getLastRow();
    const data = returSheet.getRange(2, 1, lastRow - 1, 17).getValues();
    for (let i = 0; i < data.length; i++) {
      const row = data[i];
      if ((row[0] || "").toString().trim() !== cleanReturId) continue;
      if (row[16]) {
        return jsonOut_({ success: true, alreadyDeleted: true, returId: cleanReturId });
      }
      const status = (row[11] || "").toString().trim().toUpperCase();
      if (status === "DISERAHKAN") {
        return jsonOut_({ success: false, error: "Paket sudah berstatus DISERAHKAN dan tidak dapat dihapus." });
      }
      const cleanDeletedAt = (deletedAtRaw || "").toString().trim() || new Date().toISOString();
      const sheetRow = i + 2;
      returSheet.getRange(sheetRow, 16, 1, 2).setNumberFormat("@").setValues([[cleanDeletedAt, cleanDeletedAt]]);
      writeAuditRetur_(
        ss,
        (deletedByRaw || "").toString().trim() || "Admin Outlet",
        "Admin/Operator",
        "HAPUS_RETUR",
        cleanReturId,
        "Hapus resi " + ((row[1] || "").toString().trim())
      );
      return jsonOut_({ success: true, returId: cleanReturId, deletedAt: cleanDeletedAt });
    }
    return jsonOut_({ success: true, notFound: true, returId: cleanReturId });
  } catch (err) {
    return jsonOut_({ success: false, error: err.toString() });
  } finally {
    lock.releaseLock();
  }
}

function handleSaveCancelSerah(payload) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    return jsonOut_({ success: false, error: "Server sibuk (lock timeout), coba lagi dalam beberapa detik." });
  }
  try {
    const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    const rawResis = Array.isArray(payload.resis) ? payload.resis : String(payload.resis || "").split(",");
    const cleanResis = Array.from(new Set(rawResis.map(function(s) { return (s || "").toString().trim().toUpperCase(); }).filter(Boolean)));
    if (cleanResis.length === 0) {
      return jsonOut_({ success: false, error: "Daftar resi kosong" });
    }

    const cancelSerahId = (payload.cancelSerahId || ("CS-" + Date.now())).toString().trim();
    const createdAt = (payload.createdAt || new Date().toISOString()).toString().trim();
    const tglSerah = (payload.tglSerah || Utilities.formatDate(new Date(), "GMT+7", "yyyy-MM-dd")).toString().trim();
    const adminSerah = (payload.adminSerah || "Owner").toString().trim();

    let finalPhotoUrl = (payload.fotoUrl || "").toString().trim();
    if (finalPhotoUrl && finalPhotoUrl.indexOf("data:image") === 0) {
      const driveFolder = DriveApp.getFolderById(FOTO_FOLDER_ID);
      const rawBase64 = finalPhotoUrl.split(",")[1];
      const blob = Utilities.newBlob(Utilities.base64Decode(rawBase64), "image/jpeg", "CancelSerah_" + cancelSerahId + "_" + Date.now() + ".jpg");
      const file = driveFolder.createFile(blob);
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      finalPhotoUrl = file.getUrl();
    }

    let archiveSheet = ss.getSheetByName("DATA_CANCEL_SERAH");
    if (!archiveSheet) {
      archiveSheet = ss.insertSheet("DATA_CANCEL_SERAH");
      archiveSheet.appendRow(CANCEL_SERAH_HEADERS);
      archiveSheet.getRange(1, 1, 1, CANCEL_SERAH_HEADERS.length).setFontWeight("bold").setBackground("#f1f5f9");
    }

    const appends = cleanResis.map(function(resi) {
      return [
        cancelSerahId,
        resi,
        payload.sellerId || "",
        payload.seller || "",
        payload.outlet || "",
        tglSerah,
        adminSerah,
        finalPhotoUrl,
        createdAt
      ];
    });
    const startRow = archiveSheet.getLastRow() + 1;
    archiveSheet.getRange(startRow, 1, appends.length, CANCEL_SERAH_HEADERS.length).setValues(appends);

    // Update AlertStatus -> HANDED_OVER pada sheet Data Resi terkait
    const resiLookup = {};
    cleanResis.forEach(function(r) { resiLookup[r] = true; });
    const sheets = ss.getSheets();
    for (let s = 0; s < sheets.length; s++) {
      const sheet = sheets[s];
      const sName = sheet.getName();
      if (sName.indexOf("Data Resi") !== 0) continue;
      const lastRow = sheet.getLastRow();
      if (lastRow <= 1) continue;
      const resiCol = sheet.getRange(2, 4, lastRow - 1, 1).getValues();
      for (let i = 0; i < resiCol.length; i++) {
        const resiVal = (resiCol[i][0] || "").toString().trim().toUpperCase();
        if (resiLookup[resiVal]) {
          const rowNum = i + 2;
          sheet.getRange(rowNum, 14).setValue("HANDED_OVER");
          if (finalPhotoUrl) sheet.getRange(rowNum, 16).setValue(finalPhotoUrl);
          sheet.getRange(rowNum, 17).setValue(adminSerah);
          sheet.getRange(rowNum, 18).setValue(createdAt);
        }
      }
    }

    return jsonOut_({
      success: true,
      cancelSerahId: cancelSerahId,
      photoUrl: finalPhotoUrl,
      archivedCount: cleanResis.length
    });
  } catch (err) {
    return jsonOut_({ success: false, error: err.toString() });
  } finally {
    lock.releaseLock();
  }
}