/**
 * COMPRAS — API intermédia (Google Apps Script Web App)
 * ------------------------------------------------------------
 * Corre com a conta do Pedro ("Executar como: Eu").
 * Único ponto que escreve no database.json → escritas em fila (LockService),
 * fusão campo a campo por timestamp, importação repetível do Notion.
 *
 * Propriedades do script (Definições do projeto → Propriedades do script):
 *   APP_KEY        → gerada por setup(); partilhada com a app
 *   NOTION_TOKEN   → token da integração interna do Notion (só para importar)
 *   FOLDER_ID / IMG_FOLDER_ID / BACKUP_FOLDER_ID / DB_FILE_ID → criadas por setup()
 */

const NOTION_VERSION = '2025-09-03';
const DS_ITEMS  = '3e29656f-3e1c-80c6-875b-000b3020995d'; // Gestão de compras
const DS_PRECOS = '3e39656f-3e1c-80de-a1fa-000bd872200f'; // Histórico de preços
const FIELDS = ['nome', 'categorias', 'un', 'stock', 'aComprar', 'noCarrinho', 'precoBase', 'notas', 'foto', 'deleted'];
const NOTION_FIELDS = ['nome', 'categorias', 'un', 'stock', 'aComprar', 'noCarrinho', 'precoBase', 'deleted'];
const ITEMS_PER_IMPORT = 20;   // páginas do Notion por chamada (inclui download de fotos)
const P = PropertiesService.getScriptProperties();

/* ============================================================
 * 1. INSTALAÇÃO — executar UMA vez à mão no editor
 * ============================================================ */
function setup() {
  let folder;
  const fid = P.getProperty('FOLDER_ID');
  if (fid) folder = DriveApp.getFolderById(fid);
  else { folder = DriveApp.createFolder('Compras App'); P.setProperty('FOLDER_ID', folder.getId()); }

  const sub = (name, prop) => {
    if (P.getProperty(prop)) return;
    const it = folder.getFoldersByName(name);
    const f = it.hasNext() ? it.next() : folder.createFolder(name);
    P.setProperty(prop, f.getId());
  };
  sub('imagens', 'IMG_FOLDER_ID');
  sub('backups', 'BACKUP_FOLDER_ID');

  if (!P.getProperty('DB_FILE_ID')) {
    const db = { schema: 1, rev: 0, createdAt: new Date().toISOString(), categorias: [], items: {} };
    const f = folder.createFile('database.json', JSON.stringify(db), 'application/json');
    P.setProperty('DB_FILE_ID', f.getId());
  }
  if (!P.getProperty('APP_KEY')) P.setProperty('APP_KEY', Utilities.getUuid().replace(/-/g, ''));

  // Força o pedido de autorização para pedidos externos (Notion) já nesta execução
  try { UrlFetchApp.fetch('https://api.notion.com/v1', { muteHttpExceptions: true }); } catch (e) {}

  Logger.log('Pasta no Drive: ' + folder.getUrl());
  Logger.log('APP_KEY (copia para a app): ' + P.getProperty('APP_KEY'));
}

/** Acionador diário (opcional, recomendado): cópia do database.json, mantém 30 */
function backupDiario() {
  const folder = DriveApp.getFolderById(P.getProperty('BACKUP_FOLDER_ID'));
  const stamp = Utilities.formatDate(new Date(), 'Europe/Lisbon', 'yyyy-MM-dd');
  dbFile_().makeCopy('database_' + stamp + '.json', folder);
  const files = [];
  const it = folder.getFiles();
  while (it.hasNext()) files.push(it.next());
  files.sort((a, b) => b.getDateCreated() - a.getDateCreated());
  files.slice(30).forEach(f => f.setTrashed(true));
}

/* ============================================================
 * 2. ENDPOINTS
 * Pedidos chegam como POST text/plain (evita o preflight CORS,
 * que o Apps Script não suporta). A chave vai no corpo.
 * ============================================================ */
function doGet() {
  return json_({ ok: true, app: 'compras', schema: 1 });
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); }
  catch (err) { return json_({ ok: false, error: 'Pedido inválido' }); }

  if (!req.key || req.key !== P.getProperty('APP_KEY')) return json_({ ok: false, error: 'Chave inválida' });

  try {
    switch (req.action) {
      case 'sync':         return json_(withLock_(() => sync_(req)));
      case 'uploadImage':  return json_(uploadImage_(req));
      case 'getImages':    return json_(getImages_(req));
      case 'importNotion': return json_(withLock_(() => importNotion_(req)));
      case 'setImportDone': return json_(withLock_(() => setImportDone_(req)));
      default:             return json_({ ok: false, error: 'Ação desconhecida: ' + req.action });
    }
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

/* ---------- sync: aplica operações e devolve o que mudou ---------- */
function sync_(req) {
  const db = loadDb_();
  let changed = false;
  (req.ops || []).forEach(op => { if (applyOp_(db, op)) changed = true; });
  if (changed) saveDb_(db);

  const since = Number(req.sinceRev) || 0;
  const items = [];
  Object.keys(db.items).forEach(id => { const it = db.items[id]; if ((it._rev || 0) > since) items.push(it); });
  return { ok: true, rev: db.rev, full: since === 0, items: items, categorias: db.categorias, settings: settings_(db), serverTime: new Date().toISOString() };
}

/* ---------- definições partilhadas pelos dispositivos ---------- */
function settings_(db) {
  const s = db.settings || {};
  return { importDone: !!(s.importDone && s.importDone.v), importDoneAt: (s.importDone && s.importDone.ts) || null, importDoneBy: (s.importDone && s.importDone.by) || '' };
}

/** Marca (done=true) ou limpa (done=false) a importação do Notion como concluída */
function setImportDone_(req) {
  const db = loadDb_();
  if (!db.settings) db.settings = {};
  db.settings.importDone = { v: req.done === true, ts: new Date().toISOString(), by: String(req.by || '').slice(0, 60) };
  saveDb_(db);
  return { ok: true, settings: settings_(db) };
}

/**
 * Operações (idempotentes — reenviar a mesma op não estraga nada):
 *  {t:'upsert', id, f:{campo:valor}, ts, by}  → last-write-wins POR CAMPO
 *  {t:'price',  id, v, pid, ts, by}           → acrescenta ao histórico (sem conflitos)
 *  {t:'priceFix', id, pid, v, ts}             → corrige o valor de um preço já registado
 *  {t:'priceDel', id, pid, ts}                → apaga um preço (guarda pid em pDel para não ressuscitar)
 */
function applyOp_(db, op) {
  if (!op || !op.id || !op.ts) return false;
  let it = db.items[op.id];
  let touched = false;
  if (!it) { it = db.items[op.id] = { id: op.id, precos: [], _ts: {}, _rev: 0, createdAt: op.ts }; touched = true; }
  if (!it._ts) it._ts = {};
  if (!it.precos) it.precos = [];

  if (op.t === 'upsert') {
    Object.keys(op.f || {}).forEach(k => {
      if (FIELDS.indexOf(k) < 0) return;
      if (op.ts >= (it._ts[k] || '')) {
        if (k === 'foto') trashOldPhoto_(it.foto, op.f.foto);
        it[k] = op.f[k];
        it._ts[k] = op.ts;
        touched = true;
      }
    });
  } else if (op.t === 'price') {
    const v = Number(op.v);
    if (!isNaN(v) && !it.precos.some(p => p.id === op.pid) && (it.pDel || []).indexOf(op.pid) < 0) {
      it.precos.push({ id: op.pid, v: v, d: op.ts, by: op.by || '' });
      it.precos.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
      touched = true;
    }
  } else if (op.t === 'priceFix') {
    const p = it.precos.filter(p => p.id === op.pid)[0];
    const v = Number(op.v);
    if (p && !isNaN(v) && op.ts >= (p.ets || '') && p.v !== v) { p.v = v; p.ets = op.ts; touched = true; }
  } else if (op.t === 'priceDel') {
    if (!it.pDel) it.pDel = [];
    if (it.pDel.indexOf(op.pid) < 0) {
      it.pDel.push(op.pid);
      it.precos = it.precos.filter(p => p.id !== op.pid);
      touched = true;
    }
  }
  if (touched) bump_(db, it, op.ts, op.by);
  return touched;
}

function bump_(db, it, ts, by) {
  db.rev = (db.rev || 0) + 1;
  it._rev = db.rev;
  if (!it.updatedAt || ts > it.updatedAt) it.updatedAt = ts;
  it.updatedBy = by || '';
}

/* ---------- imagens ---------- */
function uploadImage_(req) {
  if (!req.b64) throw new Error('Imagem em falta');
  const bytes = Utilities.base64Decode(req.b64);
  if (bytes.length > 8 * 1024 * 1024) throw new Error('Imagem demasiado grande (>8 MB)');
  const mime = /^image\/(webp|jpeg|png)$/.test(req.mime) ? req.mime : 'image/jpeg';
  const ext = mime.split('/')[1].replace('jpeg', 'jpg');
  const base = String(req.name || 'img').replace(/[^\w-]/g, '').slice(0, 60) || 'img';
  const f = imgFolder_().createFile(Utilities.newBlob(bytes, mime, base + '_' + Date.now() + '.' + ext));
  return { ok: true, fileId: f.getId() };
}

function getImages_(req) {
  const folderId = P.getProperty('IMG_FOLDER_ID');
  const out = [];
  (req.ids || []).slice(0, 10).forEach(id => {
    try {
      const file = DriveApp.getFileById(id);
      if (!isInFolder_(file, folderId)) throw new Error('Fora da pasta de imagens');
      const b = file.getBlob();
      out.push({ id: id, mime: b.getContentType(), b64: Utilities.base64Encode(b.getBytes()) });
    } catch (e) {
      out.push({ id: id, error: String(e.message || e) });
    }
  });
  return { ok: true, images: out };
}

function trashOldPhoto_(oldFoto, newFoto) {
  const oldId = oldFoto && oldFoto.fileId;
  const newId = newFoto && newFoto.fileId;
  if (!oldId || oldId === newId) return;
  try {
    const f = DriveApp.getFileById(oldId);
    if (isInFolder_(f, P.getProperty('IMG_FOLDER_ID'))) f.setTrashed(true);
  } catch (e) {}
}

function isInFolder_(file, folderId) {
  const it = file.getParents();
  while (it.hasNext()) if (it.next().getId() === folderId) return true;
  return false;
}

/* ============================================================
 * 3. IMPORTAÇÃO DO NOTION (repetível)
 * ------------------------------------------------------------
 * Fusão a 3 vias por campo:
 *   _n[campo] = valor que veio do Notion na última importação.
 *   Só se aplica um campo do Notion se ELE mudou no Notion desde a
 *   última importação E a edição no Notion é mais recente do que a
 *   última edição desse campo na app.
 * Assim uma alteração na app não é apagada por uma importação
 * posterior de um artigo em que só mexeste noutro campo no Notion.
 * ============================================================ */
function importNotion_(req) {
  const db0 = loadDb_();
  if (db0.settings && db0.settings.importDone && db0.settings.importDone.v)
    throw new Error('Importação do Notion desativada: foi dada como concluída. Para voltar a importar, usa ⚙ › Reativar importação.');
  const token = P.getProperty('NOTION_TOKEN');
  if (!token) throw new Error('Falta a propriedade NOTION_TOKEN no Apps Script');
  const phase = req.phase === 'precos' ? 'precos' : 'items';
  const db = db0;
  const stats = { criados: 0, atualizados: 0, fotos: 0, precos: 0, removidos: 0, ignorados: 0 };

  if (phase === 'items' && !req.cursor) {
    db._importRun = Utilities.getUuid();
    const schema = notion_(token, 'get', '/data_sources/' + DS_ITEMS);
    const cat = schema.properties && schema.properties['Categoria'];
    if (cat && cat.multi_select) db.categorias = cat.multi_select.options.map(o => o.name);
  }

  const res = notion_(token, 'post', '/data_sources/' + (phase === 'items' ? DS_ITEMS : DS_PRECOS) + '/query',
    Object.assign({ page_size: phase === 'items' ? ITEMS_PER_IMPORT : 100 }, req.cursor ? { start_cursor: req.cursor } : {}));

  if (phase === 'items') res.results.forEach(pg => importItem_(db, pg, stats));
  else res.results.forEach(pg => importPreco_(db, pg, stats));

  const next = res.has_more ? res.next_cursor : null;

  // Fim da fase de artigos: o que não apareceu foi apagado no Notion
  if (phase === 'items' && !next && db._importRun) {
    const now = new Date().toISOString();
    Object.keys(db.items).forEach(id => {
      const it = db.items[id];
      if (it.notionId && it._seen !== db._importRun && !it.deleted) {
        it.deleted = true; it._ts.deleted = now; bump_(db, it, now, 'notion'); stats.removidos++;
      }
    });
  }

  saveDb_(db);
  return { ok: true, phase: phase, next: next, stats: stats, rev: db.rev };
}

function importItem_(db, pg, stats) {
  const nid = pg.id.replace(/-/g, '');
  const p = pg.properties || {};
  const lt = pg.last_edited_time;
  let it = db.items[nid];
  const isNew = !it;
  if (isNew) it = db.items[nid] = { id: nid, notionId: nid, precos: [], _ts: {}, _n: {}, _rev: 0, createdAt: pg.created_time };
  if (!it._n) it._n = {};
  if (!it._ts) it._ts = {};
  it.notionId = nid;
  it._seen = db._importRun;

  const precoBase = num_(p['Preço actual']) != null ? num_(p['Preço actual']) : num_(p['Preço']);
  const vals = {
    nome: txt_(p['Artigo']),
    categorias: ((p['Categoria'] && p['Categoria'].multi_select) || []).map(o => o.name),
    un: txt_(p['Un']),
    stock: num_(p['Stock']) || 0,
    aComprar: num_(p['A comprar']) || 0,
    noCarrinho: !!(p[' '] && p[' '].checkbox),
    precoBase: precoBase,
    deleted: !!(pg.in_trash || pg.archived)
  };

  let touched = isNew;
  NOTION_FIELDS.forEach(k => {
    const v = vals[k];
    const s = JSON.stringify(v);
    const notionChanged = isNew || JSON.stringify(it._n[k]) !== s;
    if (notionChanged && lt >= (it._ts[k] || '')) {
      if (JSON.stringify(it[k]) !== s) { it[k] = v; touched = true; }
      it._ts[k] = lt;
    }
    it._n[k] = v;
  });

  // Foto: só descarrega se o anexo mudou no Notion
  const files = (p['Foto'] && p['Foto'].files) || [];
  if (files.length) {
    const f0 = files[0];
    const url = f0.type === 'external' ? f0.external.url : f0.file.url;
    const key = url.split('?')[0];
    if (key !== it._n.fotoKey && lt >= (it._ts.foto || '')) {
      try {
        const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
        if (r.getResponseCode() === 200) {
          const blob = r.getBlob();
          const mime = blob.getContentType() || 'image/png';
          const ext = (mime.split('/')[1] || 'png').replace('jpeg', 'jpg');
          const file = imgFolder_().createFile(blob.setName(nid + '_notion.' + ext));
          trashOldPhoto_(it.foto, { fileId: file.getId() });
          it.foto = { fileId: file.getId() };
          it._ts.foto = lt;
          it._n.fotoKey = key;
          touched = true;
          stats.fotos++;
        }
      } catch (e) { /* foto falhou: tenta na próxima importação */ }
    }
  }

  if (touched) { bump_(db, it, lt, 'notion'); isNew ? stats.criados++ : stats.atualizados++; }
  else stats.ignorados++;
}

function importPreco_(db, pg, stats) {
  const p = pg.properties || {};
  const v = num_(p['Preço actualizado']);
  const rel = (p['Gestão de compras'] && p['Gestão de compras'].relation) || [];
  if (v == null || !rel.length) return;
  const pid = 'n' + pg.id.replace(/-/g, '');
  rel.forEach(r => {
    const it = db.items[r.id.replace(/-/g, '')];
    if (!it) return;
    if (!it.precos) it.precos = [];
    if (it.precos.some(x => x.id === pid)) return;
    it.precos.push({ id: pid, v: v, d: pg.created_time, by: 'notion' });
    it.precos.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
    bump_(db, it, pg.created_time, 'notion');
    stats.precos++;
  });
}

/* ============================================================
 * 4. UTILITÁRIOS
 * ============================================================ */
function notion_(token, method, path, body) {
  const opt = {
    method: method,
    headers: { Authorization: 'Bearer ' + token, 'Notion-Version': NOTION_VERSION },
    muteHttpExceptions: true
  };
  if (body) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(body); }
  const r = UrlFetchApp.fetch('https://api.notion.com/v1' + path, opt);
  const code = r.getResponseCode();
  if (code !== 200) throw new Error('Notion ' + code + ': ' + r.getContentText().slice(0, 300));
  return JSON.parse(r.getContentText());
}

function txt_(prop) {
  if (!prop) return '';
  const arr = prop.title || prop.rich_text || [];
  return arr.map(t => t.plain_text).join('').trim();
}

function num_(prop) {
  if (!prop) return null;
  if (prop.type === 'number') return prop.number;
  if (prop.type === 'formula' && prop.formula && prop.formula.type === 'number') return prop.formula.number;
  return null;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw new Error('Servidor ocupado — tenta de novo daqui a pouco');
  try { return fn(); } finally { lock.releaseLock(); }
}

function dbFile_()    { return DriveApp.getFileById(P.getProperty('DB_FILE_ID')); }
function imgFolder_() { return DriveApp.getFolderById(P.getProperty('IMG_FOLDER_ID')); }
function loadDb_()    { return JSON.parse(dbFile_().getBlob().getDataAsString('UTF-8')); }
function saveDb_(db)  { db.updatedAt = new Date().toISOString(); dbFile_().setContent(JSON.stringify(db)); }
function json_(o)     { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
