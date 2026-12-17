-- Отчёт о прибылях и убытках за период в разрезе «площадка × товар».
-- Источник — единый журнал финансовых операций v_ledger: выручка, возвраты,
-- себестоимость по FIFO, расходы площадок. Итоги по товарам, площадкам и
-- компании получаются суммированием этих ячеек, поэтому всегда сходятся.
-- Суммы — в копейках. Параметры: :from, :to (YYYY-MM-DD, включительно).
SELECT
  l.marketplace                                                               AS marketplace,
  l.product_id                                                                AS product_id,
  SUM(CASE WHEN l.article = 'revenue' THEN l.qty ELSE 0 END)                  AS units,
  SUM(CASE WHEN l.article = 'revenue' THEN l.amount ELSE 0 END)               AS revenue,
  -SUM(CASE WHEN l.article = 'cogs' THEN l.amount ELSE 0 END)                 AS cogs,
  -SUM(CASE WHEN l.article = 'commission' THEN l.amount ELSE 0 END)           AS commission,
  -SUM(CASE WHEN l.article = 'logistics' THEN l.amount ELSE 0 END)            AS logistics,
  -SUM(CASE WHEN l.article = 'advertising' THEN l.amount ELSE 0 END)          AS advertising,
  -SUM(CASE WHEN l.article IN ('storage', 'other') THEN l.amount ELSE 0 END)  AS other,
  SUM(l.amount)                                                               AS profit
FROM v_ledger AS l
WHERE l.op_date BETWEEN :from AND :to
GROUP BY l.marketplace, l.product_id
ORDER BY l.marketplace, l.product_id;
