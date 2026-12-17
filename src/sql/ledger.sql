-- Детализация показателя: строки журнала, из которых он сложился.
-- :articles — JSON-массив статей (NULL — все статьи, т.е. прибыль);
-- остальные фильтры необязательны (NULL — без фильтра). Суммы — в копейках.
SELECT
  l.entry_key, l.op_date, l.article, l.amount, l.qty, l.unit_amount,
  l.source_type, l.source_id, l.sale_id, l.receipt_id, l.ext_ref,
  l.marketplace, m.name AS marketplace_name,
  l.product_id,  p.name AS product_name,
  r.doc_date     AS lot_date,
  s.sale_date    AS sale_date,
  s.qty          AS sale_qty,
  s.unit_price   AS sale_price,
  s.external_id  AS sale_ext_id,
  s.source       AS sale_source
FROM v_ledger AS l
LEFT JOIN marketplace AS m ON m.code = l.marketplace
LEFT JOIN product     AS p ON p.id = l.product_id
LEFT JOIN receipt     AS r ON r.id = l.receipt_id
LEFT JOIN sale        AS s ON s.id = l.sale_id
WHERE l.op_date BETWEEN :from AND :to
  AND (:articles    IS NULL OR l.article IN (SELECT value FROM json_each(:articles)))
  AND (:product_id  IS NULL OR l.product_id = :product_id)
  AND (:marketplace IS NULL OR l.marketplace = :marketplace)
  AND (:sale_id     IS NULL OR l.sale_id = :sale_id)
ORDER BY l.op_date, l.sale_id,
         CASE l.article WHEN 'revenue' THEN 0 WHEN 'cogs' THEN 1 ELSE 2 END,
         l.entry_key;
