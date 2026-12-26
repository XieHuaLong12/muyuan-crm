import { redirect } from 'next/navigation';
import { workspacePage } from '@/services/workspace-page';

export const dynamic = 'force-dynamic';
/** Historical direct links enter the same list, not an independently filtered kanban. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await workspacePage();
  const query = await searchParams;
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) if (typeof value === 'string') params.set(name, value);
  params.set('board', '1');
  if (!params.has('group')) params.set('group', 'all');
  redirect((params.get('group') === 'legacy' ? '/customers/legacy?' : '/customers?') + params);
}
