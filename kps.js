// KPS Abuja Accounts - shared data layer (added 2026-12-24)
// Single source of truth: RTDB node "transactions".
// scope: "customer" = customer-ledger side, "account" = bank/cash side,
//        "both" = new entries (one record seen by every view),
//        "receipt_record" = daybook receipt already present in a bank ledger (no double count)
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getDatabase, ref, onValue, get, set, update, push, remove, query, orderByKey, startAfter, endBefore } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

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
// First visit: the whole data is loaded from Firebase once and saved on the
// phone. After that the saved copy is shown instantly and Firebase is asked
// ONLY for records that are not on the phone yet:
//   * transactions / evidence: app entries have chronological push keys
//     (starting with "-"; imported records have letter keys and never
//     change), so we query only keys newer than the newest one on the phone.
//   * other_ledgers: static imported ledgers, re-checked once a week.
//   * customers / bank_accounts / customer_groups: tiny lists (a few KB),
//     re-read so edits and payer aliases also arrive.
// A full re-read happens once a week per node, which also cleans up any
// record deleted on another phone. New entries are written to Firebase
// first, then saved into the phone copy, then shown from the phone.
const CACHE_DB = 'kps-abuja-cache', CACHE_STORE = 'nodes';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
let cacheDBPromise = null;
function cacheDB() {
    if (!cacheDBPromise) {
        cacheDBPromise = new Promise((resolve, reject) => {
            if (!window.indexedDB) return reject(new Error('no indexedDB'));
            const req = indexedDB.open(CACHE_DB, 2);
            const timer = setTimeout(() => reject(new Error('indexedDB blocked')), 4000);
            req.onupgradeneeded = () => {
                const idb = req.result;
                if (!idb.objectStoreNames.contains(CACHE_STORE)) idb.createObjectStore(CACHE_STORE);
                if (!idb.objectStoreNames.contains('outbox')) idb.createObjectStore('outbox', {autoIncrement: true});
            };
            req.onsuccess = () => {
                clearTimeout(timer);
                req.result.onversionchange = () => { req.result.close(); cacheDBPromise = null; };
                resolve(req.result);
            };
            req.onerror = () => { clearTimeout(timer); reject(req.error); };
            req.onblocked = () => { clearTimeout(timer); reject(new Error('indexedDB blocked')); };
        }).catch(e => { cacheDBPromise = null; throw e; });
    }
    return cacheDBPromise;
}
async function cacheGet(name) {
    try {
        const idb = await cacheDB();
        return await new Promise((resolve, reject) => {
            const r = idb.transaction(CACHE_STORE).objectStore(CACHE_STORE).get(name);
            r.onsuccess = () => resolve(r.result || undefined);  // {data, savedAt}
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
// Save one just-written record into the phone copy (Firebase first, then phone).
export async function putCachedRecord(name, key, rec, merge) {
    const entry = await cacheGet(name);
    if (!entry) return;                    // no phone copy yet; next load is full
    const data = entry.data || {};
    data[key] = merge ? {...(data[key] || {}), ...rec} : rec;
    await cachePut(name, data);
}
export async function removeCachedRecord(name, key) {
    const entry = await cacheGet(name);
    if (!entry) return;
    const data = entry.data || {};
    delete data[key];
    await cachePut(name, data);
}
async function fetchFull(name) {
    const snap = await get(ref(db, name));
    const data = snap.val() || {};
    await cachePut(name, data);
    return data;
}
// Only records newer than the newest push key already on the phone.
async function fetchNewOnly(name, cached, pushKeysOnly) {
    const keys = Object.keys(cached || {}).filter(k => !pushKeysOnly || k.startsWith('-')).sort();
    const last = keys.length ? keys[keys.length - 1] : '';
    const parts = [orderByKey(), startAfter(last)];
    if (pushKeysOnly) parts.push(endBefore('.'));  // "-" keys only; imported letter keys excluded
    const snap = await get(query(ref(db, name), ...parts));
    const fresh = snap.val() || {};
    const newKeys = Object.keys(fresh).filter(k => !(k in (cached || {})));
    if (!newKeys.length) return cached;
    const merged = {...(cached || {})};
    newKeys.forEach(k => { merged[k] = fresh[k]; });
    await cachePut(name, merged);
    return merged;
}
async function syncNode(name, entry) {
    if (!entry || Date.now() - (entry.savedAt || 0) > WEEK_MS) return fetchFull(name);
    const cached = entry.data || {};
    if (name === 'transactions') return fetchNewOnly(name, cached, true);
    if (name === 'evidence') return fetchNewOnly(name, cached, false);
    if (name === 'other_ledgers') return cached;   // static; weekly full check above
    return fetchFull(name);                        // tiny lists: edits included
}
async function syncNodes(names, entries) {
    const out = {};
    await Promise.all(names.map(async n => { out[n] = await syncNode(n, entries[n]); }));
    return out;
}
const syncing = {};
export async function loadNodes(names, onUpdate, opts) {
    const forceSync = !!(opts && opts.forceFresh);
    const entries = {}, cached = {};
    let haveAll = true;
    await Promise.all(names.map(async n => {
        const e = await cacheGet(n);
        entries[n] = e;
        if (!e) haveAll = false; else cached[n] = e.data || {};
    }));
    if (haveAll && (!forceSync || !navigator.onLine)) {
        flushOutbox(); updateSyncBadge();
        // Show the phone copy now; bring only missing records in background.
        const key = names.slice().sort().join(',');
        if (!syncing[key]) {
            syncing[key] = syncNodes(names, entries).then(fresh => {
                if (JSON.stringify(fresh) !== JSON.stringify(cached) && onUpdate) onUpdate(fresh);
            }).catch(() => { /* offline: keep showing the phone copy */ })
              .finally(() => { delete syncing[key]; });
        }
        return cached;
    }
    flushOutbox(); updateSyncBadge();
    try {
        return await syncNodes(names, entries);
    } catch (e) {
        if (haveAll) return cached;   // offline: phone copy
        throw e;
    }
}

// ---- Offline outbox ------------------------------------------------------
// Online: write to Firebase first, then save into the phone copy.
// Offline (or Firebase unreachable): save into the phone copy at once and
// queue the write in IndexedDB; it is sent to Firebase in the background
// as soon as the phone is online again. Writes use a pre-generated key and
// set(), so retrying a queued write can never create a duplicate entry.
const OUTBOX = 'outbox';
async function outboxAdd(op) {
    const idb = await cacheDB();
    await new Promise((resolve, reject) => {
        const r = idb.transaction(OUTBOX, 'readwrite').objectStore(OUTBOX).add(op);
        r.onsuccess = () => resolve();
        r.onerror = () => reject(r.error);
    });
}
async function outboxAll() {
    try {
        const idb = await cacheDB();
        return await new Promise((resolve, reject) => {
            const store = idb.transaction(OUTBOX).objectStore(OUTBOX);
            const valsReq = store.getAll(), keysReq = store.getAllKeys();
            let vals, keys, done = 0;
            const finish = () => { if (++done === 2) resolve(keys.map((id, i) => ({id, op: vals[i]}))); };
            valsReq.onsuccess = () => { vals = valsReq.result; finish(); };
            keysReq.onsuccess = () => { keys = keysReq.result; finish(); };
            valsReq.onerror = keysReq.onerror = () => reject(valsReq.error || keysReq.error);
        });
    } catch (e) { return []; }
}
async function outboxDelete(id) {
    const idb = await cacheDB();
    await new Promise((resolve, reject) => {
        const r = idb.transaction(OUTBOX, 'readwrite').objectStore(OUTBOX).delete(id);
        r.onsuccess = () => resolve();
        r.onerror = () => reject(r.error);
    });
}
function withTimeout(promise, ms) {
    promise.catch(() => {});   // a timed-out SDK write may still land later; same key, harmless
    return Promise.race([promise, new Promise((_, reject) =>
        setTimeout(() => reject(new Error('timeout')), ms))]);
}
// Direct online write only when nothing older is queued (keeps order).
async function tryDirectWrite(fn) {
    if (!navigator.onLine) return false;
    if ((await outboxAll()).length) return false;
    try { await withTimeout(fn(), 7000); return true; } catch (e) { return false; }
}
export async function saveNewRecord(name, rec) {
    const key = push(ref(db, name)).key;
    const online = await tryDirectWrite(() => set(ref(db, name + '/' + key), rec));
    if (online) {
        await putCachedRecord(name, key, rec);
    } else {
        await outboxAdd({op: 'set', path: name + '/' + key, value: rec, node: name, key, queuedAt: Date.now()});
        await putCachedRecord(name, key, {...rec, _pending: true});
        flushOutbox();
    }
    updateSyncBadge();
    return {key, online};
}
export async function updateRecord(name, key, fields) {
    const online = await tryDirectWrite(() => update(ref(db, name + '/' + key), fields));
    if (!online) {
        await outboxAdd({op: 'update', path: name + '/' + key, value: fields, node: name, key, queuedAt: Date.now()});
        flushOutbox();
    }
    await putCachedRecord(name, key, fields, true);
    updateSyncBadge();
    return {online};
}
export async function deleteRecord(name, key) {
    const online = await tryDirectWrite(() => remove(ref(db, name + '/' + key)));
    if (!online) {
        await outboxAdd({op: 'remove', path: name + '/' + key, node: name, key, queuedAt: Date.now()});
        flushOutbox();
    }
    await removeCachedRecord(name, key);
    updateSyncBadge();
    return {online};
}
let flushing = false;
export async function flushOutbox() {
    if (flushing || !navigator.onLine) return;
    flushing = true;
    try {
        for (const {id, op} of await outboxAll()) {
            try {
                if (op.op === 'set') await withTimeout(set(ref(db, op.path), op.value), 15000);
                else if (op.op === 'update') await withTimeout(update(ref(db, op.path), op.value), 15000);
                else if (op.op === 'remove') await withTimeout(remove(ref(db, op.path)), 15000);
            } catch (e) { break; }   // still unreachable; keep the queue for later
            await outboxDelete(id);
            if (op.op === 'set' && op.node && op.key && !op.subkey) {
                const entry = await cacheGet(op.node);
                const rec = entry && entry.data && entry.data[op.key];
                if (rec && rec._pending) {
                    const clean = {...rec}; delete clean._pending;
                    await putCachedRecord(op.node, op.key, clean);
                }
            }
        }
    } catch (e) { /* queue stays; next online/load retries */ }
    flushing = false;
    updateSyncBadge();
}
// Small status pill so the user can see offline entries are safe on the phone.
async function updateSyncBadge() {
    try {
        const n = (await outboxAll()).length;
        let badge = document.getElementById('kpsSyncBadge');
        if (!badge) {
            badge = document.createElement('div');
            badge.id = 'kpsSyncBadge';
            badge.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:14px;z-index:99999;'
                + 'background:#0a1f44;color:#ffffff;border:1.5px solid #f6c453;border-radius:999px;'
                + 'padding:8px 16px;font-size:13px;font-weight:600;box-shadow:0 4px 16px rgba(0,0,0,.35);'
                + 'pointer-events:none;max-width:92vw;text-align:center;display:none;';
            document.body.appendChild(badge);
        }
        if (n > 0) {
            badge.textContent = navigator.onLine
                ? '⏳ ' + n + ' entry Firebase mein bheji ja rahi hai...'
                : '📴 Offline — ' + n + ' entry mobile mein save hai, online hote hi chali jayegi';
            badge.style.display = 'block';
        } else {
            badge.style.display = 'none';
        }
    } catch (e) { /* badge is cosmetic */ }
}
// Offline indicator (user 2026-12-26): on data pages NO OFFLINE pill (it
// covered the page title) — the top blue strip turns red instead, via the
// body.kp-offline class + each page's kp-offline-strip style. index.html
// keeps the old top-left OFFLINE pill, unchanged.
function updateOfflineBadge() {
    try {
        const page = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
        if (page !== 'index.html') {
            const old = document.getElementById('kpsOfflineBadge');
            if (old) old.remove();
            if (document.body) document.body.classList.toggle('kp-offline', !navigator.onLine);
            return;
        }
        let badge = document.getElementById('kpsOfflineBadge');
        if (!badge) {
            badge = document.createElement('div');
            badge.id = 'kpsOfflineBadge';
            badge.textContent = '📴 OFFLINE';
            badge.style.cssText = 'position:fixed;top:8px;left:8px;z-index:100000;'
                + 'background:#c0392b;color:#ffffff;border:1.5px solid #ffffff;border-radius:999px;'
                + 'padding:4px 12px;font-size:12px;font-weight:800;letter-spacing:1px;'
                + 'box-shadow:0 3px 12px rgba(0,0,0,.4);pointer-events:none;display:none;';
            document.body.appendChild(badge);
        }
        badge.style.display = navigator.onLine ? 'none' : 'block';
    } catch (e) { /* badge is cosmetic */ }
}
window.addEventListener('online', () => { updateOfflineBadge(); updateSyncBadge(); flushOutbox(); });
window.addEventListener('offline', () => { updateOfflineBadge(); updateSyncBadge(); });
updateOfflineBadge();
setInterval(() => { if (navigator.onLine) flushOutbox(); }, 30000);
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
    let allOnline = true;
    for (const f of files || []) {
        const dataUrl = await compressImage(f);
        const value = {dataUrl, name: f.name, date: todayISO(), size: dataUrl.length};
        const key = push(ref(db, 'evidence/' + txId)).key;
        const online = await tryDirectWrite(() => set(ref(db, 'evidence/' + txId + '/' + key), value));
        if (!online) {
            allOnline = false;
            await outboxAdd({op: 'set', path: 'evidence/' + txId + '/' + key, value,
                             node: 'evidence', key: txId, subkey: key, queuedAt: Date.now()});
            flushOutbox();
        }
        const entry = await cacheGet('evidence');
        if (entry) {
            const data = entry.data || {};
            data[txId] = {...(data[txId] || {}), [key]: online ? value : {...value, _pending: true}};
            await cachePut('evidence', data);
        }
    }
    updateSyncBadge();
    return {online: allOnline};
}
