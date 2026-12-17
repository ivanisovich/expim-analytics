// Запросы для отчётности. SQL лежит в src/sql/*.sql — это те самые запросы, что выполняет приложение.
import { readResource } from './resources.js';
import { ValidationError, isIsoDate, toRub, today } from './util.js';

const sql = (name) => readResource(`src/sql/${name}.sql`);
const SQL = { pnl: sql('pnl'), stock: sql('stock'), ledger: sql('ledger'), sales: sql('sales') };

export const EXPENSE_ARTICLES = ['commission', 'logistics', 'advertising', 'storage', 'other'];
/** Показатель → статьи журнала, из которых он складывается (null — все статьи). */
export const METRIC_ARTICLES = {
  profit: null,
  revenue: ['revenue'],
  cogs: ['cogs'],
  expenses: EXPENSE_ARTICLES,
  commission: ['commission'],
  logistics: ['logistics'],
  advertising: ['advertising'],
  other: ['storage', 'other'],
};

const MONEY = ['revenue', 'cogs', 'commission', 'logistics', 'advertising', 'other', 'profit'];

export function period({ from, to }) {
  const p = { from: from || '0000-01-01', to: to || '9999-12-31' };
  if (!isIsoDate(p.from) && p.from !== '0000-01-01') throw new ValidationError('Некорректная дата начала периода');
  if (!isIsoDate(p.to) && p.to !== '9999-12-31') throw new ValidationError('Некорректная дата конца периода');
  if (p.from > p.to) throw new ValidationError('Начало периода позже его конца');
  return p;
}

// Суммирование в копейках, перевод в рубли и расчёт долей — только на выходе.
function sumRows(rows) {
  const acc = { units: 0 };
  for (const k of MONEY) acc[k] = 0;
  for (const r of rows) {
    acc.units += r.units;
    for (const k of MONEY) acc[k] += r[k];
  }
  return acc;
}
function finalize(k) {
  const expenses = k.commission + k.logistics + k.advertising + k.other;
  const out = { units: k.units, expenses: toRub(expenses) };
  for (const key of MONEY) out[key] = toRub(k[key]);
  out.margin = k.revenue ? (k.profit / k.revenue) * 100 : null; // маржинальность = прибыль / выручка
  out.expense_share = k.revenue ? (expenses / k.revenue) * 100 : null;
  out.cogs_share = k.revenue ? (k.cogs / k.revenue) * 100 : null;
  return out;
}

export function stockOn(db, asOf) {
  if (!isIsoDate(asOf) && asOf !== '9999-12-31') throw new ValidationError('Некорректная дата остатков');
  const lots = db.prepare(SQL.stock).all({ as_of: asOf });
  const byProduct = new Map();
  let qty = 0;
  let value = 0;
  for (const lot of lots) {
    if (lot.qty_left <= 0) continue;
    const lotValue = lot.qty_left * lot.unit_cost;
    qty += lot.qty_left;
    value += lotValue;
    if (!byProduct.has(lot.product_id)) {
      byProduct.set(lot.product_id, { product_id: lot.product_id, name: lot.product_name, qty: 0, value: 0, lots: [] });
    }
    const p = byProduct.get(lot.product_id);
    p.qty += lot.qty_left;
    p.value += lotValue;
    p.lots.push({ ...lot, unit_cost: toRub(lot.unit_cost), value: toRub(lotValue) });
  }
  const products = [...byProduct.values()].map((p) => ({ ...p, value: toRub(p.value) }));
  return { as_of: asOf, qty, value: toRub(value), products };
}

function shortages(db, { from, to }) {
  return db
    .prepare(
      `SELECT a.sale_id, s.sale_date, s.marketplace, m.name AS marketplace_name, p.name AS product_name,
              SUM(a.qty) AS qty
       FROM cogs_allocation AS a
       JOIN sale AS s ON s.id = a.sale_id
       JOIN product AS p ON p.id = s.product_id
       JOIN marketplace AS m ON m.code = s.marketplace
       WHERE a.receipt_id IS NULL AND s.sale_date BETWEEN :from AND :to
       GROUP BY a.sale_id
       HAVING SUM(a.qty) > 0
       ORDER BY s.sale_date`,
    )
    .all({ from, to });
}

export function dashboard(db, params) {
  const { from, to } = period(params);
  const cells = db.prepare(SQL.pnl).all({ from, to });
  const products = db.prepare('SELECT id, sku, name FROM product ORDER BY name').all();
  const marketplaces = db.prepare('SELECT code, name FROM marketplace ORDER BY name').all();
  const stock = stockOn(db, to);
  const stockByProduct = new Map(stock.products.map((p) => [p.product_id, p]));

  const byProduct = products
    .map((p) => {
      const s = stockByProduct.get(p.id);
      return {
        product_id: p.id,
        sku: p.sku,
        name: p.name,
        ...finalize(sumRows(cells.filter((c) => c.product_id === p.id))),
        stock_qty: s?.qty ?? 0,
        stock_value: s?.value ?? 0,
      };
    })
    .filter((r) => r.revenue || r.cogs || r.expenses || r.stock_qty);

  const byMarketplace = marketplaces.map((m) => ({
    marketplace: m.code,
    name: m.name,
    ...finalize(sumRows(cells.filter((c) => c.marketplace === m.code))),
  }));

  return {
    period: { from, to },
    totals: finalize(sumRows(cells)),
    byProduct,
    byMarketplace,
    cells: cells.map((c) => ({ marketplace: c.marketplace, product_id: c.product_id, ...finalize(c) })),
    stock,
    warnings: shortages(db, { from, to }),
  };
}

export function ledger(db, { metric = 'profit', product_id = null, marketplace = null, sale_id = null, ...rest }) {
  if (!(metric in METRIC_ARTICLES)) throw new ValidationError('Неизвестный показатель');
  const { from, to } = sale_id ? period({}) : period(rest);
  const articles = METRIC_ARTICLES[metric];
  const rows = db.prepare(SQL.ledger).all({
    from,
    to,
    articles: articles ? JSON.stringify(articles) : null,
    product_id,
    marketplace,
    sale_id,
  });
  const sum = (filter) => rows.filter(filter).reduce((s, r) => s + r.amount, 0);
  return {
    metric,
    period: { from, to },
    total: toRub(sum(() => true)),
    summary: {
      revenue: toRub(sum((r) => r.article === 'revenue')),
      cogs: toRub(-sum((r) => r.article === 'cogs')),
      expenses: toRub(-sum((r) => EXPENSE_ARTICLES.includes(r.article))),
    },
    entries: rows.map((r) => ({
      ...r,
      amount: toRub(r.amount),
      unit_amount: toRub(r.unit_amount),
      sale_price: toRub(r.sale_price),
    })),
  };
}

export function operations(db, params) {
  const { from, to } = period(params);
  const receipts = db
    .prepare(
      `SELECT r.id, r.doc_date, r.product_id, p.name AS product_name, r.qty, r.unit_cost, r.source,
              r.qty - COALESCE((SELECT SUM(a.qty) FROM cogs_allocation AS a WHERE a.receipt_id = r.id), 0) AS qty_left
       FROM receipt AS r JOIN product AS p ON p.id = r.product_id
       WHERE r.doc_date BETWEEN :from AND :to
       ORDER BY r.doc_date DESC, r.id DESC`,
    )
    .all({ from, to })
    .map((r) => ({ ...r, unit_cost: toRub(r.unit_cost), total: toRub(r.unit_cost * r.qty) }));

  const sales = db
    .prepare(SQL.sales)
    .all({ from, to })
    .map((s) => ({
      ...s,
      unit_price: toRub(s.unit_price),
      revenue: toRub(s.revenue),
      cogs: toRub(s.cogs),
      expenses: toRub(s.expenses),
      profit: toRub(s.profit),
      margin: s.revenue ? (s.profit / s.revenue) * 100 : null,
    }));

  const returns = db
    .prepare(
      `SELECT r.id, r.return_date, r.qty, r.sale_id, r.source, s.sale_date, s.unit_price, m.name AS marketplace_name,
              p.name AS product_name
       FROM sale_return AS r
       JOIN sale AS s ON s.id = r.sale_id
       JOIN product AS p ON p.id = s.product_id
       JOIN marketplace AS m ON m.code = s.marketplace
       WHERE r.return_date BETWEEN :from AND :to
       ORDER BY r.return_date DESC, r.id DESC`,
    )
    .all({ from, to })
    .map((r) => ({ ...r, unit_price: toRub(r.unit_price), total: toRub(r.unit_price * r.qty) }));

  return { receipts, sales, returns };
}

export function meta(db) {
  const bounds = db
    .prepare(
      `SELECT MIN(d) AS min, MAX(d) AS max FROM (
         SELECT doc_date AS d FROM receipt UNION ALL SELECT sale_date FROM sale
         UNION ALL SELECT return_date FROM sale_return UNION ALL SELECT expense_date FROM expense)`,
    )
    .get();
  return {
    products: db.prepare('SELECT id, sku, name FROM product ORDER BY name').all(),
    marketplaces: db.prepare('SELECT code, name FROM marketplace ORDER BY name').all(),
    bounds: { min: bounds.min, max: bounds.max },
    today: today(),
  };
}

export function integrations(db) {
  const links = db
    .prepare(
      `SELECT p.id AS product_id, p.sku, p.name, l.marketplace, l.id_type, l.external_id
       FROM product AS p LEFT JOIN product_mp_link AS l ON l.product_id = p.id
       ORDER BY p.name, l.marketplace, l.id_type`,
    )
    .all();
  const products = new Map();
  for (const l of links) {
    if (!products.has(l.product_id)) products.set(l.product_id, { product_id: l.product_id, sku: l.sku, name: l.name, links: [] });
    if (l.marketplace) products.get(l.product_id).links.push({ marketplace: l.marketplace, id_type: l.id_type, external_id: l.external_id });
  }
  const runs = db.prepare('SELECT * FROM sync_run ORDER BY id DESC LIMIT 12').all();
  const counts = db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM sale WHERE source = 'api') AS api_sales,
              (SELECT COUNT(*) FROM expense WHERE source = 'api') AS api_expenses`,
    )
    .get();
  return { products: [...products.values()], runs, counts };
}
