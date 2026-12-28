import type { ReportEvidence, ReportFacts } from './report-contract';
import type { ReportAi } from '@/services/report-ai';

export const isNamedMarket = (row: { name: string; count: number }) =>
  row.count > 0 &&
  !!row.name.trim() &&
  !['未知', '未填写', '未归因', '其他', '其他来源'].includes(row.name.trim());

type BriefLine = { label: '结果' | '问题' | '建议'; id: string; text: string };

// Same selection for the dashboard, print view, rule snapshot and follow-up prompts.
// Numbers, labels and actions always come from this report's verified evidence.
export function executiveBrief(report: Pick<ReportFacts, 'id' | 'evidence'>, ai?: ReportAi) {
  const { evidence } = report;
  const byId = (id: string) => evidence.find((e) => e.id === id);
  const selected =
    ai?.status === 'ready' && ai.reportId === report.id && [...ai.evidenceIds, ...ai.insightIds].every(byId)
      ? byId(ai.headlineId)
      : undefined;
  const real = !!selected;
  const main = selected ?? evidence[0];
  const ranked = [
    ...new Set([main, ...(real && ai ? [...ai.evidenceIds, ...ai.insightIds].map(byId) : []), ...evidence]),
  ].filter((e): e is ReportEvidence => !!e);
  const result = main?.role === 'context' ? main : (ranked.find((e) => e.role === 'result') ?? main);
  const issue =
    ranked.find((e) => e.role === 'issue' && e !== result) ??
    ranked.find((e) => e !== result && e.role === 'context') ??
    ranked.find((e) => e !== result);
  const action = issue ?? result;
  const lines: BriefLine[] = [];
  if (result) lines.push({ label: '结果', id: result.id, text: result.localText ?? result.text });
  if (issue) lines.push({ label: '问题', id: issue.id, text: issue.text });
  if (action) lines.push({ label: '建议', id: action.id, text: action.check });
  const questions = [
    ...new Set([main, issue, result, ...ranked].flatMap((e) => (e?.question ? [e.question] : []))),
  ].slice(0, 3);
  if (questions.length < 3) questions.push('本期和对比期的日期范围？');
  return { real, main, lines, questions };
}
