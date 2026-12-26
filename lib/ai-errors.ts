// Shared by the server and the settings UI. Only fixed, reviewed text may be displayed.
export const errors = {
  REFUSAL: '模型拒绝了本次请求',
  TRUNCATED: '模型输出被截断，请缩小范围',
  EMPTY: '模型未返回有效内容',
  FORMAT: '模型返回格式不符合要求',
  AUTH: '模型服务认证失败，请联系管理员',
  BUSY: '模型服务暂时繁忙，请稍后重试',
  NETWORK: '模型服务连接失败，请联系管理员核对本次用量',
  TIMEOUT: '模型请求超时，本次用量待核对',
  STOPPED: '模型调用已暂停',
  PROVIDER: '模型服务暂不可用',
  JSON_INPUT: '服务商要求在输入消息中明确说明 JSON 输出格式，请联系管理员检查请求模板',
  INVALID_INPUT: '模型服务不接受本次输入，请检查内容格式和长度',
  INVALID_PARAMETER: '模型不支持当前请求参数，请联系管理员检查模型和推理设置',
  INVALID_REQUEST: '模型服务拒绝了请求格式，请联系管理员检查接口配置',
  MODEL_NOT_FOUND: '找不到所选模型或当前项目无权访问，请联系管理员核对模型名称和权限',
  PERMISSION: '模型服务拒绝访问，请联系管理员核对项目和密钥权限',
  BILLING: '服务商报告计费或额度问题，请联系管理员核对服务商账户',
  RATE_LIMIT: '模型服务触发限流，请稍后再试',
  PROVIDER_SERVER: '模型服务端发生异常，请联系管理员核对服务状态和本次用量',
  PROVIDER_FAILED: '模型服务返回执行失败，请联系管理员核对本次用量',
  PROVIDER_RESPONSE: '模型服务未返回预期的完成状态，请联系管理员核对接口和本次用量',
} as const;

export type ErrorCode = keyof typeof errors;

export function explainAiError(code: unknown): string | undefined {
  return typeof code === 'string' && Object.hasOwn(errors, code) ? errors[code as ErrorCode] : undefined;
}
