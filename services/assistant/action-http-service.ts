import { z } from 'zod';
import { Actor, HttpError } from '@/lib/auth';
import { objectId, requireAssistant } from './guard-service';
import {
  cancelPreview, confirmPreview, getAction, getPreview, getWorkLog, listActions, listWorkLogs,
  previewActions, resumeAction, retryPreview, revisePreview, undoPreview,
} from './actions-service';

const pathSchema=z.object({path:z.array(objectId).max(2).optional()}).strict();
const empty=z.object({}).strict();
type Area='previews'|'actions'|'work-logs';

export async function actionRoute(user:Actor,area:Area,params:unknown,query:unknown,method:'GET'|'POST',body?:unknown) {
  requireAssistant();
  const [id,operation]=pathSchema.parse(params).path??[];
  if(method==='GET'&&!operation) {
    if(!id&&area==='actions') return listActions(user,query);
    if(!id&&area==='work-logs') return listWorkLogs(user,query);
    empty.parse(query);
    if(id) return area==='previews'?getPreview(user,id):area==='actions'?getAction(user,id):getWorkLog(user,id);
  }
  if(method==='POST'){
    empty.parse(query);
    if(area==='previews'){
      if(!id) return previewActions(user,body);
      if(operation==='revise') return revisePreview(user,id,body);
      if(operation==='confirm') return confirmPreview(user,id,body);
      if(operation==='cancel'){empty.parse(body);return cancelPreview(user,id);}
    }
    if(area==='actions'&&id){
      if(operation==='undo-preview') return undoPreview(user,id,body);
      empty.parse(body);
      if(operation==='resume') return resumeAction(user,id);
      if(operation==='retry-preview') return retryPreview(user,id);
    }
  }
  throw new HttpError(404,'操作入口不可用');
}
