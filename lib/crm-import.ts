/** Read a single sheet locally. Reject ambiguous numeric phone/ID cells instead of guessing lost digits. */
export async function workbookText(bytes: Uint8Array) {
  if (bytes.byteLength > 2000000 || bytes[0] !== 80 || bytes[1] !== 75) throw Error('请上传 2 MB 以内的 XLSX');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let expanded = 0,
    entries = 0;
  for (let i = 0; i + 46 <= bytes.length; i++) {
    if (view.getUint32(i, true) !== 0x02014b50) continue;
    expanded += view.getUint32(i + 24, true);
    entries++;
    if (expanded > 16000000 || entries > 256) throw Error('工作簿展开后过大，请分批处理');
  }
  if (!entries) throw Error('无效的 Excel 工作簿');
  const Excel = (await import('exceljs')).default;
  const book = new Excel.Workbook();
  await book.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  if (book.worksheets.length !== 1) throw Error('每次请选择单个工作表');
  const sheet = book.worksheets[0];
  if (!sheet.rowCount || sheet.rowCount > 501 || sheet.columnCount > 100)
    throw Error('工作表为空或超过 500 行、100 列');
  const rows: string[] = [];
  sheet.eachRow((row, n) => {
    const line = [];
    for (let k = 1; k <= sheet.columnCount; k++) {
      const cell = row.getCell(k),
        raw = cell.value;
      const header = sheet.getCell(1, k).text;
      if (raw instanceof Date) {
        line.push(raw.toISOString().replace('T00:00:00.000Z', ''));
        continue;
      }
      if (typeof raw === 'object' && raw !== null)
        throw Error('第 ' + n + ' 行含公式、链接或复杂格式，请粘贴为纯文本');
      if (
        typeof raw === 'number' &&
        (/phone|whats.?app|电话|手机|编号|(^|_)id$/i.test(header) || Math.abs(raw) > Number.MAX_SAFE_INTEGER)
      )
        throw Error('第 ' + n + ' 行号码或 ID 是数值格式，请核实前导零后改用文本');
      line.push('"' + cell.text.replaceAll('"', '""') + '"');
    }
    rows.push(line.join(','));
  });
  return rows.join('\r\n');
}
