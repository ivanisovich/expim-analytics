// Маршруты JSON API. Один и тот же код обслуживает HTTP-сервер (server.js)
// и браузерную сборку (web/local-api.js), где запросы не уходят в сеть.
import * as reports from './reports.js';
import * as service from './service.js';
import { loadMock, resetDemo } from './seed.js';
import { adapters, syncMarketplace } from './integrations/sync.js';

const num = (v) => (v == null || v === '' ? null : Number(v));
const periodOf = (q) => ({ from: q.get('from'), to: q.get('to') });

export function createApi(db) {
  const routes = [
    ['GET', /^\/api\/meta$/, () => reports.meta(db)],
    ['GET', /^\/api\/dashboard$/, (q) => reports.dashboard(db, periodOf(q))],
    [
      'GET',
      /^\/api\/ledger$/,
      (q) =>
        reports.ledger(db, {
          ...periodOf(q),
          metric: q.get('metric') || 'profit',
          product_id: num(q.get('product_id')),
          marketplace: q.get('marketplace') || null,
          sale_id: num(q.get('sale_id')),
        }),
    ],
    ['GET', /^\/api\/operations$/, (q) => reports.operations(db, periodOf(q))],
    ['GET', /^\/api\/stock$/, (q) => reports.stockOn(db, q.get('as_of') ?? '')],
    ['GET', /^\/api\/integrations$/, () => reports.integrations(db)],
    ['POST', /^\/api\/receipts$/, (q, body) => service.addReceipt(db, body)],
    ['POST', /^\/api\/sales$/, (q, body) => service.addSale(db, body)],
    ['POST', /^\/api\/returns$/, (q, body) => service.addReturn(db, body)],
    ['DELETE', /^\/api\/(receipts|sales|returns)\/(\d+)$/, (q, body, m) => service.deleteOperation(db, m[1], Number(m[2]))],
    // Имитация вызова API площадок: данные берутся из data/mock-api/*.json
    ['POST', /^\/api\/sync$/, () => Object.keys(adapters).map((code) => syncMarketplace(db, code, loadMock(code)))],
    ['POST', /^\/api\/reset$/, () => resetDemo(db)],
  ];

  /** @returns результат обработчика; бросает ошибку со status (400 — ошибка ввода, 404 — нет метода) */
  return function handle(method, pathname, searchParams, body) {
    for (const [routeMethod, pattern, handler] of routes) {
      const match = pathname.match(pattern);
      if (match && routeMethod === method) return handler(searchParams, body ?? {}, match);
    }
    throw Object.assign(new Error('Метод API не найден'), { status: 404 });
  };
}
