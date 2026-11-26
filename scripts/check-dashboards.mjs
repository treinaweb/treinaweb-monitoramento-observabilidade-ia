// Verifica os dashboards versionados; usado por scripts/verify-grafana.sh.
//
//   static <dir> <alerts.yml>       arquivos: formato, descrições, limites
//   loaded <dir>                    o Grafana carregou cada arquivo como está
//   data <dir> [uid]                toda consulta responde e tem dados
//   valid <dir> [uid]               toda consulta responde, mesmo vazia
//   instances <dir> <regex> <n|id>  consultas de Instâncias devolvem só/todas
//   value <dir> <uid> <painel>      soma do último valor do painel, ou "vazio"
//   labels <dir> <uid> <painel> <a,b>  labels devolvidas pelo painel
//   lines <dir> [variável=valor...]  linhas do dashboard Logs com esses filtros
//
// Sem dependências. Imprime um problema por linha e sai com 1 se houver algum.
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const GRAFANA = process.env.GRAFANA_URL ?? 'http://localhost:3002';
// Uma fonte por dashboard: sem logs, os de métricas continuam inteiros.
const LOGS = 'logs';
const datasourceOf = (uid) => (uid === LOGS ? 'loki' : 'prometheus');
// Sem filtros, como o dashboard abre.
const VARIABLES = {
  instance: '.*',
  level: '.*',
  route: '',
  event: '',
  requestId: '',
  text: '',
};
const ERRORS_LINK = '/d/logs?var-level=error&var-level=fatal';
const INSTANCE_LINK =
  '/d/logs?var-instance=${__field.labels.instance}&${__url_time_range}';
const REFERENCE = 'A contagem de referência é a das métricas';
// Consultas em que zero é um valor de verdade quando a série some. Nas demais,
// "or vector(0)" esconderia uma métrica renomeada.
const ZERO_WHEN_ABSENT = [
  'count(up{job="api"} == 1) or vector(0)',
  'count(traefik_service_server_up{service="api@docker"} == 1) or vector(0)',
];
// Alertas cujos painéis precisam ter a mesma série e o mesmo limite.
const ALERTS_WITH_PANEL = [
  'ApiHighErrorRate',
  'ApiHighLatency',
  'ApiSlowAuthentication',
];

const problems = [];
const problem = (where, what) => problems.push(`${where}: ${what}`);

function load(dir, uid) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  if (files.length === 0) problem(dir, 'nenhum dashboard');
  const dashboards = [];
  for (const file of files) {
    try {
      const dashboard = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      dashboards.push({ file, dashboard });
    } catch (error) {
      problem(file, `JSON inválido (${error.message})`);
    }
  }
  return dashboards.filter((d) => !uid || d.dashboard.uid === uid);
}

const panelName = (dashboard, panel) =>
  `${dashboard.title} / ${panel.title || `painel ${panel.id} sem título`}`;

const panelsOf = (dashboard) => dashboard.panels ?? [];

function findPanel(dir, uid, title) {
  const panel = load(dir, uid)
    .flatMap((d) => panelsOf(d.dashboard))
    .find((p) => p.title === title);
  if (!panel) throw new Error(`painel não encontrado: ${uid} / ${title}`);
  return panel;
}

// ---- arquivos

// "expr: SÉRIE > LIMITE", em uma linha, dos alertas da lista.
function alertLimits(file) {
  const yaml = readFileSync(file, 'utf8');
  return ALERTS_WITH_PANEL.map((name) => {
    const match = yaml.match(
      new RegExp(`- alert: ${name}\\n\\s+expr: (.+) > ([\\d.]+)\\n`),
    );
    if (!match) problem(file, `${name} sem "expr: série > limite"`);
    return { name, series: match?.[1], limit: Number(match?.[2]) };
  }).filter((a) => a.series);
}

function thresholds(panel) {
  const steps = panel.fieldConfig?.defaults?.thresholds?.steps ?? [];
  // O primeiro (null) e o 0 só dão cor: sem valor e dentro do limite.
  return steps.map((s) => s.value).filter((v) => v > 0);
}

function checkPanel(dashboard, panel) {
  const where = panelName(dashboard, panel);
  if (panel.type === 'row') return problem(where, 'use painéis sem linhas');
  if (!panel.title?.trim()) problem(where, 'sem título');
  if (!panel.description?.trim()) problem(where, 'sem descrição');
  const datasource = datasourceOf(dashboard.uid);
  if (panel.datasource?.uid !== datasource)
    problem(where, `datasource diferente de ${datasource}`);
  if (!panel.targets?.length) problem(where, 'sem consultas');

  for (const target of panel.targets ?? []) {
    const { expr } = target;
    if (!expr?.trim()) {
      problem(where, `consulta ${target.refId} vazia`);
      continue;
    }
    if (target.datasource?.uid !== datasource)
      problem(where, `consulta ${target.refId} em outro datasource`);
    if (datasource === 'loki') {
      for (const name of Object.keys(VARIABLES))
        if (!expr.includes(`$${name}`)) problem(where, `não filtra por ${name}`);
      if (panel.type !== 'logs' && !panel.description?.includes(REFERENCE))
        problem(where, `descrição sem "${REFERENCE}"`);
      continue;
    }
    if (expr.includes('vector(0)') && !ZERO_WHEN_ABSENT.includes(expr))
      problem(where, 'vector(0) esconderia uma métrica ausente');
    // Com consulta de intervalo, o número mostraria o último valor não nulo
    // mesmo depois de a série acabar.
    if (panel.type === 'stat' && !target.instant)
      problem(where, 'número com consulta de intervalo');
    if (/http_request_duration_seconds_bucket|status=~"5/.test(expr))
      problem(where, 'use as regras de gravação para 5xx e p95');
    if (/instance="/.test(expr)) problem(where, 'instância fixa na consulta');
    if (dashboard.uid === 'instancias' && !expr.includes('instance=~"$instance"'))
      problem(where, 'não filtra por $instance');
  }

  if (
    dashboard.uid === 'instancias' &&
    !panel.fieldConfig?.defaults?.links?.some((l) => l.url === INSTANCE_LINK)
  )
    problem(where, 'sem o link para os logs da instância');
}

function checkStatic(dir, alertsFile) {
  const dashboards = load(dir);
  for (const { file, dashboard } of dashboards) {
    if (dashboard.apiVersion || dashboard.schemaVersion !== 42) {
      problem(file, 'não está no modelo clássico (schemaVersion 42)');
      continue;
    }
    if (dashboard.uid !== basename(file, '.json'))
      problem(file, `uid "${dashboard.uid}" diferente do nome do arquivo`);
    if ('id' in dashboard) problem(file, 'remova o id (é de cada servidor)');
    if (!dashboard.title?.trim()) problem(file, 'sem título');
    if (!dashboard.tags?.includes('treinadesk'))
      problem(file, 'sem a tag treinadesk');
    if (!dashboard.links?.some((l) => l.tags?.includes('treinadesk')))
      problem(file, 'sem os links para os outros dashboards');

    const panels = panelsOf(dashboard);
    if (panels.length === 0) problem(file, 'sem painéis');
    if (new Set(panels.map((p) => p.id)).size !== panels.length)
      problem(file, 'ids de painel repetidos');
    for (const panel of panels) checkPanel(dashboard, panel);
  }

  for (const uid of ['visao-geral', 'instancias', 'negocio', LOGS])
    if (!dashboards.some((d) => d.dashboard.uid === uid))
      problem(dir, `falta ${uid}.json`);
  const overview = dashboards.find((d) => d.dashboard.uid === 'visao-geral');
  if (!overview) return;
  if (
    !overview.dashboard.links?.some((l) => l.url === ERRORS_LINK && l.keepTime)
  )
    problem('Visão geral', 'sem o link para os erros nos logs');
  for (const { name, series, limit } of alertLimits(alertsFile)) {
    const panels = panelsOf(overview.dashboard).filter((p) =>
      p.targets?.some((t) => t.expr === series),
    );
    if (panels.length === 0) problem('Visão geral', `sem painel de ${name} (${series})`);
    for (const panel of panels) {
      const got = thresholds(panel);
      if (got.length !== 1 || got[0] !== limit)
        problem(
          panelName(overview.dashboard, panel),
          `limite ${got.join(', ') || 'ausente'}; o de ${name} é ${limit}`,
        );
    }
  }
}

// ---- consultas

async function post(path, body) {
  const response = await fetch(GRAFANA + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  return response.json();
}

// Como o painel faria. O backend resolve $__rate_interval e $__range; as
// variáveis do dashboard são resolvidas pelo navegador, e aqui.
async function run(target, from, variables = {}) {
  const { refId = 'A', instant, interval, format } = target;
  const type = target.datasource?.type ?? 'prometheus';
  let { expr } = target;
  for (const [name, value] of Object.entries({ ...VARIABLES, ...variables }))
    expr = expr.replaceAll(`$${name}`, value);
  const result = await post('/api/ds/query', {
    from,
    to: 'now',
    queries: [
      {
        refId,
        datasource: { uid: type, type },
        expr,
        ...(type === 'loki'
          ? { queryType: 'range', maxLines: target.maxLines }
          : { instant: Boolean(instant), range: !instant }),
        interval,
        format,
        intervalMs: 5000,
        maxDataPoints: 500,
      },
    ],
  });
  const { error, frames = [] } = result.results?.[refId] ?? {
    error: result.message ?? 'sem resposta',
  };
  const lines = frames.flatMap((frame) => {
    const i = frame.schema.fields.findIndex((f) => ['Line', 'body'].includes(f.name));
    return i < 0 ? [] : frame.data.values[i];
  });
  // Uma série por campo numérico. Nulos (NaN, vazios) não são valores.
  const series = frames.flatMap((frame) =>
    frame.schema.fields.flatMap((field, i) =>
      field.type !== 'number'
        ? []
        : [
            {
              labels: field.labels ?? {},
              values: frame.data.values[i].filter((v) => Number.isFinite(v)),
            },
          ],
    ),
  );
  return { error, lines, series: series.filter((s) => s.values.length > 0) };
}

const isAlert = (expr) => expr.includes('ALERTS');

async function checkData(dir, uid, needData = true) {
  for (const { dashboard } of load(dir, uid)) {
    const from = dashboard.time?.from ?? 'now-30m';
    const queries = [
      ...panelsOf(dashboard).flatMap((panel) =>
        (panel.targets ?? []).map((target) => ({
          where: panelName(dashboard, panel),
          target,
        })),
      ),
      ...(dashboard.annotations?.list ?? [])
        .filter((a) => a.expr)
        .map((a) => ({ where: `${dashboard.title} / anotação ${a.name}`, target: a })),
    ];
    if (queries.length === 0) problem(dashboard.title, 'sem consultas');
    for (const { where, target } of queries) {
      const { error, lines, series } = await run({ ...target, refId: 'A' }, from);
      if (error) problem(where, error);
      else if (
        needData &&
        series.length + lines.length === 0 &&
        !isAlert(target.expr)
      )
        problem(where, `sem dados: ${target.expr}`);
    }
  }
}

async function checkLoaded(dir) {
  for (const { file, dashboard } of load(dir)) {
    const response = await fetch(`${GRAFANA}/api/dashboards/uid/${dashboard.uid}`);
    const loaded = response.ok ? (await response.json()).dashboard : undefined;
    const same =
      loaded?.title === dashboard.title &&
      loaded?.panels?.length === panelsOf(dashboard).length;
    if (!same) problem(file, 'não foi carregado como está no arquivo');
  }
}

// expected: uma contagem ("3") ou a única instância esperada.
async function checkInstances(dir, regex, expected) {
  for (const { dashboard } of load(dir, 'instancias')) {
    if (panelsOf(dashboard).length === 0) problem(dashboard.title, 'sem painéis');
    for (const panel of panelsOf(dashboard)) {
      for (const target of panel.targets) {
        const { error, series } = await run(target, 'now-1m', {
          instance: regex,
        });
        const found = [...new Set(series.map((s) => s.labels.instance))];
        const right = /^\d$/.test(expected)
          ? found.length === Number(expected)
          : found.length === 1 && found[0] === expected;
        if (error || !right)
          problem(panelName(dashboard, panel), error ?? `instâncias: ${found}`);
      }
    }
  }
}

async function value(dir, uid, title) {
  const panel = findPanel(dir, uid, title);
  const { error, series } = await run(panel.targets[0], 'now-1h');
  if (error) throw new Error(error);
  console.log(
    series.length === 0
      ? 'vazio'
      : series.reduce((total, s) => total + s.values.at(-1), 0),
  );
}

async function labels(dir, uid, title, names) {
  const panel = findPanel(dir, uid, title);
  const { series } = await run(
    { ...panel.targets[0], format: 'time_series' },
    'now-15m',
  );
  for (const s of series)
    console.log(names.split(',').map((n) => s.labels[n]).join(' '));
}

async function lines(dir, ...filters) {
  const panel = findPanel(dir, LOGS, 'Linhas');
  const variables = Object.fromEntries(
    filters.map((f) => [f.slice(0, f.indexOf('=')), f.slice(f.indexOf('=') + 1)]),
  );
  const result = await run(panel.targets[0], 'now-30m', variables);
  if (result.error) throw new Error(result.error);
  for (const line of result.lines) console.log(line);
}

const commands = {
  static: checkStatic,
  loaded: checkLoaded,
  data: checkData,
  valid: (dir, uid) => checkData(dir, uid, false),
  instances: checkInstances,
  value,
  labels,
  lines,
};
const [command, ...args] = process.argv.slice(2);
try {
  await commands[command](...args);
} catch (error) {
  problem(command, error.message);
}
for (const p of problems) console.log(p);
process.exitCode = problems.length > 0 ? 1 : 0;
