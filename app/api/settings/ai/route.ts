import type { NextRequest } from 'next/server';
import { adminRequest } from '@/lib/ai-admin-http';
import { publishConfig,readConfig } from '@/services/ai/admin-service';
export const dynamic='force-dynamic';
export function GET(req:NextRequest){return adminRequest(req,readConfig);}
export function PUT(req:NextRequest){return adminRequest(req,publishConfig);}
