-- Товарные остатки на дату по партиям: сколько осталось от каждого поступления
-- после FIFO-списаний (и возвратов) по эту дату включительно и сколько это стоит.
-- Параметр: :as_of (YYYY-MM-DD). Суммы — в копейках.
SELECT
  r.id                                  AS receipt_id,
  r.doc_date                            AS doc_date,
  r.product_id                          AS product_id,
  p.name                                AS product_name,
  r.unit_cost                           AS unit_cost,
  r.qty                                 AS qty_in,
  r.qty - COALESCE(SUM(a.qty), 0)       AS qty_left
FROM receipt AS r
JOIN product AS p ON p.id = r.product_id
LEFT JOIN cogs_allocation AS a
       ON a.receipt_id = r.id
      AND a.op_date <= :as_of
WHERE r.doc_date <= :as_of
GROUP BY r.id
ORDER BY p.name, r.doc_date, r.id;
