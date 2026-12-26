export const manualChannels = {
  EXHIBITION: '展会',
  WEBSITE: '官网',
  REFERRAL: '转介绍',
  ORGANIC_WHATSAPP: '自然 WhatsApp',
  UTM: 'UTM',
  UNKNOWN: '未知来源',
} as const;
export type ManualChannel = keyof typeof manualChannels;
export type SourceEntry = {
  channel: ManualChannel;
  description: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent: string;
  utmTerm: string;
};
export type SourceRecord = SourceEntry & { leadKey: string; occurredAt: string; revision: string };
export const sourceQuality = { matched: '广告匹配', manual: '人工标记', candidate: '待核实候选', unknown: '未知来源' } as const;
export function manualEntry(value: unknown): SourceEntry | null {
  const x = value as Partial<SourceEntry> | null;
  if (!x || !x.channel || !Object.hasOwn(manualChannels, x.channel) || typeof x.description !== 'string') return null;
  const clean = (s: unknown) => (typeof s === 'string' ? s : '');
  return {
    channel: x.channel,
    description: x.description,
    utmSource: clean(x.utmSource),
    utmMedium: clean(x.utmMedium),
    utmCampaign: clean(x.utmCampaign),
    utmContent: clean(x.utmContent),
    utmTerm: clean(x.utmTerm),
  };
}
