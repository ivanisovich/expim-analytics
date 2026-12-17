// Интерфейс прототипа: ванильный JS, без сборки. Все расчёты — на сервере (SQL + FIFO),
// здесь только отображение, фильтры и формы.

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ── Форматирование ─────────────────────────────────────────────────────────
const nf = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const MINUS = '−';
const round2 = (v) => Math.round(v * 100) / 100;
const money = (v) => (v == null ? '—' : `${round2(v) < 0 ? MINUS : ''}${nf.format(Math.abs(round2(v)))} ₽`);
const signed = (v) => `${round2(v) > 0 ? '+' : round2(v) < 0 ? MINUS : ''}${nf.format(Math.abs(round2(v)))} ₽`;
const pct = (v) => (v == null || !Number.isFinite(v) ? '—' : `${v < 0 ? MINUS : ''}${Math.abs(v).toFixed(1).replace('.', ',')}%`);
const dmy = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '');
const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '');
const units = (n) => `${nf.format(n)} шт.`;
const empty = (text) => `<div class="empty">${text}</div>`;

const ARTICLE = {
  revenue: 'Выручка',
  cogs: 'Себестоимость FIFO',
  commission: 'Комиссия площадки',
  logistics: 'Логистика',
  advertising: 'Реклама',
  storage: 'Хранение',
  other: 'Прочие удержания',
};
const METRIC_TITLE = {
  profit: 'Чистая прибыль',
  revenue: 'Выручка',
  cogs: 'Себестоимость продаж (FIFO)',
  expenses: 'Расходы маркетплейсов',
  commission: 'Комиссия площадок',
  logistics: 'Логистика',
  advertising: 'Реклама',
  other: 'Прочие удержания',
};
const COST_METRICS = new Set(['cogs', 'expenses', 'commission', 'logistics', 'advertising', 'other']);
// Цвет закреплён за статьёй (не за порядком): одинаковый на всех графиках
const SPLIT_PARTS = [
  { key: 'cogs', label: 'Себестоимость' },
  { key: 'commission', label: 'Комиссия' },
  { key: 'logistics', label: 'Логистика' },
  { key: 'advertising', label: 'Реклама' },
  { key: 'other', label: 'Прочие удержания' },
  { key: 'profit', label: 'Чистая прибыль' },
];
const EXPENSE_PARTS = SPLIT_PARTS.filter((p) => !['cogs', 'profit'].includes(p.key));
const SOURCE = { api: 'API площадки', manual: 'вручную', seed: 'тестовые данные' };

// ── Состояние и API ────────────────────────────────────────────────────────
const state = {
  tab: 'summary',
  preset: 'all',
  from: '',
  to: '',
  meta: null,
  dash: null,
  ops: null,
  ledger: null,
  ledgerFilter: { metric: 'profit', product_id: '', marketplace: '' },
};

async function api(path, { method = 'GET', params, body } = {}) {
  const clean = Object.fromEntries(Object.entries(params ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== ''));
  // Браузерная сборка (web/) подставляет свой транспорт: тот же API, но SQLite работает в странице
  if (globalThis.__apiTransport) return globalThis.__apiTransport(method, path, clean, body);
  const query = Object.keys(clean).length ? `?${new URLSearchParams(clean)}` : '';
  const res = await fetch(`/api/${path}${query}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Ошибка ${res.status}`);
  return data;
}

const productName = (id) => state.meta.products.find((p) => p.id === id)?.name ?? `товар №${id}`;
const mpName = (code) => state.meta.marketplaces.find((m) => m.code === code)?.name ?? code;
const drillAttr = (spec) => `data-drill="${esc(JSON.stringify(spec))}"`;

// ── Период ─────────────────────────────────────────────────────────────────
function presetRange(preset) {
  const today = state.meta.today;
  const t = new Date(`${today}T00:00:00Z`);
  const iso = (d) => d.toISOString().slice(0, 10);
  const shift = (days) => iso(new Date(t.getTime() + days * 86_400_000));
  switch (preset) {
    case 'month':
      return [`${today.slice(0, 8)}01`, today];
    case 'prev_month':
      return [iso(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 1, 1))), iso(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 0)))];
    case 'd7':
      return [shift(-6), today];
    case 'd30':
      return [shift(-29), today];
    default: {
      const { min, max } = state.meta.bounds;
      return [min && min < today ? min : today, max && max > today ? max : today];
    }
  }
}

async function refresh() {
  if (state.preset !== 'custom') [state.from, state.to] = presetRange(state.preset);
  $('#from').value = state.from;
  $('#to').value = state.to;
  $$('#presets button').forEach((b) => b.classList.toggle('is-active', b.dataset.preset === state.preset));
  try {
    state.dash = await api('dashboard', { params: { from: state.from, to: state.to } });
    await renderTab();
  } catch (err) {
    toast(err.message, true);
  }
}

async function renderTab() {
  $$('.tab').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === state.tab));
  $$('.view').forEach((v) => (v.hidden = v.id !== `view-${state.tab}`));
  if (state.tab === 'summary') renderSummary(state.dash);
  if (state.tab === 'ops') renderOps(await api('operations', { params: { from: state.from, to: state.to } }));
  if (state.tab === 'ledger') await loadLedger();
  if (state.tab === 'integrations') renderIntegrations(await api('integrations'));
}

// ── Сводка ─────────────────────────────────────────────────────────────────
function renderSummary(d) {
  const t = d.totals;
  $('#warnings').innerHTML = warningsHtml(d.warnings);
  $('#kpis').innerHTML = [
    kpi({ hero: true, label: 'Чистая прибыль', value: money(t.profit), sub: `маржинальность ${pct(t.margin)}`, spec: { metric: 'profit' } }),
    kpi({ label: 'Выручка', value: money(t.revenue), sub: `${units(t.units)} продано`, spec: { metric: 'revenue' } }),
    kpi({ label: 'Себестоимость (FIFO)', value: money(t.cogs), sub: `${pct(t.cogs_share)} выручки`, spec: { metric: 'cogs' } }),
    kpi({ label: 'Расходы маркетплейсов', value: money(t.expenses), sub: `${pct(t.expense_share)} выручки`, spec: { metric: 'expenses' } }),
    kpi({ label: 'Деньги в товаре', value: money(d.stock.value), sub: `${units(d.stock.qty)} на ${dmy(d.stock.as_of)}`, spec: { stock: true } }),
  ].join('');
  $('#insights').innerHTML = insights(d).map((s) => `<li>${s}</li>`).join('');
  $('#split').innerHTML = splitHtml(t);
  $('#products').innerHTML = productsHtml(d);
  $('#marketplaces').innerHTML = marketplacesHtml(d);
  $('#expenses').innerHTML = expensesHtml(d);
  $('#stock').innerHTML = stockHtml(d.stock);
  fitLabels();
}

function kpi({ hero = false, label, value, sub, spec }) {
  return `<button class="kpi${hero ? ' kpi-hero' : ''}" ${drillAttr(spec)}>
    <span class="kpi-label">${label}</span>
    <span class="kpi-value">${value}</span>
    <span class="kpi-sub">${sub}</span>
    <span class="kpi-link">Из чего сложилось →</span>
  </button>`;
}

function insights(d) {
  const t = d.totals;
  const out = [];
  if (!t.revenue) {
    out.push('За выбранный период продаж нет.');
  } else {
    out.push(`Заработали <b>${money(t.profit)}</b> чистой прибыли с ${money(t.revenue)} выручки — маржинальность <b>${pct(t.margin)}</b>.`);

    const sold = d.byProduct.filter((p) => p.revenue > 0).sort((a, b) => b.profit - a.profit);
    if (sold.length) {
      const best = sold[0];
      out.push(`Больше всего прибыли принёс <b>${esc(best.name)}</b>: ${money(best.profit)}, маржа ${pct(best.margin)}.`);
      const losers = sold.filter((p) => p.profit < 0);
      if (losers.length) {
        out.push(`В убытке: ${losers.map((p) => `<b>${esc(p.name)}</b> (${money(p.profit)})`).join(', ')}.`);
      }
      if (sold.length > 1) {
        const byMargin = [...sold].sort((a, b) => b.margin - a.margin);
        const shown = byMargin.slice(0, 4).map((p) => `${esc(p.name)} ${pct(p.margin)}`).join(', ');
        out.push(`Маржа по товарам: ${shown}${byMargin.length > 4 ? '…' : ''}.`);
      }
    }

    let top = null;
    for (const m of d.byMarketplace) {
      for (const p of EXPENSE_PARTS) if (m[p.key] > 0 && (!top || m[p.key] > top.amount)) top = { m, p, amount: m[p.key] };
    }
    const active = d.byMarketplace.filter((m) => m.revenue > 0);
    if (top) {
      let text = `Крупнейшая статья расходов — ${top.p.label.toLowerCase()} ${esc(top.m.name)}: <b>${money(top.amount)}</b>.`;
      if (active.length > 1) {
        const [hi, lo] = [...active].sort((a, b) => b.expense_share - a.expense_share);
        text += ` Доля расходов в выручке выше у ${esc(hi.name)}: ${pct(hi.expense_share)} против ${pct(lo.expense_share)} у ${esc(lo.name)}.`;
      }
      out.push(text);
    }
    if (active.length > 1) {
      out.push(`Маржа по площадкам: ${[...active].sort((a, b) => b.margin - a.margin).map((m) => `${esc(m.name)} ${pct(m.margin)}`).join(', ')}.`);
    }
  }
  out.push(`В товарных остатках <b>${money(d.stock.value)}</b> (${units(d.stock.qty)}) на ${dmy(d.stock.as_of)}.`);
  if (d.warnings.length) {
    out.push(`⚠ Продаж без партии: ${d.warnings.length}. Их себестоимость не определена, прибыль завышена.`);
  }
  return out;
}

function warningsHtml(list) {
  if (!list.length) return '';
  return `<div class="alert" role="alert"><span class="alert-icon" aria-hidden="true">⚠</span><div>
    <b>Внимание: продажи без партии.</b> Товара по поступлениям не хватило — себестоимость этих единиц не определена,
    прибыль завышена. Добавьте поступление или проверьте даты.
    <ul>${list
      .map(
        (w) =>
          `<li>${dmy(w.sale_date)} · ${esc(w.marketplace_name)} · ${esc(w.product_name)}: не хватило ${units(w.qty)} —
          <button class="link" ${drillAttr({ sale_id: w.sale_id })}>расчёт продажи</button></li>`,
      )
      .join('')}</ul></div></div>`;
}

function splitHtml(t) {
  if (!t.revenue && !t.cogs && !t.expenses) return empty('За период нет операций');
  const valueOf = (key) => (key === 'profit' ? Math.max(t.profit, 0) : t[key]);
  const share = (v) => (t.revenue ? (v / t.revenue) * 100 : null);
  const parts = SPLIT_PARTS.filter((p) => valueOf(p.key) > 0);
  const bar = parts
    .map((p) => {
      const v = valueOf(p.key);
      const tip = `${p.label}: ${money(v)} · ${pct(share(v))} выручки`;
      return `<button class="split-part fill-${p.key}" style="flex-grow:${v}" ${drillAttr({ metric: p.key })}
        data-tip="${esc(tip)}" aria-label="${esc(tip)}"><span class="fit">${pct(share(v))}</span></button>`;
    })
    .join('');
  const loss = t.profit < 0 ? `<div class="loss-note">⚠ Убыток: расходы превышают выручку на <b>${money(-t.profit)}</b>.</div>` : '';
  const rows = SPLIT_PARTS.filter((p) => p.key !== 'other' || t.other)
    .map((p) => {
      const v = p.key === 'profit' ? t.profit : t[p.key];
      return `<tr><td><span class="swatch fill-${p.key}"></span>${p.label}</td>
        <td class="num"><button class="cell-link" ${drillAttr({ metric: p.key })}>${money(v)}</button></td>
        <td class="num muted">${pct(share(v))}</td></tr>`;
    })
    .join('');
  return `<div class="split">${bar}</div>${loss}
    <table class="tbl tbl-compact split-table"><tbody>${rows}</tbody>
    <tfoot><tr><td>Выручка</td><td class="num">${money(t.revenue)}</td><td class="num muted">100%</td></tr></tfoot></table>`;
}

const cellLink = (value, spec) => `<button class="cell-link" ${drillAttr(spec)}>${money(value)}</button>`;

function productsHtml(d) {
  const rows = [...d.byProduct].sort((a, b) => b.profit - a.profit || b.stock_value - a.stock_value);
  if (!rows.length) return empty('Нет данных за период');
  const maxPos = Math.max(0, ...rows.map((r) => r.profit));
  const maxNeg = Math.max(0, ...rows.map((r) => -r.profit));
  const span = maxPos + maxNeg || 1;
  const zero = (maxNeg / span) * 100;
  const bar = (v) => {
    const w = (Math.abs(v) / span) * 100;
    const pos = v < 0 ? `right:${100 - zero}%` : `left:${zero}%`;
    return `<div class="dbar" aria-hidden="true"><span class="fill${v < 0 ? ' neg' : ''}" style="${pos};width:${w}%"></span><span class="zero" style="left:${zero}%"></span></div>`;
  };
  const t = d.totals;
  return `<table class="tbl">
    <thead><tr><th>Товар</th><th class="num">Продано</th><th class="num">Выручка</th><th class="num">Себестоимость</th>
      <th class="num">Расходы МП</th><th class="num">Прибыль</th><th class="bar-col"></th><th class="num">Маржа</th>
      <th class="num">Остаток</th></tr></thead>
    <tbody>${rows
      .map((r) => {
        const scope = r.product_id == null ? null : { product_id: r.product_id };
        const c = (v, metric) => (scope ? cellLink(v, { metric, ...scope }) : money(v));
        return `<tr>
        <td><div class="name">${esc(r.name)}</div><div class="muted small">${esc(r.sku)}</div></td>
        <td class="num">${units(r.units)}</td>
        <td class="num">${c(r.revenue, 'revenue')}</td>
        <td class="num">${c(r.cogs, 'cogs')}</td>
        <td class="num">${c(r.expenses, 'expenses')}</td>
        <td class="num strong">${c(r.profit, 'profit')}</td>
        <td class="bar-col">${bar(r.profit)}</td>
        <td class="num">${pct(r.margin)}</td>
        <td class="num">${scope ? `<button class="cell-link" ${drillAttr({ stock: true, ...scope })}>${money(r.stock_value)}</button>` : '—'}
          <div class="muted small">${units(r.stock_qty)}</div></td>
      </tr>`;
      })
      .join('')}</tbody>
    <tfoot><tr><td>Итого</td><td class="num">${units(t.units)}</td><td class="num">${money(t.revenue)}</td>
      <td class="num">${money(t.cogs)}</td><td class="num">${money(t.expenses)}</td><td class="num">${money(t.profit)}</td>
      <td></td><td class="num">${pct(t.margin)}</td><td class="num">${money(d.stock.value)}</td></tr></tfoot>
  </table>`;
}

function marketplacesHtml(d) {
  const rows = d.byMarketplace.filter((m) => m.revenue || m.expenses || m.cogs);
  if (!rows.length) return empty('Нет продаж за период');
  return `<table class="tbl">
    <thead><tr><th>Площадка</th><th class="num">Продано</th><th class="num">Выручка</th><th class="num">Себестоимость</th>
      <th class="num">Расходы МП</th><th class="num">Прибыль</th><th class="num">Маржа</th></tr></thead>
    <tbody>${rows
      .map(
        (m) => `<tr><td class="name">${esc(m.name)}</td><td class="num">${units(m.units)}</td>
        <td class="num">${cellLink(m.revenue, { metric: 'revenue', marketplace: m.marketplace })}</td>
        <td class="num">${cellLink(m.cogs, { metric: 'cogs', marketplace: m.marketplace })}</td>
        <td class="num">${cellLink(m.expenses, { metric: 'expenses', marketplace: m.marketplace })}</td>
        <td class="num strong">${cellLink(m.profit, { metric: 'profit', marketplace: m.marketplace })}</td>
        <td class="num">${pct(m.margin)}</td></tr>`,
      )
      .join('')}</tbody></table>`;
}

function expensesHtml(d) {
  const mps = d.byMarketplace.filter((m) => m.expenses > 0);
  if (!mps.length) return empty('Расходов за период нет');
  const parts = EXPENSE_PARTS.filter((p) => mps.some((m) => m[p.key] > 0));
  const max = Math.max(...mps.map((m) => m.expenses));
  const legend = parts.map((p) => `<span><span class="swatch fill-${p.key}"></span>${p.label}</span>`).join('');
  const stacks = mps
    .map((m) => {
      const segs = parts
        .filter((p) => m[p.key] > 0)
        .map((p) => {
          const tip = `${p.label} ${m.name}: ${money(m[p.key])} · ${pct((m[p.key] / m.revenue) * 100)} выручки площадки`;
          return `<button class="seg fill-${p.key}" style="flex-grow:${m[p.key]}" ${drillAttr({ metric: p.key, marketplace: m.marketplace })}
            data-tip="${esc(tip)}" aria-label="${esc(tip)}"><span class="fit">${money(m[p.key])}</span></button>`;
        })
        .join('');
      return `<div class="stack-row">
        <div><div class="name">${esc(m.name)}</div><div class="muted small">${pct(m.expense_share)} выручки</div></div>
        <div class="stack-track"><div class="stack" style="width:${(m.expenses / max) * 100}%">${segs}</div></div>
        <div class="num strong">${money(m.expenses)}</div></div>`;
    })
    .join('');
  // Табличный вид тех же чисел; максимальная ячейка выделена
  let maxCell = 0;
  for (const m of mps) for (const p of parts) maxCell = Math.max(maxCell, m[p.key]);
  const table = `<table class="tbl tbl-compact exp-table">
    <thead><tr><th>Статья</th>${mps.map((m) => `<th class="num">${esc(m.name)}</th>`).join('')}<th class="num">Всего</th></tr></thead>
    <tbody>${parts
      .map(
        (p) => `<tr><td><span class="swatch fill-${p.key}"></span>${p.label}</td>${mps
          .map((m) => `<td class="num${m[p.key] === maxCell ? ' max' : ''}">${cellLink(m[p.key], { metric: p.key, marketplace: m.marketplace })}</td>`)
          .join('')}<td class="num">${cellLink(d.totals[p.key], { metric: p.key })}</td></tr>`,
      )
      .join('')}</tbody></table>`;
  return `<div class="legend">${legend}</div>${stacks}${table}`;
}

function stockHtml(stock) {
  if (!stock.products.length) return empty(`На ${dmy(stock.as_of)} остатков нет`);
  return `<table class="tbl">
    <thead><tr><th>Товар</th><th class="num">Остаток</th><th class="num">Стоимость</th><th>Партии в очереди FIFO</th></tr></thead>
    <tbody>${stock.products
      .map(
        (p) => `<tr><td class="name">${esc(p.name)}</td><td class="num">${units(p.qty)}</td>
        <td class="num strong">${cellLink(p.value, { stock: true, product_id: p.product_id })}</td>
        <td><div class="lots">${p.lots
          .map((l) => `<span class="lot">${units(l.qty_left)} × ${money(l.unit_cost)} <span class="muted">от ${dm(l.doc_date)}</span></span>`)
          .join('<span class="lot-arrow">→</span>')}</div></td></tr>`,
      )
      .join('')}</tbody>
    <tfoot><tr><td>Итого на ${dmy(stock.as_of)}</td><td class="num">${units(stock.qty)}</td><td class="num">${money(stock.value)}</td><td></td></tr></tfoot>
  </table>`;
}

/** Подпись внутри сегмента показывается, только если целиком помещается. */
function fitLabels() {
  for (const label of $$('.fit')) {
    label.style.visibility = 'visible';
    if (label.offsetWidth + 12 > label.parentElement.clientWidth) label.style.visibility = 'hidden';
  }
}

// ── Детализация показателя ─────────────────────────────────────────────────
async function openDrill(spec) {
  openDrawer('<div class="muted">Загрузка…</div>');
  try {
    if (spec.stock) return openDrawer(stockDrillHtml(spec));
    const metric = spec.metric || 'profit';
    const params = spec.sale_id
      ? { metric, sale_id: spec.sale_id }
      : { metric, product_id: spec.product_id, marketplace: spec.marketplace, from: state.from, to: state.to };
    openDrawer(ledgerDrillHtml(spec, await api('ledger', { params })));
  } catch (err) {
    openDrawer(`<p class="dlg-error">${esc(err.message)}</p>`);
  }
}

function ledgerDrillHtml(spec, res) {
  const metric = res.metric;
  const sign = COST_METRICS.has(metric) ? -1 : 1;
  const fmtLine = metric === 'profit' ? signed : money;
  const scope = [spec.product_id && productName(spec.product_id), spec.marketplace && mpName(spec.marketplace)].filter(Boolean);
  let title = METRIC_TITLE[metric] + (scope.length ? ` · ${scope.join(' · ')}` : '');
  let sub = `за период ${dmy(state.from)} – ${dmy(state.to)}`;
  if (spec.sale_id) {
    const e0 = res.entries[0];
    title = `Продажа №${spec.sale_id}: прибыль`;
    sub = e0 ? `${dmy(e0.sale_date)} · ${esc(e0.marketplace_name)} · ${esc(e0.product_name)} · с учётом возвратов` : '';
  }
  const total = res.total * sign;
  const formula =
    metric === 'profit'
      ? `<div class="d-formula">Выручка ${money(res.summary.revenue)} − себестоимость ${money(res.summary.cogs)} − расходы МП ${money(
          res.summary.expenses,
        )} = <b>${money(res.total)}</b></div>`
      : '';

  const groups = new Map();
  for (const e of res.entries) {
    const key = e.sale_id ?? 'none';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  const groupsHtml = [...groups]
    .map(([saleId, entries]) => {
      const e0 = entries[0];
      const subtotal = entries.reduce((s, e) => s + e.amount, 0) * sign;
      const head =
        saleId === 'none'
          ? '<div class="strong">Без привязки к продаже</div>'
          : `<div class="strong">${dmy(e0.sale_date)} · ${esc(e0.marketplace_name)} · ${esc(e0.product_name)}</div>
             <div class="muted small">Продажа №${saleId}: ${units(e0.sale_qty)} × ${money(e0.sale_price)} ·
             ${e0.sale_ext_id ? esc(e0.sale_ext_id) : 'ручной ввод'}</div>`;
      return `<div class="d-group"><div class="d-group-head"><div>${head}</div><div class="num strong">${fmtLine(subtotal)}</div></div>
        ${entries.map((e) => lineHtml(e, sign, fmtLine)).join('')}</div>`;
    })
    .join('');

  return `<div class="d-kicker">Как посчитано</div>
    <h3 class="d-title">${esc(title)}</h3><div class="muted">${sub}</div>
    <div class="d-total">${money(total)}</div>${formula}
    <div class="muted small d-count">${res.entries.length} строк журнала по ${groups.size} операциям</div>
    ${groupsHtml || empty('За период нет операций')}
    <div class="d-foot">Итого по строкам: <b>${money(total)}</b>${spec.sale_id ? '' : ' — то же число, что в отчёте'}.</div>`;
}

function lineHtml(e, sign, fmtLine) {
  let label = ARTICLE[e.article] ?? e.article;
  let calc;
  if (e.article === 'revenue') {
    if (e.source_type === 'return') {
      label = `Возврат покупателя ${dmy(e.op_date)}`;
      calc = `${units(-e.qty)} × ${money(e.unit_amount)}`;
    } else {
      calc = `${units(e.qty)} × ${money(e.unit_amount)}`;
    }
  } else if (e.article === 'cogs') {
    if (e.source_type === 'return') {
      label = `Возврат на склад ${dmy(e.op_date)}`;
      calc = `${units(-e.qty)} × ${money(e.unit_amount)} — обратно в партию №${e.receipt_id} от ${dmy(e.lot_date)}`;
    } else {
      calc = `${units(e.qty)} × ${money(e.unit_amount)} — партия №${e.receipt_id} от ${dmy(e.lot_date)}`;
    }
  } else {
    calc = e.ext_ref ? `операция площадки ${esc(e.ext_ref)}` : 'введено вручную';
    if (e.op_date !== e.sale_date) calc += ` · ${dmy(e.op_date)}`;
  }
  return `<div class="d-line"><div>${label}</div><div class="amt">${fmtLine(e.amount * sign)}</div><div class="calc">${calc}</div></div>`;
}

function stockDrillHtml(spec) {
  const st = state.dash.stock;
  const products = spec.product_id ? st.products.filter((p) => p.product_id === spec.product_id) : st.products;
  const total = products.reduce((s, p) => s + p.value, 0);
  const title = `Деньги в товарных остатках${spec.product_id ? ` · ${productName(spec.product_id)}` : ''}`;
  const groups = products
    .map(
      (p) => `<div class="d-group"><div class="d-group-head"><div class="strong">${esc(p.name)} · ${units(p.qty)}</div>
        <div class="num strong">${money(p.value)}</div></div>
        ${p.lots
          .map(
            (l) => `<div class="d-line"><div>Партия №${l.receipt_id} от ${dmy(l.doc_date)}</div><div class="amt">${money(l.value)}</div>
            <div class="calc">поступило ${units(l.qty_in)}, списано ${units(l.qty_in - l.qty_left)} → осталось ${units(l.qty_left)} × ${money(l.unit_cost)}</div></div>`,
          )
          .join('')}</div>`,
    )
    .join('');
  return `<div class="d-kicker">Как посчитано</div><h3 class="d-title">${esc(title)}</h3>
    <div class="muted">на ${dmy(st.as_of)} — конец выбранного периода</div>
    <div class="d-total">${money(total)}</div>
    <div class="d-formula">Остаток партии × цена закупки. Остаток партии = поступило − списано по FIFO
      (продажи по ${dmy(st.as_of)} включительно, возвраты возвращают товар в партию).</div>
    ${groups || empty('Остатков нет')}
    <div class="d-foot">Итого: <b>${money(total)}</b>.</div>`;
}

function openDrawer(html) {
  $('#drawer-body').innerHTML = html;
  $('#drawer').classList.add('is-open');
  $('#drawer').setAttribute('aria-hidden', 'false');
}
function closeDrawer() {
  $('#drawer').classList.remove('is-open');
  $('#drawer').setAttribute('aria-hidden', 'true');
}

// ── Операции ───────────────────────────────────────────────────────────────
function deleteButton(kind, row) {
  if (row.source === 'api') return `<button class="btn" disabled title="Меняется только синхронизацией с площадкой">API</button>`;
  return `<button class="btn" data-delete="${kind}/${row.id}" title="Удалить">Удалить</button>`;
}

function renderOps(o) {
  state.opsSales = o.sales; // нужны диалогу возврата
  $('#ops-sales').innerHTML = o.sales.length
    ? `<table class="tbl"><thead><tr><th>Дата</th><th>Площадка</th><th>Товар</th><th class="num">Кол-во × цена</th>
        <th class="num">Выручка</th><th class="num">Себестоимость</th><th class="num">Расходы МП</th><th class="num">Прибыль</th>
        <th class="num">Маржа</th><th>Источник</th><th></th></tr></thead>
      <tbody>${o.sales
        .map(
          (s) => `<tr><td>${dmy(s.sale_date)}</td><td>${esc(s.marketplace_name)}</td><td>${esc(s.product_name)}</td>
          <td class="num">${units(s.qty)} × ${money(s.unit_price)}${s.returned_qty ? `<div class="muted small">возвращено ${units(s.returned_qty)}</div>` : ''}</td>
          <td class="num">${money(s.revenue)}</td>
          <td class="num">${money(s.cogs)}${s.shortage_qty ? `<div class="warn-text">⚠ без партии: ${units(s.shortage_qty)}</div>` : ''}</td>
          <td class="num">${money(s.expenses)}</td><td class="num strong">${money(s.profit)}</td><td class="num">${pct(s.margin)}</td>
          <td><span class="tag">${SOURCE[s.source] ?? s.source}</span></td>
          <td><div class="row-actions">
            <button class="btn" ${drillAttr({ sale_id: s.id })}>Расчёт</button>
            ${s.qty - s.returned_qty > 0 ? `<button class="btn" data-return="${s.id}">Возврат</button>` : ''}
            ${deleteButton('sales', s)}</div></td></tr>`,
        )
        .join('')}</tbody></table>`
    : empty('Продаж за период нет');

  $('#ops-receipts').innerHTML = o.receipts.length
    ? `<table class="tbl"><thead><tr><th>№ партии</th><th>Дата</th><th>Товар</th><th class="num">Количество</th>
        <th class="num">Цена закупки</th><th class="num">Сумма</th><th class="num">Осталось в партии</th><th>Источник</th><th></th></tr></thead>
      <tbody>${o.receipts
        .map(
          (r) => `<tr><td>№${r.id}</td><td>${dmy(r.doc_date)}</td><td>${esc(r.product_name)}</td><td class="num">${units(r.qty)}</td>
          <td class="num">${money(r.unit_cost)}</td><td class="num">${money(r.total)}</td><td class="num">${units(r.qty_left)}</td>
          <td><span class="tag">${SOURCE[r.source] ?? r.source}</span></td><td><div class="row-actions">${deleteButton('receipts', r)}</div></td></tr>`,
        )
        .join('')}</tbody></table>`
    : empty('Поступлений за период нет');

  $('#ops-returns-card').hidden = !o.returns.length;
  $('#ops-returns').innerHTML = `<table class="tbl"><thead><tr><th>Дата возврата</th><th>Продажа</th><th>Товар</th>
      <th class="num">Количество</th><th class="num">Сумма</th><th>Источник</th><th></th></tr></thead>
    <tbody>${o.returns
      .map(
        (r) => `<tr><td>${dmy(r.return_date)}</td><td>№${r.sale_id} от ${dmy(r.sale_date)} · ${esc(r.marketplace_name)}</td>
        <td>${esc(r.product_name)}</td><td class="num">${units(r.qty)}</td><td class="num">${money(r.total)}</td>
        <td><span class="tag">${SOURCE[r.source] ?? r.source}</span></td><td><div class="row-actions">${deleteButton('returns', r)}</div></td></tr>`,
      )
      .join('')}</tbody></table>`;
}

// ── Журнал ─────────────────────────────────────────────────────────────────
async function loadLedger() {
  const form = $('#ledger-filters');
  const f = state.ledgerFilter;
  form.querySelector('[name=product_id]').innerHTML =
    '<option value="">Все товары</option>' + state.meta.products.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  form.querySelector('[name=marketplace]').innerHTML =
    '<option value="">Все площадки</option>' + state.meta.marketplaces.map((m) => `<option value="${m.code}">${esc(m.name)}</option>`).join('');
  for (const [k, v] of Object.entries(f)) form.querySelector(`[name=${k}]`).value = v;

  const res = await api('ledger', { params: { ...f, from: state.from, to: state.to } });
  state.ledger = res;
  $('#ledger-table').innerHTML = res.entries.length
    ? `<table class="tbl"><thead><tr><th>Дата</th><th>Операция</th><th>Площадка</th><th>Товар</th><th>Статья</th><th>Расчёт</th>
        <th class="num">Влияние на прибыль</th></tr></thead>
      <tbody>${res.entries
        .map(
          (e) => `<tr ${e.sale_id ? `class="clickable-row" ${drillAttr({ sale_id: e.sale_id })}` : ''}><td>${dmy(e.op_date)}</td>
          <td>${e.sale_id ? `Продажа №${e.sale_id}` : '—'}</td><td>${esc(e.marketplace_name)}</td><td>${esc(e.product_name ?? '—')}</td>
          <td>${ledgerLabel(e)}</td><td class="muted small">${ledgerCalc(e)}</td><td class="num">${signed(e.amount)}</td></tr>`,
        )
        .join('')}</tbody>
      <tfoot><tr><td colspan="6">Итого (${res.entries.length} строк)</td><td class="num">${signed(res.total)}</td></tr></tfoot></table>`
    : empty('Нет операций за период');
}

function ledgerLabel(e) {
  if (e.source_type === 'return') return e.article === 'revenue' ? 'Возврат покупателя' : 'Возврат на склад';
  return ARTICLE[e.article] ?? e.article;
}
function ledgerCalc(e) {
  if (e.article === 'revenue') return `${units(Math.abs(e.qty))} × ${money(e.unit_amount)}`;
  if (e.article === 'cogs') return `${units(Math.abs(e.qty))} × ${money(e.unit_amount)}, партия №${e.receipt_id} от ${dmy(e.lot_date)}`;
  return e.ext_ref ? esc(e.ext_ref) : 'вручную';
}

function downloadLedgerCsv() {
  const res = state.ledger;
  if (!res) return;
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Дата', 'Продажа', 'Площадка', 'Товар', 'Статья', 'Количество', 'Цена/себестоимость за ед.', 'Партия', 'Сумма'].map(cell).join(';')];
  for (const e of res.entries) {
    lines.push(
      [e.op_date, e.sale_id, e.marketplace_name, e.product_name, ledgerLabel(e), e.qty, e.unit_amount, e.receipt_id, String(e.amount).replace('.', ',')]
        .map(cell)
        .join(';'),
    );
  }
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `journal_${state.from}_${state.to}.csv` });
  a.click();
  URL.revokeObjectURL(a.href);
}

// ── Интеграции ─────────────────────────────────────────────────────────────
function renderIntegrations(data) {
  $('#api-counts').textContent = `Из API загружено: продаж — ${data.counts.api_sales}, операций расходов — ${data.counts.api_expenses}.`;
  const ids = (p, mp) =>
    p.links
      .filter((l) => l.marketplace === mp)
      .map((l) => `<div><span class="muted small">${esc(l.id_type)}</span> ${esc(l.external_id)}</div>`)
      .join('') || '<span class="muted">не сопоставлен</span>';
  $('#mapping').innerHTML = `<table class="tbl"><thead><tr><th>Товар</th>${state.meta.marketplaces
    .map((m) => `<th>${esc(m.name)}</th>`)
    .join('')}</tr></thead>
    <tbody>${data.products
      .map(
        (p) => `<tr><td><div class="name">${esc(p.name)}</div><div class="muted small">${esc(p.sku)}</div></td>${state.meta.marketplaces
          .map((m) => `<td>${ids(p, m.code)}</td>`)
          .join('')}</tr>`,
      )
      .join('')}</tbody></table>`;
  $('#sync-runs').innerHTML = data.runs.length
    ? `<table class="tbl"><thead><tr><th>Время (UTC)</th><th>Площадка</th><th class="num">Новых</th><th class="num">Обновлено</th>
        <th class="num">Без изменений</th><th class="num">Не сопоставлено</th><th>Комментарий</th></tr></thead>
      <tbody>${data.runs
        .map(
          (r) => `<tr><td>${esc(r.started_at)}</td><td>${esc(mpName(r.source))}</td><td class="num">${r.inserted}</td>
          <td class="num">${r.updated}</td><td class="num">${r.unchanged}</td><td class="num">${r.unmapped}</td>
          <td class="muted small">${esc(r.message ?? '')}</td></tr>`,
        )
        .join('')}</tbody></table>`
    : empty('Синхронизаций ещё не было');
}

// ── Изменение данных ───────────────────────────────────────────────────────
async function afterChange(message) {
  const before = state.dash ? { profit: state.dash.totals.profit, stock: state.dash.stock.value } : null;
  state.meta = await api('meta');
  await refresh();
  const changes = [];
  if (before && state.dash) {
    if (before.profit !== state.dash.totals.profit) changes.push(`прибыль ${money(before.profit)} → ${money(state.dash.totals.profit)}`);
    if (before.stock !== state.dash.stock.value) changes.push(`остатки ${money(before.stock)} → ${money(state.dash.stock.value)}`);
  }
  toast(`${message}. ${changes.length ? `Пересчитано: ${changes.join(', ')}.` : 'Показатели за выбранный период не изменились.'}`);
}

function fillSelect(select, items, selected) {
  select.innerHTML = items.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join('');
  if (selected !== undefined) select.value = selected;
}

function openDialog(id, setup) {
  const dlg = $(`#${id}`);
  const form = dlg.querySelector('form');
  form.reset();
  form.querySelector('.dlg-error').textContent = '';
  setup?.(form);
  dlg.showModal();
}

function openReceiptDialog() {
  openDialog('dlg-receipt', (f) => {
    f.date.value = state.meta.today;
    fillSelect(f.product_id, [...state.meta.products.map((p) => [p.id, p.name]), ['__new', '+ Новый товар…']]);
    f.querySelector('[data-new-product]').hidden = true;
  });
}

function openSaleDialog() {
  openDialog('dlg-sale', (f) => {
    f.date.value = state.meta.today;
    fillSelect(f.marketplace, state.meta.marketplaces.map((m) => [m.code, m.name]));
    fillSelect(f.product_id, state.meta.products.map((p) => [p.id, p.name]));
    updateStockHint(f);
  });
}

let hintSeq = 0;
async function updateStockHint(f) {
  const hint = f.querySelector('[data-stock-hint]');
  const seq = ++hintSeq;
  if (!f.date.value || !f.product_id.value) return;
  try {
    const stock = await api('stock', { params: { as_of: f.date.value } });
    if (seq !== hintSeq) return;
    const p = stock.products.find((x) => x.product_id === Number(f.product_id.value));
    const available = p?.qty ?? 0;
    const next = p?.lots[0];
    const need = Number(f.qty.value) || 0;
    hint.classList.toggle('warn', need > available);
    hint.textContent =
      `На складе на ${dmy(f.date.value)}: ${units(available)}` +
      (next ? `, следующая по FIFO партия — по ${money(next.unit_cost)}.` : '') +
      (need > available ? ` Не хватает ${units(need - available)} — продажа будет отмечена как продажа без партии.` : '');
  } catch {
    hint.textContent = '';
  }
}

function openReturnDialog(saleId) {
  const sale = state.opsSales?.find((s) => s.id === saleId);
  openDialog('dlg-return', (f) => {
    f.sale_id.value = saleId;
    const left = sale ? sale.qty - sale.returned_qty : 1;
    f.qty.max = left;
    f.date.value = sale && sale.sale_date > state.meta.today ? sale.sale_date : state.meta.today;
    f.querySelector('[data-return-info]').textContent = sale
      ? `Продажа №${sale.id} от ${dmy(sale.sale_date)} · ${sale.marketplace_name} · ${sale.product_name}: ${units(sale.qty)} × ${money(sale.unit_price)}. Можно вернуть: ${units(left)}`
      : `Продажа №${saleId}`;
  });
}

async function submitForm(form, path, prepare, message) {
  const button = form.querySelector('[type=submit]');
  const data = Object.fromEntries(new FormData(form));
  prepare?.(data);
  button.disabled = true;
  try {
    const result = await api(path, { method: 'POST', body: data });
    form.closest('dialog').close();
    await afterChange(typeof message === 'function' ? message(result) : message);
  } catch (err) {
    form.querySelector('.dlg-error').textContent = err.message;
  } finally {
    button.disabled = false;
  }
}

function toast(text, isError = false) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.toggle('error', isError);
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), isError ? 6000 : 5000);
}

// ── Привязка событий ───────────────────────────────────────────────────────
function bindUi() {
  document.addEventListener('click', async (ev) => {
    const target = ev.target;
    const drill = target.closest('[data-drill]');
    if (drill) return openDrill(JSON.parse(drill.dataset.drill));
    if (target.closest('[data-close-drawer]')) return closeDrawer();
    if (target.closest('[data-close-dialog]')) return target.closest('dialog').close();

    const tab = target.closest('[data-tab]');
    if (tab) {
      state.tab = tab.dataset.tab;
      return renderTab().catch((err) => toast(err.message, true));
    }
    const preset = target.closest('[data-preset]');
    if (preset) {
      state.preset = preset.dataset.preset;
      return refresh();
    }
    const open = target.closest('[data-open]');
    if (open) return open.dataset.open === 'sale' ? openSaleDialog() : openReceiptDialog();

    const ret = target.closest('[data-return]');
    if (ret) return openReturnDialog(Number(ret.dataset.return));

    const del = target.closest('[data-delete]');
    if (del) {
      // Подтверждение вторым нажатием, без системного диалога
      if (!del.dataset.armed) {
        del.dataset.armed = '1';
        del.textContent = 'Точно?';
        setTimeout(() => {
          delete del.dataset.armed;
          del.textContent = 'Удалить';
        }, 3000);
        return;
      }
      try {
        await api(del.dataset.delete, { method: 'DELETE' });
        await afterChange('Операция удалена');
      } catch (err) {
        toast(err.message, true);
      }
    }
  });

  $('#from').addEventListener('change', onRangeInput);
  $('#to').addEventListener('change', onRangeInput);
  function onRangeInput() {
    if (!$('#from').value || !$('#to').value) return;
    state.preset = 'custom';
    state.from = $('#from').value;
    state.to = $('#to').value;
    refresh();
  }

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') closeDrawer();
  });

  // Формы
  const receiptForm = $('#dlg-receipt form');
  receiptForm.product_id.addEventListener('change', () => {
    const isNew = receiptForm.product_id.value === '__new';
    receiptForm.querySelector('[data-new-product]').hidden = !isNew;
    if (isNew) receiptForm.new_product_name.focus();
  });
  receiptForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    submitForm(
      receiptForm,
      'receipts',
      (d) => {
        if (d.product_id === '__new') d.product_id = '';
        else d.new_product_name = '';
      },
      'Поступление добавлено',
    );
  });

  const saleForm = $('#dlg-sale form');
  for (const name of ['date', 'product_id', 'qty']) saleForm[name].addEventListener('input', () => updateStockHint(saleForm));
  saleForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    submitForm(saleForm, 'sales', null, (r) =>
      r.shortage ? `Продажа добавлена, но ${units(r.shortage)} без партии — себестоимость не определена` : 'Продажа добавлена',
    );
  });

  const returnForm = $('#dlg-return form');
  returnForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    submitForm(returnForm, 'returns', null, 'Возврат оформлен');
  });

  // Журнал: фильтры и выгрузка
  $('#ledger-filters').addEventListener('change', (ev) => {
    const { name, value } = ev.target;
    if (name in state.ledgerFilter) {
      state.ledgerFilter[name] = value;
      loadLedger().catch((err) => toast(err.message, true));
    }
  });
  $('#ledger-csv').addEventListener('click', downloadLedgerCsv);

  // Интеграции
  $('#btn-sync').addEventListener('click', async (ev) => {
    ev.target.disabled = true;
    try {
      const results = await api('sync', { method: 'POST' });
      const text = results
        .map((r) => `${mpName(r.source)}: новых ${r.inserted}, обновлено ${r.updated}, без изменений ${r.unchanged}${r.unmapped.length ? `, не сопоставлено ${r.unmapped.length}` : ''}`)
        .join('; ');
      await afterChange(`Синхронизация — ${text}`);
    } catch (err) {
      toast(err.message, true);
    } finally {
      ev.target.disabled = false;
    }
  });
  $('#btn-reset').addEventListener('click', async (ev) => {
    const btn = ev.target;
    if (!btn.dataset.armed) {
      btn.dataset.armed = '1';
      btn.textContent = 'Нажмите ещё раз для сброса';
      setTimeout(() => {
        delete btn.dataset.armed;
        btn.textContent = 'Сбросить к тестовым данным';
      }, 3000);
      return;
    }
    await api('reset', { method: 'POST' });
    state.preset = 'all';
    await afterChange('Данные сброшены к тестовым данным задания');
  });

  // Подсказки при наведении и фокусе
  const tip = $('#tooltip');
  const showTip = (el, x, y) => {
    tip.textContent = el.dataset.tip;
    tip.style.display = 'block';
    const r = tip.getBoundingClientRect();
    tip.style.left = `${Math.min(x + 14, innerWidth - r.width - 8)}px`;
    tip.style.top = `${Math.max(8, y - r.height - 12)}px`;
  };
  document.addEventListener('mousemove', (ev) => {
    const el = ev.target.closest?.('[data-tip]');
    if (el) showTip(el, ev.clientX, ev.clientY);
    else tip.style.display = 'none';
  });
  document.addEventListener('focusin', (ev) => {
    const el = ev.target.closest?.('[data-tip]');
    if (!el) return (tip.style.display = 'none');
    const r = el.getBoundingClientRect();
    showTip(el, r.left, r.top);
  });
  addEventListener('resize', fitLabels);
}

async function init() {
  bindUi();
  try {
    state.meta = await api('meta');
    await refresh();
  } catch (err) {
    toast(`Не удалось загрузить данные: ${err.message}`, true);
  }
}

init();
