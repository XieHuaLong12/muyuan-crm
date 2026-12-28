import { legacyCustomerDetail } from './legacy-customer-service';
import { assistantFlags } from './assistant/guard-service';
import { sceneStates } from './ai/gateway';
import { managedEnabled } from './ai/config';
import { cache } from 'react';
import { db } from '@/lib/db';
import { Actor } from '@/lib/auth';
import { retryDbRead } from '@/lib/db-runtime';

export const workspaceSettingFields = {
  id:true,companyName:true,currency:true,timezone:true,firstContactHours:true,leadAssignMode:true,adLeadFirstContactMinutes:true,
  usdCnyRate:true,eurCnyRate:true,workStartHour:true,workEndHour:true,crmPolicy:true,outreachConfig:true,outreachStartedAt:true,
} as const;
export const workspaceBootstrap = cache(async (user: Actor) => retryDbRead('workspace.settings', async () => {
  const [users, settings, aiScenes] = await Promise.all([
    db.user.findMany({
      where: user.role === 'ADMIN' ? {} : { id: user.id },
      select: { id: true, name: true, email: true, role: true, isActive: true },
    }),
    db.setting.findUniqueOrThrow({ where: { id: 'system' }, select: workspaceSettingFields }),
    sceneStates(),
  ]);
  return {
    user, isolated: process.env.CRM_ISOLATED === '1', users,
    settings: { ...settings, usdCnyRate: settings.usdCnyRate.toString(), eurCnyRate: settings.eurCnyRate?.toString() ?? null },
    webhookConfigured: !!process.env.WEBHOOK_SECRET, deepseekConfigured: !!process.env.DEEPSEEK_API_KEY,
    assistant: assistantFlags(), aiScenes, aiManagement: user.role === 'ADMIN' && managedEnabled(),
  };
}));
export const customerDetail = cache((id:string,user:Actor) => legacyCustomerDetail(id,user));
