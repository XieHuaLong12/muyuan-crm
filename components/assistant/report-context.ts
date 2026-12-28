'use client';

import type { ReportQuery } from '@/lib/report-contract';

export type ReportAssistantContext = {
  reportId: string;
  asOf: string;
  query: ReportQuery;
  label: string;
  questions?: string[];
};

export const REPORT_ASSISTANT_EVENT = 'bos:report-assistant';

/** Scope the existing side assistant to the report. Nothing in this payload authorizes reads. */
export function openReportAssistant(detail: ReportAssistantContext | null) {
  window.dispatchEvent(new CustomEvent(REPORT_ASSISTANT_EVENT, { detail }));
}
