import { useState } from 'react';
import { ApiError, downloadFile, uploadFile } from '../lib/api';
import { FileDrop } from './FileDrop';

interface SkippedRow {
  rowNumber: number;
  name: string;
  reason: string;
}

interface ImportReport {
  fileName?: string;
  created: number;
  skipped: number;
  skippedRows: SkippedRow[];
  error?: string;
}

/** Admin bulk import: download a sample sheet, then upload an .xlsx of vendors. */
export function VendorBulkUpload({ onImported }: { onImported?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState<ImportReport | null>(null);

  async function upload(file: File) {
    setBusy(true);
    setError('');
    setReport(null);
    try {
      const result = await uploadFile<ImportReport>('/vendors/import', file);
      setReport(result);
      onImported?.();
      return true;
    } catch (e) {
      const failed = e instanceof ApiError ? (e.payload as ImportReport | undefined) : undefined;
      if (failed?.skippedRows?.length) {
        setReport(failed);
        setError(failed.error ?? (e instanceof Error ? e.message : 'Upload failed'));
      } else {
        setError(e instanceof Error ? e.message : 'Upload failed');
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p className="muted" style={{ marginBottom: 16, maxWidth: 640 }}>
        Upload an Excel sheet to add many vendors at once. Each row needs a name, mobile number and password.
        Category, marketplace and PO channel must already exist in Master data (Clothes is treated as Clothing).
      </p>

      {error && <div className="alert" role="alert" style={{ marginBottom: 18, overflowWrap: 'anywhere' }}>{error}</div>}

      {report && (
        <div className="card" style={{ padding: 18, marginBottom: 18 }}>
          <strong>
            {report.created} vendor{report.created === 1 ? '' : 's'} created
            {report.skipped ? ` · ${report.skipped} row${report.skipped === 1 ? '' : 's'} skipped` : ''}
          </strong>
          {!!report.skippedRows.length && (
            <div className="table-wrap" style={{ marginTop: 12, maxHeight: 260, overflow: 'auto' }}>
              <table className="dense">
                <thead>
                  <tr>
                    <th>Row</th>
                    <th>Name</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {report.skippedRows.map((r) => (
                    <tr key={`${r.rowNumber}-${r.reason}`}>
                      <td>{r.rowNumber}</td>
                      <td>{r.name}</td>
                      <td className="muted">{r.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="catalog-template" style={{ marginBottom: 14 }}>
        <button
          type="button"
          className="btn btn-quiet"
          onClick={() => downloadFile('/vendors/sample', 'vendor-sample-sheet.xlsx').catch((e) => setError(e.message))}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
          </svg>
          Download sample sheet
        </button>
      </div>

      <FileDrop
        title="Upload vendor sheet"
        hint="Valid rows are saved. Skipped rows show a reason so you can correct them and upload again."
        busy={busy}
        onPick={(file) => {
          setError('');
          if (file) setReport(null);
        }}
        onSubmit={upload}
        submitLabel="Import vendors"
      />
    </>
  );
}
