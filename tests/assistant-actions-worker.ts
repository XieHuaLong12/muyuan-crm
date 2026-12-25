// 由 B17 在隔离测试库启动的独立进程。首个提交组之后退出，下一进程只能从库内凭证继续。
import { db } from '../lib/db';
import { confirmPreview, resumeAction } from '../services/assistant/actions-service';

async function run(){
  const database=new URL(process.env.DATABASE_URL!);
  if(!['127.0.0.1','localhost','mysql'].includes(database.hostname)||!database.pathname.endsWith('_test'))
    throw new Error('仅限测试库');
  const {user,id,credential}=JSON.parse(process.env.ASSISTANT_RESTART_CASE!);
  if(process.argv[2]==='interrupt'){
    await confirmPreview(user,id,credential,{beforeGroup:async index=>{if(index===1)process.exit(0);}});
    throw new Error('未触发预期中断');
  }
  const result=await resumeAction(user,id);
  if(result.status!=='SUCCEEDED')throw new Error('恢复未成功');
}
run().catch(()=>{process.exitCode=1;}).finally(()=>db.$disconnect());
