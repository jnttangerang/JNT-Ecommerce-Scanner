import { Seller } from '../types';
import { dbService } from './db';

// ponytail: legacy tanpa Gudang (NamaSeller kosong) -> satu grup "Belum Dikelompokkan",
// BUKAN optgroup per akun (yang bikin label==option tampil dobel di native <select>).
export function groupActiveSellers(sellers: Seller[]): [string, Seller[]][] {
  const groups = new Map<string, Seller[]>();
  (sellers || []).forEach((s) => {
    if (!s || !s.AkunSeller?.trim()) return;
    if ((s.statusAktif || 'ACTIVE').toString().trim().toUpperCase() !== 'ACTIVE') return;
    const groupLabel = (s.NamaSeller || '').trim() || 'Belum Dikelompokkan';
    const list = groups.get(groupLabel) || [];
    list.push(s);
    groups.set(groupLabel, list);
  });
  return Array.from(groups.entries())
    .sort((a, b) => {
      const aLast = a[0] === 'Belum Dikelompokkan' ? 1 : 0;
      const bLast = b[0] === 'Belum Dikelompokkan' ? 1 : 0;
      return aLast - bLast || a[0].localeCompare(b[0]);
    })
    .map(([label, list]) => [label, list.sort((x, y) => x.AkunSeller.localeCompare(y.AkunSeller))]);
}

class SellerServiceManager {
  private cache: Seller[] = [];
  private readonly CACHE_KEY = 'jt_master_seller_cache';
  private syncInProgress = false;

  constructor() {
    this.loadCache();
  }

  normalizeSeller(item: any, idx = 0, idPrefix = 'SEL_RAW'): Seller | null {
    if (!item) return null;
    if (typeof item === 'string') {
      const clean = item.trim();
      if (!clean) return null;
      const slug = clean.replace(/[^A-Z0-9]/ig, '') || String(idx);
      return {
        id: `${idPrefix}_${idx}_${slug}`,
        kodeSeller: `KS-${slug}`,
        NamaSeller: '',
        AkunSeller: clean,
        NoHP: '',
        Alamat: '',
        statusAktif: 'ACTIVE',
        syncStatus: 'SYNCED',
      };
    }
    if (typeof item === 'object') {
      const hasExplicitAkun = item.AkunSeller !== undefined || item.akunSeller !== undefined || item.akun_seller !== undefined;
      const rawAkun = hasExplicitAkun
        ? (item.AkunSeller ?? item.akunSeller ?? item.akun_seller ?? '')
        : (item.NamaSeller ?? item.nama ?? item.Nama ?? item.SellerName ?? item.Nama_Seller ?? item.seller ?? '');
      const AkunSeller = String(rawAkun || '').trim();
      if (!AkunSeller) return null;
      const lowerAkun = AkunSeller.toLowerCase();
      if (['nama', 'nama seller', 'nama_seller', 'akun seller', 'akunseller', 'seller', 'id', 'kode'].includes(lowerAkun)) {
        return null;
      }

      // ponytail: row lama hanya punya NamaSeller (toko); treat as AkunSeller dan biarkan Gudang kosong.
      const NamaSeller = hasExplicitAkun
        ? String(item.NamaSeller ?? item.namaSeller ?? item.nama_seller ?? '').trim()
        : '';
      const slug = AkunSeller.replace(/[^A-Z0-9]/ig, '') || String(idx);
      const kodeSeller = String(item.kodeSeller || item.KodeSeller || item.kode || `KS-${slug}`).trim();
      const id = String(item.id || item.ID || `${idPrefix}_${idx}_${slug}`).trim();
      const rawStatus = String(item.statusAktif || item.StatusAktif || item.Status || item.status || 'ACTIVE').trim().toUpperCase();

      return {
        id,
        kodeSeller,
        NamaSeller,
        AkunSeller,
        NoHP: String(item.NoHP ?? item.noHp ?? item.NoHp ?? item.no_hp ?? item.No_HP ?? '').trim(),
        Alamat: String(item.Alamat ?? item.alamat ?? '').trim(),
        kategoriProduk: item.kategoriProduk || item.KategoriProduk || item.Kategori || '',
        adminSeller: item.adminSeller || item.AdminSeller || '',
        gps: item.gps || item.GPS || '',
        radius: item.radius || item.Radius || '',
        pickupTime: item.pickupTime || item.PickupTime || '',
        statusAktif: rawStatus === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
        targetHarian: Number(item.targetHarian || item.TargetHarian) || 0,
        catatan: item.catatan || item.Catatan || '',
        updatedAt: item.updatedAt || item.UpdatedAt || '',
        createdAt: item.createdAt || item.CreatedAt || '',
        syncStatus: item.syncStatus === 'PENDING' || item.syncStatus === 'ERROR' ? item.syncStatus : 'SYNCED',
      };
    }
    return null;
  }

  parseSellersFromRaw(raw: string): Seller[] {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .map((item, idx) => this.normalizeSeller(item, idx, 'SEL_RAW'))
          .filter(Boolean) as Seller[];
      }
    } catch (e) {
      console.warn('Failed to parse raw sellers:', e);
    }
    return [];
  }

  loadCache() {
    try {
      const raw = localStorage.getItem(this.CACHE_KEY);
      if (raw) {
        this.cache = this.parseSellersFromRaw(raw);
      } else {
        this.cache = [];
      }
    } catch {
      this.cache = [];
    }

    if (this.cache.length === 0) {
      const configRawSellers = localStorage.getItem('jt_config_SELLERS');
      if (configRawSellers && configRawSellers !== '[]') {
        this.cache = this.parseSellersFromRaw(configRawSellers);
        this.saveCache();
      }
    }
  }

  saveCache() {
    try {
      localStorage.setItem(this.CACHE_KEY, JSON.stringify(this.cache));
    } catch (e) {
      console.warn('Could not save seller cache to localStorage:', e);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('jt_sellers_updated', { detail: this.cache }));
      window.dispatchEvent(new Event('jt_db_updated'));
    }
  }

  setSellers(sellers: Seller[]) {
    const uniqueSellers = new Map<string, Seller>();

    this.cache.forEach((s, idx) => {
      const norm = this.normalizeSeller(s, idx);
      if (norm) uniqueSellers.set(norm.AkunSeller.toLowerCase(), norm);
    });

    (sellers || []).forEach((s, idx) => {
      const norm = this.normalizeSeller(s, idx);
      if (!norm) return;
      const key = norm.AkunSeller.toLowerCase();
      const existing = uniqueSellers.get(key);
      if (existing) {
        uniqueSellers.set(key, {
          ...existing,
          ...norm,
          NamaSeller: norm.NamaSeller || existing.NamaSeller,
          NoHP: norm.NoHP || existing.NoHP,
          Alamat: norm.Alamat || existing.Alamat,
          statusAktif: norm.statusAktif || existing.statusAktif || 'ACTIVE',
          syncStatus: existing.syncStatus === 'PENDING' ? 'PENDING' : (norm.syncStatus || 'SYNCED'),
        });
      } else {
        uniqueSellers.set(key, norm);
      }
    });

    this.cache = Array.from(uniqueSellers.values());
    this.saveCache();
  }

  getAll(): Seller[] {
    if (this.cache.length === 0) {
      this.loadCache();
    }
    const unique = new Map<string, Seller>();
    this.cache.forEach((s, idx) => {
      const norm = this.normalizeSeller(s, idx);
      if (norm) {
        const key = norm.AkunSeller.toLowerCase();
        if (!unique.has(key)) unique.set(key, norm);
      }
    });
    return Array.from(unique.values());
  }

  getById(id: string): Seller | undefined {
    return this.getAll().find((s) => s.id === id);
  }

  search(query: string): Seller[] {
    const q = (query || '').trim().toLowerCase();
    const all = this.getAll();
    if (!q) return all;
    return all.filter((s) =>
      s.AkunSeller.toLowerCase().includes(q) ||
      (s.NamaSeller || '').toLowerCase().includes(q) ||
      (s.kodeSeller || '').toLowerCase().includes(q)
    );
  }

  async create(seller: Omit<Seller, 'id'>, accessToken?: string) {
    const cleanAkun = (seller.AkunSeller || '').trim();
    const cleanGudang = (seller.NamaSeller || '').trim();
    const cleanHp = (seller.NoHP || '').trim();
    const cleanAlamat = (seller.Alamat || '').trim();

    if (!cleanAkun || !seller.kodeSeller) {
      throw new Error('Akun Seller wajib diisi');
    }
    if (this.cache.some((s) => (s.AkunSeller || '').trim().toLowerCase() === cleanAkun.toLowerCase())) {
      throw new Error(`Akun Seller "${cleanAkun}" sudah terdaftar`);
    }
    if (this.cache.some((s) => s.kodeSeller === seller.kodeSeller)) {
      throw new Error('Kode Seller sudah ada');
    }

    const newSeller: Seller = {
      ...seller,
      NamaSeller: cleanGudang,
      AkunSeller: cleanAkun,
      NoHP: cleanHp,
      Alamat: cleanAlamat,
      id: `SEL_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      statusAktif: seller.statusAktif || 'ACTIVE',
      syncStatus: 'PENDING',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    this.cache.push(newSeller);
    this.saveCache();

    // ponytail: langsung sync ke cloud agar seller baru tidak hilang keesokan harinya saat auto-pull.
    if (typeof navigator === 'undefined' || navigator.onLine) {
      void this.sync(accessToken);
    }
    return newSeller;
  }

  async update(id: string, updates: Partial<Seller>, accessToken?: string) {
    const idx = this.cache.findIndex((s) => s.id === id);
    if (idx === -1) throw new Error('Seller not found');

    if (updates.AkunSeller !== undefined) {
      const nextAkun = updates.AkunSeller.trim().toLowerCase();
      if (!nextAkun) throw new Error('Akun Seller wajib diisi');
      if (this.cache.some((s) => s.id !== id && (s.AkunSeller || '').trim().toLowerCase() === nextAkun)) {
        throw new Error(`Akun Seller "${updates.AkunSeller}" sudah terdaftar`);
      }
    }
    if (updates.kodeSeller) {
      if (this.cache.some((s) => s.kodeSeller === updates.kodeSeller && s.id !== id)) {
        throw new Error('Kode Seller already exists');
      }
    }

    this.cache[idx] = {
      ...this.cache[idx],
      ...updates,
      updatedAt: new Date().toISOString(),
      syncStatus: 'PENDING',
    };
    this.saveCache();

    if (typeof navigator === 'undefined' || navigator.onLine) {
      void this.sync(accessToken);
    }
    return this.cache[idx];
  }

  async delete(id: string) {
    const idx = this.cache.findIndex((s) => s.id === id);
    if (idx !== -1) {
      this.cache.splice(idx, 1);
      this.saveCache();
      const config = dbService.getCloudConfig();
      if (config.appsScriptUrl) {
        try {
          await fetch(config.appsScriptUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'delete_master_seller', id }),
          });
        } catch {}
      }
    }
  }

  async sync(_accessToken?: string) {
    if (this.syncInProgress) return;
    this.syncInProgress = true;

    try {
      const config = dbService.getCloudConfig();
      if (!config.appsScriptUrl || config.appsScriptUrl.includes('Example_Apps_Script_Web_App')) {
        return;
      }

      // 1. Push pending local sellers TO cloud
      const pendingSellers = this.cache.filter((s) => s.syncStatus === 'PENDING');
      if (pendingSellers.length > 0) {
        try {
          const res = await fetch(config.appsScriptUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'sync_master_seller', sellers: pendingSellers }),
          });
          const data = await res.json();
          if (data.success || (data.errors && data.errors.length < pendingSellers.length)) {
            pendingSellers.forEach((p) => {
              const idx = this.cache.findIndex((s) => s.id === p.id);
              if (idx !== -1) this.cache[idx].syncStatus = 'SYNCED';
            });
            this.saveCache();
          }
        } catch (e) {
          console.warn('Error syncing sellers up', e);
        }
      }

      // 2. Pull ALL sellers FROM cloud (tanpa filter tanggal agar tidak hilang besoknya)
      const getUrl = `${config.appsScriptUrl}${config.appsScriptUrl.includes('?') ? '&' : '?'}action=get_master_seller&_t=${Date.now()}`;
      const getRes = await fetch(getUrl);
      if (getRes.ok) {
        const data = await getRes.json();
        const remoteSellers: Seller[] = [];

        if (data.success && Array.isArray(data.sellers) && data.sellers.length > 0) {
          data.sellers.forEach((item: any, idx: number) => {
            const norm = this.normalizeSeller(item, idx, 'SEL_CLOUD');
            if (norm) remoteSellers.push(norm);
          });
        } else if (data.success && Array.isArray(data.values)) {
          const headers: string[] = Array.isArray(data.headers)
            ? data.headers.map((h: any) => String(h || '').toLowerCase().replace(/[\s_]+/g, ''))
            : [];
          const findCol = (names: string[], fallback: number) => {
            const idx = headers.findIndex((h) => names.includes(h));
            return idx !== -1 ? idx : fallback;
          };
          const hasAkunHeader = headers.includes('akunseller');
          const iId = findCol(['id'], 0);
          const iKode = findCol(['kodeseller', 'kode'], 1);
          const iGudang = hasAkunHeader ? findCol(['namaseller', 'gudang'], 2) : -1;
          const iAkun = hasAkunHeader ? findCol(['akunseller'], 3) : findCol(['namaseller', 'nama', 'seller'], 2);
          const iKat = findCol(['kategori', 'kategoriproduk'], hasAkunHeader ? 4 : 3);
          const iAdmin = findCol(['adminseller'], hasAkunHeader ? 5 : 4);
          const iHp = findCol(['nohp', 'nohpadminseller'], hasAkunHeader ? 6 : 5);
          const iAlamat = findCol(['alamat'], hasAkunHeader ? 7 : 6);
          const iGps = findCol(['gps', 'titikgps'], hasAkunHeader ? 8 : 7);
          const iTarget = findCol(['targetharian', 'jumlahpaketharian'], hasAkunHeader ? 11 : 10);
          const iStatus = findCol(['status', 'statusaktif'], hasAkunHeader ? 12 : 11);
          const iCatatan = findCol(['catatan'], hasAkunHeader ? 13 : 12);

          data.values.forEach((row: any, rIdx: number) => {
            if (!Array.isArray(row)) return;
            const obj = {
              id: row[iId],
              kodeSeller: row[iKode],
              NamaSeller: iGudang >= 0 ? row[iGudang] : '',
              AkunSeller: row[iAkun],
              kategoriProduk: row[iKat],
              adminSeller: row[iAdmin],
              NoHP: row[iHp],
              Alamat: row[iAlamat],
              gps: row[iGps],
              targetHarian: row[iTarget],
              statusAktif: row[iStatus] || 'ACTIVE',
              catatan: row[iCatatan],
            };
            const norm = this.normalizeSeller(obj, rIdx, 'SEL_CLOUD');
            if (norm) remoteSellers.push(norm);
          });
        }

        if (remoteSellers.length > 0) {
          remoteSellers.forEach((rs) => {
            const normKey = rs.AkunSeller.toLowerCase();
            const idx = this.cache.findIndex(
              (ls) => (rs.id && ls.id === rs.id) || (ls.AkunSeller && ls.AkunSeller.trim().toLowerCase() === normKey)
            );
            if (idx === -1) {
              this.cache.push(rs);
            } else if (this.cache[idx].syncStatus !== 'PENDING') {
              this.cache[idx] = {
                ...this.cache[idx],
                ...rs,
                syncStatus: 'SYNCED',
              };
            }
          });
          this.saveCache();
        }
      }
    } catch (e) {
      console.warn('Failed to sync sellers:', e);
    } finally {
      this.syncInProgress = false;
    }
  }
}

export const SellerService = new SellerServiceManager();
