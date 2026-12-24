/* Black Titanium Studios — studio command center for the home page.
   Reads only what Quire and Enforcement Mode saved in this same browser
   (localStorage and the vault's IndexedDB). Nothing is sent anywhere.
   Opening the vault database never creates it: if it doesn't exist yet,
   the open is cancelled so the vault can make it the normal way later. */
(function () {
  'use strict';

  var LINKS = {
    quire: '/index.html/',
    emApp: '/enforcement-mode/app/',
    vault: '/enforcement-mode/vault/'
  };
  var QUIRE_KEY = 'quire.v1';
  var QUIRE_STUDIO_KEY = 'quire.studio.v1';
  var QUIRE_PLAN_KEY = 'quire.plan';
  var QUIRE_LEGACY_PRO = 'quire.pro';
  var EM_SESSION_KEY = 'enforcement-mode-session-v3';
  var EM_UNLOCK_KEY = 'enforcement-mode-unlocked-v1';
  var VAULT_DB = 'bts-evidence-vault';

  var data = { quire: null, studio: null, session: null, vault: null };

  function $(id) { return document.getElementById(id); }

  function h(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k];
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), attrs[k]);
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c != null) n.append(c); });
    return n;
  }

  function readJSON(key) {
    try { var raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
  }
  function readStr(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }

  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function daysFromToday(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return null;
    var t = new Date(); var a = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
    var b = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    return Math.round((b - a) / 86400000);
  }
  function niceDate(iso) {
    var d = iso ? new Date(iso.length === 10 ? iso + 'T12:00:00' : iso) : null;
    if (!d || isNaN(d)) return '';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  /* ---------- reading the tools' data ---------- */

  function quirePlan() {
    var p = readStr(QUIRE_PLAN_KEY);
    if (p === 'pro' || p === 'quire' || p === 'free') return p;
    return readStr(QUIRE_LEGACY_PRO) === 'yes' ? 'pro' : 'free';
  }

  function loadLocal() {
    var q = readJSON(QUIRE_KEY);
    data.quire = q && q.version === 1 && Array.isArray(q.drafts) ? q : null;
    var s = readJSON(QUIRE_STUDIO_KEY);
    data.studio = s && typeof s === 'object' ? s : null;
    var em = readJSON(EM_SESSION_KEY);
    data.session = em && typeof em === 'object' ? em : null;
  }

  function idbAll(db, store) {
    return new Promise(function (resolve) {
      try {
        var req = db.transaction(store, 'readonly').objectStore(store).getAll();
        req.onsuccess = function () { resolve(req.result || []); };
        req.onerror = function () { resolve([]); };
      } catch (e) { resolve([]); }
    });
  }
  function idbGet(db, store, key) {
    return new Promise(function (resolve) {
      try {
        var req = db.transaction(store, 'readonly').objectStore(store).get(key);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { resolve(null); };
      } catch (e) { resolve(null); }
    });
  }

  /* Opens the vault read-only. Resolves null when there is no vault yet. */
  function openVault() {
    if (!('indexedDB' in window)) return Promise.resolve(null);
    var exists = typeof indexedDB.databases === 'function'
      ? indexedDB.databases().then(function (list) { return list.some(function (d) { return d.name === VAULT_DB; }); }, function () { return true; })
      : Promise.resolve(true);
    return exists.then(function (yes) {
      if (!yes) return null;
      return new Promise(function (resolve) {
        var req;
        try { req = indexedDB.open(VAULT_DB); } catch (e) { resolve(null); return; }
        req.onupgradeneeded = function (e) {
          if (e.oldVersion === 0) { try { req.transaction.abort(); } catch (err) { /* already ending */ } }
        };
        req.onsuccess = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains('assets')) { db.close(); resolve(null); return; }
          resolve(db);
        };
        req.onerror = function () { resolve(null); };
        req.onblocked = function () { resolve(null); };
      });
    });
  }

  function loadVault() {
    return openVault().then(function (db) {
      if (!db) { data.vault = null; return; }
      var stores = ['assets', 'files', 'meta'].filter(function (s) { return db.objectStoreNames.contains(s); });
      return Promise.all([
        idbAll(db, 'assets'),
        stores.indexOf('files') !== -1 ? idbAll(db, 'files') : Promise.resolve([]),
        stores.indexOf('meta') !== -1 ? idbGet(db, 'meta', 'lastBackup') : Promise.resolve(null)
      ]).then(function (r) {
        db.close();
        data.vault = {
          assets: r[0],
          files: r[1].map(function (f) { return { id: f.id, assetId: f.assetId, name: f.name, sha256: f.sha256, role: f.role, hashedAt: f.hashedAt }; }),
          lastBackup: r[2] && typeof r[2].value === 'string' ? r[2].value : null
        };
      });
    }).catch(function () { data.vault = null; });
  }

  /* ---------- status cards ---------- */

  function quireStatus() {
    var q = data.quire;
    var drafts = q ? q.drafts.filter(function (d) { return d && d.origin !== 'sample'; }) : [];
    var overdue = 0, soon = 0;
    drafts.forEach(function (d) {
      var n = daysFromToday(d.due);
      if (n === null) return;
      if (n < 0) overdue += 1; else if (n <= 7) soon += 1;
    });
    var repeats = data.studio && Array.isArray(data.studio.repeats) ? data.studio.repeats : [];
    var repeatsDue = repeats.filter(function (r) { var n = daysFromToday(r.next); return n !== null && n <= 0; }).length;
    var clients = data.studio && Array.isArray(data.studio.clients) ? data.studio.clients.length : 0;
    var lines = [];
    var tone = 'muted', label = 'Nothing saved yet';
    if (drafts.length) {
      lines.push(plural(drafts.length, 'saved invoice'));
      tone = 'ok'; label = 'All on track';
    }
    if (soon) lines.push(plural(soon, 'invoice') + ' due in the next 7 days');
    if (overdue) { lines.push(plural(overdue, 'invoice') + ' past the due date'); tone = 'warn'; label = 'Needs a look'; }
    if (repeatsDue) { lines.push(plural(repeatsDue, 'repeat invoice') + ' ready to make'); tone = 'warn'; label = 'Needs a look'; }
    if (clients) lines.push(plural(clients, 'client') + ' in the address book');
    if (!lines.length) lines.push('Make your first invoice in Quire. It saves in this browser only.');
    var plan = quirePlan();
    return { tone: tone, label: label, lines: lines, foot: 'Plan: ' + (plan === 'pro' ? 'Quire Pro' : plan === 'quire' ? 'Quire' : 'Free') };
  }

  function vaultStatus() {
    var v = data.vault;
    var entries = data.session && Array.isArray(data.session.entries) ? data.session.entries.length : 0;
    if (!v || !v.assets.length) {
      var lines = ['No records in the vault yet.'];
      if (entries) lines.push(plural(entries, 'entry', 'entries') + ' in the Demo evidence log. Opening the vault brings them over.');
      return { tone: entries ? 'warn' : 'muted', label: entries ? 'Ready to move over' : 'Nothing saved yet', lines: lines, foot: 'Fingerprints are made on this device' };
    }
    var out = [plural(v.assets.length, 'record'), plural(v.files.length, 'file') + ' fingerprinted'];
    var ready = v.assets.filter(function (a) { return a.status === 'ready'; }).length;
    if (ready) out.push(plural(ready, 'record') + ' marked ready');
    var tone = 'ok', label = 'Backed up';
    var age = v.lastBackup ? -daysFromToday(String(v.lastBackup).slice(0, 10)) : null;
    if (age === null) { tone = 'warn'; label = 'No backup yet'; out.push('Save a backup file so a cleared browser can\'t lose it.'); }
    else if (age > 30) { tone = 'warn'; label = 'Backup is old'; out.push('Last backup ' + niceDate(String(v.lastBackup)) + '.'); }
    else out.push('Last backup ' + niceDate(String(v.lastBackup)) + '.');
    return { tone: tone, label: label, lines: out, foot: 'Organizing tool, not legal advice' };
  }

  function aiStatus() {
    if (!window.StudioAI) return { tone: 'muted', label: 'Not loaded', lines: ['The AI helper could not load on this page.'], foot: '' };
    var s = window.StudioAI.status();
    var map = { rules: 'Built-in rules', local: 'Free on-device AI', cloud: 'Your own key' };
    return {
      tone: s.tone === 'ok' ? 'ok' : s.tone === 'warn' ? 'warn' : s.tone === 'busy' ? 'busy' : 'muted',
      label: s.label,
      lines: ['Mode: ' + (map[s.mode] || s.mode) + '.', 'One setting for Quire, Enforcement Mode and this page.'],
      foot: 'Change it in Studio settings'
    };
  }

  function card(id, title, st, actions) {
    var box = $(id);
    if (!box) return;
    box.textContent = '';
    box.setAttribute('data-tone', st.tone);
    box.append(
      h('div', { class: 'cc-head' }, [h('h3', { text: title }), h('span', { class: 'cc-light', 'data-tone': st.tone }, [h('span', { class: 'cc-dot', 'aria-hidden': 'true' }), st.label])]),
      h('ul', { class: 'cc-lines' }, st.lines.map(function (l) { return h('li', { text: l }); })),
      st.foot ? h('p', { class: 'cc-foot', text: st.foot }) : null,
      h('div', { class: 'cc-acts' }, actions)
    );
  }

  function link(text, href, ghost) { return h('a', { class: 'btn' + (ghost ? ' ghost' : ''), href: href, text: text }); }

  function paintCards() {
    card('cc-quire', 'Quire invoices', quireStatus(), [link('Open Quire', LINKS.quire), link('Write from notes', LINKS.quire + '#studio-tools', true)]);
    card('cc-vault', 'Evidence vault', vaultStatus(), [link('Open the vault', LINKS.vault), link('Start a search', LINKS.emApp, true)]);
    var settingsBtn = h('button', { type: 'button', class: 'btn', text: 'Studio settings', onclick: function () { if (window.StudioAI) window.StudioAI.openSettings(); } });
    var askBtn = h('button', { type: 'button', class: 'btn ghost', text: 'Ask the studio', onclick: function () { if (assistant) assistant.open(); } });
    card('cc-ai', 'Studio AI', aiStatus(), [settingsBtn, askBtn]);
    var stamp = $('cc-stamp');
    if (stamp) stamp.textContent = 'Read from this browser at ' + new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) + '.';
  }

  /* ---------- global search ---------- */

  function words(q) { return q.toLowerCase().split(/\s+/).filter(Boolean); }
  function hit(hay, ws) { hay = hay.toLowerCase(); return ws.every(function (w) { return hay.indexOf(w) !== -1; }); }

  function money(d) {
    var total = 0;
    (d.items || []).forEach(function (i) { var q = parseFloat(i.qty), r = parseFloat(i.rate); if (isFinite(q) && isFinite(r)) total += q * r; });
    if (!total) return '';
    try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: /^[A-Z]{3}$/.test(d.currency || '') ? d.currency : 'USD' }).format(total) + ' before tax'; }
    catch (e) { return total.toFixed(2); }
  }

  function search(q) {
    var ws = words(q);
    if (!ws.length) return [];
    var out = [];
    var drafts = data.quire ? data.quire.drafts : [];
    drafts.forEach(function (d) {
      var to = d.to || {};
      var hay = [d.number, to.name, to.address, to.contact, d.notes, d.po, (d.items || []).map(function (i) { return i.description; }).join(' ')].join(' ');
      if (!hit(hay, ws)) return;
      var due = daysFromToday(d.due);
      var dueTxt = due === null ? '' : due < 0 ? 'Past due ' + niceDate(d.due) : 'Due ' + niceDate(d.due);
      out.push({ kind: 'Invoice', title: (d.number || 'Invoice') + (to.name ? ' · ' + to.name : ''), sub: [money(d), dueTxt].filter(Boolean).join(' · ') + ' — open Quire, then Drafts', href: LINKS.quire });
    });
    var st = data.studio || {};
    (st.clients || []).forEach(function (c) {
      if (!hit([c.name, c.address, c.contact].join(' '), ws)) return;
      out.push({ kind: 'Client', title: c.name, sub: (c.contact || c.address || 'In the Quire address book').split('\n')[0], href: LINKS.quire + '#studio-tools' });
    });
    (st.repeats || []).forEach(function (r) {
      if (!hit([r.name, r.to && r.to.name].join(' '), ws)) return;
      out.push({ kind: 'Repeat invoice', title: r.name, sub: 'Next ' + niceDate(r.next), href: LINKS.quire + '#studio-tools' });
    });
    var v = data.vault;
    if (v) {
      var byId = {};
      v.assets.forEach(function (a) { byId[a.id] = a; });
      v.assets.forEach(function (a) {
        if (!hit([a.title, a.creator, a.notes, (a.tags || []).join(' ')].join(' '), ws)) return;
        out.push({ kind: 'Vault record', title: a.title || 'Untitled record', sub: [a.creator, a.claimedDate ? 'made ' + niceDate(a.claimedDate) : ''].filter(Boolean).join(' · ') || 'Evidence vault', href: LINKS.vault + '#' + encodeURIComponent(a.id) });
      });
      v.files.forEach(function (f) {
        var fp = (f.sha256 || '').toLowerCase();
        var fpHit = ws.length === 1 && ws[0].length >= 6 && /^[0-9a-f]+$/.test(ws[0]) && fp.indexOf(ws[0]) === 0;
        if (!fpHit && !hit(f.name || '', ws)) return;
        var a = byId[f.assetId];
        out.push({ kind: fpHit ? 'Fingerprint match' : 'Vault file', title: f.name, sub: (a ? 'In "' + (a.title || 'Untitled record') + '" · ' : '') + 'fingerprint ' + fp.slice(0, 12) + '…', href: LINKS.vault + '#' + encodeURIComponent(f.assetId) });
      });
    }
    var entries = data.session && Array.isArray(data.session.entries) ? data.session.entries : [];
    entries.forEach(function (e) {
      if (!e || !hit([e.ref, e.support].join(' '), ws)) return;
      out.push({ kind: 'Evidence log', title: String(e.ref || 'Entry').slice(0, 120), sub: String(e.support || '').slice(0, 120), href: LINKS.emApp });
    });
    Array.prototype.forEach.call(document.querySelectorAll('main article.card, #books article.card, #tools article.card, #help article.card'), function (c) {
      var titleNode = c.querySelector('h3');
      if (!titleNode || !hit(c.textContent, ws)) return;
      var a = c.querySelector('a.btn');
      out.push({ kind: 'On this site', title: titleNode.textContent, sub: (c.querySelector('.price') || {}).textContent || '', href: a ? a.getAttribute('href') : '#' + (c.closest('section') || {}).id });
    });
    return out;
  }

  function paintResults(q) {
    var list = $('cc-results');
    var note = $('cc-count');
    list.textContent = '';
    if (!q.trim()) { note.textContent = 'Searches your invoices, clients, vault records, file names, fingerprints and this site. Everything stays on this device.'; return; }
    var res = search(q);
    note.textContent = res.length ? plural(res.length, 'match', 'matches') + ' for "' + q.trim() + '".' : 'No matches for "' + q.trim() + '" in this browser.';
    res.slice(0, 40).forEach(function (r) {
      list.append(h('li', {}, [h('a', { href: r.href }, [h('span', { class: 'cc-kind', text: r.kind }), h('strong', { text: r.title }), r.sub ? h('span', { class: 'cc-sub', text: r.sub }) : null])]));
    });
    if (res.length > 40) list.append(h('li', { class: 'cc-more', text: 'Showing the first 40. Add another word to narrow it.' }));
  }

  /* ---------- assistant ---------- */

  var assistant = null;
  var TOPICS = [
    { q: 'What can I do here?', keys: ['what', 'do', 'here', 'start', 'help'], a: 'This page is your studio desk. The cards show where your invoices, evidence vault and AI setting stand, read from this browser only. Use the search box to find any invoice, client, vault record or file fingerprint. Tap a card\'s button to jump into the tool.' },
    { q: 'How do I make an invoice from notes?', keys: ['invoice', 'notes', 'bill', 'write'], a: 'Open Quire and go to Studio tools, then Write from notes. Type something like "Bill Acme $150/hr for 12 hours, net 15" and tap Fill the invoice. Check the lines before you send it.' },
    { q: 'How do I protect my work?', keys: ['protect', 'proof', 'evidence', 'vault', 'fingerprint', 'copy'], a: 'Open the evidence vault, start a record for the work, and add your files: drafts, raw files and the final version. Each file gets a SHA-256 fingerprint made on your device. Save a backup file often. This is an organizing tool, not legal advice.' },
    { q: 'Is my data private?', keys: ['private', 'privacy', 'safe', 'upload', 'server', 'data'], a: 'Your invoices and vault records stay in this browser. Nothing is uploaded. The only time anything leaves your device is if you turn on "Your own key" AI, which sends the text of that one request to the AI company you picked.' },
    { q: 'What is the free on-device AI?', keys: ['free', 'local', 'device', 'download', 'offline', 'ai'], a: 'Free on-device AI downloads a small model once (about 250 MB for the small one, about 500 MB for the better one) and then runs offline in your browser. It is slow on older phones. Turn it on in Studio settings. If it can\'t run, the tools fall back to built-in rules.' },
    { q: 'How do I find a file by its fingerprint?', keys: ['find', 'fingerprint', 'hash', 'sha'], a: 'Paste the first 6 or more characters of the fingerprint into the search box on this page. Matching vault files show as "Fingerprint match". To check a file you have, use "Check a file against the vault" inside the vault.' }
  ];

  function workspaceSummary() {
    var q = quireStatus(), v = vaultStatus();
    return 'Quire: ' + q.lines.join('; ') + '. ' + q.foot + '.\nVault: ' + v.lines.join('; ') + '.';
  }

  /* ---------- boot ---------- */

  function cloudAllowed() {
    return quirePlan() === 'pro' || readStr(EM_UNLOCK_KEY) === 'yes';
  }

  function refresh() {
    loadLocal();
    return loadVault().then(function () {
      paintCards();
      var input = $('cc-search');
      if (input) paintResults(input.value);
    });
  }

  function boot() {
    if (!$('studio')) return;
    if (window.StudioAI) {
      window.StudioAI.configure({
        app: 'Black Titanium Studios',
        cloudAllowed: cloudAllowed,
        cloudLockedText: 'Own-key AI comes with Quire Pro or the $9.03 Enforcement Mode unlock. The free on-device AI and built-in rules work for everyone.',
        onChange: paintCards
      });
      var slot = $('cc-ai-slot');
      if (slot) slot.append(window.StudioAI.badge());
      window.StudioAI.onLocalProgress(function () { paintCards(); });
      assistant = window.StudioAI.mountAssistant({
        title: 'Studio assistant',
        intro: 'Hi. I can help you find things across Quire and the evidence vault, or explain how the tools work. Organizing help only, not legal advice.',
        topics: TOPICS,
        getContext: workspaceSummary,
        system: 'You are the assistant on the Black Titanium Studios home page. You help the owner use Quire (invoices) and Enforcement Mode (an evidence organizing tool). You never give legal advice.'
      });
    }
    var input = $('cc-search');
    var form = $('cc-form');
    var timer = null;
    input.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(function () { paintResults(input.value); }, 120); });
    form.addEventListener('submit', function (e) { e.preventDefault(); paintResults(input.value); });
    document.addEventListener('keydown', function (e) {
      if (e.key === '/' && document.activeElement && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); input.focus(); }
    });
    window.addEventListener('storage', refresh);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') refresh(); });
    paintResults('');
    return refresh();
  }

  window.__hubTest = { search: search, quireStatus: quireStatus, vaultStatus: vaultStatus, refresh: refresh, data: data };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
