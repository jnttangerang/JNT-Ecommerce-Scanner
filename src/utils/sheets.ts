import { ScanRecord, Outlet, Operator, Seller } from "../types";

function getSheetNameFromOutlet(outlet: string): string {
  if (outlet && outlet.includes("Jayanti")) {
    return "Data Resi J&T Jayanti";
  } else if (outlet && outlet.includes("Cikupa Mas")) {
    return "Data Resi J&T Cikupa Mas";
  }
  return "Data Resi J&T Pasir Jaha Balaraja";
}

export async function fetchWithAuth(url: string, options: any, accessToken: string) {
  const headers = new Headers(options.headers || {});
  headers.append('Authorization', `Bearer ${accessToken}`);
  return fetch(url, { ...options, headers });
}

export async function directSyncRecords(
  records: ScanRecord[],
  spreadsheetId: string,
  accessToken: string
): Promise<{ success: boolean; added: number; failedIds: string[] }> {
  let newlyScanned = 0;
  const failedIds: string[] = [];

  // Group records by sheet
  const recordsBySheet = new Map<string, ScanRecord[]>();
  for (const r of records) {
    const sheetName = getSheetNameFromOutlet(r.Outlet);
    if (!recordsBySheet.has(sheetName)) recordsBySheet.set(sheetName, []);
    recordsBySheet.get(sheetName)!.push(r);
  }

  for (const [sheetName, sheetRecords] of recordsBySheet.entries()) {
    try {
      // Ensure sheet exists or get its data to find duplicates
      let existingData: any[] = [];
      let headerRowExists = false;
      const getRes = await fetchWithAuth(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/'${encodeURIComponent(sheetName)}'!A1:I`,
        { method: 'GET' },
        accessToken
      );

      if (getRes.ok) {
        const data = await getRes.json();
        existingData = data.values || [];
        if (existingData.length > 0) headerRowExists = true;
      } else if (getRes.status === 400 && (await getRes.clone().text()).includes("Unable to parse range")) {
        // Sheet does not exist. We can create it using batchUpdate, but append will create it if we can't?
        // Actually, append does NOT create the sheet. We must create it.
        await fetchWithAuth(
          `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              requests: [{ addSheet: { properties: { title: sheetName } } }]
            })
          },
          accessToken
        );
      }

      if (!headerRowExists) {
        // Append headers
        await fetchWithAuth(
          `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/'${encodeURIComponent(sheetName)}'!A1:I1:append?valueInputOption=USER_ENTERED`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              values: [["ID", "Tanggal", "Jam", "Resi", "Outlet", "Seller", "Operator", "Status", "PhotoURL"]]
            })
          },
          accessToken
        );
      }

      const existingResis = new Map<string, number>(); // resi -> row index (0-based)
      existingData.forEach((row, i) => {
        if (row[3]) existingResis.set(row[3].toString().toUpperCase(), i);
      });

      const appendValues: any[] = [];
      const appendIds: string[] = [];
      const updateRequests: any[] = [];

      for (const r of sheetRecords) {
        const resi = r.Resi.toUpperCase();
        if (existingResis.has(resi)) {
          // Update status and photo
          const rowIndex = existingResis.get(resi)!; // 0-based
          updateRequests.push({
            updateCells: {
              range: {
                sheetId: await getSheetId(spreadsheetId, sheetName, accessToken),
                startRowIndex: rowIndex,
                endRowIndex: rowIndex + 1,
                startColumnIndex: 7, // H column is 7 (0-based)
                endColumnIndex: 9  // I column is 8 (0-based), end index is exclusive
              },
              rows: [{
                values: [
                  { userEnteredValue: { stringValue: r.Status } },
                  { userEnteredValue: { stringValue: r.PhotoURL || "" } }
                ]
              }],
              fields: "userEnteredValue"
            }
          });
          newlyScanned++;
        } else {
          // Append
          appendValues.push([
            r.ID, r.Tanggal, r.Jam, r.Resi, r.Outlet, r.Seller, r.Operator, r.Status, r.PhotoURL
          ]);
          appendIds.push(r.ID);
        }
      }

      if (appendValues.length > 0) {
        const appendRes = await fetchWithAuth(
          `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/'${encodeURIComponent(sheetName)}'!A:I:append?valueInputOption=USER_ENTERED`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ values: appendValues })
          },
          accessToken
        );
        if (appendRes.ok) {
          newlyScanned += appendValues.length;
        } else {
          failedIds.push(...appendIds);
        }
      }

      if (updateRequests.length > 0) {
        await fetchWithAuth(
          `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requests: updateRequests })
          },
          accessToken
        );
      }

    } catch (err) {
      console.error("Direct sync error for sheet", sheetName, err);
      failedIds.push(...sheetRecords.map(r => r.ID));
    }
  }

  return { success: failedIds.length === 0, added: newlyScanned, failedIds };
}

let sheetIdsCache: Record<string, number> = {};
async function getSheetId(spreadsheetId: string, sheetName: string, accessToken: string): Promise<number | undefined> {
  if (sheetIdsCache[sheetName] !== undefined) return sheetIdsCache[sheetName];
  
  const res = await fetchWithAuth(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}`,
    { method: 'GET' },
    accessToken
  );
  if (res.ok) {
    const data = await res.json();
    for (const sheet of data.sheets) {
      sheetIdsCache[sheet.properties.title] = sheet.properties.sheetId;
    }
  }
  return sheetIdsCache[sheetName];
}

export async function directAddMaster(
  listName: string, // "Seller List" | "Data Operator" | "Daftar Outlet"
  header: string,
  value: string,
  spreadsheetId: string,
  accessToken: string
) {
  let existingData: any[] = [];
  const getRes = await fetchWithAuth(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/'${encodeURIComponent(listName)}'!A1:A`,
    { method: 'GET' },
    accessToken
  );

  if (getRes.ok) {
    const data = await getRes.json();
    existingData = data.values || [];
  } else if (getRes.status === 400 && (await getRes.clone().text()).includes("Unable to parse range")) {
    await fetchWithAuth(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests: [{ addSheet: { properties: { title: listName } } }] })
      },
      accessToken
    );
  }

  if (existingData.length === 0) {
    await fetchWithAuth(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/'${encodeURIComponent(listName)}'!A1:append?valueInputOption=USER_ENTERED`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values: [[header]] })
      },
      accessToken
    );
  } else {
    const exists = existingData.some(row => row[0] && row[0].toString().toLowerCase() === value.toLowerCase());
    if (exists) return { success: false, error: "Already exists" };
  }

  await fetchWithAuth(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/'${encodeURIComponent(listName)}'!A:A:append?valueInputOption=USER_ENTERED`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: [[value]] })
    },
    accessToken
  );
  return { success: true };
}

export async function directGetMasters(spreadsheetId: string, accessToken: string) {
  const sellerSheetNames = [
    "MASTER_SELLER",
    "MASTER SELLERS",
    "MASTER SELLER",
    "Seller List",
    "Daftar Seller",
    "SELLERS"
  ];
  
  const operatorSheetNames = [
    "Data Operator",
    "Operator List",
    "Daftar Operator",
    "OPERATORS"
  ];

  const outletSheetNames = [
    "Daftar Outlet",
    "Outlet List",
    "Daftar Outlets",
    "OUTLETS"
  ];

  const results: any = { sellers: [], operators: [], outlets: [] };

  const getSheetDataWithAlts = async (sheetNames: string[], isSeller = false) => {
    for (const name of sheetNames) {
      const range = isSeller ? 'A1:N' : 'A2:A';
      const res = await fetchWithAuth(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/'${encodeURIComponent(name)}'!${range}`,
        { method: 'GET' },
        accessToken
      );
      if (res.ok) {
        const data = await res.json();
        
        if (isSeller) {
          const rows = data.values || [];
          const headerRow = (rows[0] || []).map((h: any) => String(h || "").toLowerCase().replace(/[\s_]+/g, ""));
          const hasAkunHeader = headerRow.includes("akunseller");
          const dataRows = headerRow.some((h: string) => h === "id" || h.includes("seller")) ? rows.slice(1) : rows;
          const vals = dataRows.map((r: any, idx: number) => {
            const akun = (hasAkunHeader ? r[3] : (r[2] || r[1] || r[0]) || "").toString().trim();
            if (!akun) return null;
            const slug = akun.replace(/[^A-Z0-9]/ig, '') || String(idx);
            const colOffset = hasAkunHeader ? 1 : 0;
            return {
              id: r[0] || `SEL_${slug}`,
              kodeSeller: r[1] || `KS-${slug}`,
              NamaSeller: hasAkunHeader ? (r[2] || "").toString().trim() : "",
              AkunSeller: akun,
              kategoriProduk: r[3 + colOffset] || "",
              adminSeller: r[4 + colOffset] || "",
              NoHP: (r[5 + colOffset] || "").toString().trim(),
              Alamat: (r[6 + colOffset] || "").toString().trim(),
              gps: r[7 + colOffset] || "",
              radius: r[8 + colOffset] || "",
              targetHarian: Number(r[10 + colOffset]) || 0,
              statusAktif: (r[11 + colOffset] || "ACTIVE").toString().trim().toUpperCase() === "INACTIVE" ? "INACTIVE" : "ACTIVE"
            };
          }).filter(Boolean);
          if (vals.length > 0) return vals;
        } else {
          const vals = (data.values || []).map((r: any) => (r[0] || "").toString().trim()).filter((v: string) => {
            if (!v) return false;
            const l = v.toLowerCase();
            return l !== "nama" && l !== "nama operator" && l !== "nama outlet" && l !== "operator" && l !== "outlet";
          });
          if (vals.length > 0) return vals;
        }
      }
    }
    return [];
  };

  results.sellers = await getSheetDataWithAlts(sellerSheetNames, true);
  results.operators = await getSheetDataWithAlts(operatorSheetNames, false);
  results.outlets = await getSheetDataWithAlts(outletSheetNames, false);

  return { success: true, ...results };
}

export async function directGetRecords(spreadsheetId: string, accessToken: string) {
  const res = await fetchWithAuth(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}`, { method: 'GET' }, accessToken);
  if (!res.ok) throw new Error("Failed to load spreadsheet");

  const data = await res.json();
  const sheets = data.sheets;
  const records: ScanRecord[] = [];

  for (const sheet of sheets) {
    const sName = sheet.properties.title;
    if (sName.startsWith("Data Resi")) {
      const getRes = await fetchWithAuth(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/'${encodeURIComponent(sName)}'!A2:I`, { method: 'GET' }, accessToken);
      if (getRes.ok) {
        const sData = await getRes.json();
        for (const row of (sData.values || [])) {
          records.push({
            ID: row[0] || "",
            Tanggal: row[1] || "",
            Jam: row[2] || "",
            Resi: row[3] || "",
            Outlet: row[4] || "",
            Seller: row[5] || "",
            Operator: row[6] || "",
            Status: row[7] || "SCANNED", ScanTimestamp: Date.now(),
            PhotoURL: row[8] || "",
            SyncStatus: "SYNCED",
            PackageStatus: "NONE",
            WaybillStatus: "NONE",
            ReviewStatus: "NONE",
            RetakeStatus: "NONE",
            AlertStatus: "NONE",
            CancelStatus: "NONE",
          });
        }
      }
    }
  }

  return { success: true, records };
}
