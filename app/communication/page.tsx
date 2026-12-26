import { redirect } from 'next/navigation';
type Query = Record<string, string | string[] | undefined>;
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const params = new URLSearchParams();
  for (const [key, values] of Object.entries(await searchParams)) {
    for (const value of Array.isArray(values) ? values : [values]) if (value) params.append(key, value);
  }
  const target = params.has('ownerId') && !params.has('conversation') ? '/communication/history' : '/messages';
  redirect(target + (params.size ? '?' + params : ''));
}
