import { syncConfiguredAds } from './meta-ads-service';
import { syncLeadForms } from './meta-form-service';

/** Manual sync, scheduled sync and the CLI report the same result, even for a mixed ads/forms run. */
export async function syncMeta(kind: 'ads' | 'forms' | 'all') {
  const ads = kind === 'forms' ? undefined : await syncConfiguredAds();
  const forms = kind === 'ads' ? undefined : await syncLeadForms();
  const results = { ads, forms };
  const errors = [
    ads && !ads.ok ? `广告同步${ads.status === 'PARTIAL' ? '部分失败' : '失败'}，${ads.error}` : '',
    forms && !forms.ok ? `表单同步失败，${forms.error}` : '',
  ].filter(Boolean);
  const status = !errors.length ? 'OK' : ads?.ok || forms?.ok || ads?.status === 'PARTIAL' ? 'PARTIAL' : 'FAILED';
  const data = { kind, results, status };
  return errors.length ? { success: false, error: errors.join('；'), data } : { success: true, data };
}
