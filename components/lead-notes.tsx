import { leadNotes } from '@/lib/lead-presentation';

export function LeadNotes({ notes, source }: { notes: string; source?: string }) {
  const { rows, manual, damaged } = leadNotes(notes, source);
  if (!rows.length)
    return (
      <p className="v-note-text" dir="auto">
        {manual || '暂无备注'}
      </p>
    );
  return (
    <div className="v-lead-notes">
      <strong>广告表单</strong>
      <dl>
        {rows.map(({ label, text }, index) => (
          <div key={index}>
            <dt>{label}</dt>
            <dd dir="auto">{text}</dd>
          </div>
        ))}
      </dl>
      {damaged && <small>部分原始记录格式异常，请核对留资历史。</small>}
      {manual && (
        <>
          <strong>人工备注</strong>
          <p className="v-note-text" dir="auto">
            {manual}
          </p>
        </>
      )}
    </div>
  );
}
