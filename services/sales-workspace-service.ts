import { assistantFlags } from './assistant/guard-service';
import { sceneStates } from './ai/gateway';
import { managedEnabled } from './ai/config';
import { cache } from 'react';
import { db } from '@/lib/db';
import { Actor, scope } from '@/lib/auth';

export const workspaceSettingFields = {
  id:true,companyName:true,currency:true,timezone:true,firstContactHours:true,leadAssignMode:true,adLeadFirstContactMinutes:true,
  usdCnyRate:true,eurCnyRate:true,workStartHour:true,workEndHour:true,crmPolicy:true,outreachConfig:true,outreachStartedAt:true,
} as const;
export const workspaceBootstrap = cache(async (user: Actor) => ({ user, isolated:process.env.CRM_ISOLATED==='1',
  users: await db.user.findMany({ where: user.role === 'ADMIN' ? {} : { id: user.id }, select: { id: true, name: true, email: true, role: true,isActive:true } }),
  settings: await db.setting.findUniqueOrThrow({ where: { id: 'system' },select:workspaceSettingFields }).then(s=>({...s,usdCnyRate:s.usdCnyRate.toString(),eurCnyRate:s.eurCnyRate?.toString()??null})),
  webhookConfigured: !!process.env.WEBHOOK_SECRET, deepseekConfigured: !!process.env.DEEPSEEK_API_KEY,
  assistant:assistantFlags(),aiScenes:await sceneStates(),aiManagement:user.role==='ADMIN'&&managedEnabled(),
}));
export const customerDetail = cache(async (id:string,user:Actor) => db.customer.findFirst({ where:{id,...scope(user)},include:{
  owner:{select:{name:true}},deals:{orderBy:{dealDate:'desc'}},followUps:{orderBy:{followUpAt:'desc'}},stageHistory:{orderBy:{changedAt:'desc'}},submissions:{orderBy:{ordinal:'desc'}},intelligence:true,
} }));
