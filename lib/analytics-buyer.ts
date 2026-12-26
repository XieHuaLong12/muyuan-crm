import { manualPurchase } from './lead-presentation';
import { buyerTypeOf, buysForThemselves } from './lead-answers';

export const buyerGroups = {
  WHOLESALE: '已确认批发',
  PERSONAL: '已确认个人',
  RETAIL: '已确认零售',
  BUSINESS: '其他经营身份',
  UNKNOWN: '身份未核实',
} as const;
export type BuyerGroup = keyof typeof buyerGroups;

export const buyerEvidenceSelect = {
  manualFields: true,
  purchaseType: true,
  demandFields: {
    where: { status: 'CONFIRMED', confirmedById: { not: null }, confirmedAt: { not: null }, value: { not: '' } },
    select: { field: true, value: true, confirmedAt: true },
    orderBy: { confirmedAt: 'asc' as const },
  },
} as const;

export type BuyerEvidence = {
  purchaseType?: string | null;
  manualFields?: unknown;
  demandFields?: { field: string; value: string; confirmedAt?: Date | null }[];
  intelligence?: { humanOverrides?: unknown } | null;
};

// A customer's shop, project or importer role alone is not proof of a wholesale purchase.
export function confirmedBuyer(c: BuyerEvidence): BuyerGroup {
  const mode = c.demandFields?.find((f) => f.field === 'mode')?.value.trim();
  if (mode) {
    if (['批发', '批发采购', 'WHOLESALE'].includes(mode)) return 'WHOLESALE';
    if (['个人自用', '自用', '个人', 'PERSONAL'].includes(mode)) return 'PERSONAL';
    if (['零售', '零售采购', 'RETAIL'].includes(mode)) return 'RETAIL';
    if (mode === '项目采购') return 'BUSINESS';
    return 'UNKNOWN';
  }
  const demand = c.demandFields?.find((f) => f.field === 'buyer');
  const manual = manualPurchase(c.manualFields);
  const override = (c.intelligence?.humanOverrides as { customerType?: unknown } | null)?.customerType;
  const value =
    manual && c.purchaseType && c.purchaseType !== 'OTHER'
      ? c.purchaseType
      : demand?.value || (typeof override === 'string' ? override : '');
  if (!value) return 'UNKNOWN';
  const key = value.trim().toUpperCase();
  if (['UNKNOWN', 'OTHER', '其他', '待确认', '未确认'].includes(key)) return 'UNKNOWN';
  if (key === '零售' || key === 'RETAIL') return 'RETAIL';
  if (['批发', '批发商', '批发采购', 'WHOLESALE', 'WHOLESALER'].includes(key)) return 'WHOLESALE';
  if (['个人', '个人买家', '个人（自用）', '个人自用', 'PERSONAL'].includes(key) || buysForThemselves(value)) return 'PERSONAL';
  if (['IMPORTER', 'DISTRIBUTOR', 'RETAILER', 'BRAND', 'ECOMMERCE', 'PROJECT', 'DROPSHIPPING'].includes(key)) return 'BUSINESS';
  const role = buyerTypeOf(value);
  return role === 'WHOLESALE' ? 'WHOLESALE' : role ? 'BUSINESS' : 'UNKNOWN';
}
