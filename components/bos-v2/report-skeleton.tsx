import './admin-report.css';
export function ReportSkeleton({ tools }: { tools?: React.ReactNode } = {}) {
  return (
    <div className="mu-full mrpt rp-loading" role="status" aria-label="正在读取经营报告">
      {tools || <div />}
      <div />
      <div />
      {[2, 3].map((size) => (
        <div className={size === 2 ? 'rp-middle' : 'rp-insights'} key={size}>
          {Array.from({ length: size }, (_, i) => (
            <div key={i} />
          ))}
        </div>
      ))}
    </div>
  );
}
