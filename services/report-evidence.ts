import type { ReportEvidence, ReportGroup, ReportQuery } from '@/lib/report-contract';
import {
  cash,
  comparableMetric,
  compareRate,
  marketDimensions,
  percent,
  windowLabel,
} from '@/lib/report-values';
import type { ReportSide } from './admin-report-service';
import { isNamedMarket } from '@/lib/report-brief';
import { marketGroups } from './report-operations';

// The only text sent for model selection is generated here. Do not interpolate
// customer/product names, source messages, account names, raw warnings or links.
type Side = Pick<ReportSide, 'actual' | 'cohort' | 'funnel' | 'operations' | 'ads' | 'markets' | 'demand'>;
type Role = NonNullable<ReportEvidence['role']>;
const change = (delta: number | null) =>
  delta === null
    ? ''
    : delta === 0
      ? '，与对比期持平'
      : '，较对比期' + (delta > 0 ? '增' : '降') + Math.abs(delta) + '%';
const meaningful = (delta: number | null) => delta != null && Math.abs(delta) >= 20;

function gapDescription(reason: string) {
  if (/汇率|换汇/.test(reason)) return '缺少可核实的换算汇率';
  if (/币种/.test(reason)) return '币种范围待核对';
  if (/授权|权限|连接/.test(reason)) return '账户授权待核对';
  if (/时区|日界|小时|分时/.test(reason)) return '账户日与报告区间未对齐';
  if (/结算|未结束|当日|进行中/.test(reason)) return '部分账户日尚未结束';
  if (/同步|缺失|覆盖|不完整/.test(reason)) return '账户日覆盖不完整';
  return '账户与消耗待核对';
}

export function reportEvidence(a: Side, b: Side, q: ReportQuery): ReportEvidence[] {
  const list: ReportEvidence[] = [];
  const add = (
    id: string,
    role: Role,
    priority: number,
    title: string,
    text: string,
    reason: string,
    check: string,
    question: string,
    group?: ReportGroup,
    local?: Pick<ReportEvidence, 'dimension' | 'localText'>,
  ) =>
    list.push({
      id,
      role,
      priority,
      title,
      text,
      reason,
      check,
      question,
      ...(group ? { group } : {}),
      ...local,
    });
  const money = (n: number | null) => (n == null ? '—（无' + q.currency + '金额）' : cash(n, q.currency));
  const { actual, cohort: c, funnel: f, operations: op, ads, demand } = a;
  const observation = windowLabel(q.window);

  if (actual && c) {
    if (q.view === 'actual') {
      const old = actual.old.byCurrency.find((m) => m.currency === q.currency)?.amount ?? 0;
      const mostlyOld = actual.amount != null && actual.amount > 0 && old > actual.amount / 2;
      const diff = compareRate(actual.amount, b.actual?.amount ?? null);
      const moved = meaningful(diff);
      add(
        'sales',
        'result',
        moved ? 98 : mostlyOld ? 86 : actual.customers ? 72 : 40,
        moved
          ? '实际成交额' + (diff! > 0 ? '上升' : '下降') + Math.abs(diff!) + '%'
          : mostlyOld
            ? '本币种成交额主要来自往期客户'
            : actual.customers
              ? '本期有 ' + actual.customers + ' 位客户成交'
              : '本期暂无已核实成交',
        actual.amount == null
          ? '实际成交 ' + actual.customers + ' 位，暂无 ' + q.currency + ' 成交额。'
          : '实际成交 ' + money(actual.amount) + change(diff) + '，往期客户贡献 ' + money(old) + '。',
        '按签单日统计。往期客户包括跨期首单，不能全部认定为复购。',
        '核对成交日期、首次询盘与订单币种。',
        '本期成交来自新客还是往期客户？',
      );
    } else {
      const mature = comparableMetric('amount', { query: q, current: a, previous: b });
      const diff = mature ? compareRate(c.amount, b.cohort?.amount ?? null) : null;
      add(
        'sales',
        'result',
        101,
        !c.eligible
          ? typeof q.window === 'number'
            ? '本批尚无成熟样本'
            : '本期暂无可核实的获客样本'
          : c.customers
            ? '本期新客已有 ' + c.customers + ' 位成交'
            : '本批在观察期内暂无已核实成交',
        c.eligible
          ? observation +
              '，纳入 ' +
              c.eligible +
              ' 位，成交 ' +
              c.customers +
              ' 位、' +
              money(c.amount) +
              change(diff) +
              '。'
          : observation + '，未成熟 ' + c.immature + ' 位，缺首询时间 ' + c.estimated + ' 位。',
        mature ? '按同一观察天数核对。' : '两批观察时长不同或成熟样本不足，不能据此判断趋势。',
        '核对同一观察窗口的成熟样本和期后成交。',
        '本批获客有多少已成交和未成熟？',
      );
    }
    add(
      'lag',
      'context',
      19,
      '获客与签单分开核算',
      q.view === 'actual'
        ? c.eligible
          ? '本期获客' + observation + '成交 ' + money(c.amount) + '，与实际成交不可相加。'
          : '本期获客暂无可核实的成交样本。'
        : '按签单日核算，本期实际成交 ' + money(actual.amount) + '，共 ' + actual.customers + ' 位。',
      '两种统计可能包含同一笔交易，人数跨币种去重。',
      '对照期末与最新累计成交，避免重复相加。',
      '本期获客的期后成交有多少？',
    );
  }

  if (f) {
    const prev = b.funnel;
    const rate = percent(f.qualified, f.leads);
    const diff = compareRate(f.leads, prev?.leads ?? null);
    const moved = meaningful(diff) && (prev?.leads ?? 0) >= 10;
    add(
      'quality',
      'result',
      moved ? 96 : f.leads ? 64 : 36,
      moved
        ? '新增客户' + (diff! > 0 ? '增加' : '减少') + Math.abs(diff!) + '%'
        : f.leads
          ? '新增 ' + f.leads + ' 位客户，有效 ' + f.qualified + ' 位'
          : '本期暂无新增客户',
      '新增 ' +
        f.leads +
        ' 位' +
        change((prev?.leads ?? 0) >= 10 ? diff : null) +
        (f.leads ? '，有效 ' + f.qualified + ' 位（' + rate + '）。' : '，有效率暂不可算。'),
      '新增按首询归期，资格按当前状态核对。人数变化不能单独说明获客质量变化。',
      '分渠道对照新增人数与有效率。',
      '新增和有效客户较对比期如何变化？',
    );
    if (prev && f.leads >= 10 && prev.leads >= 10) {
      const points = Math.round(1000 * (f.qualified / f.leads - prev.qualified / prev.leads)) / 10;
      if (Math.abs(points) >= 2) {
        add(
          'change',
          points < 0 ? 'issue' : 'result',
          points < 0 ? 93 : 80,
          '有效率' + (points > 0 ? '上升' : '下降') + Math.abs(points) + ' 个百分点',
          '有效率由 ' +
            percent(prev.qualified, prev.leads) +
            ' 变为 ' +
            rate +
            '，当前有效 ' +
            f.qualified +
            ' 位。',
          '客户构成和资格确认进度都可能影响有效率。',
          '分市场核对线索构成和有效标记。',
          '两期有效率变化了多少个百分点？',
        );
      }
    }
    if (op.promises)
      add(
        'promises',
        'issue',
        108,
        '优先核对逾期承诺',
        '本批当前有 ' + op.overdue + ' 位跟进逾期，其中 ' + op.promises + ' 位有逾期承诺。',
        '任务未完成可能是尚未履约，也可能是记录未更新。',
        '先核对承诺内容、负责人和最新履约记录。',
        '有多少客户的跟进和承诺逾期？',
        'promises',
      );
    else if (op.overdue)
      add(
        'overdue',
        'issue',
        91,
        '本批仍有逾期跟进',
        '本批当前有 ' + op.overdue + ' 位客户存在逾期跟进任务。',
        '按客户去重，只统计当前仍未完成的可见跟进任务。',
        '请负责人核对逾期任务和最近一次跟进。',
        '本批有多少客户跟进逾期？',
        'overdue',
      );
    if (op.firstContact)
      add(
        'firstContact',
        'issue',
        103,
        '首联超时客户需优先核对',
        '本批当前有 ' + op.firstContact + ' 位客户超过首联时限，仍在待首联队列。',
        '只计有明确首联期限且符合待首联队列条件的客户。',
        '先按负责人核对首联期限和已有联系记录。',
        '本批多少客户仍在首联超时队列？',
        'firstContact',
      );
    if (op.unassigned)
      add(
        'unassigned',
        'issue',
        90,
        '待分配客户需确认负责人',
        '本批当前仍有 ' + op.unassigned + ' 位非终止客户待分配。',
        '待分配状态不能用默认接收人的姓名判断。',
        '优先核对待分配池中的客户和负责人。',
        '本批有多少客户仍待分配？',
        'unassigned',
      );
    if (op.highGrade)
      add(
        'highGrade',
        'context',
        51,
        '本批有 A/B 级线索',
        '当前 A/B 级 ' + op.highGrade + ' 位，占全部新增 ' + percent(op.highGrade, f.leads) + '。',
        '表单评级、销售确认有效与实际成交是独立指标。',
        '核查高等级线索的需求、回复和当前资格。',
        'A/B 级客户与有效客户有何区别？',
        'highGrade',
      );
    if (op.uncontacted)
      add(
        'uncontacted',
        'issue',
        op.uncontacted * 2 >= f.leads ? 89 : 76,
        '本批仍有客户缺少联系记录',
        observation +
          '，有 ' +
          op.uncontacted +
          ' 位无联系记录，占新增 ' +
          percent(op.uncontacted, f.leads) +
          '。',
        '观察期内没有可见记录不能证明首联超时，线下联系可能尚未登记。',
        '逐一核对联系记录、首联期限和分配状态。',
        '本批有多少客户无联系记录？',
        'uncontacted',
      );
    if (op.noReply)
      add(
        'noReply',
        'issue',
        61,
        '部分客户联系后尚无回复记录',
        observation +
          '，有 ' +
          op.noReply +
          ' 位已联系但无回复记录，占已联系 ' +
          percent(op.noReply, f.contacted) +
          '。',
        '客户可能仍在考虑，或观察期内未记录回复。无回复不能判定流失。',
        '核对联系渠道、当地时间和最近一轮会话。',
        '已联系但没有回复记录的客户有多少？',
        'noReply',
      );
    if (op.unquoted)
      add(
        'unquoted',
        'issue',
        87,
        '部分有效客户尚无报价或成交记录',
        observation + '，有 ' + op.unquoted + ' 位有效客户无已发报价和成交记录。',
        '仅计可核实的获客样本。报价草稿不计，客户也可能尚未确认需求。',
        '先核实需求、数量和交付条件，再判断是否报价。',
        '多少有效客户还没有报价和成交记录？',
        'unquoted',
      );
    if (op.quotedOpen)
      add(
        'quotes',
        'issue',
        88,
        '已报价客户值得复核',
        observation + '，有 ' + op.quotedOpen + ' 位有已发报价但没有成交记录。',
        '仅计可核实的获客样本。采购周期可能跨期，未成交不代表流失。',
        '优先复核报价反馈、采购时间和下次跟进。',
        '已报价但无成交记录的客户有多少？',
        'quotedOpen',
      );
    if (op.missingDate)
      add(
        'missingDate',
        'issue',
        68,
        '部分客户缺首次询盘时间',
        '本期有 ' + op.missingDate + ' 位以建档日计新增，未纳入获客成交。',
        '缺少可核对的首询日期，不能推断实际获客日。',
        '核对原始表单、首条授权消息及录入日期。',
        '缺首询时间如何影响本期统计？',
        'missingDate',
      );
  } else {
    add(
      'data',
      'result',
      109,
      '客户与成交数据暂不可用',
      '无法核对本期新增、有效客户和成交。',
      '当前查询缺少可核实的客户数据。',
      '先排查客户数据可见性，再刷新报告。',
      '哪些经营数据暂时不可用？',
    );
  }

  if (ads?.spend != null) {
    const diff = compareRate(ads.spend, b.ads?.spend ?? null);
    const costDiff =
      (ads.qualified ?? 0) >= 10 && (b.ads?.qualified ?? 0) >= 10
        ? compareRate(ads.cost, b.ads?.cost ?? null)
        : null;
    const rising = costDiff != null && costDiff >= 20;
    add(
      'ads',
      rising ? 'issue' : 'result',
      rising ? 94 : meaningful(diff) ? 81 : 49,
      rising
        ? '广告有效获客成本上升 ' + costDiff + '%'
        : ads.cost == null
          ? '广告消耗已核对，获客成本待核'
          : '广告有效获客成本 ' + money(ads.cost),
      rising
        ? '每位广告有效客户成本由 ' + money(b.ads!.cost) + ' 升至 ' + money(ads.cost) + '。'
        : '广告消耗 ' +
            money(ads.spend) +
            change(diff) +
            (ads.cost == null ? '，成本暂不可算。' : '，每位有效客户 ' + money(ads.cost) + '。'),
      '只用同一范围内归属广告的有效客户作分母。自然流量不计，成交额不能直接归因给投放。',
      '按账户核对广告消耗、有效客户与归因。',
      '广告消耗和获客成本较对比期如何变化？',
    );
  }
  if (ads?.spend == null || ads.cost == null) {
    const partial = ads?.native.length ?? 0;
    const gap = ads?.spend == null;
    add(
      'coverage',
      'issue',
      74,
      gap ? '广告消耗暂不能汇总' : '广告有效获客成本待核对',
      gap
        ? (ads ? gapDescription(ads.reason) : '广告数据暂不可用') +
            (partial ? '，仅可核对 ' + partial + ' 种原币小计。' : '，消耗未知。')
        : ads.qualified == null
          ? '缺少客户归属依据，不能计算广告成本。'
          : ads.qualified === 0
            ? '未匹配到广告有效客户，不能计算获客成本。'
            : '客户归属尚未核实，成本暂不可比。',
      '账户本地日小计与报告期间可能不同。未核实部分不能按零计入。',
      gap ? '先核对账户时区、同步覆盖和换算汇率。' : '核对首询广告与所属账户，排除归属冲突。',
      gap ? '广告消耗缺口在哪，原币小计是多少？' : '为什么广告有效获客成本不可算？',
    );
  }
  if (ads && (ads.conflicts || ads.corrected))
    add(
      'attribution',
      ads.conflicts ? 'issue' : 'context',
      ads.conflicts ? 92 : 55,
      ads.conflicts ? '广告账户归属仍有冲突' : '部分广告账户归属已纠偏',
      '有效客户中账户冲突 ' + ads.conflicts + ' 位，归属纠偏 ' + ads.corrected + ' 位。',
      '广告编号与账户对应关系会影响有效客户分母。冲突不能任指一个账户。',
      '核对首询广告编号、平台账户和匹配依据。',
      '广告归属有多少冲突或纠偏？',
    );

  if (f?.qualified) {
    const questions = {
      country: '有效客户主要来自哪些国家？',
      channel: '有效客户主要来自哪些渠道？',
      product: '有效客户主要关注哪些产品？',
    };
    for (const dimension of Object.keys(marketGroups) as (keyof typeof marketGroups)[]) {
      const [top, next] = a.markets[dimension].filter(isNamedMarket);
      if (!top) continue;
      const label = marketDimensions[dimension];
      const group = marketGroups[dimension];
      const old = b.funnel ? (b.markets[dimension].find((r) => r.name === top.name)?.count ?? 0) : null;
      const count =
        top.count +
        ' 位，占有效客户 ' +
        percent(top.count, f.qualified) +
        (old == null ? '' : '，对比期同项 ' + old + ' 位') +
        '。';
      const rank = next?.count === top.count ? '并列首位' : '首位';
      add(
        'market-' + dimension,
        'context',
        44,
        '有效客户按' + label + '分布',
        '已知' + label + rank + '有 ' + count,
        '排名不含未知或未填项，占比以全部有效客户为分母。人数不能代替成交贡献。',
        '按' + label + '查看同批客户的报价和成交。',
        questions[dimension],
        group,
        { dimension, localText: top.name + '（已知' + label + rank + '）' + count },
      );
    }
  }
  if (demand?.sample || demand?.visitors) {
    const top = demand.topics.find((t) => t.count && ['运费', '批发价', '装柜量', '定制'].includes(t.label));
    add(
      'needs',
      'context',
      47,
      top ? '可见需求中较常提及' + top.label : '客户需求识别范围',
      '可见客户 ' +
        demand.sample +
        ' 位，识别 ' +
        demand.recognized +
        ' 位' +
        (top ? '，其中 ' + top.count + ' 位提及' + top.label : '，另有访客 ' + demand.visitors + ' 位') +
        '。',
      '按客户和主题去重，访客另计。关键词可能出现在多个主题中，不等于购买意向。',
      '查阅表单、会话与评论原文，核对实际需求。',
      '需求主题和对比期有何变化？',
    );
  }
  if (f && (f.contacted == null || f.quoted == null || op.overdue == null)) {
    const missing = [
      f.contacted == null && '联系与回复',
      f.quoted == null && '报价',
      op.overdue == null && '分级与跟进',
    ].filter(Boolean);
    add(
      'data',
      'issue',
      85,
      '部分销售进度缺少依据',
      missing.join('、') + '记录暂不可用，人数未知。',
      '信息缺失不代表销售没有行动。',
      '先核对来源权限和记录覆盖。',
      '哪些经营数据暂时不可用？',
    );
  }
  if (!list.some((e) => e.role === 'issue')) {
    add(
      'review',
      'issue',
      1,
      '核对经营数据的适用范围',
      '可见记录未触发优先核查项，仍需留意统计范围。',
      '当前状态和历史记录可能不同。',
      '复核首询与成交时间，再对照客户来源。',
      '本期经营数据有哪些限制？',
    );
  }
  return list.sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0));
}
