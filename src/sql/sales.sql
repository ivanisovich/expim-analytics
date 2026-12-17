-- Продажи за период с финансовым результатом каждой продажи (с учётом её возвратов).
SELECT
  s.id, s.sale_date, s.marketplace, m.name AS marketplace_name,
  s.product_id, p.name AS product_name, s.qty, s.unit_price, s.source, s.external_id,
  COALESCE((SELECT SUM(r.qty) FROM sale_return AS r WHERE r.sale_id = s.id), 0)                         AS returned_qty,
  COALESCE(SUM(CASE WHEN l.article = 'revenue' THEN l.amount END), 0)                                     AS revenue,
  -COALESCE(SUM(CASE WHEN l.article = 'cogs' THEN l.amount END), 0)                                       AS cogs,
  -COALESCE(SUM(CASE WHEN l.article NOT IN ('revenue', 'cogs') THEN l.amount END), 0)                     AS expenses,
  COALESCE(SUM(l.amount), 0)                                                                              AS profit,
  COALESCE((SELECT SUM(a.qty) FROM cogs_allocation AS a WHERE a.sale_id = s.id AND a.receipt_id IS NULL), 0) AS shortage_qty
FROM sale AS s
JOIN product     AS p ON p.id = s.product_id
JOIN marketplace AS m ON m.code = s.marketplace
LEFT JOIN v_ledger AS l ON l.sale_id = s.id
WHERE s.sale_date BETWEEN :from AND :to
GROUP BY s.id
ORDER BY s.sale_date DESC, s.id DESC;
