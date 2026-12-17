// Загрузка тестовых данных задания: справочник, поступления, затем «синхронизация» с имитацией API площадок.
import { tx } from './db.js';
import { syncMarketplace } from './integrations/sync.js';
import { readResource } from './resources.js';
import { toKop } from './util.js';

const readJson = (rel) => JSON.parse(readResource(`data/${rel}`));

/** Имитация вызова API площадки: читает data/mock-api/<code>.json. */
export const loadMock = (code) => readJson(`mock-api/${code}.json`);

export function resetDemo(db) {
  return tx(db, () => {
    db.exec(`
      DELETE FROM cogs_allocation; DELETE FROM expense; DELETE FROM sale_return; DELETE FROM sale;
      DELETE FROM receipt; DELETE FROM product_mp_link; DELETE FROM product; DELETE FROM marketplace;
      DELETE FROM sync_run;
    `);

    const catalog = readJson('catalog.json');
    const insertMp = db.prepare('INSERT INTO marketplace (code, name) VALUES (?, ?)');
    for (const m of catalog.marketplaces) insertMp.run(m.code, m.name);

    const insertProduct = db.prepare('INSERT INTO product (sku, name) VALUES (?, ?)');
    const insertLink = db.prepare(
      'INSERT INTO product_mp_link (marketplace, id_type, external_id, product_id) VALUES (?, ?, ?, ?)',
    );
    const productIdBySku = new Map();
    for (const p of catalog.products) {
      const id = Number(insertProduct.run(p.sku, p.name).lastInsertRowid);
      productIdBySku.set(p.sku, id);
      for (const l of p.links) insertLink.run(l.marketplace, l.id_type, l.external_id, id);
    }

    const insertReceipt = db.prepare(
      `INSERT INTO receipt (doc_date, product_id, qty, unit_cost, source) VALUES (?, ?, ?, ?, 'seed')`,
    );
    for (const r of readJson('receipts.json').receipts) {
      insertReceipt.run(r.date, productIdBySku.get(r.sku), r.qty, toKop(r.unit_cost));
    }

    return catalog.marketplaces.map((m) => syncMarketplace(db, m.code, loadMock(m.code)));
  });
}
