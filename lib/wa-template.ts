/** The sales team's approved English mattress templates. Shared by preview and submission. */
export function mattressKind(name: string) {
  if (name === 'pb_mattress_english_c') return 'personal';
  if (name === '01_pb_mattress_english' || name === '02_pb_mattress_english') return 'business';
  return null;
}

export function mattressInputError(name: string, params: string[]) {
  const kind = mattressKind(name);
  if (!kind) return '';
  const source = params[kind === 'personal' ? 1 : 4];
  if (source && source !== 'Facebook' && source !== 'Instagram')
    return '来源渠道请选择 Facebook 或 Instagram';
  if (kind === 'business' && params[3]) {
    const match = /^([1-9]\d{0,5})(?:\s*[-–—~]\s*([1-9]\d{0,5})|\+)?$/.exec(params[3]);
    if (!match || (match[2] && Number(match[2]) <= Number(match[1])))
      return '请填写首单件数，例如 50 或 50–100，无需加 units';
  }
  return '';
}
