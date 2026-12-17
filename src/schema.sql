-- Схема прототипа (SQLite). Деньги хранятся в копейках (INTEGER), даты — ISO 'YYYY-MM-DD'.
-- Целевая схема для PostgreSQL с документами, складами и кабинетами — docs/target-schema.sql.

-- ── Справочники ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS marketplace (
  code TEXT PRIMARY KEY,                       -- 'ozon', 'wb', …
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS product (
  id   INTEGER PRIMARY KEY,
  sku  TEXT NOT NULL UNIQUE,                   -- внутренний артикул компании
  name TEXT NOT NULL
);

-- Один товар — разные идентификаторы на разных площадках (Ozon sku/offer_id, WB nmID/баркод)
CREATE TABLE IF NOT EXISTS product_mp_link (
  marketplace TEXT    NOT NULL REFERENCES marketplace(code),
  id_type     TEXT    NOT NULL,                -- 'sku', 'offer_id', 'nm_id', 'barcode'
  external_id TEXT    NOT NULL,
  product_id  INTEGER NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  PRIMARY KEY (marketplace, id_type, external_id)
);

-- ── Первичные операции ───────────────────────────────────────────────────────
-- Поступление. Каждая строка — партия для FIFO.
CREATE TABLE IF NOT EXISTS receipt (
  id         INTEGER PRIMARY KEY,
  doc_date   TEXT    NOT NULL CHECK (doc_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  product_id INTEGER NOT NULL REFERENCES product(id),
  qty        INTEGER NOT NULL CHECK (qty > 0),
  unit_cost  INTEGER NOT NULL CHECK (unit_cost >= 0),        -- копейки за единицу
  source     TEXT    NOT NULL DEFAULT 'manual',             -- 'manual' | 'seed' | '1c' …
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Продажа на площадке. Ключ идемпотентности загрузки — (marketplace, external_id).
CREATE TABLE IF NOT EXISTS sale (
  id           INTEGER PRIMARY KEY,
  marketplace  TEXT    NOT NULL REFERENCES marketplace(code),
  external_id  TEXT,                                        -- Ozon posting_number:sku, WB srid; NULL — ручной ввод
  sale_date    TEXT    NOT NULL CHECK (sale_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  product_id   INTEGER NOT NULL REFERENCES product(id),
  qty          INTEGER NOT NULL CHECK (qty > 0),
  unit_price   INTEGER NOT NULL CHECK (unit_price >= 0),     -- копейки за единицу
  source       TEXT    NOT NULL DEFAULT 'manual',           -- 'manual' | 'api'
  payload_hash TEXT,                                        -- хеш нормализованной записи из API: меняется → обновляем
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT,
  UNIQUE (marketplace, external_id)
);

CREATE TABLE IF NOT EXISTS sale_return (
  id          INTEGER PRIMARY KEY,
  sale_id     INTEGER NOT NULL REFERENCES sale(id) ON DELETE CASCADE,
  return_date TEXT    NOT NULL CHECK (return_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  qty         INTEGER NOT NULL CHECK (qty > 0),
  external_id TEXT,
  source      TEXT    NOT NULL DEFAULT 'manual',
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (sale_id, external_id)
);

-- Расходы площадок: комиссия, логистика, реклама, хранение, прочие удержания.
-- sale_id заполняется, если расход относится к конкретной продаже (в тестовых данных — всегда).
CREATE TABLE IF NOT EXISTS expense (
  id           INTEGER PRIMARY KEY,
  marketplace  TEXT    NOT NULL REFERENCES marketplace(code),
  external_id  TEXT,                                        -- id операции МП; NULL — ручной ввод
  expense_date TEXT    NOT NULL CHECK (expense_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  category     TEXT    NOT NULL CHECK (category IN ('commission', 'logistics', 'advertising', 'storage', 'other')),
  amount       INTEGER NOT NULL,                            -- копейки; расход > 0, возврат удержания < 0
  product_id   INTEGER REFERENCES product(id),
  sale_id      INTEGER REFERENCES sale(id) ON DELETE CASCADE,
  source       TEXT    NOT NULL DEFAULT 'manual',
  payload_hash TEXT,
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT,
  UNIQUE (marketplace, external_id)
);

-- ── Производные данные ───────────────────────────────────────────────────────
-- Результат FIFO: какая партия покрыла какую продажу. Руками не редактируется,
-- полностью пересчитывается из первичных операций (src/service.js → recalculate).
CREATE TABLE IF NOT EXISTS cogs_allocation (
  id         INTEGER PRIMARY KEY,
  sale_id    INTEGER NOT NULL REFERENCES sale(id) ON DELETE CASCADE,
  return_id  INTEGER REFERENCES sale_return(id) ON DELETE CASCADE,  -- заполнен: сторно при возврате
  receipt_id INTEGER REFERENCES receipt(id) ON DELETE CASCADE,      -- NULL: товара не хватило (дефицит)
  product_id INTEGER NOT NULL REFERENCES product(id),
  op_date    TEXT    NOT NULL,                                       -- дата продажи или возврата
  qty        INTEGER NOT NULL,                                       -- > 0 списание, < 0 возврат на склад
  unit_cost  INTEGER                                                 -- копейки; NULL при дефиците
);

-- Журнал загрузок из API площадок
CREATE TABLE IF NOT EXISTS sync_run (
  id         INTEGER PRIMARY KEY,
  source     TEXT    NOT NULL,
  started_at TEXT    NOT NULL DEFAULT (datetime('now')),
  inserted   INTEGER NOT NULL DEFAULT 0,
  updated    INTEGER NOT NULL DEFAULT 0,
  unchanged  INTEGER NOT NULL DEFAULT 0,
  unmapped   INTEGER NOT NULL DEFAULT 0,
  message    TEXT
);

CREATE INDEX IF NOT EXISTS ix_receipt_product_date ON receipt (product_id, doc_date);
CREATE INDEX IF NOT EXISTS ix_sale_date            ON sale (sale_date);
CREATE INDEX IF NOT EXISTS ix_expense_date         ON expense (expense_date);
CREATE INDEX IF NOT EXISTS ix_expense_sale         ON expense (sale_id);
CREATE INDEX IF NOT EXISTS ix_return_sale          ON sale_return (sale_id);
CREATE INDEX IF NOT EXISTS ix_alloc_receipt        ON cogs_allocation (receipt_id, op_date);
CREATE INDEX IF NOT EXISTS ix_alloc_sale           ON cogs_allocation (sale_id);

-- ── Единый журнал финансовых операций ────────────────────────────────────────
-- Каждый показатель отчётности — сумма строк этого журнала с фильтром.
-- Знак — влияние на прибыль: выручка «+», себестоимость и расходы «−».
-- В целевой системе это материализованная таблица ledger_entry (см. docs).
DROP VIEW IF EXISTS v_ledger;
CREATE VIEW v_ledger AS
SELECT 'sale:' || s.id      AS entry_key,
       s.sale_date          AS op_date,
       s.marketplace        AS marketplace,
       s.product_id         AS product_id,
       s.id                 AS sale_id,
       'revenue'            AS article,
       s.qty * s.unit_price AS amount,
       'sale'               AS source_type,
       s.id                 AS source_id,
       s.qty                AS qty,
       s.unit_price         AS unit_amount,
       NULL                 AS receipt_id,
       s.external_id        AS ext_ref
FROM sale AS s
UNION ALL
-- Возврат покупателя уменьшает выручку в периоде возврата
SELECT 'return:' || r.id, r.return_date, s.marketplace, s.product_id, s.id,
       'revenue', -r.qty * s.unit_price, 'return', r.id, -r.qty, s.unit_price, NULL, r.external_id
FROM sale_return AS r
JOIN sale AS s ON s.id = r.sale_id
UNION ALL
-- Себестоимость по FIFO: списание партий (возврат на склад — со знаком «+»)
SELECT 'cogs:' || a.id, a.op_date, s.marketplace, a.product_id, a.sale_id,
       'cogs', -a.qty * a.unit_cost,
       CASE WHEN a.return_id IS NULL THEN 'sale' ELSE 'return' END,
       COALESCE(a.return_id, a.sale_id), a.qty, a.unit_cost, a.receipt_id, NULL
FROM cogs_allocation AS a
JOIN sale AS s ON s.id = a.sale_id
WHERE a.receipt_id IS NOT NULL
UNION ALL
SELECT 'expense:' || e.id, e.expense_date, e.marketplace, e.product_id, e.sale_id,
       e.category, -e.amount, 'expense', e.id, NULL, NULL, NULL, e.external_id
FROM expense AS e;
