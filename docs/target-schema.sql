-- Целевая схема БД (PostgreSQL 15+). Прототип (src/schema.sql, SQLite) — её упрощённое подмножество.
-- Схемы: integration — сырые данные и синхронизации; core — единые данные; reporting — витрины.
-- Новые модули заводят свои схемы (purchasing, wms, opex, ai) и ссылаются на core.

CREATE SCHEMA IF NOT EXISTS integration;
CREATE SCHEMA IF NOT EXISTS core;
CREATE SCHEMA IF NOT EXISTS reporting;

-- ════════════════════════ Справочники ════════════════════════
CREATE TABLE core.legal_entity (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  inn         text UNIQUE,
  tax_regime  text NOT NULL CHECK (tax_regime IN ('usn_income', 'usn_income_expense', 'osno'))
);

CREATE TABLE core.marketplace (
  code text PRIMARY KEY,                      -- 'ozon', 'wb', 'ym', 'site'
  name text NOT NULL
);

-- Кабинет продавца: у компании может быть несколько кабинетов на одной площадке
CREATE TABLE core.mp_account (
  id               bigserial PRIMARY KEY,
  marketplace_code text   NOT NULL REFERENCES core.marketplace,
  legal_entity_id  bigint NOT NULL REFERENCES core.legal_entity,
  name             text   NOT NULL,
  credentials_ref  text   NOT NULL,           -- ссылка на секрет в хранилище секретов, не сам ключ
  is_active        boolean NOT NULL DEFAULT true
);

CREATE TABLE core.product (
  id         bigserial PRIMARY KEY,
  sku        text NOT NULL UNIQUE,            -- внутренний артикул
  name       text NOT NULL,
  parent_id  bigint REFERENCES core.product,  -- модель → вариант (размер, цвет)
  is_bundle  boolean NOT NULL DEFAULT false,  -- комплект: списывается по компонентам
  vat_rate   numeric(5, 2),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE core.bundle_component (
  bundle_id    bigint  NOT NULL REFERENCES core.product,
  component_id bigint  NOT NULL REFERENCES core.product,
  qty          integer NOT NULL CHECK (qty > 0),
  PRIMARY KEY (bundle_id, component_id)
);

-- Один товар — много идентификаторов на площадках; ID может переходить к другому товару (valid_from/valid_to)
CREATE TABLE core.product_listing (
  id            bigserial PRIMARY KEY,
  mp_account_id bigint NOT NULL REFERENCES core.mp_account,
  product_id    bigint NOT NULL REFERENCES core.product,
  id_type       text   NOT NULL,              -- ozon: sku, offer_id, product_id; wb: nm_id, vendor_code, barcode
  external_id   text   NOT NULL,
  valid_from    date   NOT NULL DEFAULT '2000-01-01',
  valid_to      date,
  UNIQUE (mp_account_id, id_type, external_id, valid_from)
);

CREATE TABLE core.warehouse (
  id            bigserial PRIMARY KEY,
  name          text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('own', 'mp_fbo', 'transit')),
  mp_account_id bigint REFERENCES core.mp_account
);

CREATE TABLE core.supplier (
  id       bigserial PRIMARY KEY,
  name     text NOT NULL,
  inn      text,
  currency char(3) NOT NULL DEFAULT 'RUB'
);

-- Статьи управленческого P&L и сопоставление с типами операций площадок
CREATE TABLE core.pnl_article (
  code    text PRIMARY KEY,                   -- revenue, cogs, commission, logistics, advertising, storage, penalty…
  name    text NOT NULL,
  section text NOT NULL CHECK (section IN ('revenue', 'cogs', 'mp_expense', 'opex', 'tax')),
  sort    integer NOT NULL DEFAULT 0
);

CREATE TABLE core.mp_operation_mapping (
  marketplace_code text NOT NULL REFERENCES core.marketplace,
  operation_code   text NOT NULL,             -- код операции/услуги площадки или имя поля отчёта
  article_code     text NOT NULL REFERENCES core.pnl_article,
  PRIMARY KEY (marketplace_code, operation_code)
);

-- ════════════════════════ Интеграции ════════════════════════
CREATE TABLE integration.sync_job (
  id            bigserial PRIMARY KEY,
  mp_account_id bigint NOT NULL REFERENCES core.mp_account,
  stream        text   NOT NULL CHECK (stream IN ('catalog', 'sales', 'returns', 'finance', 'ads')),
  period_from   timestamptz NOT NULL,
  period_to     timestamptz NOT NULL,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'dead')),
  attempts      integer NOT NULL DEFAULT 0,
  stats         jsonb,                        -- inserted / updated / unchanged / unmapped
  error         text,
  started_at    timestamptz,
  finished_at   timestamptz
);
CREATE INDEX ON integration.sync_job (mp_account_id, stream, period_from);

CREATE TABLE integration.sync_cursor (
  mp_account_id bigint NOT NULL REFERENCES core.mp_account,
  stream        text   NOT NULL,
  cursor        text,                         -- курсор пагинации / дата последнего изменения
  covered_to    timestamptz,                  -- до какого момента данные гарантированно загружены
  PRIMARY KEY (mp_account_id, stream)
);

-- Сырые ответы API: неизменяемы, позволяют переразобрать данные без повторного запроса
CREATE TABLE integration.raw_payload (
  id            bigserial PRIMARY KEY,
  sync_job_id   bigint NOT NULL REFERENCES integration.sync_job,
  endpoint      text   NOT NULL,
  request       jsonb  NOT NULL,
  response      jsonb  NOT NULL,
  response_hash text   NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now()
);

-- Сверка полноты: наши суммы против итогов площадки
CREATE TABLE integration.reconciliation (
  id            bigserial PRIMARY KEY,
  mp_account_id bigint NOT NULL REFERENCES core.mp_account,
  period_from   date NOT NULL,
  period_to     date NOT NULL,
  metric        text NOT NULL,                -- 'accruals_total', 'payout_total', 'rows_count'…
  source_value  numeric(16, 2) NOT NULL,
  our_value     numeric(16, 2) NOT NULL,
  status        text NOT NULL CHECK (status IN ('ok', 'mismatch')),
  checked_at    timestamptz NOT NULL DEFAULT now()
);

-- Записи, которые не удалось сопоставить с товаром: очередь для менеджера
CREATE TABLE integration.unmapped_item (
  mp_account_id  bigint NOT NULL REFERENCES core.mp_account,
  id_type        text   NOT NULL,
  external_id    text   NOT NULL,
  first_seen_at  timestamptz NOT NULL DEFAULT now(),
  occurrences    integer NOT NULL DEFAULT 1,
  PRIMARY KEY (mp_account_id, id_type, external_id)
);

-- ════════════════════════ Закупки и партии ════════════════════════
CREATE TABLE core.receipt (
  id              bigserial PRIMARY KEY,
  legal_entity_id bigint NOT NULL REFERENCES core.legal_entity,
  supplier_id     bigint REFERENCES core.supplier,
  warehouse_id    bigint NOT NULL REFERENCES core.warehouse,
  doc_number      text,
  doc_date        date   NOT NULL,
  currency        char(3) NOT NULL DEFAULT 'RUB',
  fx_rate         numeric(18, 6) NOT NULL DEFAULT 1,   -- курс на дату для импортных закупок
  status          text NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted', 'cancelled')),
  external_ref    text,                                -- id документа в 1С
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz
);

CREATE TABLE core.receipt_line (
  id          bigserial PRIMARY KEY,
  receipt_id  bigint  NOT NULL REFERENCES core.receipt ON DELETE CASCADE,
  product_id  bigint  NOT NULL REFERENCES core.product,
  qty         integer NOT NULL CHECK (qty > 0),
  unit_price  numeric(14, 2) NOT NULL,       -- в валюте документа
  landed_cost numeric(14, 2) NOT NULL DEFAULT 0  -- распределённые доставка, таможня, маркировка (на строку)
);

-- Партия — единица FIFO. Источник: поступление, излишек инвентаризации, начальный остаток
CREATE TABLE core.inventory_lot (
  id              bigserial PRIMARY KEY,
  product_id      bigint  NOT NULL REFERENCES core.product,
  source_type     text    NOT NULL CHECK (source_type IN ('receipt', 'surplus', 'opening_balance')),
  receipt_line_id bigint  UNIQUE REFERENCES core.receipt_line,
  lot_date        date    NOT NULL,
  qty_in          integer NOT NULL CHECK (qty_in > 0),
  unit_cost       numeric(14, 4) NOT NULL    -- руб. за шт.: (цена × курс + landed_cost / qty)
);
CREATE INDEX ON core.inventory_lot (product_id, lot_date, id);

-- ════════════════════════ Продажи, возвраты, расходы ════════════════════════
CREATE TABLE core.sale (
  id             bigserial PRIMARY KEY,
  mp_account_id  bigint  NOT NULL REFERENCES core.mp_account,
  external_id    text    NOT NULL,           -- Ozon: posting_number:sku; WB: srid
  sale_date      date    NOT NULL,           -- бизнес-дата, МСК
  sold_at        timestamptz,
  product_id     bigint  NOT NULL REFERENCES core.product,
  warehouse_id   bigint  REFERENCES core.warehouse,
  qty            integer NOT NULL CHECK (qty > 0),
  unit_price     numeric(14, 2) NOT NULL,    -- цена продавца — база выручки
  buyer_price    numeric(14, 2),             -- цена для покупателя (со скидкой площадки), справочно
  status         text    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  raw_payload_id bigint  REFERENCES integration.raw_payload,
  payload_hash   text    NOT NULL,           -- изменилась ли запись при повторной загрузке
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz,
  UNIQUE (mp_account_id, external_id)
);
CREATE INDEX ON core.sale (sale_date);
CREATE INDEX ON core.sale (product_id, sale_date);

CREATE TABLE core.sale_return (
  id             bigserial PRIMARY KEY,
  sale_id        bigint  NOT NULL REFERENCES core.sale,
  external_id    text,
  return_date    date    NOT NULL,
  qty            integer NOT NULL CHECK (qty > 0),
  status         text    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  raw_payload_id bigint  REFERENCES integration.raw_payload,
  UNIQUE (sale_id, external_id)
);

CREATE TABLE core.mp_expense (
  id             bigserial PRIMARY KEY,
  mp_account_id  bigint NOT NULL REFERENCES core.mp_account,
  external_id    text   NOT NULL,            -- id операции площадки (+ код услуги)
  op_date        date   NOT NULL,
  operation_code text   NOT NULL,            -- исходный код площадки, для аудита
  article_code   text   NOT NULL REFERENCES core.pnl_article,
  amount         numeric(14, 2) NOT NULL,    -- расход > 0, возмещение площадкой < 0
  product_id     bigint REFERENCES core.product,
  sale_id        bigint REFERENCES core.sale,
  allocation_rule text,                      -- для расходов без продажи: by_revenue | by_units | by_volume
  raw_payload_id bigint REFERENCES integration.raw_payload,
  payload_hash   text   NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz,
  UNIQUE (mp_account_id, external_id)
);
CREATE INDEX ON core.mp_expense (op_date);
CREATE INDEX ON core.mp_expense (sale_id);

-- ════════════════════════ Производные данные ════════════════════════
CREATE TABLE core.calc_run (
  id                bigserial PRIMARY KEY,
  kind              text NOT NULL,           -- 'fifo', 'ledger', 'marts'
  algorithm_version text NOT NULL,           -- версия алгоритма: для теневого сравнения и аудита
  started_at        timestamptz NOT NULL DEFAULT now(),
  finished_at       timestamptz,
  status            text NOT NULL DEFAULT 'running'
);

-- Очередь пересчёта: с какой даты пересчитать FIFO по товару (хранится минимальная дата)
-- INSERT … ON CONFLICT (product_id) DO UPDATE SET from_date = LEAST(recalc_queue.from_date, EXCLUDED.from_date)
CREATE TABLE core.recalc_queue (
  product_id  bigint PRIMARY KEY REFERENCES core.product,
  from_date   date   NOT NULL,
  reason      text,
  enqueued_at timestamptz NOT NULL DEFAULT now()
);

-- Результат FIFO: какая партия покрыла какую продажу/возврат/списание
CREATE TABLE core.cost_allocation (
  id             bigserial PRIMARY KEY,
  product_id     bigint  NOT NULL REFERENCES core.product,
  lot_id         bigint  REFERENCES core.inventory_lot,   -- NULL: товара не хватило (дефицит)
  sale_id        bigint  REFERENCES core.sale,
  sale_return_id bigint  REFERENCES core.sale_return,     -- заполнен: возврат на склад (qty < 0)
  write_off_id   bigint,                                  -- списание брака/потерь (модуль склада)
  op_date        date    NOT NULL,
  qty            integer NOT NULL,
  unit_cost      numeric(14, 4),
  calc_run_id    bigint  NOT NULL REFERENCES core.calc_run,
  CHECK (num_nonnulls(sale_id, write_off_id) = 1)
);
CREATE INDEX ON core.cost_allocation (product_id, op_date);
CREATE INDEX ON core.cost_allocation (lot_id, op_date);
CREATE INDEX ON core.cost_allocation (sale_id);

-- Единый журнал финансовых операций. Показатель отчёта = сумма проводок с фильтром.
CREATE TABLE core.ledger_entry (
  id              bigserial,
  entry_date      date    NOT NULL,
  legal_entity_id bigint  NOT NULL,
  mp_account_id   bigint,
  product_id      bigint,
  sale_id         bigint,
  article_code    text    NOT NULL REFERENCES core.pnl_article,
  amount          numeric(16, 2) NOT NULL,   -- знак = влияние на прибыль
  qty             integer,
  source_type     text    NOT NULL,          -- sale | sale_return | cost_allocation | mp_expense | opex | adjustment
  source_id       bigint  NOT NULL,
  calc_run_id     bigint  NOT NULL,
  PRIMARY KEY (id, entry_date)
) PARTITION BY RANGE (entry_date);
CREATE TABLE core.ledger_entry_2026_12 PARTITION OF core.ledger_entry FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');
CREATE TABLE core.ledger_entry_default PARTITION OF core.ledger_entry DEFAULT;
CREATE INDEX ON core.ledger_entry (entry_date, article_code);
CREATE INDEX ON core.ledger_entry (product_id, entry_date);
CREATE INDEX ON core.ledger_entry (source_type, source_id);

-- Закрытые периоды: изменения в них проводятся корректировками в открытом периоде
CREATE TABLE core.period_lock (
  legal_entity_id bigint NOT NULL REFERENCES core.legal_entity,
  period_month    date   NOT NULL,           -- первое число месяца
  closed_at       timestamptz NOT NULL DEFAULT now(),
  closed_by       text   NOT NULL,
  PRIMARY KEY (legal_entity_id, period_month)
);

-- Outbox: доменные события для модулей (публикуются после фиксации транзакции)
CREATE TABLE core.outbox_event (
  id             bigserial PRIMARY KEY,
  topic          text  NOT NULL,             -- sale.upserted, receipt.posted, ledger.recalculated, period.closed
  aggregate_type text  NOT NULL,
  aggregate_id   bigint NOT NULL,
  payload        jsonb NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz
);
CREATE INDEX ON core.outbox_event (published_at) WHERE published_at IS NULL;

CREATE TABLE core.audit_log (
  id         bigserial PRIMARY KEY,
  entity     text   NOT NULL,
  entity_id  bigint NOT NULL,
  action     text   NOT NULL,                -- insert | update | cancel | reopen_period
  old_value  jsonb,
  new_value  jsonb,
  actor      text   NOT NULL,                -- пользователь или 'sync:ozon:<account>'
  occurred_at timestamptz NOT NULL DEFAULT now()
);

-- ════════════════════════ Витрины ════════════════════════
-- P&L по дням: отчёт за год — это сумма ~365 × товары строк, а не пересчёт всей истории.
-- Обновляется инкрементально по затронутым (товар, дата) после пересчёта журнала.
CREATE TABLE reporting.daily_pnl (
  day            date   NOT NULL,
  mp_account_id  bigint,
  product_id     bigint,
  article_code   text   NOT NULL,
  amount         numeric(16, 2) NOT NULL,
  qty            integer NOT NULL DEFAULT 0,
  UNIQUE NULLS NOT DISTINCT (day, mp_account_id, product_id, article_code)
);

CREATE TABLE reporting.daily_stock (
  day        date   NOT NULL,
  product_id bigint NOT NULL,
  qty        integer NOT NULL,
  value      numeric(16, 2) NOT NULL,
  PRIMARY KEY (day, product_id)
);

-- Пример: P&L за период по площадкам и товарам из витрины
-- SELECT a.marketplace_code, p.name,
--        SUM(d.amount) FILTER (WHERE d.article_code = 'revenue')                          AS revenue,
--       -SUM(d.amount) FILTER (WHERE d.article_code = 'cogs')                             AS cogs,
--       -SUM(d.amount) FILTER (WHERE pa.section = 'mp_expense')                           AS mp_expenses,
--        SUM(d.amount)                                                                    AS profit,
--        ROUND(100 * SUM(d.amount) / NULLIF(SUM(d.amount) FILTER (WHERE d.article_code = 'revenue'), 0), 1) AS margin_pct
-- FROM reporting.daily_pnl d
-- JOIN core.pnl_article pa ON pa.code = d.article_code
-- JOIN core.mp_account a   ON a.id = d.mp_account_id
-- JOIN core.product p      ON p.id = d.product_id
-- WHERE d.day BETWEEN :from AND :to
-- GROUP BY a.marketplace_code, p.name
-- ORDER BY profit DESC;
