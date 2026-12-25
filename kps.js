// KPS Abuja Accounts - shared data layer (added 2026-12-24)
// Single source of truth: RTDB node "transactions".
// scope: "customer" = customer-ledger side, "account" = bank/cash side,
//        "both" = new entries (one record seen by every view),
//        "receipt_record" = daybook receipt already present in a bank ledger (no double count)
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getDatabase, ref, onValue, get, set, update, push, remove } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

const firebaseConfig = {
    apiKey: "AIzaSyD5BLPlTjaDBy6hmPeuedHtCnmcBQozLC4",
    authDomain: "khan-petroleum-service-abuja.firebaseapp.com",
    databaseURL: "https://khan-petroleum-service-abuja-default-rtdb.firebaseio.com",
    projectId: "khan-petroleum-service-abuja",
    storageBucket: "khan-petroleum-service-abuja.firebasestorage.app",
    messagingSenderId: "337162512372",
    appId: "1:337162512372:web:b6f0f2be3a6d0ee7163ba1",
    measurementId: "G-GVB8XSJNJX"
};
const app = initializeApp(firebaseConfig);
export const db = getDatabase(app);
export { ref, onValue, get, set, update, push, remove };

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const fmt = n => (Number(n) || 0).toLocaleString('en-US', {maximumFractionDigits: 2});
export const fmtN = n => '₦' + fmt(n);
export const dateDisp = d => { if (!d) return '-'; const p = String(d).split('-'); return p.length === 3 ? `${p[2]}-${p[1]}-${p[0]}` : d; };
export const todayISO = () => new Date().toISOString().slice(0, 10);

// ---- Mobile cache (IndexedDB) -------------------------------------------
// Data is saved on the phone after every Firebase load. On the next visit
// the saved copy is shown instantly, while fresh data is checked in the
// background; if anything changed, the phone copy is updated and the page
// is re-rendered through the onUpdate callback. After a new entry the page
// calls loadNodes(..., {forceFresh:true}) so Firebase -> phone -> screen.
const CACHE_DB = 'kps-abuja-cache', CACHE_STORE = 'nodes';
function cacheDB() {
    return new Promise((resolve, reject) => {
        if (!window.indexedDB) return reject(new Error('no indexedDB'));
        const req = indexedDB.open(CACHE_DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(CACHE_STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}
async function cacheGet(name) {
    try {
        const idb = await cacheDB();
        return await new Promise((resolve, reject) => {
            const r = idb.transaction(CACHE_STORE).objectStore(CACHE_STORE).get(name);
            r.onsuccess = () => resolve(r.result ? r.result.data : undefined);
            r.onerror = () => reject(r.error);
        });
    } catch (e) { return undefined; }
}
async function cachePut(name, data) {
    try {
        const idb = await cacheDB();
        await new Promise((resolve, reject) => {
            const r = idb.transaction(CACHE_STORE, 'readwrite').objectStore(CACHE_STORE)
                .put({data, savedAt: Date.now()}, name);
            r.onsuccess = () => resolve();
            r.onerror = () => reject(r.error);
        });
    } catch (e) { /* cache is best-effort; Firebase copy still shown */ }
}
async function fetchFresh(names) {
    const out = {};
    await Promise.all(names.map(async n => {
        const snap = await get(ref(db, n));
        out[n] = snap.val() || {};
    }));
    await Promise.all(names.map(n => cachePut(n, out[n])));
    return out;
}
const syncing = {};
export async function loadNodes(names, onUpdate, opts) {
    const forceFresh = !!(opts && opts.forceFresh);
    const cached = {};
    let haveAll = true;
    await Promise.all(names.map(async n => {
        const v = await cacheGet(n);
        if (v === undefined) haveAll = false; else cached[n] = v;
    }));
    if (haveAll && !forceFresh) {
        // Show the phone copy now; check Firebase in the background.
        const key = names.slice().sort().join(',');
        if (!syncing[key]) {
            syncing[key] = fetchFresh(names).then(fresh => {
                if (JSON.stringify(fresh) !== JSON.stringify(cached) && onUpdate) onUpdate(fresh);
            }).catch(() => { /* offline: keep showing the phone copy */ })
              .finally(() => { delete syncing[key]; });
        }
        return cached;
    }
    try {
        return await fetchFresh(names);
    } catch (e) {
        if (haveAll) return cached;   // offline after an entry: phone copy
        throw e;
    }
}
export function txList(transactions) {
    return Object.entries(transactions || {}).map(([id, v]) => ({id, ...v}))
        .sort((a, b) => (a.date || '').localeCompare(b.date || '') || String(a.id).localeCompare(String(b.id)));
}
export function activeCustomers(customers) {
    return Object.entries(customers || {}).map(([key, v]) => ({key, ...v}))
        .filter(c => c.active !== false)
        .sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
}
export function accountList(bankAccounts) {
    const order = ['cash','kps_zenith','kps_uba','mehboob_zenith','mehboob_opay','nnpc_wallet','farid_zenith','farid_uba'];
    return Object.entries(bankAccounts || {}).map(([key, v]) => ({key, ...v}))
        .filter(a => a.active !== false)
        .sort((a, b) => {
            const ia = order.indexOf(a.accountId), ib = order.indexOf(b.accountId);
            return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || String(a.title).localeCompare(String(b.title));
        });
}
export const acctLabel = a => a.accountId === 'cash' ? 'Cash in Hand / Petty Cash' : `${a.title} (${a.bankName})`;

export function accountRows(txs, accountId) {
    return txs.filter(t => (t.scope === 'account' || t.scope === 'both') &&
        (t.accountId === accountId || t.fromAccountId === accountId || t.toAccountId === accountId));
}
export function accountDelta(t, accountId) {
    if (t.type === 'transfer' && t.fromAccountId && t.toAccountId) {
        if (t.fromAccountId === accountId) return -Number(t.amount || 0);
        if (t.toAccountId === accountId) return Number(t.amount || 0);
        return 0;
    }
    if (t.accountId !== accountId) return 0;
    return t.direction === 'in' ? Number(t.amount || 0) : -Number(t.amount || 0);
}
export function accountBalance(txs, accountId, uptoDate) {
    return accountRows(txs, accountId)
        .filter(t => !uptoDate || (t.date || '') <= uptoDate)
        .reduce((s, t) => s + accountDelta(t, accountId), 0);
}
export function customerRows(txs, code) {
    return txs.filter(t => (t.scope === 'customer' || t.scope === 'both') && t.customerCode === code);
}
export function customerBalance(txs, code, uptoDate) {
    return customerRows(txs, code)
        .filter(t => !uptoDate || (t.date || '') <= uptoDate)
        .reduce((s, t) => s + Number(t.debit || 0) - Number(t.credit || 0), 0);
}
export function groupRows(txs, group) {
    const codes = group.customerCodes || [];
    return txs.filter(t => (t.scope === 'customer' || t.scope === 'both') &&
        (codes.includes(t.customerCode) || t.customerCode === 'GROUP:' + (group.id || 'ice_cream_factory')));
}

// Direction-aware Sender/Receiver labels (display only; data unchanged).
// Money in:  Receiver = our account, Sender = payer/customer.
// Money out: Sender = our account, Receiver = paid-to party.
// Transfer:  Sender = from account, Receiver = to account.
// Credit sale (no account/direction): Receiver = customer, Sender = Khan Petroleum Services.
export function accountLabelById(bankAccounts, accountId, fallback) {
    const a = accountList(bankAccounts).find(x => x.accountId === accountId);
    return a ? acctLabel(a) : (fallback || accountId || '');
}
export function senderReceiver(t, bankAccounts) {
    const acct = accountLabelById(bankAccounts, t.accountId, t.account || '');
    if (t.type === 'transfer' && t.fromAccountId && t.toAccountId) {
        return {sender: accountLabelById(bankAccounts, t.fromAccountId),
                receiver: accountLabelById(bankAccounts, t.toAccountId)};
    }
    if (t.type === 'sale' && t.direction !== 'in') {
        return {sender: 'Khan Petroleum Services', receiver: t.customerName || t.receiver || ''};
    }
    if (t.direction === 'in') {
        return {sender: t.payerName || t.customerName || t.receiver || '',
                receiver: acct || 'Khan Petroleum Services'};
    }
    return {sender: acct, receiver: t.receiver || t.customerName || t.payerName || ''};
}
// The other party as seen from one account's ledger (bank/cash Party column).
export function partyForAccount(t, accountId, bankAccounts) {
    if (t.type === 'transfer' && t.fromAccountId && t.toAccountId) {
        return accountLabelById(bankAccounts, t.fromAccountId === accountId ? t.toAccountId : t.fromAccountId);
    }
    const sr = senderReceiver(t, bankAccounts);
    return accountDelta(t, accountId) >= 0 ? sr.sender : sr.receiver;
}

// Evidence photos: compressed JPEG data URLs in RTDB "evidence/<txId>/<id>" (Storage not configured)
export function compressImage(file, maxDim = 1280, quality = 0.72) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
            const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(img.width * scale);
            canvas.height = Math.round(img.height * scale);
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            let url = canvas.toDataURL('image/jpeg', quality);
            if (url.length > 420000) url = canvas.toDataURL('image/jpeg', 0.5);
            resolve(url);
        };
        img.onerror = reject;
        img.src = URL.createObjectURL(file);
    });
}
export async function saveEvidence(txId, files) {
    for (const f of files || []) {
        const dataUrl = await compressImage(f);
        await push(ref(db, 'evidence/' + txId), {dataUrl, name: f.name, date: todayISO(), size: dataUrl.length});
    }
}
