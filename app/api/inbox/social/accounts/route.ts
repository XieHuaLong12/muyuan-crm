import type { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { handle, ok } from '@/lib/http';
import { manageSocialAccount, socialAdmin } from '@/services/social-accounts-service';
export const dynamic = 'force-dynamic';
export async function GET() {
  return handle(async()=>ok(await socialAdmin(await requireUser(true))));
}
export async function POST(req:NextRequest) {
  return handle(async()=>ok(await manageSocialAccount(await requireUser(true),await req.json())));
}
